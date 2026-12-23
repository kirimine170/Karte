import { askFileName, bindFilePicker, confirmFileDelete, fileActionButtons, matchesFile, reportFileError } from './media-actions';
import { BaseComponent } from './component-base';
import type { WailsAppAPI, ImageInfo } from '../types/wails-api';
import { eventLogger } from '../utils/event-logger';
import { useUIStore } from '../stores/ui-store';
import { useModalStore } from '../stores/modal-store';

export class ImageGallery extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;
    private captureScreenBtn: HTMLButtonElement | null = null;
    private imageGalleryGrid: HTMLElement | null = null;
    private imageGalleryEmpty: HTMLElement | null = null;
    private imageGalleryRequestId = 0;
    private images: ImageInfo[] = [];
    private search: HTMLInputElement | null = null;
    private changingFile = false;
    private renderId = 0;
    private renderFrame: number | null = null;
    private imageObserver: IntersectionObserver | null = null;
    private imageLoadQueue: Array<() => Promise<void>> = [];
    private activeImageLoads = 0;
    private maxImageLoads = 6;
    private renderChunkSize = 36;

    constructor(api: WailsAppAPI) {
        super();
        this.api = api;
    }

    init(): void {
        eventLogger.log('ImageGallery', 'init');

        this.captureScreenBtn = document.getElementById('captureScreenBtn') as HTMLButtonElement;
        this.imageGalleryGrid = document.getElementById('imageGalleryGrid');
        this.imageGalleryEmpty = document.getElementById('imageGalleryEmpty');
        this.search = document.querySelector('#imageSearch');
        if (this.search) {
            this.unsubscribe.push(this.addEventListener(this.search, 'input', () => this.renderImageGallery()));
        }
        const unbindPicker = bindFilePicker('imageFilePicker',
            (name, data) => this.api.ImportImageBase64(name, data), () => this.refresh());
        if (unbindPicker) this.unsubscribe.push(unbindPicker);


        // キャプチャボタンの設定
        if (this.captureScreenBtn) {
            // ブラウザモードでは無効化
            const isBrowser = typeof window !== 'undefined' && !(window as any).go;
            if (isBrowser || !this.api.CaptureScreenInteractive) {
                this.captureScreenBtn.disabled = true;
                this.captureScreenBtn.title = 'スクリーンショットはデスクトップアプリでのみ利用できます';
            } else {
                this.unsubscribe.push(
                    this.addEventListener(this.captureScreenBtn, 'click', async () => {
                        await this.handleCaptureScreen();
                    })
                );
            }
        }

        this.setupGridListeners();

        // 初期ギャラリーの読み込み
        this.loadImageGallery();
    }

    private setupGridListeners(): void {
        const grid = this.imageGalleryGrid;
        if (!grid) return;

        this.unsubscribe.push(
            this.addEventListener(grid, 'click', (event) => {
                if (event.target instanceof HTMLButtonElement && event.target.dataset.mediaAction) {
                    const { imagePath, imageName } = event.target.closest<HTMLElement>('.image-card')?.dataset ?? {};
                    if (imagePath && imageName) void this.changeFile(event.target.dataset.mediaAction, imagePath, imageName);
                    return;
                }
                if (!(event.target instanceof HTMLImageElement)) return;
                const { imagePath, imageName } = event.target.dataset;
                if (imagePath && imageName !== undefined) {
                    void this.showImagePreview(imagePath, imageName);
                }
            }),
            this.addEventListener(grid, 'dragstart', (event) => {
                const thumbnail = event.target;
                if (!(thumbnail instanceof HTMLImageElement) || !event.dataTransfer) return;
                const { imagePath: path, imageName: name } = thumbnail.dataset;
                if (!path || !name) return;

                (window as any).currentDragImageData = { path, name };
                event.dataTransfer.effectAllowed = 'copy';
                event.dataTransfer.setData('text/plain', path);
                event.dataTransfer.setData('application/json', JSON.stringify({ path, name }));
                thumbnail.style.opacity = '0.5';
                const ui = useUIStore.getState();
                if (ui.activeTab === 'image') {
                    ui.setImageGalleryVisible(true);
                    ui.setActiveTab('editor');
                }
            }),
            this.addEventListener(grid, 'dragend', (event) => {
                if (event.target instanceof HTMLImageElement && event.target.dataset.imagePath) {
                    event.target.style.opacity = '1';
                    (window as any).currentDragImageData = null;
                }
            })
        );
    }

    private async handleCaptureScreen(): Promise<void> {
        if (!this.captureScreenBtn || this.captureScreenBtn.disabled) {
            return;
        }

        try {
            this.captureScreenBtn.disabled = true;
            eventLogger.log('ImageGallery', 'capture-screen-start');
            useUIStore.getState().setStatusMessage('スクリーンショットを取得中...', 0);

            const path = await this.api.CaptureScreenInteractive();
            if (!this.captureScreenBtn) return;

            if (path && typeof path === 'string') {
                eventLogger.log('ImageGallery', 'capture-screen-success', { path });
                useUIStore.getState().setStatusMessage('スクリーンショットを保存しました', 3000);
                await this.loadImageGallery();
            } else {
                eventLogger.log('ImageGallery', 'capture-screen-cancelled');
                useUIStore.getState().setStatusMessage('スクリーンショットがキャンセルされました', 2000);
            }
        } catch (error) {
            if (!this.captureScreenBtn) return;
            console.error('Failed to capture screenshot:', error);
            eventLogger.log('ImageGallery', 'capture-screen-error', { error: String(error) });
            const msg = (error instanceof Error && error.message) || String(error) || 'スクリーンショットに失敗しました';
            useUIStore.getState().setStatusMessage(msg, 5000);
        } finally {
            if (this.captureScreenBtn) {
                this.captureScreenBtn.disabled = false;
            }
        }
    }

    private async loadImageGallery(): Promise<void> {
        if (!this.imageGalleryGrid || !this.api.GetImageList) {
            return;
        }

        const requestId = ++this.imageGalleryRequestId;

        try {
            eventLogger.log('ImageGallery', 'load-gallery-start');
            const images = (await this.api.GetImageList()) ?? [];

            if (requestId !== this.imageGalleryRequestId) {
                // より新しいリクエストが先に完了した場合は無視
                return;
            }

            eventLogger.log('ImageGallery', 'load-gallery-success', { count: images.length });
            this.images = this.deduplicateImages(images);
            this.renderImageGallery();
        } catch (error) {
            if (requestId !== this.imageGalleryRequestId) return;
            console.error('Failed to load image gallery:', error);
            eventLogger.log('ImageGallery', 'load-gallery-error', { error: String(error) });
        }
    }

    private deduplicateImages(images: ImageInfo[]): ImageInfo[] {
        if (!Array.isArray(images)) {
            return [];
        }
        const seen = new Map<string, ImageInfo>();
        for (const image of images) {
            if (!image || !image.path) {
                continue;
            }
            if (!seen.has(image.path)) {
                seen.set(image.path, image);
            }
        }
        return Array.from(seen.values());
    }

    private renderImageGallery(): void {
        if (!this.imageGalleryGrid || !this.imageGalleryEmpty) {
            return;
        }

        this.stopRendering();
        (window as any).currentDragImageData = null;
        this.imageGalleryGrid.innerHTML = '';

        const images = this.images.filter(image => matchesFile(image.name, this.search));
        if (images.length === 0) {
            this.imageGalleryEmpty.textContent = this.search?.value.trim() ? '一致する画像がありません' : '画像がありません';
            this.imageGalleryEmpty.style.display = 'block';
            this.imageGalleryGrid.style.display = 'none';
            return;
        }

        this.imageGalleryEmpty.style.display = 'none';
        this.imageGalleryGrid.style.display = 'grid';

        const renderId = this.renderId;
        const observer = new IntersectionObserver(
            (entries) => {
                if (renderId !== this.renderId) return;
                for (const entry of entries) {
                    if (!entry.isIntersecting) {
                        continue;
                    }
                    const target = entry.target as HTMLImageElement;
                    observer.unobserve(target);
                    this.enqueueImageLoad(target, renderId);
                }
            },
            {
                root: this.imageGalleryGrid,
                rootMargin: '200px 0px',
                threshold: 0.01,
            }
        );

        this.imageObserver = observer;
        this.renderImageThumbnails(images, renderId);
    }

    private renderImageThumbnails(images: ImageInfo[], renderId: number): void {
        const grid = this.imageGalleryGrid;
        const observer = this.imageObserver;
        if (!grid || !observer) return;
        const total = images.length;
        let index = 0;

        const renderChunk = () => {
            if (renderId !== this.renderId) {
                return;
            }
            this.renderFrame = null;
            const fragment = document.createDocumentFragment();
            const end = Math.min(index + this.renderChunkSize, total);
            for (; index < end; index += 1) {
                const image = images[index];
                if (!image) continue;
                const thumbnail = this.createImageThumbnail(image);
                const card = this.createElement('figure', 'image-card');
                card.dataset.imagePath = image.path;
                card.dataset.imageName = image.name;
                card.append(thumbnail, this.createElement('figcaption', '', image.name));
                if (image.path.startsWith('data/image/')) card.append(fileActionButtons(image.name));
                fragment.appendChild(card);
                observer.observe(thumbnail);
            }
            grid.appendChild(fragment);
            if (index < total) {
                this.renderFrame = requestAnimationFrame(renderChunk);
            }
        };

        this.renderFrame = requestAnimationFrame(renderChunk);
    }

    private enqueueImageLoad(target: HTMLImageElement, renderId: number): void {
        const path = target.getAttribute('data-image-path');
        if (!path || target.dataset.loaded !== 'false') {
            return;
        }
        target.dataset.loaded = 'pending';
        this.imageLoadQueue.push(async () => {
            if (renderId !== this.renderId) {
                return;
            }
            try {
                const imageURL = await this.api.GetImageFileURL(path);
                if (renderId !== this.renderId) {
                    return;
                }
                target.src = imageURL;
                target.dataset.loaded = 'true';
            } catch (error) {
                if (renderId !== this.renderId) return;
                target.dataset.loaded = 'false';
                console.error('Failed to load image thumbnail:', path, error);
            }
        });
        this.processImageQueue();
    }

    private processImageQueue(): void {
        while (this.activeImageLoads < this.maxImageLoads && this.imageLoadQueue.length > 0) {
            const task = this.imageLoadQueue.shift();
            if (!task) {
                return;
            }
            this.activeImageLoads += 1;
            void task().finally(() => {
                this.activeImageLoads -= 1;
                this.processImageQueue();
            });
        }
    }

    private createImageThumbnail(image: ImageInfo): HTMLImageElement {
        const thumbnail = document.createElement('img');
        thumbnail.className = 'image-thumbnail';
        thumbnail.loading = 'lazy';
        thumbnail.decoding = 'async';
        thumbnail.dataset.loaded = 'false';
        thumbnail.alt = image.name;
        thumbnail.title = image.name;

        // データ属性に画像情報を保存
        thumbnail.setAttribute('data-image-path', image.path);
        thumbnail.setAttribute('data-image-name', image.name);

        thumbnail.draggable = true;

        return thumbnail;
    }

    private async changeFile(action: string, path: string, name: string): Promise<void> {
        if (this.changingFile) return;
        this.changingFile = true;
        const grid = this.imageGalleryGrid;
        grid?.setAttribute('aria-busy', 'true');
        try {
            if (action === 'rename') {
                const next = await askFileName(name);
                if (!next) return;
                await this.api.RenameImageFile(path, next);
            } else {
                if (!confirmFileDelete(name)) return;
                await this.api.DeleteImageFile(path);
            }
            await this.refresh();
        } catch (error) {
            reportFileError('画像を変更できませんでした', error);
        } finally {
            this.changingFile = false;
            grid?.removeAttribute('aria-busy');
        }
    }

    private async showImagePreview(imagePath: string, imageName: string, imageURL?: string): Promise<void> {
        try {
            let finalImageURL = imageURL;
            if (!finalImageURL) {
                finalImageURL = await this.api.GetImageFileURL(imagePath);
            }

            if (!this.imageGalleryGrid) return;
            if (!finalImageURL) {
                console.error('Failed to get image URL for:', imagePath);
                useUIStore.getState().setStatusMessage('画像のURLを取得できませんでした', 3000);
                return;
            }

            eventLogger.log('ImageGallery', 'show-image-preview', { path: imagePath, name: imageName });

            // メタデータを先に読み込み
            let metadata = '';
            try {
                metadata = await this.api.GetImageMetadata(imagePath);
            } catch (error) {
                console.error('Failed to load image metadata:', error);
                // メタデータの読み込みに失敗してもプレビューは表示する
            }
            let systemMetadata = '';
            try {
                systemMetadata = await this.api.GetImageSystemMetadata(imagePath);
            } catch (error) {
                console.error('Failed to load image system metadata:', error);
            }

            // モーダルストアを使用してプレビューを表示
            if (!this.imageGalleryGrid) return;
            const modalStore = useModalStore.getState();
            modalStore.showImagePreviewModal(imagePath, imageName, metadata, systemMetadata);
        } catch (error) {
            if (!this.imageGalleryGrid) return;
            console.error('Error showing image preview:', error);
            useUIStore.getState().setStatusMessage('画像プレビューの表示に失敗しました', 3000);
        }
    }

    // 外部からギャラリーを再読み込みするためのメソッド
    async refresh(): Promise<void> {
        await this.loadImageGallery();
    }

    private stopRendering(): void {
        this.renderId++;
        if (this.renderFrame !== null) {
            cancelAnimationFrame(this.renderFrame);
            this.renderFrame = null;
        }
        this.imageObserver?.disconnect();
        this.imageObserver = null;
        this.imageLoadQueue.length = 0;
        // 実行中の読み込みは、完了するまで同時実行数に含める。
    }

    destroy(): void {
        this.imageGalleryRequestId++;
        this.stopRendering();
        (window as any).currentDragImageData = null;
        this.imageGalleryGrid = null;
        this.imageGalleryEmpty = null;
        this.captureScreenBtn = null;
        this.unsubscribe.forEach((unsub) => unsub());
        this.unsubscribe = [];
    }
}
