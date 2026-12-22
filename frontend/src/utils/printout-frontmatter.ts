export const PRINTOUT_OPTIONS = [
    { value: 'infinite', label: '連続' },
    ...['A4', 'B5', 'A5', 'A3', 'B4'].map((value) => ({ value, label: value })),
];

const frontmatter = /^(---[ \t]*\r?\n)([\s\S]*?)(^---[ \t]*(?=\r?\n|$))/m;
const printout = /^(?:printout|"printout"|'printout')[ \t]*:[ \t]*("[^"\r\n]*"|'[^'\r\n]*'|[^#\r\n]*?)([ \t]+#[^\r\n]*|[ \t]*)(?=\r?$)((?:\r?\n(?:[ \t]*\r?\n)*[ \t]+[^ \t\r\n][^\r\n]*)*)/m;

function normalizePaper(paper: string): string {
    const name = paper.trim().toUpperCase();
    return PRINTOUT_OPTIONS.find(({ value }) => value === name)?.value ?? 'infinite';
}

export function getPrintoutFromMarkdown(markdown: string): string {
    const block = frontmatter.exec(markdown);
    if (block?.index !== 0) return 'infinite';
    const [, inline = '', , continuation = ''] = printout.exec(block[2] ?? '') ?? [];
    const value = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/.test(inline) ? continuation.trim() : inline;
    return normalizePaper(value.replace(/^(["'])(.*)\1$/, '$2'));
}

export function setPrintoutInMarkdown(markdown: string, paper: string): string {
    const name = normalizePaper(paper);
    const eol = markdown.match(/\r?\n/)?.[0] ?? '\n';
    const block = frontmatter.exec(markdown);
    if (block?.index !== 0) return ['---', 'printout: ' + name, '---', '', markdown].join(eol);

    const [matched, open = '', yaml = '', close = ''] = block;
    const nextYaml = printout.test(yaml)
        ? yaml.replace(printout, (_, _value, suffix) => 'printout: ' + name + suffix)
        : yaml + 'printout: ' + name + eol;
    return open + nextYaml + close + markdown.slice(matched.length);
}
