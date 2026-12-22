const imageExtensions = new Map([
    ['image/png', 'png'],
    ['image/jpeg', 'jpg'],
    ['image/gif', 'gif'],
    ['image/webp', 'webp'],
]);

export function getClipboardImages(data: DataTransfer): { file: File; name: string }[] {
    let files = Array.from(data.files ?? []).filter((file) => imageExtensions.has(file.type));
    if (!files.length) {
        files = Array.from(data.items ?? [])
            .filter((item) => item.kind === 'file' && imageExtensions.has(item.type))
            .map((item) => item.getAsFile())
            .filter((file): file is File => file !== null);
    }
    const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    return files.map((file, index) => ({
        file,
        name: file.name || ('pasted-image-' + timestamp + (index ? '-' + (index + 1) : '') +
            '.' + (imageExtensions.get(file.type) ?? 'png')),
    }));
}

export function readBase64(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',', 2)[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

export function formatMarkdownImage(path: string, name: string): string {
    const alt = name.replace(/\.[^/.]+$/, '').replace(/[\\[\]]/g, '\\$&');
    const title = name.replace(/[\\"]/g, '\\$&');
    return '![' + alt + '](' + path + ' "' + title + '")';
}

function formatTable(rows: string[][]): string {
    const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const formatRow = (row: string[]) => '| ' + Array.from({ length: columns }, (_, index) =>
        (row[index] ?? '').trim()
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/\|/g, '\\|').replace(/[ \t]*(?:\r\n?|\n)[ \t]*/g, '<br>'),
    ).join(' | ') + ' |';
    const [header = [], ...body] = rows;
    return [formatRow(header), formatRow(Array(columns).fill('---')), ...body.map(formatRow)].join('\n');
}

function parseTsv(text: string): string[][] | null {
    const rows: string[][] = [];
    let row: string[] = [];
    const field = /(?:"((?:[^"]|"")*)"(?=\t|\r?\n|$)|([^\t\r\n]*))(\t|\r?\n|$)/y;
    while (field.lastIndex < text.length) {
        const match = field.exec(text);
        if (!match) return null;
        const [, quoted, plain = '', delimiter] = match;
        row.push(quoted === undefined ? plain : quoted.replace(/""/g, '"'));
        if (delimiter === '\t' && field.lastIndex < text.length) continue;
        if (delimiter === '\t') row.push('');
        if (row.some((cell) => cell.trim())) {
            if (row.length < 2) return null;
            rows.push(row);
        }
        row = [];
    }
    return rows.length >= 2 ? rows : null;
}

export function convertClipboardTableToMarkdown({ html, text }: { html: string; text: string }): string | null {
    if (/<table[\s>]/i.test(html)) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tables = doc.querySelectorAll('table');
        for (const table of tables) {
            table.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
            const rows = Array.from(table.rows, (row) => Array.from(row.cells).flatMap((cell) => [
                cell.textContent ?? '',
                ...Array(Math.max(0, cell.colSpan - 1)).fill(''),
            ]))
                .filter((row) => row.length);
            if (rows.length >= 2 || rows.some((row) => row.length >= 2)) return formatTable(rows);
        }
    }
    if (!text.includes('\t')) return null;
    if (text.split(/\r?\n/).filter((line) => line.trim()).every((line) => line.startsWith('\t'))) return null;
    const rows = parseTsv(text);
    return rows ? formatTable(rows) : null;
}
