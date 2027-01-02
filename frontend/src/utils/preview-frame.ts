import { addTimestampLinks, setupTimestampLinkHandlers } from './preview-audio';

export function writePreviewFrame(iframe: HTMLIFrameElement, html: string, signal: AbortSignal, timestamps = true): void {
    const doc = iframe.contentDocument;
    if (!doc) return;

    doc.open();
    doc.write(html);
    doc.close();

    if (timestamps) {
        if (doc.readyState === 'loading') {
            doc.addEventListener('DOMContentLoaded', () => addTimestampLinks(doc), { once: true, signal });
        } else {
            addTimestampLinks(doc);
        }
        setupTimestampLinkHandlers(iframe, signal);
    }
}
