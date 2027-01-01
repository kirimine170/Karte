export const mermaidPath = "/assets/mermaid/mermaid.min.js";
export const mermaidStart = "/_mermaid.js";
export const mermaidScript = `
if (window.mermaid) {
  const root = document.documentElement;
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const selector = "[data-mermaid]";
  const theme = () => root.dataset.theme === "dark" || (!root.dataset.theme && dark.matches) ? "dark" : "default";
  let activeTheme;
  let drawing = false;

  function prepareSvg(markup) {
    const template = document.createElement("template");
    // Parsing a style attribute can already trigger CSP, even in a detached template.
    template.innerHTML = markup.replace(/<[a-z][^>]*>/gi, tag =>
      tag.replace(/ style="/g, ' data-karte-style="'));
    const svg = template.content.firstElementChild;
    if (!(svg instanceof SVGSVGElement)) throw new Error("Mermaid did not return an SVG");
    for (const sheet of svg.querySelectorAll("style")) sheet.remove();
    for (const image of svg.querySelectorAll("image")) {
      const href = image.getAttribute("href") ?? image.getAttribute("xlink:href");
      if (!href || new URL(href, location.href).origin !== location.origin) image.remove();
    }
    // Mermaid validates the SVG and its declarations. Apply them through CSSOM
    // so the theme variables and SVG sizing work with style-src 'self'.
    document.adoptNode(svg);
    const declarations = document.createElement("span").style;
    for (const element of [svg, ...svg.querySelectorAll("[data-karte-style]")]) {
      declarations.cssText = element.getAttribute("data-karte-style") ?? "";
      element.removeAttribute("data-karte-style");
      for (const property of declarations) {
        element.style.setProperty(property, declarations.getPropertyValue(property), declarations.getPropertyPriority(property));
      }
    }
    return svg;
  }

  async function draw() {
    if (drawing) return;
    drawing = true;
    try {
      while (activeTheme !== theme()) {
        activeTheme = theme();
        mermaid.initialize({
          startOnLoad: false, securityLevel: "strict", htmlLabels: false,
          secure: ["theme", "darkMode"], theme: activeTheme,
        });
        for (const block of document.querySelectorAll(selector + "[data-mermaid-rendered]")) {
          delete block.dataset.mermaidRendered;
        }
        let index = 0;
        for (const block of document.querySelectorAll(selector + ":not([data-mermaid-rendered])")) {
          const source = block.dataset.mermaid;
          try {
            const { svg } = await mermaid.render("karte-diagram-" + index++, source);
            block.replaceChildren(prepareSvg(svg));
            block.dataset.mermaidRendered = "true";
          } catch {
            const message = document.createElement("p");
            message.className = "karte-mermaid-error";
            message.textContent = "図を描画できませんでした．";
            const pre = document.createElement("pre");
            pre.className = "karte-mermaid-source";
            pre.textContent = source;
            block.replaceChildren(message, pre);
            block.dataset.mermaidRendered = "error";
          }
        }
      }
    } finally {
      drawing = false;
    }
  }

  new MutationObserver(draw).observe(root, { attributeFilter: ["data-theme"] });
  dark.addEventListener("change", draw);
  void draw();
}
`;
