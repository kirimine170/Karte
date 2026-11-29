import { marked } from 'marked';

const headingTags = 'h1,h2,h3,h4,h5,h6';
const blockTags = `${headingTags},p,ul,ol,pre,blockquote,table,hr`;
const blockNames = new Set(blockTags.split(','));
const manualPause = 500;

type SourceBlock = { tag: string; line: number; lastLine: number };

function sourceBlocks(source: string): SourceBlock[] {
    const frontMatter = source.match(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/)?.[0] ?? '';
    let line = frontMatter.split('\n').length - 1;
    const blocks: SourceBlock[] = [];
    for (const token of marked.lexer(source.slice(frontMatter.length))) {
        let tag = token.type;
        if (token.type === 'heading') tag = `h${token.depth}`;
        if (token.type === 'list') tag = token.ordered ? 'ol' : 'ul';
        if (token.type === 'paragraph') tag = 'p';
        if (token.type === 'code') tag = 'pre';
        if (blockNames.has(tag)) {
            const lastLine = line + token.raw.trimEnd().split('\n').length - 1;
            blocks.push({ tag, line, lastLine });
        }
        line += token.raw.split('\n').length - 1;
    }
    return blocks;
}

function precedingBlock(blocks: SourceBlock[], line: number): number {
    let index = blocks.length - 1;
    while (index >= 0 && (blocks[index]?.line ?? 0) > line) index--;
    return index;
}

export function supportsPreviewFollow(path: string, doc: Document): boolean {
    const mode = doc.documentElement?.dataset.printout?.toLowerCase();
    return !/\.(pdf|board\.md)$/i.test(path) &&
        (!mode || mode === 'infinite') && !doc.querySelector('.marp-slide');
}

export function previewPosition(content: string, cursor: number, root: HTMLElement, scroller: HTMLElement): number {
    const source = content.replace(/\r\n?/g, '\n');
    const line = content.slice(0, cursor).split(/\r\n?|\n/).length - 1;
    const lastLine = source.split('\n').length - 1;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const blocks = sourceBlocks(source);
    // Only use pairs when the element sequence agrees. Imports and custom layouts can change it.
    const elements = Array.from(root.querySelectorAll(blockTags))
        .filter(element => !element.parentElement?.closest(blockTags));
    const matches = (source: SourceBlock[], rendered: Element[]) =>
        source.length > 0 && source.length === rendered.length &&
        source.every((block, index) => block.tag === rendered[index]?.localName);
    const position = (element: Element) => element.getBoundingClientRect().top + scroller.scrollTop;
    if (matches(blocks, elements)) {
        const index = Math.max(0, precedingBlock(blocks, line));
        const block = blocks[index];
        const element = elements[index];
        if (block && element) {
            const rect = element.getBoundingClientRect();
            const lines = block.lastLine - block.line + 1;
            const offset = Math.max(0, Math.min(line, block.lastLine) - block.line);
            return rect.top + scroller.scrollTop + (offset ? rect.height * offset / lines : 0);
        }
    }

    const headings = blocks.filter(block => /^h[1-6]$/.test(block.tag));
    const renderedHeadings = elements.filter(element => element.matches(headingTags));
    if (matches(headings, renderedHeadings)) {
        const index = precedingBlock(headings, line);
        const startLine = headings[index]?.line ?? 0;
        const endLine = headings[index + 1]?.line ?? lastLine;
        const startHeading = renderedHeadings[index];
        const endHeading = renderedHeadings[index + 1];
        const start = startHeading ? position(startHeading) : 0;
        const end = endHeading ? position(endHeading) : scroller.scrollHeight;
        return start + (end - start) * (line - startLine) / Math.max(1, endLine - startLine);
    }

    // Convert the fraction of source lines to a position in the scrollable range.
    return maxScroll * line / Math.max(1, lastLine) + scroller.clientHeight / 3;
}

export function followScrollTop(
    position: number, current: number, viewport: number, height: number, manualUntil: number, now: number,
): number | undefined {
    if (now < manualUntil || viewport <= 0) return;
    if (position >= current + viewport * 0.15 && position <= current + viewport * 0.85) return;
    const next = Math.max(0, Math.min(height - viewport, position - viewport / 3));
    if (Math.abs(next - current) >= 1) return next;
}

export class PreviewFollow {
    private timer?: number;
    private frame?: number;
    private manualUntil = 0;
    private scrollTop = 0;

    schedule(run: () => void): void {
        this.cancel();
        this.timer = window.setTimeout(() => {
            this.frame = requestAnimationFrame(run);
        }, 140);
    }

    cancel(): void {
        window.clearTimeout(this.timer);
        if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    }

    reset(): void {
        this.cancel();
        this.manualUntil = 0;
    }

    bind(doc: Document, restoreTop?: number, signal?: AbortSignal): void {
        const scroller = doc.scrollingElement as HTMLElement | null;
        if (!scroller) return;
        if (restoreTop !== undefined) scroller.scrollTo({ top: restoreTop, behavior: 'instant' });
        this.scrollTop = scroller.scrollTop;
        const pause = () => {
            this.manualUntil = performance.now() + manualPause;
        };
        doc.addEventListener('wheel', pause, { passive: true, signal });
        doc.addEventListener('touchmove', pause, { passive: true, signal });
        doc.addEventListener('scroll', () => {
            if (scroller.scrollTop !== this.scrollTop) pause();
            this.scrollTop = scroller.scrollTop;
        }, { passive: true, signal });
    }

    scroll(doc: Document, content: string, cursor: number): void {
        const scroller = doc.scrollingElement as HTMLElement | null;
        if (!scroller || !doc.body) return;
        const position = previewPosition(content, cursor, doc.body, scroller);
        const top = followScrollTop(position, scroller.scrollTop, scroller.clientHeight,
            scroller.scrollHeight, this.manualUntil, performance.now());
        if (top === undefined) return;
        scroller.scrollTo({ top, behavior: 'instant' });
        this.scrollTop = scroller.scrollTop;
    }
}
