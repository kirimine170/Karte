export const PRINTOUT_OPTIONS = [
    { value: 'infinite', label: '連続' },
    ...['A4', 'B5', 'A5', 'A3', 'B4'].map((value) => ({ value, label: value })),
];

const frontmatter = /^(---[ \t]*\r?\n)([\s\S]*?)(^---[ \t]*(?=\r?\n|$))/m;
const paperKey = /(?:printout|"printout"|'printout')[ \t]*:/;

function rootIndent(yaml: string): string {
    return yaml.match(/^( *)[^ \t\r\n#]/m)?.[1] ?? '';
}

function blockPaper(indent: string): RegExp {
    return new RegExp('^' + indent + paperKey.source + '[ \\t]*' +
        /("[^"\r\n]*"|'[^'\r\n]*'|[^#\r\n]*?)([ \t]+#[^\r\n]*|[ \t]*)(?=\r?$)/.source +
        String.raw`((?:\r?\n(?:[ \t]*\r?\n)*${indent}[ \t]+[^ \t\r\n][^\r\n]*)*)`, 'm');
}

function flowPaper(yaml: string) {
    const open = /^(?:[ \t\r\n]|#[^\r\n]*)*\{/.exec(yaml);
    if (!open) return;

    const entry = new RegExp('^' + paperKey.source);
    const tokens = /"(?:\\[\s\S]|[^"\\])*"|'(?:''|[^'])*'|(?<![^ \t\r\n,[\]{}])#[^\r\n]*|[:,[\]{}]|[^ \t\r\n:,[\]{}]+/g;
    tokens.lastIndex = open[0].length;
    let depth = 1;
    let start = -1;
    let end = tokens.lastIndex;
    let separator = '';
    let value: { start: number; end: number } | undefined;
    for (let token = tokens.exec(yaml); token; token = tokens.exec(yaml)) {
        const [part] = token;
        if (part.startsWith('#')) continue;
        if (depth === 1 && (part === ',' || part === '}')) {
            const key = start < 0 ? null : entry.exec(yaml.slice(start, end));
            if (key) value = { start: start + key[0].length, end };
            if (part === '}') return { value, end, separator };
            start = -1;
            separator = ' ';
        } else if (depth === 1 && start < 0) {
            start = token.index;
            separator = ', ';
        }
        if (part === '{' || part === '[') depth++;
        if (part === '}' || part === ']') depth--;
        end = tokens.lastIndex;
    }
}

function normalizePaper(paper: string): string {
    const name = paper.trim().replace(/^(["'])(.*)\1$/, '$2').trim().toUpperCase();
    return PRINTOUT_OPTIONS.find(({ value }) => value === name)?.value ?? 'infinite';
}

export function getPrintoutFromMarkdown(markdown: string): string {
    const block = frontmatter.exec(markdown);
    if (block?.index !== 0) return 'infinite';
    const yaml = block[2] ?? '';
    const flow = flowPaper(yaml);
    if (flow) {
        const { value } = flow;
        return normalizePaper(value ? yaml.slice(value.start, value.end) : '');
    }
    const [, inline = '', , continuation = ''] = blockPaper(rootIndent(yaml)).exec(yaml) ?? [];
    const value = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/.test(inline) ? continuation.trim() : inline;
    return normalizePaper(value);
}

export function setPrintoutInMarkdown(markdown: string, paper: string): string {
    const name = normalizePaper(paper);
    const eol = markdown.match(/\r?\n/)?.[0] ?? '\n';
    const block = frontmatter.exec(markdown);
    if (block?.index !== 0) return ['---', 'printout: ' + name, '---', '', markdown].join(eol);

    const [matched, open = '', yaml = '', close = ''] = block;
    const flow = flowPaper(yaml);
    const indent = rootIndent(yaml);
    const printout = blockPaper(indent);
    const nextYaml = flow
        ? flow.value
            ? yaml.slice(0, flow.value.start) + ' ' + name + yaml.slice(flow.value.end)
            : yaml.slice(0, flow.end) + flow.separator + 'printout: ' + name + yaml.slice(flow.end)
        : printout.test(yaml)
            ? yaml.replace(printout, (_, _value, suffix) => indent + 'printout: ' + name + suffix)
            : yaml + indent + 'printout: ' + name + eol;
    return open + nextYaml + close + markdown.slice(matched.length);
}
