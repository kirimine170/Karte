import { describe, expect, it } from 'vitest';
import { getPrintoutFromMarkdown, PRINTOUT_OPTIONS, setPrintoutInMarkdown } from '../printout-frontmatter';

describe('printout frontmatter', () => {
    it('lists the paper choices in toolbar order', () => {
        expect(PRINTOUT_OPTIONS.map(({ value }) => value)).toEqual(['infinite', 'A4', 'B5', 'A5', 'A3', 'B4']);
    });

    it.each([
        ['a4', 'A4'], ['"b5"', 'B5'], ["'A5'", 'A5'], ['A3 # note', 'A3'],
        ['B4', 'B4'], ['INFINITE', 'infinite'], ['letter', 'infinite'],
    ])('normalizes %s', (value, paper) => {
        expect(getPrintoutFromMarkdown('---\r\nprintout: ' + value + '\r\n---\r\nBody')).toBe(paper);
    });

    it('ignores keys outside frontmatter and nested values', () => {
        expect(getPrintoutFromMarkdown('# Note\n---\nprintout: A4\n---')).toBe('infinite');
        expect(getPrintoutFromMarkdown('---\nsettings:\n  printout: A4\n---')).toBe('infinite');
    });

    it.each(['"printout"', "'printout'"])('reads and updates the quoted key %s', (key) => {
        const markdown = '---\n' + key + ': A4 # paper\n---\nBody';
        expect(getPrintoutFromMarkdown(markdown)).toBe('A4');
        expect(setPrintoutInMarkdown(markdown, 'B5')).toBe('---\nprintout: B5 # paper\n---\nBody');
    });

    it('reads a block scalar and removes its continuation lines when updating', () => {
        const markdown = '---\r\n"printout": | # paper\r\n\r\n  A4\r\n\r\nsettings:\r\n  printout: A3\r\n---\r\nBody';
        expect(getPrintoutFromMarkdown(markdown)).toBe('A4');
        expect(setPrintoutInMarkdown(markdown, 'B5'))
            .toBe('---\r\nprintout: B5 # paper\r\n\r\nsettings:\r\n  printout: A3\r\n---\r\nBody');
    });

    it('prepends frontmatter using the existing line endings', () => {
        expect(setPrintoutInMarkdown('# Note', 'A4')).toBe('---\nprintout: A4\n---\n\n# Note');
        expect(setPrintoutInMarkdown('One\r\nTwo', 'a4')).toBe('---\r\nprintout: A4\r\n---\r\n\r\nOne\r\nTwo');
    });

    it('adds the key inside existing frontmatter', () => {
        expect(setPrintoutInMarkdown('---\ntitle: Note\n---\n\nBody', 'B5'))
            .toBe('---\ntitle: Note\nprintout: B5\n---\n\nBody');
        expect(setPrintoutInMarkdown('---\n---', 'B4')).toBe('---\nprintout: B4\n---');
    });

    it.each([
        ['  title: Note\r\n  printout: A4 # paper\r\n  tags: [x, y]', 'A4',
            '  title: Note\r\n  printout: B5 # paper\r\n  tags: [x, y]', '\r\n'],
        ['  title: Note\n  settings:\n    printout: A4', 'infinite',
            '  title: Note\n  settings:\n    printout: A4\n  printout: B5', '\n'],
        ['{title: Note, printout: A4}', 'A4', '{title: Note, printout: B5}', '\n'],
        ['{title: Note}', 'infinite', '{title: Note, printout: B5}', '\n'],
        ['{title: "Note, printout: A3", settings: {printout: A5},\n  "printout": "A4" # paper\n}', 'A4',
            '{title: "Note, printout: A3", settings: {printout: A5},\n  "printout": B5 # paper\n}', '\n'],
        ['  title: Note\n  printout: |\n    A4\n  tags: [x, y]', 'A4',
            '  title: Note\n  printout: B5\n  tags: [x, y]', '\n'],
    ])('reads and updates or adds paper in %j', (yaml, paper, expected, eol) => {
        const wrap = (body: string) => ['---', body, '---', 'Body'].join(eol);
        expect(getPrintoutFromMarkdown(wrap(yaml))).toBe(paper);
        const updated = setPrintoutInMarkdown(wrap(yaml), 'B5');
        expect(updated).toBe(wrap(expected));
        expect(getPrintoutFromMarkdown(updated)).toBe('B5');
    });

    it('updates the key and preserves other keys, comments, CRLF and the body', () => {
        const markdown = '---\r\ntitle: "Note"\r\nprintout: "a4" # paper\r\ntags: [x, y]\r\n---\r\n\r\nBody';
        expect(setPrintoutInMarkdown(markdown, 'infinite'))
            .toBe('---\r\ntitle: "Note"\r\nprintout: infinite # paper\r\ntags: [x, y]\r\n---\r\n\r\nBody');
    });
});
