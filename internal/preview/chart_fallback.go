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
		trimmed := strings.TrimSpace(line)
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
	rel, err := filepath.Rel(root, candidate)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	info, err := os.Stat(candidate)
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
		return line[:span[0]] + docRelative + line[span[1]:]
	})
}

// replaceFailingCharts swaps each @chart directive that fails on its own for a
// short message, so one broken chart does not hide the rest of the note.
func replaceFailingCharts(dataDir, content string) (string, bool) {
	changed := false
	result := scanChartLines(content, func(_ int, line string) string {
		_, _, err := karterenderer.RenderString(dataDir, strings.TrimSpace(line)+"\n")
		if err == nil {
			return line
		}
		changed = true
		ending := line[len(strings.TrimRight(line, "\r\n")):]
		message := strings.TrimPrefix(err.Error(), "failed to render markdown: ")
		return fmt.Sprintf("<p class=\"karte-chart-error\">グラフを描画できませんでした: %s</p>", html.EscapeString(message)) + ending
	})
	return result, changed
}
