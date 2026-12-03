import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Sidebar } from '../sidebar';
import { useUIStore, useDocStore } from '../../stores/index';
import { clearLogs, expectLogContainsSequence } from '../../test-support/log-verifier';

// Wails APIのモック
const mockApi = {
    GetFileList: vi.fn().mockResolvedValue([
        { path: 'content/test1.md', name: 'test1.md' },
        { path: 'content/test2.md', name: 'test2.md' },
    ]),
    LoadFile: vi.fn().mockResolvedValue('# Test Content'),
    PreviewMarkdown: vi.fn().mockResolvedValue('<h1>Test Content</h1>'),
} as any;

describe('Sidebar', () => {
    let sidebar: Sidebar;

    beforeEach(() => {
        clearLogs();
        vi.clearAllMocks();
        mockApi.GetFileList.mockReset().mockResolvedValue([
            { path: 'content/test1.md', name: 'test1.md' },
            { path: 'content/test2.md', name: 'test2.md' },
        ]);
        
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
            currentPath: null,
            markdownContent: '',
            previewHtml: '',
            hasUnsavedChanges: false,
            lastSavedContent: '',
            searchQuery: '',
        });

        document.body.innerHTML = `
            <aside class="side">
                <button id="fileListRefreshBtn" type="button">一覧を更新</button>
                <div class="search">
                    <input id="q" placeholder="ファイル検索 (content/)" />
                </div>
                <p id="fileListStatus" role="status" hidden></p>
                <div id="tree"></div>
            </aside>
            <div id="mainContainer"></div>
        `;
        sidebar = new Sidebar(mockApi);
    });

    afterEach(() => {
        sidebar.destroy();
        useUIStore.getState().clearStatusMessage();
        vi.restoreAllMocks();
    });

    it('should initialize and log init event', () => {
        clearLogs();
        sidebar.init();

        expectLogContainsSequence([
            { component: 'Sidebar', action: 'init' }
        ]);
    });

    it('should log search input events', () => {
        sidebar.init();
        clearLogs();

        const searchInput = document.getElementById('q') as HTMLInputElement;
        searchInput.value = 'test';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));

        expectLogContainsSequence([
            { component: 'Sidebar', action: 'search-input' }
        ]);
    });

    it('should log file selection events', async () => {
        sidebar.init();
        await vi.waitFor(() => expect(document.querySelector('.item[data-path="content/test1.md"]')).not.toBeNull());
        clearLogs();

        // ファイルアイテムをクリック（実際のDOM構造に合わせて調整が必要な場合あり）
        const fileItem = document.querySelector('.item[data-path="content/test1.md"]') as HTMLElement;
        fileItem.click();
        await vi.waitFor(() => expect(mockApi.LoadFile).toHaveBeenCalledWith('content/test1.md'));
        expectLogContainsSequence([{ component: 'Sidebar', action: 'file-select' }]);
    });

    it('keeps the same listeners and cleanup functions across 100 refreshes', async () => {
        sidebar.init();
        await Promise.resolve();
        const cleanup = [...sidebar['unsubscribe']];
        const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');

        for (let i = 0; i < 100; i++) {
            await sidebar.refreshFileList();
        }

        expect(add).not.toHaveBeenCalled();
        expect(sidebar['unsubscribe']).toEqual(cleanup);
        sidebar.destroy();
        expect(sidebar['unsubscribe']).toHaveLength(0);
    });

    it('reflects external additions and deletions without replacing unsaved edits or the search', async () => {
        sidebar.init();
        const button = document.getElementById('fileListRefreshBtn') as HTMLButtonElement;
        await vi.waitFor(() => expect(button.disabled).toBe(false));
        useDocStore.setState({
            currentPath: 'content/test1.md', markdownContent: 'Unsaved local edit',
            previewHtml: '<p>Local preview</p>', hasUnsavedChanges: true, searchQuery: 'new',
        });
        const files = [{ path: 'content/new.md', title: 'New recording' }];
        mockApi.GetFileList.mockResolvedValue(files);

        button.click();
        button.click();
        expect(button.disabled).toBe(true);
        await vi.waitFor(() => expect(button.disabled).toBe(false));

        expect(mockApi.GetFileList).toHaveBeenCalledTimes(2);
        expect(document.querySelector('.item[data-path="content/new.md"]')).not.toBeNull();
        expect(document.querySelector('.item[data-path="content/test1.md"]')).toBeNull();
        expect(useDocStore.getState()).toMatchObject({
            files, currentPath: 'content/test1.md', markdownContent: 'Unsaved local edit',
            previewHtml: '<p>Local preview</p>', hasUnsavedChanges: true, searchQuery: 'new',
        });
        expect((document.getElementById('q') as HTMLInputElement).value).toBe('new');
        expect(mockApi.LoadFile).not.toHaveBeenCalled();
        expect(document.getElementById('fileListStatus')?.textContent).toBe('一覧を更新しました（全1件）');
    });

    it('keeps the previous list on failure and allows an explicit retry', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sidebar.init();
        const button = document.getElementById('fileListRefreshBtn') as HTMLButtonElement;
        await vi.waitFor(() => expect(button.disabled).toBe(false));
        const previous = useDocStore.getState().files;
        mockApi.GetFileList.mockRejectedValueOnce(new Error('unavailable'));

        button.click();
        await vi.waitFor(() => expect(button.disabled).toBe(false));
        expect(useDocStore.getState().files).toEqual(previous);
        expect(document.getElementById('fileListStatus')?.dataset.state).toBe('error');
        expect(document.getElementById('fileListStatus')?.hidden).toBe(false);

        mockApi.GetFileList.mockResolvedValueOnce(null); // Empty native Go slice．
        button.click();
        await vi.waitFor(() => expect(useDocStore.getState().files).toEqual([]));
        expect(document.getElementById('fileListStatus')?.textContent).toBe('一覧を更新しました（全0件）');
    });

    it('does not revert a newer list when an earlier refresh finishes late', async () => {
        sidebar.init();
        await vi.waitFor(() => expect(useDocStore.getState().files).toHaveLength(2));
        let finishEarlier!: (files: unknown[]) => void;
        mockApi.GetFileList.mockReturnValueOnce(new Promise((resolve) => { finishEarlier = resolve; }));
        const earlier = sidebar.refreshFileList(true);
        const newest = [{ path: 'content/latest.md', title: 'Latest' }];
        mockApi.GetFileList.mockResolvedValueOnce(newest);
        await sidebar.refreshFileList();
        finishEarlier([{ path: 'content/stale.md', title: 'Stale' }]);
        await earlier;

        expect(useDocStore.getState().files).toEqual(newest);
        expect(document.getElementById('tree')?.getAttribute('aria-busy')).toBe('false');
        expect(document.getElementById('fileListStatus')?.textContent).toBe('一覧を更新しました（全1件）');
    });
});

it('groups inbox documents by month and keeps paths in tooltips', async () => {
    const january = `content/inbox/2026-01/${'a'.repeat(64)}/message.md`;
    const february = `content/inbox/2026-02/${'b'.repeat(64)}/message.md`;
    document.body.innerHTML = '<aside class="side"><input id="q"><div id="tree"></div></aside>';
    mockApi.GetFileList.mockResolvedValueOnce([
        { path: january, title: '先月の文書' },
        { path: 'content/shared/plans/plan.md', title: '計画' },
        { path: february, title: '今月の文書', from: '受付' },
        { path: 'content/note.md', title: 'メモ' },
    ]);
    const sidebar = new Sidebar(mockApi);
    sidebar.init();
    try {
        await vi.waitFor(() => expect(document.querySelector('#tree [data-month]')).not.toBeNull());
        const tree = document.querySelector('#tree')!;
        expect(Array.from(tree.children, (node) => node.querySelector('.tree-heading')?.textContent))
            .toEqual(['文書', '受信箱 2026-02', '受信箱 2026-01', 'shared/plans']);
        expect(tree.querySelector('details[open]')?.getAttribute('data-month')).toBe('2026-02');
        const item = tree.querySelector(`.item[data-path="${february}"]`)!;
        expect(item.querySelector('.tree-title')?.textContent).toBe('今月の文書');
        expect(item.querySelector('.tree-path')?.textContent).toBe('受付');
        expect(item.getAttribute('title')).toBe(february);
        expect(tree.textContent).not.toContain('b'.repeat(64));
    } finally {
        sidebar.destroy();
    }
});
