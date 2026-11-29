import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CsvGallery } from '../csv-gallery';
import { ImageGallery } from '../image-gallery';
import type { WailsAppAPI } from '../../types/wails-api';

class ImageObserver {
    static current: ImageObserver;
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();

    constructor(private callback: IntersectionObserverCallback) {
        ImageObserver.current = this;
    }

    intersect(...targets: Element[]): void {
        this.callback(targets.map(target => ({ target, isIntersecting: true }) as IntersectionObserverEntry),
            this as unknown as IntersectionObserver);
    }
}

describe('gallery lifecycle', () => {
    let images: ImageGallery;
    let csvs: CsvGallery;
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;

    function drawFrame(): void {
        for (const [id, render] of Array.from(frames)) {
            frames.delete(id);
            render(0);
        }
    }

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="imageGalleryGrid"></div><div id="imageGalleryEmpty"></div>
            <div id="csvGalleryGrid"></div><div id="csvGalleryEmpty"></div>
        `;
        vi.stubGlobal('IntersectionObserver', ImageObserver);
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            frames.set(++nextFrame, callback);
            return nextFrame;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    });

    afterEach(() => {
        images?.destroy();
        csvs?.destroy();
        frames.clear();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('keeps the same listeners and cleanup functions across 100 redraws', async () => {
        const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
        const remove = vi.spyOn(HTMLElement.prototype, 'removeEventListener');
        const api = {
            GetImageList: vi.fn(async () => [{ path: 'image.png', name: 'image.png' }]),
            GetCsvList: vi.fn(async () => [{ path: 'table.csv', name: 'table.csv' }]),
            GetImageFileURL: vi.fn(async () => 'data:image/png;base64,'),
            GetImageMetadata: vi.fn(async () => ''),
            GetImageSystemMetadata: vi.fn(async () => ''),
            GetCsvFile: vi.fn(async () => [['value']]),
        } as unknown as WailsAppAPI;
        images = new ImageGallery(api);
        csvs = new CsvGallery(api);
        images.init();
        csvs.init();
        await Promise.resolve();
        drawFrame();
        const imageCleanup = [...images['unsubscribe']];
        const csvCleanup = [...csvs['unsubscribe']];
        add.mockClear();

        for (let i = 0; i < 100; i++) {
            const observer = ImageObserver.current;
            await Promise.all([images.refresh(), csvs.refresh()]);
            expect(observer.disconnect).toHaveBeenCalledOnce();
            drawFrame();
        }

        expect(add).not.toHaveBeenCalled();
        expect(images['unsubscribe']).toEqual(imageCleanup);
        expect(csvs['unsubscribe']).toEqual(csvCleanup);
        const thumbnail = document.querySelector<HTMLImageElement>('.image-thumbnail')!;
        const csvIcon = document.querySelector('.csv-icon')!;
        thumbnail.click();
        csvIcon.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(api.GetImageFileURL).toHaveBeenCalledExactlyOnceWith('image.png');
        expect(api.GetCsvFile).toHaveBeenCalledExactlyOnceWith('table.csv');
        await Promise.resolve();

        images.destroy();
        csvs.destroy();
        expect(remove).toHaveBeenCalledTimes(imageCleanup.length + csvCleanup.length);
        expect(images['unsubscribe']).toHaveLength(0);
        expect(csvs['unsubscribe']).toHaveLength(0);
        thumbnail.click();
        csvIcon.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(api.GetImageFileURL).toHaveBeenCalledTimes(1);
        expect(api.GetCsvFile).toHaveBeenCalledTimes(1);
    });

    it('cancels pending draws and queued loads while ignoring late observer and API results', async () => {
        const imageList = Array.from({ length: 40 }, (_, index) => ({ path: `${index}.png`, name: `${index}.png` }));
        const getList = vi.fn(async () => imageList);
        const finishLoads: ((url: string) => void)[] = [];
        const getURL = vi.fn(() => new Promise<string>(resolve => finishLoads.push(resolve)));
        images = new ImageGallery({ GetImageList: getList, GetImageFileURL: getURL } as unknown as WailsAppAPI);
        images.init();
        await Promise.resolve();
        drawFrame();
        const oldObserver = ImageObserver.current;
        const oldThumbnails = Array.from(document.querySelectorAll('.image-thumbnail'));
        oldObserver.intersect(...oldThumbnails);
        expect(getURL).toHaveBeenCalledTimes(6);
        expect(frames.size).toBe(1);

        await images.refresh();
        expect(oldObserver.disconnect).toHaveBeenCalledOnce();
        expect(frames.size).toBe(1);
        drawFrame();
        const observer = ImageObserver.current;
        const thumbnails = Array.from(document.querySelectorAll('.image-thumbnail'));
        observer.intersect(...thumbnails);
        expect(getURL).toHaveBeenCalledTimes(6);
        expect(images['imageLoadQueue']).toHaveLength(36);
        expect(frames.size).toBe(1);

        const pending = images.refresh();
        images.destroy();
        expect(observer.disconnect).toHaveBeenCalledOnce();
        expect(frames.size).toBe(0);
        expect(images['imageLoadQueue']).toHaveLength(0);
        observer.intersect(...thumbnails);
        finishLoads.forEach(resolve => resolve('data:image/png;base64,'));
        await pending;
        expect(ImageObserver.current).toBe(observer);
        expect(getURL).toHaveBeenCalledTimes(6);
        expect(document.querySelectorAll('.image-thumbnail')).toHaveLength(36);
        expect(document.querySelectorAll('.image-thumbnail[src]')).toHaveLength(0);
        expect(oldThumbnails.some(image => image.hasAttribute('src'))).toBe(false);
        expect(images['activeImageLoads']).toBe(0);
    });
});
