import { useDocStore } from '../stores/doc-store';
import type { WailsAppAPI } from '../types/wails-api';
import { isPersonalNote } from './file-label';

// Save the snapshot the user saw. A concurrent edit must stay dirty even when
// the earlier save succeeds (including when closing or navigating away).
export async function saveDocument(api: Pick<WailsAppAPI, 'SaveFile' | 'SavePersonalNote'>): Promise<string> {
    const doc = useDocStore.getState();
    const { currentPath: path, markdownContent: body } = doc;
    const personal = isPersonalNote(path);
    if (personal) {
        await api.SavePersonalNote(path, doc.lastSavedContent, body);
    } else {
        await api.SaveFile(path, body);
    }
    const current = useDocStore.getState();
    if (current.currentPath !== path) throw new Error('編集中の文書が変わりました．');
    if (personal) {
        useDocStore.setState({
            lastSavedContent: body,
            files: current.files.map(file => file.path === path ? { ...file, searchText: body } : file),
        });
    }
    if (current.documentRevision !== doc.documentRevision) throw new Error('保存中の変更があります．もう一度保存してください．');
    current.clearUnsavedChanges();
    return personal ? 'この端末に保存しました．「今すぐ同期」で Personal に送信できます．' : '保存しました';
}

export function saveErrorMessage(path: string, error: unknown): string {
    if (!isPersonalNote(path)) return '保存に失敗しました';
    return error instanceof Error ? error.message : String(error);
}
