package preview

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"io/fs"
	"strings"

	karterenderer "github.com/kirimine170/KarteRenderer"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// personalFS lets the renderer use its built-in layout without opening workspace files.
type personalFS struct{}

func (personalFS) ReadFile(string) ([]byte, error)    { return nil, fs.ErrNotExist }
func (personalFS) Stat(string) (fs.FileInfo, error)   { return nil, fs.ErrNotExist }
func (personalFS) Open(string) (io.ReadCloser, error) { return nil, fs.ErrNotExist }

var personalRenderer = karterenderer.NewRenderer(personalFS{})

func RenderPersonal(markdown string) (string, error) {
	// Keep directives visible as text, including in examples inside code fences.
	// The leading newline keeps note metadata from selecting renderer options.
	marker := "KARTE_PERSONAL_AT"
	for strings.Contains(markdown, marker) {
		marker += "_"
	}
	literal := strings.NewReplacer("@import(", marker+"import(", "@chart(", marker+"chart(",
		"@figure(", marker+"figure(", "@table(", marker+"table(")
	output, _, err := personalRenderer.RenderStringWithOptions("/", "\n"+literal.Replace(markdown), false)
	if err != nil {
		return "", err
	}
	return personalDocument(UseDocumentTheme(output), marker)
}

func personalDocument(output, marker string) (string, error) {
	// The renderer's fallback layout owns everything before the opening body tag.
	// Scan tokens so markup inside the bundled JavaScript cannot end the head.
	tokens := html.NewTokenizer(strings.NewReader(output))
	var offset int
	var hashes []string
	for {
		kind := tokens.Next()
		offset += len(tokens.Raw())
		if kind == html.ErrorToken {
			return "", fmt.Errorf("read Personal preview layout: %w", tokens.Err())
		}
		if kind != html.StartTagToken {
			continue
		}
		name, _ := tokens.TagName()
		switch string(name) {
		case "script":
			if tokens.Next() != html.TextToken {
				return "", fmt.Errorf("missing Personal preview script")
			}
			offset += len(tokens.Raw())
			sum := sha256.Sum256(tokens.Text())
			hashes = append(hashes, "'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'")
		case "body":
			head, source := output[:offset], strings.ReplaceAll(output[offset:], marker, "@")
			body, err := html.ParseFragment(strings.NewReader(source), &html.Node{Type: html.ElementNode, DataAtom: atom.Body, Data: "body"})
			if err != nil {
				return "", err
			}
			policy := `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; font-src data:`
			if len(hashes) != 0 {
				policy += "; script-src " + strings.Join(hashes, " ")
			}
			var safe strings.Builder
			safe.WriteString(strings.Replace(head, "<head>", `<head><meta http-equiv="Content-Security-Policy" content="`+policy+`">`, 1))
			for _, node := range body {
				writePersonalContent(&safe, node)
			}
			safe.WriteString("</body></html>")
			return safe.String(), nil
		}
	}
}

func writePersonalContent(out *strings.Builder, node *html.Node) {
	if node.Type == html.TextNode {
		out.WriteString(html.EscapeString(node.Data))
		return
	}
	if node.Type != html.ElementNode || node.Namespace != "" {
		return
	}
	var tag string
	switch node.DataAtom {
	case atom.Script, atom.Style, atom.Iframe, atom.Object, atom.Embed, atom.Template, atom.Noscript, atom.Form,
		atom.Video, atom.Audio, atom.Canvas:
		return
	case atom.Img:
		out.WriteString(html.EscapeString(personalAttr(node, "alt")))
		return
	case atom.Br, atom.Hr:
		fmt.Fprintf(out, "<%s>", node.Data)
		return
	case atom.Div, atom.Span:
		class := personalAttr(node, "class")
		var key string
		switch class {
		case "karte-mermaid":
			if node.DataAtom == atom.Div {
				key = "data-mermaid"
			}
		case "katex", "katex-display":
			key = "data-katex"
		}
		if value := personalAttr(node, key); key != "" && value != "" {
			tag = node.Data
			fmt.Fprintf(out, `<%s class="%s" %s="%s">`, tag, class, key, html.EscapeString(value))
		}
	case atom.P, atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.B, atom.Strong, atom.I, atom.Em, atom.Del,
		atom.Pre, atom.Code, atom.Blockquote, atom.Ul, atom.Ol, atom.Li, atom.Table, atom.Thead, atom.Tbody, atom.Tr, atom.Th, atom.Td:
		tag = node.Data
		fmt.Fprintf(out, "<%s>", tag)
	}
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		writePersonalContent(out, child)
	}
	if tag != "" {
		fmt.Fprintf(out, "</%s>", tag)
	}
}

func personalAttr(node *html.Node, name string) string {
	for _, attr := range node.Attr {
		if attr.Key == name {
			return attr.Val
		}
	}
	return ""
}
