import markup from '../../../index.html?raw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorLayout } from '../editor-layout';
import { Home } from '../home';
import { Sidebar } from '../sidebar';
import { useDocStore, useUIStore } from '../../stores/index';
import type { WailsAppAPI } from '../../types/wails-api';

const path = 'content/exact.md';
const content = '# 指定した文書';
const list = [
    { path: 'content/first.md', title: '最初の文書' },
    { path, title: '指定した文書' },
];
const api = {
    GetFileList: vi.fn(),
    LoadFile: vi.fn(),
    LoadBoard: vi.fn(),
    PreviewMarkdown: vi.fn(),
};
const wails = api as unknown as WailsAppAPI;
let home: Home;
let sidebar: Sidebar;
let layout: EditorLayout;

beforeEach(() => {
    document.body.innerHTML = new DOMParser().parseFromString(markup, 'text/html').body.innerHTML;
    api.GetFileList.mockReset().mockResolvedValue(list);
    api.LoadFile.mockReset().mockResolvedValue(content);
    api.PreviewMarkdown.mockReset().mockResolvedValue('<h1>指定した文書</h1>');
    localStorage.setItem('karte.recentDocs', JSON.stringify([path]));
    useUIStore.setState({ homeVisible: true, activeTab: 'accounting', sidebarVisible: false });
    useDocStore.setState({ currentPath: '', searchQuery: '最初', files: [], markdownContent: '', previewHtml: '', hasUnsavedChanges: false });
    sidebar = new Sidebar(wails);
    layout = new EditorLayout(wails);
    home = new Home((file, onMissing) => sidebar.openFile(file, undefined, onMissing), () => {});
    sidebar.init();
    layout.init();
    home.init();
});

afterEach(() => {
    home.destroy();
    layout.destroy();
    sidebar.destroy();
    useUIStore.getState().clearStatusMessage();
    localStorage.clear();
});

function clickRecent() {
    document.querySelector<HTMLButtonElement>(`#homeRecent [data-path="${path}"]`)!.click();
}

it('opens the exact document, including when it is already selected', async () => {
    await vi.waitFor(() => expect(useDocStore.getState().files).toHaveLength(2));
    for (const tab of ['accounting', 'board'] as const) {
        useUIStore.setState({ homeVisible: true, activeTab: tab, sidebarVisible: false });
        clickRecent();
        await vi.waitFor(() => expect(useUIStore.getState().homeVisible).toBe(false));
        await vi.waitFor(() => expect(api.PreviewMarkdown).toHaveBeenCalledTimes(tab === 'accounting' ? 1 : 2));
        expect(useDocStore.getState().previewHtml).toContain('<h1>指定した文書</h1>');
        expect(api.LoadFile).toHaveBeenLastCalledWith(path);
        expect(useUIStore.getState()).toMatchObject({ activeTab: 'editor', homeVisible: false, sidebarVisible: true });
        expect(document.querySelector('#tree .active')?.getAttribute('data-path')).toBe(path);
        expect(document.querySelector<HTMLTextAreaElement>('#editor')?.value).toBe(content);
    }
    expect(api.LoadFile).toHaveBeenCalledTimes(2);
});

it('keeps the editor read only and focuses the preview', async () => {
    await vi.waitFor(() => expect(useDocStore.getState().files).toHaveLength(2));
    useDocStore.getState().setFiles(list.map((file) => ({ ...file, readOnly: file.path === path })));
    clickRecent();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('preview'));
    expect(document.querySelector<HTMLTextAreaElement>('#editor')?.readOnly).toBe(true);
    expect(useDocStore.getState().previewHtml).toContain('<h1>指定した文書</h1>');
});

it('stays on home and removes a deleted document from history', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await vi.waitFor(() => expect(useDocStore.getState().files).toHaveLength(2));
    api.LoadFile.mockRejectedValueOnce(new Error('missing'));
    api.GetFileList.mockResolvedValueOnce(list.slice(0, 1));
    clickRecent();
    await vi.waitFor(() => expect(document.querySelector('[data-home-status]')?.textContent).toContain('見つかりません'));
    expect(useUIStore.getState().homeVisible).toBe(true);
    expect(useDocStore.getState().currentPath).toBe('');
    expect(localStorage.getItem('karte.recentDocs')).toBe('[]');
    expect(document.querySelectorAll('#homeRecent button')).toHaveLength(0);
    vi.restoreAllMocks();
});

it('opens a recent board as read-only source in the editor', async () => {
    const boardPath = 'content/plan.board.md';
    const rawContent = '# 計画のボード';
    api.LoadBoard.mockResolvedValue({ path: boardPath, rawContent });
    api.PreviewMarkdown.mockResolvedValue('<h1>計画のボード</h1>');
    await vi.waitFor(() => expect(useDocStore.getState().files).toHaveLength(2));
    useDocStore.getState().setFiles([{ path: boardPath, title: '計画のボード' }]);
    useDocStore.getState().setCurrentPath(boardPath);
    useUIStore.getState().setHomeVisible(true);
    document.querySelector<HTMLButtonElement>(`#homeRecent [data-path="${boardPath}"]`)!.click();
    await vi.waitFor(() => expect(document.activeElement?.id).toBe('preview'));
    expect(useUIStore.getState().activeTab).toBe('editor');
    expect(document.querySelector<HTMLTextAreaElement>('#editor')).toMatchObject({ readOnly: true, value: rawContent });
    expect(useDocStore.getState().previewHtml).toContain('<h1>計画のボード</h1>');
});
