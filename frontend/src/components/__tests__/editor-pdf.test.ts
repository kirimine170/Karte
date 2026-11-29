import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorLayout } from '../editor-layout';
import { useDocStore } from '../../stores/index';
import type { WailsAppAPI } from '../../types/wails-api';

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ getDocument, GlobalWorkerOptions: {} }));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

describe('Editor PDF cleanup', () => {
    const loading = new Set<object>();
    const documents = new Set<object>();
    const renders = new Set<object>();
    const api = { GetPdfFileURL: vi.fn<(path: string) => Promise<string>>() };
    let editor: EditorLayout;

    function open(path: string) {
        useDocStore.setState({ currentPath: path });
    }

    function mockPdf(pages: number) {
        const load = deferred<unknown>();
        const render = deferred<void>();
        const task = {
            promise: load.promise,
            destroy: vi.fn(async () => {
                loading.delete(task);
                documents.delete(doc);
            }),
        };
        const draw = {
            promise: render.promise,
            cancel: vi.fn(() => {
                renders.delete(draw);
                render.reject(new Error('Rendering cancelled'));
            }),
        };
        const doc = {
            loadingTask: task,
            numPages: pages,
            cleanup: vi.fn(async () => { expect(renders.has(draw)).toBe(false); }),
            getPage: vi.fn(async () => ({
                getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 100 * scale }),
                render: () => {
                    renders.add(draw);
                    return draw;
                },
            })),
        };
        getDocument.mockImplementationOnce(() => {
            loading.add(task);
            return task;
        });
        return {
            task, doc, draw,
            finishLoading() {
                loading.delete(task);
                documents.add(doc);
                load.resolve(doc);
            },
            finishRendering() {
                renders.delete(draw);
                render.resolve();
            },
        };
    }

    beforeEach(() => {
        loading.clear();
        documents.clear();
        renders.clear();
        getDocument.mockReset();
        api.GetPdfFileURL.mockReset().mockImplementation(async path => `/${path}`);
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
            { clearRect: vi.fn() } as unknown as CanvasRenderingContext2D
        );
        document.body.innerHTML = `
            <div id="contentArea">
                <div id="pdfPane">
                    <span id="pdfPageInfo"></span>
                    <div id="pdfCanvasContainer">
                        <div id="pdfScrollContainer"></div>
                        <div id="pdfEmpty"></div>
                    </div>
                </div>
            </div>
        `;
        useDocStore.setState({ currentPath: '', previewHtml: '' });
        editor = new EditorLayout(api as unknown as WailsAppAPI);
        editor.init();
    });

    afterEach(() => {
        editor.destroy();
        vi.restoreAllMocks();
    });

    it('keeps one current document, render and canvas across 20 switches', async () => {
        let previous: { pdf: ReturnType<typeof mockPdf>; canvas: HTMLCanvasElement } | undefined;
        for (let i = 0; i <= 20; i++) {
            const pdf = mockPdf(i % 2 + 1);
            open(`file-${i}.pdf`);
            await vi.waitFor(() => {
                expect(loading.size).toBe(1);
                expect(documents.size).toBe(0);
            }, { interval: 1 });
            if (previous) {
                expect(previous.pdf.draw.cancel).toHaveBeenCalledOnce();
                expect(previous.pdf.doc.cleanup).toHaveBeenCalledOnce();
                expect(previous.pdf.task.destroy).toHaveBeenCalledOnce();
                expect(previous.canvas.isConnected).toBe(false);
                expect([previous.canvas.width, previous.canvas.height]).toEqual([0, 0]);
            }

            pdf.finishLoading();
            await vi.waitFor(() => expect(renders.size).toBe(1), { interval: 1 });
            const canvases = document.querySelectorAll('canvas');
            expect(canvases).toHaveLength(1);
            expect(documents.size).toBe(1);
            expect(loading.size).toBe(0);
            previous = { pdf, canvas: canvases[0]! };
        }

        open('notes.md');
        await vi.waitFor(() => expect(documents.size).toBe(0), { interval: 1 });
        expect(loading.size).toBe(0);
        expect(renders.size).toBe(0);
        expect(document.querySelectorAll('canvas')).toHaveLength(0);
    });

    it('ignores late URL and document results and discards completed canvases on destroy', async () => {
        const url = deferred<string>();
        api.GetPdfFileURL.mockReturnValueOnce(url.promise);
        open('slow-url.pdf');

        const stale = mockPdf(4);
        open('slow-document.pdf');
        await vi.waitFor(() => expect(loading.size).toBe(1));
        const current = mockPdf(2);
        open('current.pdf');
        expect(stale.task.destroy).toHaveBeenCalledOnce();

        await vi.waitFor(() => expect(loading.size).toBe(1));
        current.finishLoading();
        await vi.waitFor(() => expect(renders.size).toBe(1));
        current.finishRendering();
        const canvas = document.querySelector('canvas')!;
        url.resolve('/slow-url.pdf');
        stale.finishLoading();
        await vi.waitFor(() => expect(documents.size).toBe(1));
        expect(stale.doc.getPage).not.toHaveBeenCalled();
        expect(stale.doc.cleanup).toHaveBeenCalledOnce();
        expect(getDocument).toHaveBeenCalledTimes(2);
        expect(document.querySelector('#pdfPageInfo')?.textContent).toBe('1 / 2');
        expect(document.querySelector('canvas')).toBe(canvas);

        editor.destroy();
        expect(canvas.isConnected).toBe(false);
        expect([canvas.width, canvas.height]).toEqual([0, 0]);
        await vi.waitFor(() => expect(documents.size).toBe(0));
        expect(current.doc.cleanup).toHaveBeenCalledOnce();
        expect(current.task.destroy).toHaveBeenCalledOnce();
    });

    it('destroys an unfinished loading task when the editor is destroyed', async () => {
        const pdf = mockPdf(1);
        open('loading.pdf');
        await vi.waitFor(() => expect(loading.size).toBe(1));
        editor.destroy();
        expect(pdf.task.destroy).toHaveBeenCalledOnce();
        expect(loading.size).toBe(0);
        expect(document.querySelectorAll('canvas')).toHaveLength(0);
    });
});
