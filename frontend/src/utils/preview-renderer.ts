import type { WailsAppAPI } from '../types/wails-api';
import { useDocStore } from '../stores/index';
import { prepareMarkdownForPreview } from './preview-content';
import { isPersonalNote } from './file-label';

async function renderPreparedPreview(prepared: string, api: WailsAppAPI, currentPath: string): Promise<string> {
    if (currentPath && api.PreviewMarkdownForPath) {
        return api.PreviewMarkdownForPath(currentPath, prepared);
    }
    if (isPersonalNote(currentPath)) {
        throw new Error('同期ノートのプレビューにはパスを指定できる描画機能が必要です．');
    }
    return api.PreviewMarkdown(prepared);
}

let latestRequest = 0;

export async function updateDocumentPreview(
    api: WailsAppAPI,
    { reload = false, isCurrent = () => true }: { reload?: boolean; isCurrent?: () => boolean } = {},
): Promise<boolean> {
    const source = useDocStore.getState();
    const path = source.currentPath;
    const normalizedPath = path.toLowerCase();
    if (normalizedPath.endsWith('.pdf') ||
        (normalizedPath.endsWith('.board.md') && !source.boardPreview)) return false;

    const request = ++latestRequest;
    const fromDisk = reload && !source.hasUnsavedChanges;
    let loaded: string | undefined;
    const canCommit = (state: ReturnType<typeof useDocStore.getState>) =>
        request === latestRequest && isCurrent() &&
        state.documentRevision === source.documentRevision && state.previewRevision === source.previewRevision &&
        (!fromDisk || !state.hasUnsavedChanges);

    try {
        const content = fromDisk ? await api.LoadFile(path) : source.markdownContent;
        if (fromDisk) loaded = content;
        if (!canCommit(useDocStore.getState())) return false;
        const prepared = isPersonalNote(path) ? content : await prepareMarkdownForPreview(content, api);
        if (!canCommit(useDocStore.getState())) return false;
        const html = await renderPreparedPreview(prepared, api, path);
        const state = useDocStore.getState();
        if (!canCommit(state)) return false;

        state.setPreviewHtml(html, content);
        return true;
    } catch (error) {
        // Show the failure for this document instead of leaving the previous preview on screen.
        const state = useDocStore.getState();
        if (!canCommit(state)) return false;
        console.error('Failed to update preview:', error);
        // A reload already read the newer file, so keep the editor on that text.
        state.setPreviewHtml(previewErrorHtml(error), loaded);
        return true;
    }
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function previewErrorHtml(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
        + 'body{font-family:sans-serif;margin:1.5em;line-height:1.6}'
        + 'pre{white-space:pre-wrap;word-break:break-word;padding:.75em;border:1px solid #c66;border-radius:6px}'
        + '</style></head><body><h1>プレビューを表示できませんでした</h1>'
        + '<p>この文書の描画でエラーが起きました．前に開いていた文書の内容は表示していません．</p>'
        + '<pre data-preview-error>' + escapeHtml(message) + '</pre></body></html>';
}
