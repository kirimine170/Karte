import { describe, expect, it } from 'vitest';
import { fileTitle, shortPath } from './file-label';

describe('file labels', () => {
    it('shortens a long path at folder boundaries', () => {
        expect(shortPath('a/very-long-middle-folder/c/file.md', 16)).toBe('a/…/c/file.md');
        expect(shortPath('a/very-long-middle-folder/c/file.md', 12)).toBe('a/…/file.md');
        expect(shortPath('a/b/file.md')).toBe('a/b/file.md');
        expect(shortPath('quite-long-filename.md', 12)).toBe('quite-long-filename.md');
    });

    it('uses the listed title, first heading, or filename', () => {
        const path = 'content/notes.md';
        const searchText = '---\ntitle: メモ\n---\n\n## 今日の予定';
        expect(fileTitle({ path, searchText, title: 'メモ' })).toBe('メモ');
        expect(fileTitle({ path, searchText, title: 'notes.md' })).toBe('今日の予定');
        expect(fileTitle({ path })).toBe('notes.md');
    });
});
