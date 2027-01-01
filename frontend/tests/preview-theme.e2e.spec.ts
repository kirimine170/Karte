import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const template = readFileSync(resolve(__dirname, '../../themes/default/preview.html'), 'utf8');
const sample = `<h1>作業メモ</h1><p>本文と <a href="#">関連資料</a>，<code>inline code</code>，<mark>強調</mark>，<kbd>Enter</kbd>，<del>削除</del>，<ins>追加</ins>．</p>
<h2>予定</h2><h3>午前</h3><h4>確認事項</h4><h5>資料</h5><h6>補足</h6>
<ul><li>一覧の項目</li></ul><pre><code>console.log("Karte");</code></pre>
<blockquote>引用した文章<footer>出典</footer></blockquote>
<table><thead><tr><th>項目</th><th>担当</th></tr></thead><tbody><tr><td>資料の確認</td><td>受付</td></tr></tbody></table><hr><figure><figcaption>図の説明</figcaption></figure>`;

// Exercise the competing selectors offline. A local copy of Pico can also be used.
const picoPath = process.env.KARTE_PICO_CSS;
const pico = picoPath ? readFileSync(picoPath, 'utf8') : `
  :root:not([data-theme=dark]), [data-theme=light] { --pico-color: #eee; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme]) { --pico-color: #eee; --pico-muted-color: #eee; }
  }
  [data-theme=dark] { --pico-color: #222; --pico-muted-color: #222; }
  p, li { color: var(--pico-color); }
  figure figcaption { color: var(--pico-muted-color); }
  ${Array.from({ length: 6 }, (_, i) => `h${i + 1} { color: var(--pico-h${i + 1}-color, #bbb); }`).join('\n')}
`;

function contrast(first: string, second: string): number {
  const luminance = (color: string) => {
    const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map((value) => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const values = [luminance(first), luminance(second)];
  return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
}

for (const theme of ['light', 'dark', 'hc'] as const) {
  test(`Markdown preview stays readable in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.route('https://cdn.jsdelivr.net/**', (route) =>
      route.request().url().includes('@picocss')
        ? route.fulfill({ contentType: 'text/css', body: pico })
        : route.abort(),
    );
    await page.goto('/');
    await page.getByLabel('配色').selectOption(theme);
    const html = template.replace('{{TITLE}}', '作業メモ').replace('{{CONTENT}}', sample);
    await page.evaluate(async ({ html, theme }) => {
      const cssPath = '/src/utils/custom-css.ts';
      const framePath = '/src/utils/preview-frame.ts';
      const { injectCustomCSS } = await import(cssPath);
      const { writePreviewFrame } = await import(framePath);
      const frame = document.createElement('iframe');
      frame.id = 'theme-preview';
      document.body.append(frame);
      writePreviewFrame(frame, injectCustomCSS(html, '', theme), new AbortController().signal);
    }, { html, theme });

    const frame = page.frameLocator('#theme-preview');
    await expect(frame.locator('html')).toHaveCSS('color-scheme', theme === 'dark' ? 'dark' : 'light');
    await expect(frame.locator('article p')).toHaveCSS('font-size', '16px');
    await expect(frame.locator('article p')).toHaveCSS('line-height', '27.2px');
    await expect(frame.locator('article a')).toHaveCSS('text-decoration-line', 'underline');

    const pairs = await frame.locator('article').evaluate((article) => {
      const background = (element: Element): string => {
        const color = getComputedStyle(element).backgroundColor;
        if (color !== 'rgba(0, 0, 0, 0)' || !element.parentElement) return color;
        return background(element.parentElement);
      };
      const pairs = [...article.querySelectorAll(
        'h1,h2,h3,h4,h5,h6,p,a,pre,code,blockquote,footer,th,td,li,figcaption,mark,kbd,del,ins',
      )].map((element) => ({
        name: element.tagName,
        fg: getComputedStyle(element).color,
        bg: background(element),
        minimum: 4.5,
      }));
      for (const [selector, side] of [['blockquote', 'border-inline-start'], ['th', 'border-top'],
        ['td', 'border-top'], ['hr', 'border-top'], ['mark', 'border-bottom']]) {
        const element = article.querySelector(selector)!;
        const style = getComputedStyle(element);
        for (const bg of [background(element), background(article)]) {
          pairs.push({
            name: `${selector} border`,
            fg: style.getPropertyValue(`${side}-color`),
            bg,
            minimum: Number.parseFloat(style.getPropertyValue(`${side}-width`)) > 0 ? 3 : Infinity,
          });
        }
      }
      return pairs;
    });
    for (const { name, fg, bg, minimum } of pairs) {
      expect(contrast(fg, bg), `${theme} ${name}`).toBeGreaterThanOrEqual(minimum);
    }
  });
}

test('dark chart marks stay distinct on screen and retain their fills in print', async ({ page }) => {
  const fills = ['#222', '#666', '#aaa', '#ddd', '#bbb'];
  const originalColors = fills.map((fill) => {
    const channel = Number.parseInt(fill[1].repeat(2), 16);
    return `rgb(${channel}, ${channel}, ${channel})`;
  });
  const chart = `<div class="karte-chart"><svg>
    <rect width="100%" height="100%" fill="white"/>
    <line stroke="#ddd"/>
    <polyline fill="none" stroke="#111" stroke-dasharray="8 4"/>
    <circle fill="white" stroke="#111"/>
    ${fills.map((fill) => `<rect fill="${fill}" stroke="#111"/>`).join('')}
  </svg></div>`;

  await page.goto('/');
  const frame = page.frameLocator('#chart-preview');
  const bars = frame.locator('rect[stroke]');
  const barColors = () => bars.evaluateAll((elements) => elements.map((bar) => getComputedStyle(bar).fill));

  for (const theme of ['light', 'dark'] as const) {
    await page.getByLabel('配色').selectOption(theme);
    await page.evaluate(async ({ chart, theme }) => {
      const cssPath = '/src/utils/custom-css.ts';
      const { injectCustomCSS } = await import(cssPath);
      document.getElementById('chart-preview')?.remove();
      const iframe = document.createElement('iframe');
      iframe.id = 'chart-preview';
      iframe.srcdoc = injectCustomCSS(`<html><head></head><body>${chart}</body></html>`, '', theme);
      document.body.append(iframe);
    }, { chart, theme });
    await expect(bars).toHaveCount(fills.length);
    if (theme === 'light') expect(await barColors()).toEqual(originalColors);
  }

  const background = await frame.locator('rect[fill="white"]').evaluate((rect) => getComputedStyle(rect).fill);
  const darkColors = await barColors();
  expect(new Set(darkColors.slice(0, 4)).size).toBe(4);
  for (const color of darkColors) {
    expect(contrast(color, background)).toBeGreaterThanOrEqual(3);
  }
  for (const selector of ['polyline', 'circle']) {
    const stroke = await frame.locator(selector).evaluate((mark) => getComputedStyle(mark).stroke);
    expect(contrast(stroke, background)).toBeGreaterThanOrEqual(3);
  }
  await expect(frame.locator('polyline')).toHaveCSS('stroke-dasharray', '8px, 4px');

  await page.emulateMedia({ media: 'print' });
  expect(await barColors()).toEqual(originalColors);
  await expect(frame.locator('line')).toHaveCSS('stroke-opacity', '1');
});
