import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

export class PdfLife {
    private loading?: PDFDocumentLoadingTask;
    private doc?: PDFDocumentProxy;
    private renders = new Set<RenderTask>();
    private canvases = new Set<HTMLCanvasElement>();

    async load(task: PDFDocumentLoadingTask): Promise<PDFDocumentProxy | undefined> {
        this.loading = task;
        const doc = await task.promise;
        if (this.loading !== task) {
            await this.disposeDocument(doc);
            return;
        }
        this.loading = undefined;
        this.doc = doc;
        return doc;
    }

    canvas(parent: HTMLElement, className = ''): HTMLCanvasElement {
        const canvas = document.createElement('canvas');
        canvas.className = className;
        this.canvases.add(canvas);
        parent.append(canvas);
        return canvas;
    }

    async render(task: RenderTask): Promise<void> {
        this.renders.add(task);
        try {
            await task.promise;
        } finally {
            this.renders.delete(task);
        }
    }

    clearPages(): Promise<unknown> {
        const renders = [...this.renders];
        for (const task of renders) {
            task.cancel();
        }
        this.renders.clear();
        for (const canvas of this.canvases) {
            canvas.width = 0;
            canvas.height = 0;
            canvas.remove();
        }
        this.canvases.clear();
        return Promise.allSettled(renders.map(task => task.promise));
    }

    async close(): Promise<void> {
        const { loading, doc } = this;
        this.loading = undefined;
        this.doc = undefined;
        const settled = this.clearPages();
        if (loading) {
            await loading.destroy();
        }
        if (doc) {
            await settled;
            await this.disposeDocument(doc);
        }
    }

    private async disposeDocument(doc: PDFDocumentProxy): Promise<void> {
        try {
            await doc.cleanup();
        } finally {
            // PDF.js exposes document destruction on its loading task.
            await doc.loadingTask.destroy();
        }
    }
}
