package board

import (
	"bytes"
	"strings"
	"unicode"
	"unicode/utf8"

	fm "karte/internal/frontmatter"

	"gopkg.in/yaml.v3"
)

// RewriteSources updates the source field in each card's YAML.
func RewriteSources(content string, rewrite func(string) string) string {
	_, body := fm.ParseFrontMatter(content)
	span, ok := sectionSpans(body)["cards"]
	if !ok {
		return content
	}
	if _, err := Parse("", content); err != nil {
		return content
	}
	raw := body[span.start:span.end]
	cards := strings.TrimLeftFunc(raw, unicode.IsSpace)
	base := len(content) - len(body) + span.start + len(raw) - len(cards)
	blocks := splitCardBlocks(cards)
	var out strings.Builder
	cursor := 0
	for i, block := range blocks {
		end := len(cards)
		if i+1 < len(blocks) {
			end = blocks[i+1].start
		}
		rawBlock := cards[block.start:end]
		headerEnd := strings.IndexByte(rawBlock, '\n')
		if headerEnd < 0 {
			continue
		}
		start, end, err := yamlBounds(rawBlock[headerEnd+1:])
		if err != nil {
			continue
		}
		start += base + block.start + headerEnd + 1
		end += base + block.start + headerEnd + 1
		if next := rewriteCardSource(content[start:end], rewrite); next != content[start:end] {
			out.WriteString(content[cursor:start])
			out.WriteString(next)
			cursor = end
		}
	}
	if cursor == 0 {
		return content
	}
	out.WriteString(content[cursor:])
	return out.String()
}

// rewriteCardSource replaces only the source value so the rest of the card YAML keeps its formatting.
func rewriteCardSource(block string, rewrite func(string) string) string {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(block), &doc); err != nil || len(doc.Content) == 0 {
		return block
	}
	fields := doc.Content[0]
	if fields.Kind != yaml.MappingNode {
		return block
	}
	for i := 0; i < len(fields.Content); i += 2 {
		key, value := fields.Content[i], fields.Content[i+1]
		if key.Value != "source" {
			continue
		}
		if value.Kind != yaml.ScalarNode || value.Style&(yaml.LiteralStyle|yaml.FoldedStyle) != 0 {
			return block
		}
		old := value.Value
		next := rewrite(old)
		if next == old {
			return block
		}
		start, ok := nodeOffset(block, value.Line, value.Column)
		if !ok {
			return block
		}
		end, ok := scalarEnd(block, start, value.Style)
		if !ok {
			return block
		}
		encoded, err := yaml.Marshal(next)
		if err != nil {
			return block
		}
		return block[:start] + string(bytes.TrimSpace(encoded)) + block[end:]
	}
	return block
}

// nodeOffset converts a 1-based YAML line and rune column to a byte offset.
func nodeOffset(block string, line, column int) (int, bool) {
	offset := 0
	for current := 1; current < line; current++ {
		i := strings.IndexByte(block[offset:], '\n')
		if i < 0 {
			return 0, false
		}
		offset += i + 1
	}
	rest := block[offset:]
	for current := 1; current < column; current++ {
		if rest == "" {
			return 0, false
		}
		_, size := utf8.DecodeRuneInString(rest)
		rest = rest[size:]
		offset += size
	}
	return offset, true
}

func scalarEnd(block string, start int, style yaml.Style) (int, bool) {
	switch style {
	case yaml.SingleQuotedStyle:
		for i := start + 1; i < len(block); i++ {
			if block[i] == '\n' {
				return 0, false
			}
			if block[i] == '\'' {
				if i+1 < len(block) && block[i+1] == '\'' {
					i++
					continue
				}
				return i + 1, true
			}
		}
	case yaml.DoubleQuotedStyle:
		for i := start + 1; i < len(block); i++ {
			switch block[i] {
			case '\n':
				return 0, false
			case '\\':
				i++
			case '"':
				return i + 1, true
			}
		}
	default:
		end := len(block)
		if i := strings.IndexByte(block[start:], '\n'); i >= 0 {
			end = start + i
		}
		plain := strings.TrimRight(block[start:end], " \t\r")
		if j := strings.Index(plain, " #"); j >= 0 {
			plain = strings.TrimRight(plain[:j], " \t")
		}
		return start + len(plain), true
	}
	return 0, false
}
