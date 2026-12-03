import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('uses SVG instead of pictograph characters in desktop controls', () => {
    const components = 'src/components';
    const files = [
        'index.html', 'src/ui.css', 'src/graph-d3.ts',
        ...readdirSync(components).filter((name) => name.endsWith('.ts')).map((name) => `src/components/${name}`),
    ];
    // Markdown samples and tests are outside this scan. Arithmetic symbols in prose are text.
    const pictographs = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u2190-\u21ff\u2500-\u27bf×＋≡]/u;
    const matches = files.flatMap((name) => readFileSync(name, 'utf8').split('\n')
        .flatMap((line, index) => pictographs.test(line) ? [`${name}:${index + 1}`] : []));
    expect(matches).toEqual([]);
});

it('renders a single SVG with the shared stroke settings', async () => {
    const { icon } = await import('../icons');
    const slot = document.createElement('span');
    slot.innerHTML = icon('chevron-right', 16);
    const svg = slot.querySelector('svg')!;
    expect(slot.querySelectorAll('svg')).toHaveLength(1);
    expect(svg.querySelector('path')).not.toBeNull();
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('stroke-width')).toBe('1.5');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
});
