import { describe, expect, it } from 'vitest';
import { fileCaptions, fileTitle, shortPath } from './file-label';

describe('file labels', () => {
    it('shortens a long path at folder boundaries', () => {
        expect(shortPath('a/very-long-middle-folder/c/file.md', 16)).toBe('a/…/c/file.md');
        expect(shortPath('a/very-long-middle-folder/c/file.md', 12)).toBe('a/…/file.md');
        expect(shortPath('a/b/file.md')).toBe('a/b/file.md');
        expect(shortPath('quite-long-filename.md', 12)).toBe('quite-long-filename.md');
    });

    it('adds folder context only for matching titles or filenames', () => {
        const files = [
            { path: 'content/east/plans/one.md', title: '予定' },
            { path: 'content/west/plans/two.md', title: '予定' },
            { path: 'content/local/one.md', title: '会場' },
            { path: 'content/places/venue.md', title: '地図' },
        ];
        expect([...fileCaptions(files)]).toEqual([
            [files[0].path, 'east/plans'],
            [files[1].path, 'west/plans'],
            [files[2].path, 'local'],
        ]);
        expect(fileCaptions([files[3]]).size).toBe(0);
    });

    it('uses filenames when matching titles are in the same folder', () => {
        expect([...fileCaptions([
            { path: 'content/a.md', title: 'メモ' },
            { path: 'content/b.md', title: 'メモ' },
        ]).values()]).toEqual(['a.md', 'b.md']);
    });

    it('uses the listed title, first heading, or filename', () => {
        const path = 'content/notes.md';
        const searchText = '---\ntitle: メモ\n---\n\n## 今日の予定';
        expect(fileTitle({ path, searchText, title: 'メモ' })).toBe('メモ');
        expect(fileTitle({ path, searchText, title: 'notes.md' })).toBe('今日の予定');
        expect(fileTitle({ path })).toBe('notes.md');
    });
});
