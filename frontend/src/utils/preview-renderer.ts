import type { WailsAppAPI } from '../types/wails-api';
import { useCustomCssStore, useDocStore, useUIStore } from '../stores/index';
import { applyCustomCssToHtml } from './custom-css';
import { convertTimestampsToLinks } from './preview-audio';
import { prepareMarkdownForPreview } from './preview-content';
import { isPersonalNote } from './file-label';

async function renderPreparedPreview(prepared: string, api: WailsAppAPI, currentPath: string): Promise<string> {
    if (currentPath && api.PreviewMarkdownForPath) {
        return api.PreviewMarkdownForPath(currentPath, prepared);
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
    const canCommit = (state: ReturnType<typeof useDocStore.getState>) =>
        request === latestRequest && isCurrent() &&
        state.documentRevision === source.documentRevision && state.previewRevision === source.previewRevision &&
        (!fromDisk || !state.hasUnsavedChanges);

    const content = fromDisk ? await api.LoadFile(path) : source.markdownContent;
    if (!canCommit(useDocStore.getState())) return false;
    const prepared = isPersonalNote(path) ? content : await prepareMarkdownForPreview(content, api);
    if (!canCommit(useDocStore.getState())) return false;
    const html = await renderPreparedPreview(prepared, api, path);
    const state = useDocStore.getState();
    if (!canCommit(state)) return false;

    const { customCss } = useCustomCssStore.getState();
    const { theme } = useUIStore.getState();
    state.setPreviewHtml(convertTimestampsToLinks(applyCustomCssToHtml(prepared, html, customCss, theme)), content);
    return true;
}
