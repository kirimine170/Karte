package preview

import (
	"fmt"
	"html"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	karterenderer "github.com/kirimine170/KarteRenderer"
)

var chartPathAttr = regexp.MustCompile(`(\bpath\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s)]+))`)

// chartLine reports whether line is a top level @chart directive.
func chartLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "@chart(") || !strings.HasSuffix(trimmed, ")") {
		return false
	}
	columns := 0
	for _, char := range line {
		switch char {
		case ' ':
			columns++
		case '\t':
			columns += 4 - columns%4
		default:
			return columns < 4
		}
	}
	return true
}

func fenceCandidate(line string) string {
	spaces := 0
	for spaces < len(line) && line[spaces] == ' ' {
		spaces++
	}
	if spaces > 3 {
		return ""
	}
	return strings.TrimRight(line[spaces:], " \t")
}

type fenceState struct {
	marker byte
	length int
}

// scan walks markdown lines and calls visit for lines outside fenced code.
func scanChartLines(content string, visit func(index int, line string) string) string {
	lines := strings.SplitAfter(content, "\n")
	var fence fenceState
	for i, original := range lines {
		line := strings.TrimRight(original, "\r\n")
		// Fences indented by four or more spaces are code, as in the renderer.
		trimmed := fenceCandidate(line)
		if fence.marker != 0 {
			if len(trimmed) >= fence.length && strings.Trim(trimmed, string(fence.marker)) == "" {
				fence = fenceState{}
			}
			continue
		}
		if len(trimmed) >= 3 && (trimmed[0] == '`' || trimmed[0] == '~') {
			n := 0
			for n < len(trimmed) && trimmed[n] == trimmed[0] {
				n++
			}
			if n >= 3 {
				fence = fenceState{marker: trimmed[0], length: n}
				continue
			}
		}
		if chartLine(line) {
			lines[i] = visit(i, original)
		}
	}
	return strings.Join(lines, "")
}

func chartPath(line string) (string, []int) {
	m := chartPathAttr.FindStringSubmatchIndex(line)
	if m == nil {
		return "", nil
	}
	for _, group := range []int{4, 6, 8} {
		if m[group] >= 0 {
			return line[m[group]:m[group+1]], []int{m[group], m[group+1]}
		}
	}
	return "", nil
}

func existsWithin(root, candidate string) bool {
	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return false
	}
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(resolvedRoot, resolved)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	info, err := os.Stat(resolved)
	return err == nil && !info.IsDir()
}

// resolveChartPathsFromDocument lets @chart find a CSV stored next to the note.
// The renderer resolves relative chart paths from the data directory root, so a
// path such as sales.csv in content/note.md misses content/sales.csv. When the
// root relative file is missing and the document relative file exists, rewrite
// the path to be relative to the data directory.
func resolveChartPathsFromDocument(dataDir, currentPath, content string) string {
	if dataDir == "" || currentPath == "" || !strings.Contains(content, "@chart(") {
		return content
	}
	clean := filepath.ToSlash(currentPath)
	if filepath.IsAbs(currentPath) {
		rel, err := filepath.Rel(dataDir, currentPath)
		if err != nil {
			return content
		}
		clean = filepath.ToSlash(rel)
	}
	docDir := path.Dir(clean)
	if docDir == "." || strings.HasPrefix(docDir, "..") {
		return content
	}
	return scanChartLines(content, func(_ int, line string) string {
		value, span := chartPath(line)
		if span == nil || value == "" || path.IsAbs(value) || filepath.IsAbs(value) || strings.Contains(value, "://") {
			return line
		}
		if existsWithin(dataDir, filepath.Join(dataDir, filepath.FromSlash(value))) {
			return line
		}
		docRelative := path.Join(docDir, value)
		if !existsWithin(dataDir, filepath.Join(dataDir, filepath.FromSlash(docRelative))) {
			return line
		}
		if strings.ContainsAny(docRelative, " \t'") || strings.Contains(docRelative, "\"") {
			docRelative = "\"" + strings.ReplaceAll(docRelative, "\"", "") + "\""
		}
		return line[:span[0]] + docRelative + line[span[1]:]
	})
}

// replaceFailingCharts swaps each @chart directive that fails on its own for a
// short message, so one broken chart does not hide the rest of the note.
func replaceFailingCharts(dataDir, content string) (string, bool) {
	changed := false
	failedChartIDs := map[string]bool{}
	result := scanChartLines(content, func(_ int, line string) string {
		_, _, err := karterenderer.RenderString(dataDir, strings.TrimSpace(line)+"\n")
		if err == nil {
			return line
		}
		changed = true
		ending := line[len(strings.TrimRight(line, "\r\n")):]
		if ending == "" {
			ending = "\n"
		}
		message := strings.TrimPrefix(err.Error(), "failed to render markdown: ")
		idAttr := ""
		if id := chartAttr(line, "id"); id != "" {
			failedChartIDs[id] = true
			idAttr = " id=\"" + html.EscapeString(id) + "\""
		}
		// Blank lines keep the raw HTML block from swallowing the Markdown after it.
		return ending + fmt.Sprintf("<p%s class=\"karte-chart-error\">グラフを描画できませんでした: %s</p>", idAttr, html.EscapeString(message)) + ending + ending
	})
	if len(failedChartIDs) > 0 {
		result = replaceRefsToFailedCharts(result, failedChartIDs)
	}
	return result, changed
}

var chartRefPattern = regexp.MustCompile(`@ref\(([A-Za-z][A-Za-z0-9_-]*)\)`)

// replaceRefsToFailedCharts turns references to a chart that could not be drawn
// into plain text, because the renderer fails the whole document on a reference
// whose target is missing.
func replaceRefsToFailedCharts(content string, ids map[string]bool) string {
	lines := strings.SplitAfter(content, "\n")
	var fence fenceState
	for i, original := range lines {
		line := strings.TrimRight(original, "\r\n")
		trimmed := fenceCandidate(line)
		if fence.marker != 0 {
			if len(trimmed) >= fence.length && strings.Trim(trimmed, string(fence.marker)) == "" {
				fence = fenceState{}
			}
			continue
		}
		if marker, n, ok := fenceMarker(trimmed); ok {
			fence = fenceState{marker: marker, length: n}
			continue
		}
		lines[i] = chartRefPattern.ReplaceAllStringFunc(original, func(ref string) string {
			id := chartRefPattern.FindStringSubmatch(ref)[1]
			if ids[id] {
				return id
			}
			return ref
		})
	}
	return strings.Join(lines, "")
}

func fenceMarker(trimmed string) (byte, int, bool) {
	if len(trimmed) < 3 || (trimmed[0] != '`' && trimmed[0] != '~') {
		return 0, 0, false
	}
	n := 0
	for n < len(trimmed) && trimmed[n] == trimmed[0] {
		n++
	}
	return trimmed[0], n, n >= 3
}

func chartAttr(line, name string) string {
	re := regexp.MustCompile(`\b` + name + `\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))`)
	m := re.FindStringSubmatch(line)
	if m == nil {
		return ""
	}
	for _, v := range m[1:] {
		if v != "" {
			return v
		}
	}
	return ""
}
