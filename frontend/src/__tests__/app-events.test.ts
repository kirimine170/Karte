import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../app';
import { useExportStore } from '../stores/export-store';
import { Sidebar } from '../components/sidebar';
import { useDocStore } from '../stores/doc-store';
import { useUIStore } from '../stores/ui-store';
import { useBoardStore } from '../stores/board-store';

describe('macOS startup notice', () => {
    it.each([false, true])('shows a dismissible notice only when translocated (%s)', async (translocated) => {
        const notice = document.createElement('aside');
        notice.id = 'translocationNotice';
        notice.hidden = true;
        const close = document.createElement('button');
        notice.append(close);
        document.body.append(notice);
        try {
            const app = new App() as any;
            app.api = { IsTranslocated: vi.fn().mockResolvedValue(translocated) };
            await app.showTranslocationNotice();
            expect(notice.hidden).toBe(!translocated);
            close.click();
            expect(notice.hidden).toBe(true);
        } finally {
            notice.remove();
        }
    });
});

describe('App file events', () => {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const files = [{ path: 'content/shared/M1-test/other.md', title: 'other' }];
    let app: any;

    beforeEach(() => {
        handlers.clear();
        useDocStore.setState({ files: [], currentPath: '', hasUnsavedChanges: false, markdownContent: '' });
        useUIStore.setState({ statusMessage: '' });
        app = new App() as any;
        app.api = {
            GetFileList: vi.fn().mockResolvedValue(files),
            LoadFile: vi.fn().mockResolvedValue('from drive'),
        };
        app.components.sidebar = new Sidebar(app.api);
        app.runtime = {
            EventsOn: vi.fn((name: string, handler: (...args: unknown[]) => void) => {
                handlers.set(name, handler);
                return () => {};
            }),
        };
        app.refreshPreview = vi.fn();
        app.refreshGraph = vi.fn();
        app.setupWailsEvents();
    });

    it('refreshes the sidebar file list when SaveFile emits file-changed', async () => {
        handlers.get('file-changed')?.('content/projects/ephy/note/2026-09/new.md');

        await vi.waitFor(() => expect(app.api.GetFileList).toHaveBeenCalledOnce());
        expect(useDocStore.getState().files).toEqual(files);
        expect(app.refreshPreview).toHaveBeenCalledOnce();
        expect(app.refreshGraph).toHaveBeenCalledOnce();
        expect(app.api.LoadFile).not.toHaveBeenCalled();
    });

    it('refreshes the file list and reloads the open document after a Drive import', async () => {
        useDocStore.setState({ currentPath: 'content/shared/M1-test/other.md', markdownContent: 'old', hasUnsavedChanges: false });
        handlers.get('file-changed')?.(['content/shared/M1-test/other.md', 'content/shared/M1-test/notes.md']);

        await vi.waitFor(() => expect(app.api.LoadFile).toHaveBeenCalledWith('content/shared/M1-test/other.md'));
        expect(app.api.GetFileList).toHaveBeenCalledOnce();
        expect(useDocStore.getState().markdownContent).toBe('from drive');
        expect(useDocStore.getState().hasUnsavedChanges).toBe(false);
        expect(app.refreshPreview).not.toHaveBeenCalled();
        expect(useUIStore.getState().statusMessage).toBe('');
    });

    it('keeps unsaved edits and shows a notice when Drive changes the open document', async () => {
        useDocStore.setState({
            currentPath: 'content/shared/M1-test/other.md',
            markdownContent: 'draft',
            hasUnsavedChanges: true,
        });
        handlers.get('file-changed')?.(['content/shared/M1-test/other.md']);

        await vi.waitFor(() => expect(app.api.GetFileList).toHaveBeenCalledOnce());
        expect(app.api.LoadFile).not.toHaveBeenCalled();
        expect(useDocStore.getState().markdownContent).toBe('draft');
        expect(useDocStore.getState().hasUnsavedChanges).toBe(true);
        expect(useUIStore.getState().statusMessage).toContain('未保存の編集');
        expect(app.refreshPreview).not.toHaveBeenCalled();
    });

    it('does not apply a late reload after the user starts editing', async () => {
        let resolveLoad: (value: string) => void = () => {};
        app.api.LoadFile = vi.fn().mockImplementation(() => new Promise<string>((resolve) => {
            resolveLoad = resolve;
        }));
        useDocStore.setState({
            currentPath: 'content/shared/M1-test/other.md',
            markdownContent: 'old',
            hasUnsavedChanges: false,
            documentRevision: 3,
        });
        handlers.get('file-changed')?.(['content/shared/M1-test/other.md']);
        await vi.waitFor(() => expect(app.api.LoadFile).toHaveBeenCalledWith('content/shared/M1-test/other.md'));
        useDocStore.getState().editMarkdown('draft');
        resolveLoad('from drive');
        await vi.waitFor(() => expect(useUIStore.getState().statusMessage).toContain('未保存の編集'));
        expect(useDocStore.getState().markdownContent).toBe('draft');
        expect(useDocStore.getState().hasUnsavedChanges).toBe(true);
        expect(useDocStore.getState().currentPath).toBe('content/shared/M1-test/other.md');
    });

    it('keeps the later Drive reload when two updates arrive at once', async () => {
        const resolveLoad: Array<(value: string) => void> = [];
        app.api.LoadFile = vi.fn().mockImplementation(() => new Promise<string>((resolve) => {
            resolveLoad.push(resolve);
        }));
        useDocStore.setState({
            currentPath: 'content/shared/M1-test/other.md',
            markdownContent: 'old',
            hasUnsavedChanges: false,
            documentRevision: 3,
        });
        handlers.get('file-changed')?.(['content/shared/M1-test/other.md']);
        await vi.waitFor(() => expect(resolveLoad.length).toBe(1));
        handlers.get('file-changed')?.(['content/shared/M1-test/other.md']);
        await vi.waitFor(() => expect(resolveLoad.length).toBe(2));
        resolveLoad[0]!('first');
        resolveLoad[1]!('second');
        await vi.waitFor(() => expect(useDocStore.getState().markdownContent).toBe('second'));
        expect(useDocStore.getState().hasUnsavedChanges).toBe(false);
        expect(useUIStore.getState().statusMessage).toBe('');
    });

    it('reloads the mounted board after ボードへ戻る without replacing the source editor', async () => {
        const board = {
            path: 'content/study.board.md',
            title: '研究',
            docId: 'board:study',
            type: 'karte-board',
            version: 1,
            created: '2026-10-26',
            updated: '2026-12-04',
            tags: [],
            notes: '',
            rawContent: 'from drive',
            cards: [],
            edges: [],
            layout: { cards: {}, viewport: { x: 0, y: 0, zoom: 1 } },
        };
        app.api.LoadBoard = vi.fn().mockResolvedValue(board);
        useBoardStore.setState({ board: { ...board, rawContent: 'old board', title: '古いボード' } });
        useDocStore.setState({
            currentPath: 'content/note.md',
            markdownContent: 'source draft',
            hasUnsavedChanges: true,
        });
        handlers.get('file-changed')?.(['content/study.board.md']);
        await vi.waitFor(() => expect(app.api.LoadBoard).toHaveBeenCalledWith('content/study.board.md'));
        expect(useBoardStore.getState().board?.rawContent).toBe('from drive');
        expect(useDocStore.getState().currentPath).toBe('content/note.md');
        expect(useDocStore.getState().markdownContent).toBe('source draft');
        expect(useDocStore.getState().hasUnsavedChanges).toBe(true);
    });

    it('does not switch tabs when Drive updates the open board in the background', async () => {
        const board = {
            path: 'content/study.board.md',
            title: '研究',
            docId: 'board:study',
            type: 'karte-board',
            version: 1,
            created: '2026-10-26',
            updated: '2026-12-04',
            tags: [],
            notes: '',
            rawContent: 'from drive',
            cards: [],
            edges: [],
            layout: { cards: {}, viewport: { x: 0, y: 0, zoom: 1 } },
        };
        app.api.LoadBoard = vi.fn().mockResolvedValue(board);
        useBoardStore.setState({ board: { ...board, rawContent: 'old board' } });
        useDocStore.setState({
            currentPath: board.path,
            markdownContent: 'old board',
            hasUnsavedChanges: false,
            boardPreview: true,
        });
        useUIStore.setState({ activeTab: 'editor' });
        handlers.get('file-changed')?.([board.path]);
        await vi.waitFor(() => expect(app.api.LoadBoard).toHaveBeenCalledWith(board.path));
        expect(useUIStore.getState().activeTab).toBe('editor');
        expect(useDocStore.getState().boardPreview).toBe(true);
        expect(useDocStore.getState().markdownContent).toBe('from drive');
    });
});

describe('App PDF export events', () => {
    it('updates each progress stage and hides progress on completion', () => {
        const handlers = new Map<string, (data?: unknown) => void>();
        const app = new App() as any;
        app.api = {};
        app.runtime = {
            EventsOn: (name: string, handler: (data?: unknown) => void) => handlers.set(name, handler),
        };
        app.setupWailsEvents();
        const update = handlers.get('pdf-export-progress')!;
        const progress = () => useExportStore.getState().pdfExportProgress;
        try {
            update({ stage: 'converting-images', currentImage: 2, totalImages: 4 });
            expect(progress()).toEqual({ visible: true, progress: 35, message: '画像を変換中 (2/4)' });
            update({ stage: 'loading-webview' });
            expect(progress()).toMatchObject({ visible: true, progress: 80 });
            update({ stage: 'generating-pdf' });
            expect(progress()).toEqual({ visible: true, progress: 95, message: 'PDFを生成中…' });
            handlers.get('pdf-export-completed')!();
            expect(progress().visible).toBe(false);
        } finally {
            useExportStore.getState().hideAllProgress();
        }
    });
});
