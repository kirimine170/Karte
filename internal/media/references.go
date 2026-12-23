package media

import (
	"crypto/rand"
	"errors"
	"fmt"
	"html"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"karte/internal/board"
	"karte/internal/canonical"
	"karte/internal/inbox"
	"karte/internal/preview"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

type noteEdit struct {
	name          string
	mode          fs.FileMode
	before, after []byte
}

// Match the whitespace accepted by the preview's import patterns.
const importSpace = `\t\n\v\f\r \p{Zs}\x{2028}\x{2029}\x{FEFF}`

var (
	linkTarget     = regexp.MustCompile(`(?m)(?:\[(?:\\.|[^\[\]\\\n]|\[(?:\\.|[^\]\\\n])*\])*\]\([ \t]*(?:\r?\n[ \t]*)?|^[ \t]{0,3}\[(?:\\.|[^\]\\\r\n])+\]:[ \t]*(?:\r?\n[ \t]*)?)`)
	csvImport      = regexp.MustCompile(`^[` + importSpace + `]*@import\(([^\r\x{2028}\x{2029}]*)\)[` + importSpace + `]*$`)
	importArg      = regexp.MustCompile(`(\w+)[` + importSpace + `]*=[` + importSpace + `]*(?:"([^"]*)"|'([^']*)'|([^` + importSpace + `,]+))`)
	assetDirective = regexp.MustCompile(`^@(chart|figure)\((.*)\)$`)
	assetArg       = regexp.MustCompile(`(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))`)
	simpleImport   = regexp.MustCompile(`(?i)^([` + importSpace + `]*)@import[` + importSpace + `]+([^` + importSpace + `]+\.csv)([` + importSpace + `]*)$`)
)

func (s Service) findNoteEdits(root *os.Root, writer *canonical.Writer, moves []fileMove) ([]noteEdit, error) {
	info, err := root.Lstat("content")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("invalid content directory")
	}
	managed, err := canonical.ManagedPaths(writer)
	if err != nil {
		return nil, err
	}
	var edits []noteEdit
	err = fs.WalkDir(root.FS(), "content", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if inbox.IsPath(name) || s.isDecisionPath(path.Join(s.DataDir, name)) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() || !strings.EqualFold(path.Ext(name), ".md") {
			return nil
		}
		data, err := writer.Read(name)
		if err != nil {
			return err
		}
		if canonical.IsRecordPath(name, data, managed) {
			return nil
		}
		updated := rewriteNote(root, string(data), name, moves)
		if strings.HasSuffix(strings.ToLower(name), ".board.md") && strings.HasPrefix(moves[0].from, "data/image/") {
			updated = board.RewriteSources(updated, func(source string) string {
				for _, move := range moves {
					if source == move.from {
						return move.to
					}
				}
				return source
			})
		}
		if updated != string(data) {
			info, err := entry.Info()
			if err != nil {
				return err
			}
			edits = append(edits, noteEdit{name, info.Mode().Perm(), data, []byte(updated)})
		}
		return nil
	})
	return edits, err
}

func rewriteNote(root *os.Root, content, name string, moves []fileMove) string {
	source := []byte(content)
	document := goldmark.DefaultParser().Parse(text.NewReader(source))
	code := make([]bool, len(source))
	fenced := make([]bool, len(source))
	mark := func(mask []bool, segment text.Segment) {
		for i := segment.Start; i < segment.Stop; i++ {
			mask[i] = true
		}
	}
	_ = ast.Walk(document, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch node := node.(type) {
		case *ast.CodeBlock, *ast.FencedCodeBlock:
			for i := 0; i < node.Lines().Len(); i++ {
				segment := node.Lines().At(i)
				mark(code, segment)
				if node.Kind() == ast.KindFencedCodeBlock {
					mark(fenced, segment)
				}
			}
		case *ast.CodeSpan:
			for child := node.FirstChild(); child != nil; child = child.NextSibling() {
				mark(code, child.(*ast.Text).Segment)
			}
		}
		return ast.WalkContinue, nil
	})

	type edit struct {
		start, end int
		value      string
	}
	var edits []edit
	add := func(start, end int, value string, protected []bool) {
		if value == content[start:end] {
			return
		}
		for _, blocked := range protected[start:end] {
			if blocked {
				return
			}
		}
		edits = append(edits, edit{start, end, value})
	}
	offset := 0
	for line := range strings.SplitSeq(content, "\n") {
		add(offset, offset+len(line), rewriteImport(root, line, moves), fenced)
		if !strings.HasPrefix(strings.TrimLeft(line, " "), "\t") && len(line)-len(strings.TrimLeft(line, " ")) < 4 {
			add(offset, offset+len(line), rewriteAssetDirective(root, line, moves), fenced)
		}
		offset += len(line) + 1
	}
	for _, match := range linkTarget.FindAllStringIndex(content, -1) {
		start, end := markdownDestination(content, match[1])
		if start < end && !code[match[0]] {
			add(start, end, rewriteLinkPath(content[start:end], name, moves, false), code)
		}
	}
	for _, match := range preview.ImageSource.FindAllStringSubmatchIndex(content, -1) {
		start, end := match[4], match[5]
		if start < 0 {
			start, end = match[6], match[7]
		}
		if !code[match[0]] {
			add(start, end, rewriteLinkPath(content[start:end], name, moves, true), code)
		}
	}
	slices.SortStableFunc(edits, func(a, b edit) int { return a.start - b.start })
	var output strings.Builder
	offset = 0
	for _, edit := range edits {
		if edit.start >= offset {
			output.WriteString(content[offset:edit.start])
			output.WriteString(edit.value)
			offset = edit.end
		}
	}
	output.WriteString(content[offset:])
	return output.String()
}

func rewriteAssetDirective(root *os.Root, line string, moves []fileMove) string {
	trimmed := strings.TrimLeftFunc(line, unicode.IsSpace)
	args := assetDirective.FindStringSubmatchIndex(strings.TrimRightFunc(trimmed, unicode.IsSpace))
	if args == nil {
		return line
	}
	key, prefix := "path", "data/csv/"
	if trimmed[args[2]:args[3]] == "figure" {
		key, prefix = "src", "data/image/"
	}
	base := len(line) - len(trimmed) + args[4]
	values := argumentRanges(line, base, base+args[5]-args[4], assetArg)
	target := values[key]
	if len(target) == 0 {
		return line
	}
	value := strings.TrimSpace(line[target[0]:target[1]])
	resolved := filepath.Clean(value)
	absolute := filepath.IsAbs(resolved)
	if absolute {
		var err error
		resolved, err = filepath.Rel(root.Name(), resolved)
		if err != nil {
			return line
		}
	}
	for _, move := range moves {
		if strings.HasPrefix(move.from, prefix) && filepath.ToSlash(resolved) == move.from {
			next := move.to
			if absolute {
				next = filepath.Join(root.Name(), next)
			} else if strings.HasPrefix(value, "./") {
				next = "./" + next
			}
			return replaceArgument(line, target, next)
		}
	}
	return line
}

func argumentRanges(line string, start, end int, pattern *regexp.Regexp) map[string][]int {
	values := make(map[string][]int)
	for _, arg := range pattern.FindAllStringSubmatchIndex(line[start:end], -1) {
		key := line[start+arg[2] : start+arg[3]]
		for i := 4; i < len(arg); i += 2 {
			if arg[i] >= 0 {
				values[key] = []int{start + arg[i], start + arg[i+1]}
				break
			}
		}
	}
	return values
}

func replaceArgument(line string, target []int, next string) string {
	start, end := target[0], target[1]
	if next == line[start:end] {
		return line
	}
	switch {
	case line[start-1] == '\x27' && strings.ContainsRune(next, '\x27'):
		return line[:start-1] + `"` + next + `"` + line[end+1:]
	case line[start-1] != '"' && line[start-1] != '\x27' && strings.ContainsAny(next, " \t"):
		next = `"` + next + `"`
	}
	return line[:start] + next + line[end:]
}

func rewriteImport(root *os.Root, line string, moves []fileMove) string {
	if args := csvImport.FindStringSubmatchIndex(line); args != nil {
		values := argumentRanges(line, args[2], args[3], importArg)
		kind := values["type"]
		target := values["path"]
		if len(target) == 0 || target[0] == target[1] {
			target = values["src"]
		}
		if len(kind) > 0 && line[kind[0]:kind[1]] == "csv" && len(target) > 0 {
			return replaceArgument(line, target, rewriteImportPath(root, line[target[0]:target[1]], moves))
		}
		return line
	}
	if parts := simpleImport.FindStringSubmatch(line); parts != nil {
		next := rewriteImportPath(root, parts[2], moves)
		if next != parts[2] {
			if strings.ContainsAny(next, " \t") {
				return parts[1] + `@import(type="csv", path="` + next + `")` + parts[3]
			}
			return parts[1] + "@import " + next + parts[3]
		}
		return line
	}

	return line
}

func rewriteImportPath(root *os.Root, value string, moves []fileMove) string {
	resolved, err := resolveCsvRead(root, value)
	if err != nil {
		return value
	}
	for _, move := range moves {
		if !strings.HasPrefix(move.from, "data/csv/") || resolved != move.from {
			continue
		}
		if strings.HasPrefix(value, "./") {
			return "./" + move.to
		}
		return move.to
	}
	return value
}

func markdownDestination(content string, start int) (int, int) {
	if start == len(content) {
		return start, start
	}
	if content[start] == '<' {
		end := strings.IndexAny(content[start+1:], ">\n")
		if end >= 0 && content[start+1+end] == '>' {
			return start + 1, start + 1 + end
		}
		return start, start
	}

	depth := 0
	for end := start; end < len(content); end++ {
		switch content[end] {
		case '\\':
			if end+1 < len(content) && strings.ContainsRune("()<>", rune(content[end+1])) {
				end++
			}
		case '(':
			depth++
		case ')':
			if depth == 0 {
				return start, end
			}
			depth--
		case ' ', '\t', '\r', '\n', '<', '>':
			return start, end
		}
	}
	return start, len(content)
}

func rewriteLinkPath(value, note string, moves []fileMove, isHTML bool) string {
	decoded := html.UnescapeString(value)
	if !isHTML {
		decoded = string(util.URLEscape([]byte(value), true))
	}
	parsed, candidate := preview.ImagePath(decoded, note)
	for _, move := range moves {
		if candidate != move.from {
			// CSV links also use data-root paths.
			if !strings.HasPrefix(move.from, "data/csv/") {
				continue
			}
			csvURL, err := url.Parse(decoded)
			if err != nil || csvURL.Scheme != "" || csvURL.Host != "" ||
				strings.TrimPrefix(csvURL.Path, "./") != move.from {
				continue
			}
			parsed = csvURL
		}

		end := len(value)
		if i := strings.IndexAny(value, "?#"); i >= 0 {
			end = i
		}
		base := strings.NewReplacer("(", "%28", ")", "%29", "'", "%27").Replace(url.PathEscape(path.Base(move.to)))
		start := strings.LastIndexAny(value[:end], "/\\") + 1
		next := value[:start] + base + value[end:]
		resolved := html.UnescapeString(next)
		if !isHTML {
			resolved = string(util.URLEscape([]byte(next), true))
		}
		if _, target := preview.ImagePath(resolved, note); target == move.to || strings.HasPrefix(move.from, "data/csv/") {
			return next
		}

		parsed.Path = "/" + move.to
		if strings.HasPrefix(decoded, "/image/") {
			parsed.Path = "/image/" + move.to
		}
		parsed.RawPath = ""
		next = strings.NewReplacer("(", "%28", ")", "%29", "'", "%27").Replace(parsed.String())
		if isHTML {
			next = html.EscapeString(next)
		}
		return next
	}
	return value
}

func (note noteEdit) write(writer *canonical.Writer, before, after []byte) error {
	expected := canonical.Hash(before)
	return writer.WriteCAS(note.name, &expected, after, note.mode)
}

func replaceFile(root *os.Root, name string, data []byte, mode fs.FileMode) error {
	temp := path.Join(path.Dir(name), ".karte-"+rand.Text())
	file, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	defer root.Remove(temp)
	_, err = file.Write(data)
	if err = errors.Join(err, file.Close()); err != nil {
		return err
	}
	return root.Rename(temp, name)
}
