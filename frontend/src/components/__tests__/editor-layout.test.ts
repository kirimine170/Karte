import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EditorLayout } from '../editor-layout';
import { GraphView } from '../graph-view';
import { Sidebar } from '../sidebar';
import GraphModule from '../../graph-d3';
import { useUIStore, useDocStore, useASRStore, useCustomCssStore, useOverlayStore } from '../../stores/index';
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
                        <div class="editor-pane">
                            <div class="editor-pane-body">
                                <textarea id="editor"></textarea>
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

    function transferEvent(type: 'paste' | 'drop', data: { files?: File[]; getData?: (type: string) => string }) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {
            value: { files: [], getData: () => '', ...data },
        });
        return event;
    }

    it('imports a pasted image and replaces the selected text', async () => {
        const api = { ...mockApi, ImportImageBase64: vi.fn().mockResolvedValue('data/image/photo.webp') };
        const layout = new EditorLayout(api);
        layout.init();
        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            editor.setSelectionRange(2, 6);
            const image = new File(['image'], 'photo.png', { type: 'image/png' });
            const event = transferEvent('paste', { files: [image] });
            editor.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            const expected = '# ![photo](data/image/photo.webp "photo.png")';
            await vi.waitFor(() => expect(api.PreviewMarkdown).toHaveBeenCalledWith(expected));
            expect(api.ImportImageBase64).toHaveBeenCalledWith('photo.png', 'aW1hZ2U=');
            expect(editor.value).toBe(expected);
            expect(editor.selectionStart).toBe(expected.length);
            expect(useDocStore.getState().markdownContent).toBe(expected);
            expect(useDocStore.getState().hasUnsavedChanges).toBe(true);
        } finally {
            layout.destroy();
        }
    });

    it('leaves an image out of the next document when an import completes after navigation', async () => {
        let finish!: (path: string) => void;
        const pending = new Promise<string>((resolve) => { finish = resolve; });
        const api = { ...mockApi, ImportImageBase64: vi.fn().mockReturnValue(pending) };
        const layout = new EditorLayout(api);
        layout.init();
        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            const image = new File(['image'], 'photo.png', { type: 'image/png' });
            editor.dispatchEvent(transferEvent('paste', { files: [image] }));
            await vi.waitFor(() => expect(api.ImportImageBase64).toHaveBeenCalledOnce());
            useDocStore.getState().setCurrentPath('content/other.md');
            useDocStore.getState().setMarkdownContent('Other document');
            finish('data/image/photo.webp');
            await vi.waitFor(() => expect(useUIStore.getState().statusMessage).toContain('ギャラリーに保存しました'));
            expect(editor.value).toBe('Other document');
            expect(useDocStore.getState().markdownContent).toBe('Other document');
            expect(useDocStore.getState().hasUnsavedChanges).toBe(false);
        } finally {
            layout.destroy();
        }
    });

    it.each(['moves the selection', 'edits the buffer'])('pastes at the latest cursor when the user %s', async (action) => {
        let finish!: (path: string) => void;
        const pending = new Promise<string>((resolve) => { finish = resolve; });
        const api = { ...mockApi, ImportImageBase64: vi.fn().mockReturnValue(pending) };
        const layout = new EditorLayout(api);
        layout.init();
        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            editor.setSelectionRange(2, 6);
            const image = new File(['image'], 'photo.png', { type: 'image/png' });
            editor.dispatchEvent(transferEvent('paste', { files: [image] }));
            await vi.waitFor(() => expect(api.ImportImageBase64).toHaveBeenCalledOnce());
            if (action === 'edits the buffer') useDocStore.getState().editMarkdown('# New Test');
            editor.setSelectionRange(0, 1);
            const expected = '#![photo](data/image/photo.webp "photo.png")' + editor.value.slice(1);
            finish('data/image/photo.webp');
            await vi.waitFor(() => expect(editor.value).toBe(expected));
            expect(useDocStore.getState().markdownContent).toBe(expected);
        } finally {
            layout.destroy();
        }
    });

    it('pastes a table as a Markdown block and leaves normal paste to the editor', async () => {
        const layout = new EditorLayout(mockApi);
        layout.init();
        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            const plain = transferEvent('paste', { getData: () => 'ordinary text' });
            editor.dispatchEvent(plain);
            expect(plain.defaultPrevented).toBe(false);

            editor.setSelectionRange(2, 6);
            const html = '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>';
            const event = transferEvent('paste', { getData: (type) => type === 'text/html' ? html : '' });
            editor.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            const expected = '# \n\n| A | B |\n| --- | --- |\n| C | D |';
            expect(editor.value).toBe(expected);
            expect(useDocStore.getState().markdownContent).toBe(expected);
            await vi.waitFor(() => expect(mockApi.PreviewMarkdown).toHaveBeenCalledWith(expected));
            expect(useUIStore.getState().statusMessage).toBe('表をMarkdown形式で貼り付けました');
        } finally {
            layout.destroy();
        }
    });

    it('does not intercept paste in a read-only document', () => {
        const layout = new EditorLayout(mockApi);
        layout.init();
        try {
            useDocStore.getState().setFiles([{ path: 'content/test.md', title: 'Test', readOnly: true }]);
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            const event = transferEvent('paste', { getData: () => 'A\tB\nC\tD' });
            editor.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(false);
            expect(editor.value).toBe('# Test');
        } finally {
            layout.destroy();
        }
    });

    it.each([false, true])('imports a drop directly into the editor (CSV: %s)', async (csv) => {
        const api = {
            ...mockApi,
            ImportImageFile: vi.fn().mockResolvedValue('data/image/photo.webp'),
            ImportCsvBase64: vi.fn().mockResolvedValue('data/csv/sample.csv'),
            GetCsvFile: vi.fn().mockResolvedValue([['A', 'B']]),
        };
        const layout = new EditorLayout(api);
        layout.init();
        const windowDrop = vi.fn();
        window.addEventListener('drop', windowDrop);
        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            editor.setSelectionRange(2, 2);
            const file = csv ? new File(['A,B'], 'sample.csv')
                : Object.assign(new File(['image'], 'photo.PNG'), { path: '/tmp/photo.PNG' });
            const event = transferEvent('drop', { files: [file] });
            useOverlayStore.getState().showDropOverlay();
            editor.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            expect(windowDrop).not.toHaveBeenCalled();
            expect(useOverlayStore.getState().dropOverlay.visible).toBe(false);
            const expected = csv ? '# \n@import(type="csv", path="data/csv/sample.csv")\nTest'
                : '# ![photo](data/image/photo.webp "photo.PNG")Test';
            await vi.waitFor(() => expect(api.PreviewMarkdown).toHaveBeenCalledOnce());
            expect(editor.value).toBe(expected);
            expect(useDocStore.getState().markdownContent).toBe(expected);
            if (csv) {
                expect(api.ImportCsvBase64).toHaveBeenCalledWith('sample.csv', 'QSxC');
                expect(api.PreviewMarkdown.mock.calls[0][0]).toContain('<th>A</th><th>B</th>');
            } else {
                expect(api.ImportImageFile).toHaveBeenCalledWith('/tmp/photo.PNG');
                expect(api.PreviewMarkdown).toHaveBeenCalledWith(expected);
            }
        } finally {
            window.removeEventListener('drop', windowDrop);
            layout.destroy();
        }
    });

    it('imports the image and forwards only the PDF from a mixed editor drop', async () => {
        const api = { ...mockApi, ImportImageBase64: vi.fn().mockResolvedValue('data/image/photo.webp') };
        const layout = new EditorLayout(api);
        layout.init();
        const windowDrop = vi.fn();
        const forwardDrop = vi.fn();
        window.addEventListener('drop', windowDrop);
        window.addEventListener('karte-file-drop', forwardDrop);
        try {
            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            editor.setSelectionRange(2, 2);
            const image = new File(['image'], 'photo.png', { type: 'image/png' });
            const pdf = new File(['pdf'], 'report.pdf', { type: 'application/pdf' });
            editor.dispatchEvent(transferEvent('drop', { files: [image, pdf] }));

            expect(windowDrop).not.toHaveBeenCalled();
            expect(forwardDrop).toHaveBeenCalledOnce();
            expect(forwardDrop.mock.calls[0][0].detail.files).toEqual([pdf]);
            await vi.waitFor(() => expect(editor.value).toBe('# ![photo](data/image/photo.webp "photo.png")Test'));
            expect(api.ImportImageBase64).toHaveBeenCalledExactlyOnceWith('photo.png', 'aW1hZ2U=');
        } finally {
            window.removeEventListener('drop', windowDrop);
            window.removeEventListener('karte-file-drop', forwardDrop);
            layout.destroy();
        }
    });

    it.each(['application/json', 'text/plain'])('preserves gallery image drops using %s', (type) => {
        const layout = new EditorLayout(mockApi);
        layout.init();
        try {
            const path = 'data/image/item.webp';
            const thumbnail = document.createElement('img');
            thumbnail.className = 'image-thumbnail';
            thumbnail.dataset.imagePath = path;
            thumbnail.dataset.imageName = 'item.png';
            document.body.append(thumbnail);

            const editor = document.querySelector<HTMLTextAreaElement>('#editor')!;
            editor.setSelectionRange(2, 6);
            const data = type === 'application/json' ? JSON.stringify({ path, name: 'item.png' }) : path;
            editor.dispatchEvent(transferEvent('drop', { getData: (key) => key === type ? data : '' }));
            expect(editor.value).toBe('# ![item](data/image/item.webp "item.png")Test');
        } finally {
            layout.destroy();
        }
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
            expect(frame.write).toHaveBeenLastCalledWith(expect.stringContaining('<p>Updated preview</p>'));
        } finally {
            layout.destroy();
        }
    });

    it.each(['\r\n', '\r'])('keeps Marp preview styles with %j line endings', async (newline) => {
        const lines = ['---', 'marp: true', '---', '# Slide'];
        const content = lines.join(newline);
        const api = {
            ...mockApi,
            PreviewMarkdown: vi.fn().mockResolvedValue(
                '<html><head><style id="marp-css">.marp-slide { margin: 0; }</style></head>'
                + '<body><section class="marp-slide"><h1>Slide</h1></section></body></html>',
            ),
        };
        const { setCustomCss, customCss } = useCustomCssStore.getState();
        const layout = new EditorLayout(api);
        setCustomCss('h1 { margin: 5em; }');
        const store = useDocStore.getState();
        store.setMarkdownContent(content);

        try {
            layout.init();
            expect(await updateDocumentPreview(api)).toBe(true);

            const doc = document.querySelector<HTMLIFrameElement>('#preview')!.contentDocument!;
            expect(doc.querySelector('#marp-css')?.textContent).toBe('.marp-slide { margin: 0; }');
            expect(doc.querySelector('#karte-custom-css')).toBeNull();
            expect(api.PreviewMarkdown).toHaveBeenCalledExactlyOnceWith(lines.join('\n'));
            expect(useDocStore.getState().markdownContent).toBe(content);
        } finally {
            layout.destroy();
            setCustomCss(customCss);
        }
    });

    it('keeps received HTML under the inbox sanitizer after switching from a Personal note', () => {
        const store = useDocStore.getState();
        store.setCurrentPath('karte-personal/note.md');
        store.setPreviewHtml('<html><head></head><body><div data-mermaid="flowchart LR">Diagram</div></body></html>');
        const layout = new EditorLayout(mockApi);
        layout.init();

        try {
            const frame = document.querySelector<HTMLIFrameElement>('#preview')!;
            expect(frame.contentDocument?.querySelector('[data-mermaid]')).not.toBeNull();
            store.setCurrentPath(`content/inbox/2027-01/${'a'.repeat(64)}/message.md`);
            store.setPreviewHtml(`<p onclick="alert(1)"><strong>Mail body</strong></p>
                <script>alert(1)</script><style>p{display:none}</style><iframe src="/image/secret"></iframe>
                <a href="/image/secret">Attachment</a><img src="/image/secret" alt="Preview">
                <svg></svg><math></math><div data-mermaid="flowchart LR"><pre>Diagram source</pre></div>`);

            const next = document.querySelector<HTMLIFrameElement>('#preview')!;
            expect(next).not.toBe(frame);
            const mail = next.contentDocument!;
            expect(mail.querySelector('strong')?.textContent).toBe('Mail body');
            expect(mail.querySelector('pre')?.textContent).toBe('Diagram source');
            expect(mail.body.textContent).toContain('AttachmentPreview');
            expect(mail.querySelector('script, iframe, svg, math, a, img, [onclick], [data-mermaid]')).toBeNull();
            expect(mail.querySelectorAll('style')).toHaveLength(1);
        } finally {
            layout.destroy();
        }
    });

    it('requires the path-aware renderer for a Personal note', async () => {
        const store = useDocStore.getState();
        store.setCurrentPath('karte-personal/note.md');
        store.setMarkdownContent('# Synced note');
        expect(await updateDocumentPreview(mockApi)).toBe(true);
        expect(useDocStore.getState().previewHtml).toContain('data-preview-error');
        expect(useDocStore.getState().previewHtml).toContain('同期ノート');
        expect(mockApi.PreviewMarkdown).not.toHaveBeenCalled();
    });

    it('replaces the previous preview with an error when the next document fails to render', async () => {
        const store = useDocStore.getState();
        store.setCurrentPath('content/drive-test.md');
        store.setMarkdownContent('# Karte Drive 接続テスト');
        const api = {
            ...mockApi,
            PreviewMarkdownForPath: vi.fn(async (_path: string, content: string) => {
                if (content.includes('@chart(')) throw new Error('failed to render markdown: chart sales.csv');
                return '<h1>Karte Drive 接続テスト</h1>';
            }),
        };
        const layout = new EditorLayout(api);
        try {
            layout.init();
            expect(await updateDocumentPreview(api)).toBe(true);
            expect(document.querySelector<HTMLIFrameElement>('#preview')!.contentDocument!.body.textContent)
                .toContain('Karte Drive 接続テスト');

            store.setCurrentPath('content/render-test.md');
            store.setMarkdownContent('# 描画テスト\n\n@chart(type="line" path="sales.csv" x="month" y="visitors")');
            expect(await updateDocumentPreview(api)).toBe(true);

            const doc = document.querySelector<HTMLIFrameElement>('#preview')!.contentDocument!;
            expect(doc.querySelector('[data-preview-error]')?.textContent).toContain('chart sales.csv');
            expect(doc.body.textContent).not.toContain('Karte Drive 接続テスト');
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
