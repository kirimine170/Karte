import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EditorLayout } from '../editor-layout';
import { GraphView } from '../graph-view';
import { Sidebar } from '../sidebar';
import GraphModule from '../../graph-d3';
import { useUIStore, useDocStore, useASRStore } from '../../stores/index';
import { clearLogs, expectLogContainsSequence } from '../../test-support/log-verifier';
import { updateDocumentPreview } from '../../utils/preview-renderer';

function watchFrameWrites() {
    const doc = document.querySelector<HTMLIFrameElement>('#preview')!.contentDocument!;
    return {
        open: vi.spyOn(doc, 'open'),
        write: vi.spyOn(doc, 'write'),
        close: vi.spyOn(doc, 'close'),
    };
}

// Wails APIのモック
const mockApi = {
    SaveFile: vi.fn().mockResolvedValue(undefined),
    PreviewMarkdown: vi.fn().mockResolvedValue('<p>Preview</p>'),
    StartRecording: vi.fn().mockResolvedValue(undefined),
    StopRecording: vi.fn().mockResolvedValue('audio.wav'),
    GetAudioFileURL: vi.fn().mockResolvedValue('http://localhost/audio.wav'),
    GetASRStatus: vi.fn().mockResolvedValue({ initialized: true, initializing: false }),
} as any;

describe('EditorLayout', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearLogs();
        
        useUIStore.setState({
            sidebarVisible: true,
            imageGalleryVisible: true,
            csvGalleryVisible: true,
            workspaceMode: false,
            activeTab: 'editor',
            theme: 'light',
            hardWrap: false,
            statusMessage: '',
            statusClearTimer: null,
        });

        useDocStore.setState({
            files: [],
            currentPath: 'content/test.md',
            markdownContent: '# Test',
            previewHtml: '',
            hasUnsavedChanges: false,
            searchQuery: '',
        });

        useASRStore.setState({
            isRecording: false,
            micLevel: 0,
            status: { initialized: true, initializing: false },
            realtimeTranscript: { partial: '', final: [] },
        });

        document.body.innerHTML = `
            <div id="contentArea">
                <div class="editor-pane-wrapper">
                    <div class="tabs"></div>
                    <div class="tab-content active" id="editor-tab">
                        <div class="document-context" role="group" aria-label="文書情報">
                            <span id="documentKind"></span>
                            <div class="document-identity">
                                <strong id="documentTitle"></strong>
                                <span id="documentPath"></span>
                            </div>
                            <span id="documentState" role="status" aria-live="polite" aria-atomic="true"></span>
                        </div>
                        <div class="editor-pane">
                            <div class="editor-pane-body">
                                <textarea id="editor" aria-label="文書のソース" aria-describedby="documentPath documentState"></textarea>
                            </div>
                            <div id="editorFooter">
                                <button id="recordingBtnFooter">録音</button>
                                <div id="recordingIndicatorFooter" style="display: none;"></div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="preview-pane">
                    <div class="preview-pane-body">
                        <iframe id="preview"></iframe>
                    </div>
                </div>
                <div id="galleryArea">
                    <div id="imageGalleryContainer"></div>
                    <div id="csvGalleryContainer"></div>
                </div>
            </div>
        `;
    });

    it('should initialize and log init event', () => {
        const editorLayout = new EditorLayout(mockApi);
        clearLogs();
        editorLayout.init();

        expectLogContainsSequence([
            { component: 'EditorLayout', action: 'init' }
        ]);
        editorLayout.destroy();
    });

    it('keeps the document identity available without the file tree and follows document changes', () => {
        useUIStore.getState().setSidebarVisible(false);
        useDocStore.setState({ files: [
            { path: 'content/test.md', title: '現地調査' },
            { path: 'content/shared/plan.md', searchText: '# 次の調査計画' },
        ] });
        const layout = new EditorLayout(mockApi);
        layout.init();
        try {
            expect(document.getElementById('documentTitle')?.textContent).toBe('現地調査');
            expect(document.getElementById('documentPath')?.textContent).toBe('content/test.md');
            expect(document.getElementById('documentKind')?.textContent).toBe('MD');
            expect(document.getElementById('editor')?.getAttribute('aria-label')).toBe('現地調査のソース');

            useDocStore.getState().setCurrentPath('content/shared/plan.md');
            expect(document.getElementById('documentTitle')?.textContent).toBe('次の調査計画');
            expect(document.getElementById('documentPath')?.title).toBe('content/shared/plan.md');
            expect(document.getElementById('documentTitle')?.title).toBe('content/shared/plan.md');
            expect(document.getElementById('editor')?.getAttribute('aria-describedby')).toBe('documentPath documentState');

            useDocStore.getState().setCurrentPath('content/new.md');
            expect(document.getElementById('documentTitle')?.textContent).toBe('new.md');
        } finally {
            layout.destroy();
        }
    });

    it('announces unsaved and saved states without rewriting the document preview', () => {
        const layout = new EditorLayout(mockApi);
        layout.init();
        const state = document.getElementById('documentState')!;
        const writes = watchFrameWrites();
        try {
            expect(state.textContent).toBe('保存済み');
            useDocStore.getState().setHasUnsavedChanges(true);
            expect(state.textContent).toBe('未保存');
            expect(state.dataset.state).toBe('unsaved');
            useDocStore.getState().clearUnsavedChanges();
            expect(state.textContent).toBe('保存済み');
            expect(state.dataset.state).toBe('saved');
            expect(writes.write).not.toHaveBeenCalled();
            expect(mockApi.PreviewMarkdown).not.toHaveBeenCalled();
        } finally {
            layout.destroy();
        }
        useDocStore.getState().setHasUnsavedChanges(true);
        expect(state.textContent).toBe('保存済み');
    });

    it.each([
        { path: '', readOnly: false, kind: '—', state: 'empty', label: '未選択' },
        { path: 'content/shared/readme.md', readOnly: true, kind: 'MD', state: 'readonly', label: '読み取り専用' },
        { path: 'content/survey.PDF', readOnly: false, kind: 'PDF', state: 'readonly', label: '読み取り専用' },
        { path: 'content/research.board.md', readOnly: false, kind: 'BOARD', state: 'board', label: 'ボードで編集' },
        { path: 'content/shared/research.board.md', readOnly: true, kind: 'BOARD', state: 'readonly', label: '読み取り専用' },
    ])('describes the document state for $path', ({ path, readOnly, kind, state, label }) => {
        useDocStore.setState({ currentPath: path, files: path ? [{ path, readOnly }] : [], hasUnsavedChanges: true });
        const layout = new EditorLayout(mockApi);
        layout.init();
        try {
            expect(document.getElementById('documentKind')?.textContent).toBe(kind);
            expect(document.getElementById('documentState')?.textContent).toBe(label);
            expect(document.getElementById('documentState')?.dataset.state).toBe(state);
            if (!path) {
                expect(document.getElementById('documentTitle')?.textContent).toBe('文書を選択');
                expect(document.getElementById('documentPath')?.hidden).toBe(true);
                expect(document.getElementById('editor')?.getAttribute('aria-label')).toBe('文書のソース');
            } else {
                expect((document.getElementById('editor') as HTMLTextAreaElement).readOnly).toBe(true);
            }
        } finally {
            layout.destroy();
        }
    });

    it('should log editor input events', () => {
        const editorLayout = new EditorLayout(mockApi);
        editorLayout.init();
        clearLogs();

        const editor = document.getElementById('editor') as HTMLTextAreaElement;
        editor.value = 'test content';
        editor.dispatchEvent(new Event('input', { bubbles: true }));

        expectLogContainsSequence([
            { component: 'EditorLayout', action: 'editor-input' }
        ]);
        editorLayout.destroy();
    });

    it('publishes an edit once without rebuilding the sidebar or refocusing the graph', async () => {
        document.body.insertAdjacentHTML('beforeend', '<aside class="side"><div id="tree"></div></aside><div id="graph-container"></div>');
        const api = {
            ...mockApi,
            GetFileList: vi.fn().mockResolvedValue([
                { path: 'content/test.md', title: 'Test' },
                { path: 'content/other.md', title: 'Other' },
            ]),
            GetGraphData: vi.fn().mockResolvedValue({ nodes: [], edges: [] }),
        };
        const layout = new EditorLayout(api);
        const sidebar = new Sidebar(api);
        const graph = new GraphView(api);
        const focus = vi.spyOn(GraphModule.prototype, 'setFocus').mockImplementation(() => {});
        const notify = vi.fn();
        let unsubscribe = () => {};
        try {
            layout.init();
            sidebar.init();
            graph.init();
            await vi.waitFor(() => {
                expect(document.querySelector('#tree .item.active')?.getAttribute('data-path')).toBe('content/test.md');
                expect(focus).toHaveBeenCalledWith({ roots: ['doc:/test.md'], depth: 3 });
            });
            focus.mockClear();
            const tree = document.getElementById('tree')!;
            const initialItems = [...tree.children];
            const { documentRevision } = useDocStore.getState();
            unsubscribe = useDocStore.subscribe(notify);

            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            editor.value = '# Edited';
            editor.dispatchEvent(new Event('input', { bubbles: true }));

            expect(notify).toHaveBeenCalledTimes(1);
            expect(notify).toHaveBeenCalledWith(
                expect.objectContaining({
                    markdownContent: '# Edited',
                    hasUnsavedChanges: true,
                    documentRevision: documentRevision + 1,
                }),
                expect.objectContaining({ markdownContent: '# Test', hasUnsavedChanges: false }),
            );
            await vi.waitFor(() => expect(useDocStore.getState().previewHtml).toContain('<p>Preview</p>'));
            expect(tree.children).toHaveLength(initialItems.length);
            initialItems.forEach((item, index) => expect(tree.children[index]).toBe(item));
            expect(focus).not.toHaveBeenCalled();

            useDocStore.getState().setCurrentPath('content/other.md');
            expect(tree.querySelector('.item.active')?.getAttribute('data-path')).toBe('content/other.md');
            expect(focus).toHaveBeenCalledExactlyOnceWith({ roots: ['doc:/other.md'], depth: 3 });
        } finally {
            unsubscribe();
            graph.destroy();
            sidebar.destroy();
            layout.destroy();
            focus.mockRestore();
        }
    });

    it('writes the initial preview and each later revision once', () => {
        const frame = watchFrameWrites();
        const store = useDocStore.getState();
        store.setPreviewHtml('<p>Initial preview</p>');
        const layout = new EditorLayout(mockApi);
        layout.init();

        try {
            for (const method of Object.values(frame)) expect(method).toHaveBeenCalledTimes(1);
            store.setHasUnsavedChanges(true);
            useDocStore.setState({ previewHtml: '<p>Uncommitted HTML</p>' });
            for (const method of Object.values(frame)) expect(method).toHaveBeenCalledTimes(1);

            store.setPreviewHtml('<p>Updated preview</p>');
            for (const method of Object.values(frame)) expect(method).toHaveBeenCalledTimes(2);
            expect(frame.write).toHaveBeenLastCalledWith('<p>Updated preview</p>');
        } finally {
            layout.destroy();
        }
    });

    it.each(['report.PDF', 'notes.BOARD.md'])('does not write preview HTML for %s', (path) => {
        const frame = watchFrameWrites();
        const store = useDocStore.getState();
        store.setCurrentPath(path);
        store.setPreviewHtml('<p>Old HTML</p>');
        const layout = new EditorLayout(mockApi);
        layout.init();

        try {
            store.setPreviewHtml('<p>Still hidden</p>');
            store.setCurrentPath('content/other.md');
            for (const method of Object.values(frame)) expect(method).not.toHaveBeenCalled();
        } finally {
            layout.destroy();
        }
    });

    it.each([false, true])('discards a late render after a newer request or a path round trip (%s)', async (changePath) => {
        const frame = watchFrameWrites();
        const store = useDocStore.getState();
        let finishOld!: (html: string) => void;
        const oldHtml = new Promise<string>((resolve) => { finishOld = resolve; });
        const api = {
            ...mockApi,
            PreviewMarkdown: vi.fn().mockReturnValueOnce(oldHtml).mockResolvedValue('<p>New result</p>'),
        };
        const layout = new EditorLayout(api);
        layout.init();

        try {
            const oldRequest = updateDocumentPreview(api);
            await vi.waitFor(() => expect(api.PreviewMarkdown).toHaveBeenCalledTimes(1));
            if (changePath) {
                store.setCurrentPath('content/other.md');
                store.setCurrentPath(store.currentPath);
            } else {
                expect(await updateDocumentPreview(api)).toBe(true);
            }
            finishOld('<p>Old result</p>');
            expect(await oldRequest).toBe(false);
            for (const method of Object.values(frame)) expect(method).toHaveBeenCalledTimes(changePath ? 0 : 1);
            if (!changePath) expect(frame.write.mock.calls[0]?.[0]).toContain('<p>New result</p>');
        } finally {
            layout.destroy();
        }
    });

    it.each(['\r\n', '\r'])('follows the cursor before editing a document with %j line endings', async (newline) => {
        const content = ['# Start', '', '# End'].join(newline);
        useDocStore.setState({
            markdownContent: content,
            previewHtml: '<!doctype html><html><body><h1>Start</h1><h1>End</h1></body></html>',
        });
        const editorLayout = new EditorLayout(mockApi);
        editorLayout.init();

        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            const doc = document.querySelector<HTMLIFrameElement>('#preview')!.contentDocument!;
            const scrollTo = vi.fn();
            Object.defineProperties(doc.documentElement, {
                clientHeight: { value: 300 },
                scrollHeight: { value: 1200 },
                scrollTo: { value: scrollTo },
            });
            Object.defineProperty(doc, 'scrollingElement', { value: doc.documentElement });
            doc.querySelector('h1:last-child')!.getBoundingClientRect = () => new DOMRect(0, 700, 100, 30);

            expect(editor.value).toBe('# Start\n\n# End');
            editor.focus();
            editor.setSelectionRange(0, 0);
            const endHeading = editor.value.indexOf('# End');
            editor.setSelectionRange(endHeading, endHeading);
            editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown', bubbles: true }));

            await vi.waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 600, behavior: 'instant' }));
            expect(useDocStore.getState().markdownContent).toBe(content);
            expect(useDocStore.getState().hasUnsavedChanges).toBe(false);
        } finally {
            editorLayout.destroy();
        }
    });

    it('keeps document-relative report images resolved after editing', async () => {
        const currentPath = 'content/Reports/Quarterly.md';
        const content = '# Updated results\n\n![Analysis state](assets/state.png)';
        const resolvedImage = '/image/content/Reports/assets/state.png';
        const api = {
            ...mockApi,
            PreviewMarkdownForPath: vi.fn().mockResolvedValue(`<img src="${resolvedImage}" alt="Analysis state">`),
        };
        useDocStore.setState({ currentPath });
        const editorLayout = new EditorLayout(api);
        editorLayout.init();

        try {
            const editor = document.getElementById('editor') as HTMLTextAreaElement;
            editor.value = content;
            editor.dispatchEvent(new Event('input', { bubbles: true }));

            await vi.waitFor(() => {
                expect(api.PreviewMarkdownForPath).toHaveBeenCalledWith(currentPath, content);
                expect(useDocStore.getState().previewHtml).toContain(`src="${resolvedImage}"`);
            });
            expect(mockApi.PreviewMarkdown).not.toHaveBeenCalled();
            expect(useDocStore.getState().markdownContent).toBe(content);
            expect(useDocStore.getState().hasUnsavedChanges).toBe(true);
        } finally {
            editorLayout.destroy();
        }
    });

    it.each(['content/Reports/Quarterly.md', ''])('previews edits with the legacy API for path %j', async (currentPath) => {
        useDocStore.setState({ currentPath });
        const editorLayout = new EditorLayout(mockApi);
        editorLayout.init();

        try {
            const editor = document.getElementById('editor') as HTMLTextAreaElement;
            editor.value = '# Updated report';
            editor.dispatchEvent(new Event('input', { bubbles: true }));

            await vi.waitFor(() => {
                expect(mockApi.PreviewMarkdown).toHaveBeenCalledWith('# Updated report');
                expect(useDocStore.getState().previewHtml).toContain('<p>Preview</p>');
            });
        } finally {
            editorLayout.destroy();
        }
    });

    it('should log recording start/stop events', async () => {
        const editorLayout = new EditorLayout(mockApi);
        editorLayout.init();
        clearLogs();

        const recordingBtnFooter = document.getElementById('recordingBtnFooter') as HTMLButtonElement;
        recordingBtnFooter.click();
        await new Promise(resolve => setTimeout(resolve, 100));

        expectLogContainsSequence([
            { component: 'EditorLayout', action: 'recording-start' }
        ]);
        editorLayout.destroy();
    });

    it('synchronizes the ASR status before recording', async () => {
        useASRStore.setState({
            status: { initialized: false, initializing: true },
        });
        mockApi.GetASRStatus.mockResolvedValueOnce({ initialized: true, initializing: false });

        const editorLayout = new EditorLayout(mockApi);
        editorLayout.init();
        const recordingBtnFooter = document.getElementById('recordingBtnFooter') as HTMLButtonElement;
        recordingBtnFooter.click();

        await vi.waitFor(() => expect(mockApi.StartRecording).toHaveBeenCalled());
        expect(useASRStore.getState().status).toEqual({ initialized: true, initializing: false });
        editorLayout.destroy();
    });

    it('keeps hardwrap enabled after saving with Ctrl+S', async () => {
        const editorLayout = new EditorLayout(mockApi);
        editorLayout.init();
        useUIStore.getState().setHardWrap(true);

        document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 's',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
        }));

        await vi.waitFor(() => expect(mockApi.SaveFile).toHaveBeenCalledWith('content/test.md', '# Test'));
        expect(useUIStore.getState().hardWrap).toBe(true);
        editorLayout.destroy();
    });
});
