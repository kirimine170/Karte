import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getBasePreviewCSS, injectCustomCSS } from './custom-css';

const css = readFileSync(resolve('src/ui.css'), 'utf8');
const base = getBasePreviewCSS();

function luminance(hex: string): number {
    const [r, g, b] = hex.match(/[a-f0-9]{2}/gi)!.map((value) => {
        const channel = Number.parseInt(value, 16) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('desktop theme contrast', () => {
    for (const theme of ['light', 'dark', 'hc'] as const) {
        it(`uses readable preview and control colors in ${theme}`, () => {
            const root = css.indexOf(theme === 'light' ? ':root {' : `:root[data-theme="${theme}"] {`);
            const block = css.slice(root, css.indexOf('}', root));
            const tokens = Object.fromEntries([...block.matchAll(/(--[\w-]+): (#[a-f0-9]{6});/gi)]
                .map(([, token, hex]) => [token, luminance(hex)]));
            const check = (name: string, fg: string, bg: string, minimum: number) => {
                const values = [tokens[`--${fg}`], tokens[`--${bg}`]];
                const ratio = (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
                expect(ratio, name).toBeGreaterThanOrEqual(minimum);
            };

            for (const name of ['body', 'h1–h6', 'list', 'blockquote', 'td', 'del', 'ins']) {
                check(name, 'ink', 'panel', 4.5);
            }
            for (const name of ['inline code', 'code block', 'th', 'mark']) {
                check(name, 'ink', 'bg', 4.5);
            }
            for (const surface of ['panel', 'bg']) {
                check('link', 'accent', surface, 4.5);
                check('caption and citation', 'muted', surface, 4.5);
                check('selected bar and frame', 'accent', surface, 3);
                check('selected label', 'ink', surface, 3);
                check('controls, quote, table, mark and rule borders', 'line-strong', surface, 3);
            }
            check('kbd', 'panel', 'ink', 4.5);
            // Dividers are decorative. Their contrast is measured without a minimum.
            check('divider', 'line', 'panel', 1);
        });

        it(`injects all six heading colors in ${theme}`, () => {
            const html = injectCustomCSS('<html><head></head><body></body></html>', '', theme);
            expect(html).toContain(`<html data-theme="${theme}">`);
            expect(html).toContain(':root:not([data-theme]), :root[data-theme]');
            for (let level = 1; level <= 6; level++) {
                expect(html).toContain(`--pico-h${level}-color: var(--ink);`);
            }
            expect(html).toContain(base);
        });
    }
});
