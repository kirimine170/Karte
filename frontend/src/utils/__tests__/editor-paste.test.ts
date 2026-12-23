import { describe, expect, it, vi } from 'vitest';
import { convertClipboardTableToMarkdown, formatMarkdownImage, getClipboardImages, readBase64 } from '../editor-paste';

describe('clipboard tables', () => {
    it('prefers HTML and pads short rows', () => {
        const html = '<table><tr><th> Item </th><th> Price </th></tr><tr><td>Apple</td></tr></table>';
        expect(convertClipboardTableToMarkdown({ html, text: 'A\tB\nC\tD' }))
            .toBe('| Item | Price |\n| --- | --- |\n| Apple |  |');
    });

    it('accepts one-row and one-column HTML tables', () => {
        expect(convertClipboardTableToMarkdown({ html: '<table><tr><td>A</td><td>B</td></tr></table>', text: '' }))
            .toBe('| A | B |\n| --- | --- |');
        expect(convertClipboardTableToMarkdown({ html: '<table><tr><td>A</td></tr><tr><td>B</td></tr></table>', text: '' }))
            .toBe('| A |\n| --- |\n| B |');
    });

    it('escapes pipes and preserves cell line breaks', () => {
        const html = '<table><tr><td>A|B</td><td> first<br>second\n third </td></tr></table>';
        expect(convertClipboardTableToMarkdown({ html, text: '' }))
            .toBe('| A\\|B | first<br>second<br>third |\n| --- | --- |');
    });

    it.each([
        { html: '', text: 'A\tB\n"<img src=x onerror=alert(1)>\nA&B|C"\tok' },
        { html: '<table><tr><th>A</th><th>B</th></tr><tr><td>&lt;img src=x onerror=alert(1)&gt;<br>A&amp;B|C</td><td>ok</td></tr></table>', text: '' },
    ])('escapes literal HTML in table cells before adding line breaks', (input) => {
        expect(convertClipboardTableToMarkdown(input))
            .toBe('| A | B |\n| --- | --- |\n| &lt;img src=x onerror=alert(1)&gt;<br>A&amp;B\\|C | ok |');
    });

    it('keeps cells after an HTML colspan in the right column', () => {
        const html = '<table><tr><th colspan="2">Item</th><th>Price</th></tr><tr><td>A</td><td>B</td><td>100</td></tr></table>';
        expect(convertClipboardTableToMarkdown({ html, text: '' }))
            .toBe('| Item |  | Price |\n| --- | --- | --- |\n| A | B | 100 |');
    });

    it('keeps the second column aligned under an HTML rowspan', () => {
        const html = '<table><tr><th>Item</th><th>Price</th></tr>' +
            '<tr><td rowspan="2">Apple</td><td>100</td></tr><tr><td>200</td></tr></table>';
        expect(convertClipboardTableToMarkdown({ html, text: '' }))
            .toBe('| Item | Price |\n| --- | --- |\n| Apple | 100 |\n|  | 200 |');
    });

    it('counts every column of a cell with both rowspan and colspan', () => {
        const html = '<table><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr>' +
            '<tr><td>1</td><td rowspan="2" colspan="2">2</td><td>3</td></tr>' +
            '<tr><td>4</td><td>5</td></tr><tr><td colspan="4">6</td></tr></table>';
        expect(convertClipboardTableToMarkdown({ html, text: '' }))
            .toBe('| A | B | C | D |\n| --- | --- | --- | --- |\n| 1 | 2 |  | 3 |\n| 4 |  |  | 5 |\n| 6 |  |  |  |');
    });

    it('parses CRLF, quoted tabs, quotes, multiline cells and empty cells', () => {
        const text = 'A\tB\tC\r\n"x\ty"\t"one\r\ntwo ""quoted"""\t\r\nz\tok\r\n';
        const html = '<table><tr><td>ignore</td></tr></table>';
        expect(convertClipboardTableToMarkdown({ html, text }))
            .toBe('| A | B | C |\n| --- | --- | --- |\n| x\ty | one<br>two "quoted" |  |\n| z | ok |  |');
    });

    it.each(['plain text', 'a\tb', 'a\tb\nmissing tab', '\tone\tvalue\n\ttwo\tvalue', '    one\n    two'])(
        'leaves ordinary text or code alone (%j)', (text) => {
            expect(convertClipboardTableToMarkdown({ html: '<p>Text</p>', text })).toBeNull();
        },
    );
});

describe('clipboard images', () => {
    it('uses supported files without reading duplicate items', () => {
        const image = new File(['image'], 'photo.webp', { type: 'image/webp' });
        const pdf = new File(['pdf'], 'file.pdf', { type: 'application/pdf' });
        const getAsFile = vi.fn(() => image);
        const data = { files: [pdf, image], items: [{ kind: 'file', type: 'image/webp', getAsFile }] };
        expect(getClipboardImages(data as unknown as DataTransfer)).toEqual([{ file: image, name: 'photo.webp' }]);
        expect(getAsFile).not.toHaveBeenCalled();
    });

    it.each([['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp']])(
        'names a clipboard item without a filename (%s)', (type, ext) => {
            const file = new File(['image'], '', { type });
            const items = [{ kind: 'file', type, getAsFile: () => file }];
            const result = getClipboardImages({ files: [], items } as unknown as DataTransfer);
            expect(result[0]?.file).toBe(file);
            expect(result[0]?.name).toMatch(new RegExp('^pasted-image-\\d{8}-\\d{6}\\.' + ext + '$'));
        },
    );

    it('reads raw base64 and formats a Markdown image', async () => {
        await expect(readBase64(new Blob(['image']))).resolves.toBe('aW1hZ2U=');
        expect(formatMarkdownImage('data/photo.webp', 'photo.jpg')).toBe('![photo](data/photo.webp "photo.jpg")');
    });
});
