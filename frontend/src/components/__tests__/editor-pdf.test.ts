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

describe('Editor PDF preview', () => {
    const loading = new Set<object>();
    const documents = new Set<object>();
    const renders = new Set<object>();
    const api = { GetPdfFileURL: vi.fn<(path: string) => Promise<string>>() };
    let editor: EditorLayout;
    let viewport: HTMLElement;
    let viewportHeight: number;
    let pageWidth: number;

    function open(path: string) {
        useDocStore.setState({ currentPath: path });
    }

    function mockPdf(pages: number) {
        const load = deferred<unknown>();
        const task = {
            promise: load.promise,
            destroy: vi.fn(async () => {
                loading.delete(task);
                documents.delete(doc);
            }),
        };
        const draws: { cancel: ReturnType<typeof vi.fn>; finish: () => void }[] = [];
        const doc = {
            loadingTask: task,
            numPages: pages,
            cleanup: vi.fn(async () => { expect(draws.some(draw => renders.has(draw))).toBe(false); }),
            getPage: vi.fn(async (_page: number) => ({
                getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 100 * scale }),
                render: () => {
                    const render = deferred<void>();
                    const draw = {
                        promise: render.promise,
                        cancel: vi.fn(() => {
                            renders.delete(draw);
                            render.reject(new Error('Rendering cancelled'));
                        }),
                        finish: () => {
                            renders.delete(draw);
                            render.resolve();
                        },
                    };
                    renders.add(draw);
                    draws.push(draw);
                    return draw;
                },
            })),
        };
        getDocument.mockImplementationOnce(() => {
            loading.add(task);
            return task;
        });
        return {
            task, doc, draws,
            finishLoading() {
                loading.delete(task);
                documents.add(doc);
                load.resolve(doc);
            },
            finishRendering() {
                draws.forEach(draw => draw.finish());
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
                    <div id="pdfViewModeMenu"><button data-value="scroll">スクロール</button></div>
                    <button id="pdfViewModeBtn"></button>
                    <div id="pdfCanvasContainer">
                        <div id="pdfScrollContainer"></div>
                        <div id="pdfEmpty"></div>
                    </div>
                </div>
            </div>
        `;
        viewport = document.querySelector<HTMLElement>('#pdfCanvasContainer')!;
        const scroll = document.querySelector('#pdfScrollContainer')!;
        viewportHeight = 250;
        pageWidth = 100;
        Object.defineProperties(viewport, {
            clientWidth: { get: () => pageWidth },
            clientHeight: { get: () => viewportHeight },
        });
        Object.defineProperty(scroll, 'clientWidth', { get: () => pageWidth });
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.classList.contains('pdf-page-slot')) {
                const index = Array.from(scroll.children).indexOf(this);
                return new DOMRect(0, index * 116 - viewport.scrollTop, pageWidth, 100);
            }
            return new DOMRect();
        });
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
                expect(previous.pdf.draws[0]?.cancel).toHaveBeenCalledOnce();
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
    it('renders only nearby pages of a 100-page PDF and frees old canvases', async () => {
        const pdf = mockPdf(100);
        open('book.pdf');
        await vi.waitFor(() => expect(loading.size).toBe(1));
        pdf.finishLoading();
        await vi.waitFor(() => expect(renders.size).toBe(1));
        pdf.finishRendering();
        pdf.doc.getPage.mockClear();
        const getPage = pdf.doc.getPage.getMockImplementation()!;
        const delayed = deferred<void>();
        const latePage = delayed.promise.then(() => getPage(5));
        pdf.doc.getPage.mockImplementation(page => page === 5 ? latePage : getPage(page));

        const slots = () => Array.from(document.querySelectorAll('.pdf-page-slot'));
        const drawn = () => slots().flatMap((slot, index) => slot.querySelector('canvas') ? [index + 1] : []);
        const canvases = () => [...document.querySelectorAll('canvas')];
        let peak = 0;
        const append = Element.prototype.append;
        vi.spyOn(Element.prototype, 'append').mockImplementation(function (this: Element, ...nodes) {
            append.apply(this, nodes);
            peak = Math.max(peak, canvases().length);
        });
        document.querySelector<HTMLButtonElement>('[data-value="scroll"]')!.click();
        expect(slots()).toHaveLength(100);
        expect(canvases()).toHaveLength(0);
        expect(document.querySelector('#pdfPageInfo')?.textContent).toBe('全100ページ');
        await vi.waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5]));
        expect(pdf.doc.getPage.mock.calls.flat()).toEqual([1, 2, 3, 4, 5]);
        expect(pdf.draws).toHaveLength(5); // Single page and four scroll pages so far.
        const firstCanvases = canvases();
        const firstDraws = pdf.draws.slice(1);

        const scrollTo = (page: number) => {
            viewport.scrollTop = (page - 1) * 116;
            viewport.dispatchEvent(new Event('scroll'));
        };
        viewportHeight = 400;
        scrollTo(51);
        await vi.waitFor(() => expect(drawn()).toEqual([49, 50, 51, 52, 53, 54, 55, 56]));
        expect(pdf.doc.getPage.mock.calls.flat().slice(5)).toEqual([51, 52, 53, 54, 50, 55, 49, 56]);
        firstDraws.forEach(draw => expect(draw.cancel).toHaveBeenCalledOnce());
        const drawCount = pdf.draws.length;
        delayed.resolve();
        await latePage;
        expect(pdf.draws).toHaveLength(drawCount);
        firstCanvases.forEach(canvas => {
            expect(canvas.isConnected).toBe(false);
            expect([canvas.width, canvas.height]).toEqual([0, 0]);
        });

        const retained = slots()[51]!.querySelector('canvas');
        scrollTo(52);
        await vi.waitFor(() => expect(drawn()).toEqual([50, 51, 52, 53, 54, 55, 56, 57]));
        expect(slots()[51]!.querySelector('canvas')).toBe(retained);
        expect(peak).toBe(8);

        pageWidth = 200;
        window.dispatchEvent(new Event('resize'));
        await vi.waitFor(() => expect(canvases().map(canvas => canvas.width)).toEqual(Array(8).fill(200)));
        expect(drawn()).toEqual([50, 51, 52, 53, 54, 55, 56, 57]);
        expect(viewport.scrollTop).toBe(51 * 116);
        expect(retained?.isConnected).toBe(false);

        const resized = slots()[51]!.querySelector('canvas');
        viewportHeight = 1200;
        window.dispatchEvent(new Event('resize'));
        const visiblePages = [52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62];
        await vi.waitFor(() => {
            expect(drawn()).toEqual(visiblePages);
            expect(canvases().map(canvas => canvas.width)).toEqual(Array(visiblePages.length).fill(200));
        });
        expect(slots()[51]!.querySelector('canvas')).toBe(resized);
        expect(peak).toBe(visiblePages.length);

        const lastCanvases = canvases();
        const next = mockPdf(2);
        open('next.pdf');
        expect(slots()).toHaveLength(0);
        expect(canvases()).toHaveLength(0);
        lastCanvases.forEach(canvas => expect([canvas.width, canvas.height]).toEqual([0, 0]));
        await vi.waitFor(() => expect(pdf.task.destroy).toHaveBeenCalledOnce());
        expect(renders.size).toBe(0);
        next.finishLoading();
        await vi.waitFor(() => expect(renders.size).toBe(1));
        expect(document.querySelector('#pdfPageInfo')?.textContent).toBe('1 / 2');
    });

});
