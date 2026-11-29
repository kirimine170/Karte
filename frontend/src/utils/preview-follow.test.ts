import { describe, expect, it, vi } from 'vitest';
import { PreviewFollow, followScrollTop, previewPosition, supportsPreviewFollow } from './preview-follow';

function preview(html: string, positions: number[]) {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = html;
    const scroller = doc.documentElement;
    Object.defineProperties(scroller, {
        clientHeight: { value: 300 },
        scrollHeight: { value: 1500 },
    });
    doc.body.querySelectorAll('*').forEach((element, index) => {
        vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => ({
            top: (positions[index] ?? 0) - scroller.scrollTop,
            height: 90,
        } as DOMRect));
    });
    return { doc, position: (source: string, cursor: number) => previewPosition(source, cursor, doc.body, scroller) };
}

describe('preview positions', () => {
    it('pairs blocks in order, including repeated headings and CRLF front matter', () => {
        const { position } = preview('<h2>同じ</h2><p>最初</p><h2>同じ</h2><p>次</p>', [10, 100, 600, 900]);
        const source = '---\r\ntitle: 合成\r\n---\r\n## 同じ\r\n\r\n最初\r\n\r\n同じ\r\n----\r\n\r\n次';
        expect(position(source, source.indexOf('最初'))).toBe(100);
        expect(position(source, source.lastIndexOf('同じ'))).toBe(600);
        expect(position(source, source.indexOf('次'))).toBe(900);
    });

    it('approximates the line within a multiline block', () => {
        const { position } = preview('<p>一<br>二<br>三</p>', [100]);
        expect(position('一\n二\n三', 4)).toBe(160);
    });

    it('uses heading ranges when a block does not match', () => {
        const { position } = preview('<h1>開始</h1><table></table><h1>続き</h1>', [20, 80, 620]);
        const source = '# 開始\n\n@import data.csv\n\n# 続き';
        expect(position(source, source.indexOf('@'))).toBe(320);
    });

    it('uses the line fraction when no block or heading sequence matches', () => {
        const { position } = preview('<div>独自のレイアウト</div>', []);
        expect(position('一\n二\n三', 2)).toBe(700);
    });

    it('skips PDF, board, printout and slide previews', () => {
        const { doc } = preview('', []);
        expect(supportsPreviewFollow('test.PDF', doc)).toBe(false);
        expect(supportsPreviewFollow('test.board.md', doc)).toBe(false);
        doc.documentElement.dataset.printout = 'A4';
        expect(supportsPreviewFollow('test.md', doc)).toBe(false);
        doc.documentElement.dataset.printout = 'infinite';
        expect(supportsPreviewFollow('test.md', doc)).toBe(true);
        doc.body.innerHTML = '<section class="marp-slide"></section>';
        expect(supportsPreviewFollow('test.md', doc)).toBe(false);
    });
});

describe('preview scrolling', () => {
    it('leaves the preview alone during manual scrolling and when the target is comfortably visible', () => {
        expect(followScrollTop(800, 0, 300, 1500, 500, 499)).toBeUndefined();
        expect(followScrollTop(800, 0, 300, 1500, 500, 500)).toBe(700);
        expect(followScrollTop(200, 100, 300, 1500, 0, 500)).toBeUndefined();
    });

    it('keeps manual scroll across a redraw and follows new movement after the pause', () => {
        const follow = new PreviewFollow();
        const now = vi.spyOn(performance, 'now').mockReturnValue(0);
        const bind = (restoreTop?: number) => {
            const { doc } = preview('<p>一</p><p>二</p>', [10, 1000]);
            const scroller = doc.documentElement;
            Object.defineProperty(doc, 'scrollingElement', { value: scroller });
            scroller.scrollTo = vi.fn((options?: ScrollToOptions) => {
                scroller.scrollTop = options?.top ?? 0;
            }) as typeof scroller.scrollTo;
            follow.bind(doc, restoreTop);
            return { doc, scroller };
        };
        try {
            const first = bind();
            first.scroller.scrollTop = 300;
            first.doc.dispatchEvent(new Event('scroll'));
            const second = bind(first.scroller.scrollTop);
            follow.scroll(second.doc, '一\n\n二', 3);
            expect(second.scroller.scrollTop).toBe(300);
            now.mockReturnValue(501);
            follow.scroll(second.doc, '一\n\n二', 3);
            expect(second.scroller.scrollTop).toBe(900);
            second.doc.dispatchEvent(new Event('scroll'));
            follow.scroll(second.doc, '一\n\n二', 0);
            expect(second.scroller.scrollTop).toBe(0);
        } finally {
            now.mockRestore();
        }
    });

    it('clamps jumps to the scrollable range and skips hidden or fixed views', () => {
        expect(followScrollTop(0, 300, 300, 1500, 0, 500)).toBe(0);
        expect(followScrollTop(1490, 300, 300, 1500, 0, 500)).toBe(1200);
        expect(followScrollTop(10, 0, 0, 1500, 0, 500)).toBeUndefined();
        expect(followScrollTop(10, 0, 300, 200, 0, 500)).toBeUndefined();
    });
});
