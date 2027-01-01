import { expect, test } from "vitest";
import { markdown, noteScripts } from "../src/web/render";

test("renders inline LaTeX as MathML inside Markdown", () => {
  const html = markdown.render("Before **$x^2$** and $y_1$ after.");
  expect(html.match(/<math\b/g)).toHaveLength(2);
  expect(html).toContain('<strong><span class="karte-math-inline">');
  expect(html).toContain("<msup>");
  expect(html).toContain("<msub>");
  expect(html).not.toContain('display="block"');
});

test.each(["$$", "$$$"])("renders single-line and fenced display math delimited by %s", fence => {
  for (const source of [
    fence + "\\frac{1}{2}" + fence,
    fence + "\n\\frac{1}{2}\n" + fence,
    "> " + fence + "\n> \\frac{1}{2}\n> " + fence,
    "- Item\n\n  " + fence + "\n  \\frac{1}{2}\n  " + fence,
    "Before " + fence + "\\frac{1}{2}" + fence + " after.",
  ]) {
    const html = markdown.render(source);
    expect(html).toContain('class="karte-math-display"');
    expect(html).toMatch(/<math\b[^>]+display="block"/);
    expect(html).toContain("<mfrac>");
    expect(html).not.toContain(fence);
  }
});

test.each(["$$", "$$$"])("renders multiline display math starting beside %s", fence => {
  for (const close of [fence, "\n" + fence]) {
    const html = markdown.render(fence + "x\n+ y" + close + "\n\n# After");
    expect(html).toMatch(/^<div class="karte-math-display">/);
    expect(html).toMatch(/<math\b[^>]+display="block"/);
    expect(html).toContain("<mi>x</mi><mo>+</mo><mi>y</mi>");
    expect(html).not.toContain("<ul>");
    expect(html).toContain("</div>\n<h1>After</h1>");
  }
});

test.each(["$$", "$$$"])("renders display math ending beside %s after a standalone opener", fence => {
  const html = markdown.render(fence + "\nx\n+ y" + fence + "\n\n# After");
  expect(html).toMatch(/^<div class="karte-math-display">/);
  expect(html).toMatch(/<math\b[^>]+display="block"/);
  expect(html).toContain("<mi>x</mi><mo>+</mo><mi>y</mi>");
  expect(html).toContain("</div>\n<h1>After</h1>");
});

test.each(["$$", "$$$"])("leaves multiline math starting with %s unparsed when unclosed", fence => {
  const html = markdown.render(fence + "x\nstill text\n\n# After");
  expect(html).toBe("<p>" + fence + "x\nstill text</p>\n<h1>After</h1>\n");
});

test("leaves code, escaped delimiters and incomplete math alone", () => {
  const html = markdown.render([
    "`$x$` and ```$$y$$``` and `$$$z$$$`",
    "",
    "```tex", "$x$", "$$y$$", "```",
    "",
    "~~~tex", "$$$", "z", "$$$", "~~~",
    "",
    "    $indented$",
    "",
    "\\$escaped$",
    "",
    "$split\nline$",
    "",
    "$$$\nmissing the closing fence",
  ].join("\n"));
  expect(html).not.toContain("<math");
  expect(html).toContain("<code>$x$</code>");
  expect(html).toContain("<code>$$y$$</code>");
  expect(html).toContain("<code>$$$z$$$</code>");
  expect(html.match(/<pre><code class="language-tex">/g)).toHaveLength(2);
  expect(html).toContain("$escaped$");
  expect(html).toContain("$split\nline$");
  expect(html).toContain("$$$\nmissing the closing fence");
});

test("escapes HTML and keeps untrusted LaTeX commands inert", () => {
  const html = markdown.render([
    '<script>alert(1)</script>',
    '',
    String.raw`$\href{javascript:alert(1)}{click}$ $\htmlClass{evil}{text}$ $\text{<script>alert(1)</script>}$`,
    '',
    String.raw`$\frac{1}{$ $\pmb{x}$`,
  ].join("\n"));
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain('class="katex-error"');
  expect(html).not.toMatch(/<script|\b(?:href|style)\s*=|class="evil"/i);
});

test("renders only fences whose info string names Mermaid and escapes both source copies", () => {
  const source = 'flowchart TD\n A["<script> & test"] --> B\n';
  const html = markdown.render("~~~  MeRmAiD  \n" + source + "~~~");
  const escaped = 'flowchart TD\n A[&quot;&lt;script&gt; &amp; test&quot;] --&gt; B\n';
  expect(html).toBe('<div class="karte-mermaid" data-mermaid="' + escaped +
    '"><pre class="karte-mermaid-source">' + escaped + "</pre></div>\n");
  expect(noteScripts(html)).toEqual(["/assets/print.js", "/assets/mermaid/mermaid.min.js", "/_mermaid.js"]);

  const code = markdown.render('```mermaid extra\nx\n```\n\n`<div class="karte-mermaid" data-mermaid="x">`');
  expect(code).toContain('<pre><code class="language-mermaid">x');
  expect(code).toContain("&lt;div");
  expect(noteScripts(code)).toEqual(["/assets/print.js"]);
});
