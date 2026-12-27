import { afterEach, expect, it, vi } from 'vitest';
import { useDocStore } from '../stores/doc-store';
import { saveDocument } from './save-document';

const path = 'karte-personal/example.md';

function openNote() {
    const doc = useDocStore.getState();
    doc.setCurrentPath(path);
    doc.setMarkdownContent('original');
    doc.editMarkdown('edit');
    return { SaveFile: vi.fn(), SavePersonalNote: vi.fn() };
}

afterEach(() => useDocStore.setState(useDocStore.getInitialState(), true));

it('keeps changes typed during a save and uses the saved snapshot on retry', async () => {
    const api = openNote();
    const saving = saveDocument(api);
    useDocStore.getState().editMarkdown('later');
    await expect(saving).rejects.toThrow('保存中の変更');
    expect(api.SavePersonalNote).toHaveBeenCalledWith(path, 'original', 'edit');
    expect(useDocStore.getState()).toMatchObject({ markdownContent: 'later', hasUnsavedChanges: true });
    await saveDocument(api);
    expect(api.SavePersonalNote).toHaveBeenLastCalledWith(path, 'edit', 'later');
    expect(useDocStore.getState().hasUnsavedChanges).toBe(false);
    expect(api.SaveFile).not.toHaveBeenCalled();
});

it('retains the draft and original body when a Personal save fails', async () => {
    const api = openNote();
    api.SavePersonalNote.mockRejectedValueOnce(new Error('conflict'));
    await expect(saveDocument(api)).rejects.toThrow('conflict');
    expect(useDocStore.getState()).toMatchObject({
        markdownContent: 'edit', lastSavedContent: 'original', hasUnsavedChanges: true,
    });
    expect(api.SaveFile).not.toHaveBeenCalled();
});
