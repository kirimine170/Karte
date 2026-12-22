import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../app';
import { useExportStore } from '../stores/export-store';
import { Sidebar } from '../components/sidebar';
import { useDocStore } from '../stores/doc-store';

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
    beforeEach(() => {
        useDocStore.setState({ files: [] });
    });

    it('refreshes the sidebar file list when SaveFile emits file-changed', async () => {
        const handlers = new Map<string, (...args: unknown[]) => void>();
        const files = [{ path: 'content/projects/ephy/note/2026-09/new.md', title: 'New' }];
        const app = new App() as any;
        app.api = {
            GetFileList: vi.fn().mockResolvedValue(files),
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
        handlers.get('file-changed')?.('content/projects/ephy/note/2026-09/new.md');

        await vi.waitFor(() => expect(app.api.GetFileList).toHaveBeenCalledOnce());
        expect(useDocStore.getState().files).toEqual(files);
        expect(app.refreshPreview).toHaveBeenCalledOnce();
        expect(app.refreshGraph).toHaveBeenCalledOnce();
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
