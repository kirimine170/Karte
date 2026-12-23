import { shallow } from 'zustand/vanilla/shallow';
import { BaseComponent } from './component-base';
import { useUIStore, useDocStore, useASRStore, useOverlayStore } from '../stores/index';
import type { WailsAppAPI } from '../types/wails-api';
import { eventLogger } from '../utils/event-logger';
import { convertClipboardTableToMarkdown, formatMarkdownImage, getClipboardImages, readBase64 } from '../utils/editor-paste';
import { updateDocumentPreview } from '../utils/preview-renderer';
import { getThemeVariablesCSS, injectCustomCSS } from '../utils/custom-css';
import { writePreviewFrame } from '../utils/preview-frame';
import { isInboxMessagePath, sanitizeUntrustedPreviewHtml } from '../utils/untrusted-html';
import { PreviewFollow, supportsPreviewFollow } from '../utils/preview-follow';
import { setupPreviewLinks, scrollToPreviewHeading, missingDocumentMessage, type PreviewLinks } from '../utils/preview-links';
import { updateAudioPlayerFromContent } from '../utils/preview-audio';
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PdfLife } from './pdf-life';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_SCROLL_BUFFER = 2;
const PDF_CANVAS_LIMIT = 8;

export class EditorLayout extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;

    // DOM要素
    private editor: HTMLTextAreaElement | null = null;
    private preview: HTMLIFrameElement | null = null;
    private previewBody: HTMLElement | null = null;
    private previewFollow = new PreviewFollow();
    private previewPath?: string;
    private previewSource?: string;
    private previewRequest = 0;
    private renderedRevision = -1;
    private previewPending = false;
    private cursorOffset?: number;
    private previewDropTarget: HTMLElement | null = null;
    private previewDropHandlersBound = false;
    private previewDropDoc: Document | null = null;
    private previewDrop: AbortController | null = null;
    private previewFrame: AbortController | null = null;
    private previewDragDepth = 0;
    private lastPreviewDropTs = 0;
    private recordingBtn: HTMLButtonElement | null = null;
    private recordingBtnFooter: HTMLButtonElement | null = null;
    private recordingIndicator: HTMLElement | null = null;
    private recordingIndicatorFooter: HTMLElement | null = null;
    private micLevelFill: HTMLElement | null = null;
    private micLevelFillFooter: HTMLElement | null = null;
    private audioPlayerContainer: HTMLElement | null = null;
    private audioPlayer: HTMLAudioElement | null = null;
    private realtimeTranscript: HTMLElement | null = null;
    private realtimeTranscriptContent: HTMLElement | null = null;
    private pdfPane: HTMLElement | null = null;
    private lastPath = '';
    private pdfDoc: PDFDocumentProxy | null = null;
    private pdfLife = new PdfLife();
    private pdfLoadRequestId = 0;
    private pdfPageCount = 0;
    private pdfViewMode: 'single' | 'spread' | 'scroll' = 'single';
    private pdfCoverEnabled = true;
    private pdfBinding: 'rtl' | 'ltr' = 'ltr';
    private pdfPageNumber = 1;
    private pdfSpreadIndex = 0;
    private pdfRenderRequestId = 0;
    private pdfCanvasContainer: HTMLElement | null = null;
    private pdfScrollContainer: HTMLElement | null = null;
    private pdfSlots: HTMLElement[] = [];
    private pdfScrollCanvases = new Map<number, HTMLCanvasElement>();
    private pdfPageRatios = new Map<number, number>();
    private pdfScrollWidth = 0;
    private pdfScrollFrame?: number;
    private pdfScrollObserver?: ResizeObserver;
    private pdfEmpty: HTMLElement | null = null;
    private pdfPageInfo: HTMLElement | null = null;
    private pdfPrevBtn: HTMLButtonElement | null = null;
    private pdfNextBtn: HTMLButtonElement | null = null;
    private pdfViewModeBtn: HTMLButtonElement | null = null;
    private pdfViewModeMenu: HTMLElement | null = null;
    private pdfCoverToggle: HTMLInputElement | null = null;
    private pdfBindingBtn: HTMLButtonElement | null = null;
    private pdfBindingMenu: HTMLElement | null = null;

    constructor(api: WailsAppAPI, parent?: HTMLElement, private previewLinks?: PreviewLinks) {
        super(parent);
        this.api = api;
    }

    init(): void {
        eventLogger.log('EditorLayout', 'init');

        const contentArea = document.getElementById('contentArea');
        if (!contentArea) {
            console.error('EditorLayout: #contentArea element not found');
            return;
        }
        this.element = contentArea as HTMLElement;

        // DOM要素の取得
        this.editor = document.getElementById('editor') as HTMLTextAreaElement;
        this.preview = document.getElementById('preview') as HTMLIFrameElement;
        this.previewBody = document.querySelector('.preview-pane-body') as HTMLElement;
        this.previewDropTarget = document.getElementById('previewDropTarget');
        this.recordingBtn = document.querySelector('.tabs #recordingBtn') as HTMLButtonElement;
        this.recordingBtnFooter = document.getElementById('recordingBtnFooter') as HTMLButtonElement;
        this.recordingIndicator = document.getElementById('recordingIndicator');
        this.recordingIndicatorFooter = document.getElementById('recordingIndicatorFooter');
        this.micLevelFill = document.getElementById('micLevelFill');
        this.micLevelFillFooter = document.getElementById('micLevelFillFooter');
        this.audioPlayerContainer = document.getElementById('audioPlayerContainer');
        this.audioPlayer = document.getElementById('audioPlayer') as HTMLAudioElement;
        this.realtimeTranscript = document.getElementById('realtimeTranscript');
        this.realtimeTranscriptContent = document.getElementById('realtimeTranscriptContent');
        this.pdfPane = document.getElementById('pdfPane');
        this.pdfCanvasContainer = document.getElementById('pdfCanvasContainer');
        this.pdfScrollContainer = document.getElementById('pdfScrollContainer');
        this.pdfEmpty = document.getElementById('pdfEmpty');
        this.pdfPageInfo = document.getElementById('pdfPageInfo');
        this.pdfPrevBtn = document.getElementById('pdfPrevBtn') as HTMLButtonElement;
        this.pdfNextBtn = document.getElementById('pdfNextBtn') as HTMLButtonElement;
        this.pdfViewModeBtn = document.getElementById('pdfViewModeBtn') as HTMLButtonElement;
        this.pdfViewModeMenu = document.getElementById('pdfViewModeMenu');
        this.pdfCoverToggle = document.getElementById('pdfCoverToggle') as HTMLInputElement;
        this.pdfBindingBtn = document.getElementById('pdfBindingBtn') as HTMLButtonElement;
        this.pdfBindingMenu = document.getElementById('pdfBindingMenu');

        // イベントリスナーの設定
        this.setupEventListeners();
        this.setupPreviewDropHandlers();

        // 状態の購読
        this.subscribeToStores();

        // 初期状態の反映
        this.updateUI();
    }

    private setupEventListeners(): void {
        const docStore = useDocStore.getState();

        // エディタの入力イベント
        if (this.editor) {
            this.unsubscribe.push(
                this.addEventListener(this.editor, 'input', (e) => {
                    const target = e.target as HTMLTextAreaElement;
                    if (target.readOnly) return;
                    const content = target.value;
                    eventLogger.log('EditorLayout', 'editor-input', { contentLength: content.length });
                    docStore.editMarkdown(content);
                    this.updatePreview();
                })
            );
        }

        if (this.editor) {
            this.unsubscribe.push(this.addEventListener(this.editor, 'paste', (event) => this.handlePaste(event)));
            for (const event of ['selectionchange', 'select', 'keyup', 'click'] as const) {
                const editor = this.editor;
                const onCursor = () => {
                    if (document.activeElement !== editor) return;
                    const offset = this.getCursorOffset(editor);
                    if (offset === this.cursorOffset) return;
                    this.cursorOffset = offset;
                    this.schedulePreviewFollow();
                };
                editor.addEventListener(event, onCursor);
                this.unsubscribe.push(() => editor.removeEventListener(event, onCursor));
            }
            this.unsubscribe.push(
                this.addEventListener(this.editor, 'dragover', (e) => {
                    const data = e.dataTransfer;
                    if (!data) return;
                    const types = Array.from(data.types);
                    if (types.includes('application/json') || types.includes('text/plain') ||
                        (types.includes('Files') && this.hasEditableDocument())) {
                        e.preventDefault();
                        data.dropEffect = 'copy';
                    }
                })
            );

            this.unsubscribe.push(
                this.addEventListener(this.editor, 'drop', (e) => {
                    e.preventDefault();
                    const files: File[] = [];
                    const remainingFiles: File[] = [];
                    for (const file of Array.from(e.dataTransfer?.files ?? [])) {
                        (/\.(png|jpe?g|gif|webp|csv)$/i.test(file.name) ? files : remainingFiles).push(file);
                    }
                    if (files.length && this.hasEditableDocument()) {
                        e.stopPropagation();
                        this.previewDragDepth = 0;
                        this.previewBody?.classList.remove('preview-drop-active');
                        useOverlayStore.getState().hideDropOverlay();
                        void this.importEditorFiles(files.map((file) => ({ file, name: file.name })), false);
                        if (remainingFiles.length) {
                            window.dispatchEvent(new CustomEvent('karte-file-drop', { detail: { files: remainingFiles } }));
                        }
                        return;
                    }

                    const jsonData = e.dataTransfer?.getData('application/json');
                    if (jsonData) {
                        try {
                            const payload = JSON.parse(jsonData) as { type?: string; path?: string; name?: string };
                            if (payload.type === 'csv' && payload.path) {
                                this.insertCsvAtCursor(payload.path);
                                return;
                            }
                            if (payload.path) {
                                const name = payload.name || this.getNameFromPath(payload.path);
                                this.insertImageAtCursor(payload.path, name);
                            }
                        } catch (error) {
                            console.error('Failed to parse drag data:', error);
                        }
                        return;
                    }

                    const path = e.dataTransfer?.getData('text/plain');
                    if (path) {
                        const csvItem = document.querySelector(`.csv-item[data-csv-path="${path}"]`);
                        if (csvItem) {
                            this.insertCsvAtCursor(path);
                            return;
                        }
                        const imageItem = document.querySelector(`.image-thumbnail[data-image-path="${path}"]`);
                        if (imageItem) {
                            const name = imageItem.getAttribute('data-image-name') || this.getNameFromPath(path);
                            this.insertImageAtCursor(path, name);
                        }
                    }
                })
            );
        }

        if (this.pdfCanvasContainer) {
            this.unsubscribe.push(
                this.addEventListener(this.pdfCanvasContainer, 'scroll', () => this.schedulePdfScroll()),
                this.addEventListener(this.pdfCanvasContainer, 'dragover', (e) => {
                    e.preventDefault();
                    useOverlayStore.getState().showDropOverlay();
                })
            );
            this.unsubscribe.push(
                this.addEventListener(this.pdfCanvasContainer, 'dragleave', () => {
                    useOverlayStore.getState().hideDropOverlay();
                })
            );
            this.unsubscribe.push(
                this.addEventListener(this.pdfCanvasContainer, 'drop', (e) => {
                    e.preventDefault();
                    useOverlayStore.getState().hideDropOverlay();
                    const files = Array.from(e.dataTransfer?.files || []);
                    if (files.length === 0) {
                        return;
                    }
                    window.dispatchEvent(new CustomEvent('karte-file-drop', { detail: { files } }));
                })
            );
        }

        if (this.pdfPrevBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.pdfPrevBtn, 'click', () => {
                    this.handlePdfArrow('left');
                })
            );
        }

        if (this.pdfNextBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.pdfNextBtn, 'click', () => {
                    this.handlePdfArrow('right');
                })
            );
        }

        if (this.pdfViewModeBtn && this.pdfViewModeMenu) {
            this.unsubscribe.push(
                this.addEventListener(this.pdfViewModeBtn, 'click', (e) => {
                    e.stopPropagation();
                    this.togglePdfSelect(this.pdfViewModeBtn);
                })
            );

            this.unsubscribe.push(
                this.addEventListener(this.pdfViewModeMenu, 'click', (e) => {
                    const target = e.target as HTMLElement;
                    if (target instanceof HTMLButtonElement) {
                        const value = target.dataset.value;
                        if (value === 'spread') {
                            this.pdfViewMode = 'spread';
                        } else if (value === 'scroll') {
                            this.pdfViewMode = 'scroll';
                        } else {
                            this.pdfViewMode = 'single';
                        }
                        this.syncPdfPagingFromModeChange();
                        this.renderPdfPages();
                        this.updatePdfControlsState();
                        this.updatePdfSelectLabels();
                        this.closePdfSelects();
                    }
                })
            );
        }

        if (this.pdfCoverToggle) {
            this.unsubscribe.push(
                this.addEventListener(this.pdfCoverToggle, 'change', (e) => {
                    const target = e.target as HTMLInputElement;
                    this.pdfCoverEnabled = target.checked;
                    this.syncPdfPagingFromModeChange();
                    this.renderPdfPages();
                    this.updatePdfControlsState();
                })
            );
        }

        if (this.pdfBindingBtn && this.pdfBindingMenu) {
            this.unsubscribe.push(
                this.addEventListener(this.pdfBindingBtn, 'click', (e) => {
                    e.stopPropagation();
                    this.togglePdfSelect(this.pdfBindingBtn);
                })
            );
            this.unsubscribe.push(
                this.addEventListener(this.pdfBindingMenu, 'click', (e) => {
                    const target = e.target as HTMLElement;
                    if (target instanceof HTMLButtonElement) {
                        const value = target.dataset.value;
                        this.pdfBinding = value === 'ltr' ? 'ltr' : 'rtl';
                        this.renderPdfPages();
                        this.updatePdfSelectLabels();
                        this.closePdfSelects();
                    }
                })
            );
        }

        this.unsubscribe.push(
            this.addEventListener(window, 'resize', () => {
                if (this.pdfPane && this.pdfPane.style.display !== 'none') {
                    this.renderPdfPages();
                }
            })
        );

        this.unsubscribe.push(
            this.addEventListener(document, 'click', () => {
                this.closePdfSelects();
            })
        );

        this.unsubscribe.push(
            this.addEventListener(window, 'karte-timestamp-click', (event) => {
                const detail = (event as CustomEvent<{ timestamp: number }>).detail;
                const timestamp = detail?.timestamp;
                if (!this.audioPlayer || typeof timestamp !== 'number' || Number.isNaN(timestamp)) {
                    return;
                }
                this.audioPlayer.currentTime = timestamp;
                if (this.audioPlayer.paused) {
                    this.audioPlayer.play().catch((error) => {
                        console.error('Failed to play audio:', error);
                    });
                }
            })
        );

        // 録音ボタン（タブ内）
        if (this.recordingBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.recordingBtn, 'click', async () => {
                    await this.toggleRecording();
                })
            );
        }

        // 録音ボタン（フッター）
        if (this.recordingBtnFooter) {
            this.unsubscribe.push(
                this.addEventListener(this.recordingBtnFooter, 'click', async () => {
                    await this.toggleRecording();
                })
            );
        }

        // キーボードショートカット（Ctrl/Cmd+S）
        const keydownHandler = async (e: KeyboardEvent) => {
            if (useUIStore.getState().activeTab === 'accounting') return;
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                eventLogger.log('EditorLayout', 'keyboard-shortcut-save');
                await this.handleSave();
                return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const active = document.activeElement;
                if (
                    active instanceof HTMLInputElement ||
                    active instanceof HTMLTextAreaElement ||
                    (active instanceof HTMLElement && active.isContentEditable)
                ) {
                    return;
                }
                if (!this.pdfDoc || !this.pdfPane || this.pdfPane.style.display === 'none') {
                    return;
                }
                e.preventDefault();
                this.handlePdfArrow(e.key === 'ArrowLeft' ? 'left' : 'right');
            }
        };
        document.addEventListener('keydown', keydownHandler);
        this.unsubscribe.push(() => {
            document.removeEventListener('keydown', keydownHandler);
        });
    }

    private subscribeToStores(): void {
        const previewStatus = document.getElementById('previewStatus');
        this.unsubscribe.push(
            useUIStore.subscribe((state, previous) => {
                this.updateLayout(state);
                if (state.theme !== previous.theme) {
                    const doc = this.preview?.contentDocument;
                    const style = doc?.getElementById('karte-custom-css');
                    if (doc && style?.textContent) {
                        doc.documentElement.dataset.theme = state.theme;
                        style.textContent = style.textContent.replace(/^:root\{[^}]*\}/, getThemeVariablesCSS());
                    }
                }
                if (state.activeTab !== previous.activeTab) this.previewFollow.cancel();
                if (previewStatus && state.statusMessage !== previous.statusMessage) {
                    previewStatus.textContent = state.statusMessage === missingDocumentMessage ? state.statusMessage : '';
                }
            })
        );

        // Doc Store - マークダウンコンテンツ
        this.unsubscribe.push(
            useDocStore.subscribe(
                ({ currentPath, markdownContent, previewHtml, previewRevision, files, boardPreview }) =>
                    ({ currentPath, markdownContent, previewHtml, previewRevision, files, boardPreview }),
                (state) => {
                    if (state.currentPath !== this.lastPath) {
                        this.lastPath = state.currentPath;
                        this.previewRequest++;
                        this.previewPending = false;
                        this.previewPath = undefined;
                        this.cursorOffset = undefined;
                        this.previewFollow.reset();
                        this.previewFrame?.abort();
                        const isPdf = state.currentPath.toLowerCase().endsWith('.pdf');
                        this.setPdfMode(isPdf);
                        if (isPdf) {
                            this.updatePdfPreview(state.currentPath);
                        } else {
                            this.clearPdf();
                        }
                    }
                    this.setEditorReadOnly(state.currentPath, state.files);
                    if (this.editor && this.editor.value !== state.markdownContent) {
                        this.editor.value = state.markdownContent;
                    }
                    if (state.previewHtml && !state.currentPath.toLowerCase().endsWith('.pdf')) {
                        this.renderPreview(state);
                        this.updateAudioPlayer(state.markdownContent);
                    } else if (!state.previewHtml) {
                        this.previewPath = undefined;
                        this.previewFollow.cancel();
                    }
                },
                { equalityFn: shallow },
            )
        );

        const footer = document.getElementById('editorFooter');
        // ASR Store - 録音状態
        this.unsubscribe.push(
            useASRStore.subscribe((state) => {
                if (footer) footer.hidden = !state.status.initialized && !state.isRecording;
                this.updateRecordingUI(state.isRecording, state.micLevel, state.realtimeTranscript);
            })
        );
    }

    private updateUI(): void {
        const uiStore = useUIStore.getState();
        const docStore = useDocStore.getState();

        this.lastPath = docStore.currentPath;
        const isPdf = docStore.currentPath.toLowerCase().endsWith('.pdf');
        this.setPdfMode(isPdf);
        this.setEditorReadOnly(docStore.currentPath, docStore.files);
        if (isPdf && docStore.currentPath) {
            this.updatePdfPreview(docStore.currentPath);
        }
        if (this.pdfCoverToggle) {
            this.pdfCoverToggle.checked = this.pdfCoverEnabled;
        }
        this.updatePdfSelectLabels();
        this.updatePdfControlsState();
        this.updateLayout(uiStore);
        if (this.editor) {
            this.editor.value = docStore.markdownContent;
        }
        this.renderPreview(docStore);
    }

    private updateLayout(uiState: ReturnType<typeof useUIStore.getState>): void {
        if (!this.element) return;

        const contentArea = this.element as HTMLElement;
        const mainContainer = document.getElementById('mainContainer');
        const galleryArea = document.getElementById('galleryArea');
        const imageGallery = document.getElementById('imageGalleryContainer');
        const csvGallery = document.getElementById('csvGalleryContainer');

        if (mainContainer) {
            this.toggleClass(mainContainer, 'workspace-mode', uiState.workspaceMode);
        }
        this.toggleClass(contentArea, 'workspace-mode', uiState.workspaceMode);
        this.toggleClass(contentArea, 'accounting-mode', uiState.activeTab === 'accounting');
        if (mainContainer) this.toggleClass(mainContainer, 'accounting-mode', uiState.activeTab === 'accounting');

        // まず、galleryAreaの表示/非表示を決定
        const shouldShowGalleryArea = uiState.imageGalleryVisible || uiState.csvGalleryVisible;

        // 現在のgalleryAreaの表示状態を確認
        const currentGalleryAreaVisible = galleryArea ? galleryArea.style.display !== 'none' : false;

        if (galleryArea) {
            if (shouldShowGalleryArea) {
                // galleryAreaを先に表示（これがないと子要素が表示されない）
                if (!currentGalleryAreaVisible) {
                    contentArea.classList.remove('gallery-hidden');
                    galleryArea.style.display = 'flex';
                    eventLogger.log('EditorLayout', 'gallery-area-show', {
                        imageGalleryVisible: uiState.imageGalleryVisible,
                        csvGalleryVisible: uiState.csvGalleryVisible
                    });
                }
            } else {
                // 両方非表示の場合は、galleryAreaも非表示
                if (currentGalleryAreaVisible) {
                    contentArea.classList.add('gallery-hidden');
                    galleryArea.style.display = 'none';
                    eventLogger.log('EditorLayout', 'gallery-area-hide', {
                        imageGalleryVisible: uiState.imageGalleryVisible,
                        csvGalleryVisible: uiState.csvGalleryVisible
                    });
                }
            }
        }

        // 個別のギャラリーの表示/非表示（galleryAreaが表示されている状態で制御）
        if (imageGallery) {
            const currentImageGalleryVisible = imageGallery.style.display !== 'none';
            if (uiState.imageGalleryVisible) {
                if (!currentImageGalleryVisible) {
                    contentArea.classList.remove('image-gallery-hidden');
                    imageGallery.style.display = 'flex';
                    eventLogger.log('EditorLayout', 'image-gallery-show');
                }
            } else {
                if (currentImageGalleryVisible) {
                    contentArea.classList.add('image-gallery-hidden');
                    imageGallery.style.display = 'none';
                    eventLogger.log('EditorLayout', 'image-gallery-hide');
                }
            }
        }

        if (csvGallery) {
            const currentCsvGalleryVisible = csvGallery.style.display !== 'none';
            if (uiState.csvGalleryVisible) {
                if (!currentCsvGalleryVisible) {
                    contentArea.classList.remove('csv-gallery-hidden');
                    csvGallery.style.display = 'flex';
                    eventLogger.log('EditorLayout', 'csv-gallery-show');
                }
            } else {
                if (currentCsvGalleryVisible) {
                    contentArea.classList.add('csv-gallery-hidden');
                    csvGallery.style.display = 'none';
                    eventLogger.log('EditorLayout', 'csv-gallery-hide');
                }
            }
        }

        eventLogger.log('EditorLayout', 'layout-update', {
            imageGalleryVisible: uiState.imageGalleryVisible,
            csvGalleryVisible: uiState.csvGalleryVisible,
            galleryAreaVisible: shouldShowGalleryArea
        });
    }

    private async updatePreview(): Promise<void> {
        const currentPath = useDocStore.getState().currentPath;
        const normalizedPath = currentPath.toLowerCase();
        if (normalizedPath.endsWith('.pdf') || normalizedPath.endsWith('.board.md')) {
            return;
        }
        const request = ++this.previewRequest;
        this.previewPending = true;
        this.previewFollow.cancel();
        try {
            const committed = await updateDocumentPreview(this.api, {
                isCurrent: () => request === this.previewRequest,
            });
            if (!committed || request !== this.previewRequest) return;
            this.previewPending = false;
            this.schedulePreviewFollow();
        } catch (error) {
            console.error('Failed to update preview:', error);
        } finally {
            if (request === this.previewRequest) this.previewPending = false;
        }
    }

    private getCursorOffset(editor: HTMLTextAreaElement): number {
        return editor.selectionDirection === 'backward' ? editor.selectionStart : editor.selectionEnd;
    }

    private schedulePreviewFollow(): void {
        if (this.previewPending) return;
        this.previewFollow.schedule(() => {
            const editor = this.editor;
            const doc = this.preview?.contentDocument;
            const path = useDocStore.getState().currentPath;
            if (!editor || !doc || this.previewPath !== path || this.previewSource !== editor.value ||
                useUIStore.getState().activeTab !== 'editor' || !supportsPreviewFollow(path, doc)) return;
            this.previewFollow.scroll(doc, editor.value, this.getCursorOffset(editor));
        });
    }

    private renderPreview(state: Pick<ReturnType<typeof useDocStore.getState>,
        'currentPath' | 'markdownContent' | 'previewHtml' | 'previewRevision' | 'boardPreview'>): void {
        const path = state.currentPath;
        const normalizedPath = path.toLowerCase();
        if (!this.preview?.contentDocument || !state.previewHtml || state.previewRevision <= this.renderedRevision ||
            normalizedPath.endsWith('.pdf') || (normalizedPath.endsWith('.board.md') && !state.boardPreview)) return;

        this.renderedRevision = state.previewRevision;
        const previousDoc = this.preview.contentDocument;
        const restoreTop = this.previewPath === path && previousDoc && supportsPreviewFollow(path, previousDoc)
            ? previousDoc.scrollingElement?.scrollTop : undefined;
        this.previewFrame?.abort();
        const PreviewAbort = this.preview.contentDocument.defaultView?.AbortController ?? AbortController;
        this.previewFrame = new PreviewAbort();
        this.previewDrop?.abort();
        this.previewDropDoc = null;
        const { signal } = this.previewFrame;
        const previewHtml = isInboxMessagePath(path)
            ? injectCustomCSS(sanitizeUntrustedPreviewHtml(state.previewHtml), '', useUIStore.getState().theme)
            : state.previewHtml;
        writePreviewFrame(this.preview, previewHtml, signal);
        const doc = this.preview.contentDocument;
        this.previewPath = doc ? path : undefined;
        // Textarea values and selection offsets use LF, even when the file does not.
        this.previewSource = state.markdownContent.replace(/\r\n?/g, '\n');
        if (doc && supportsPreviewFollow(path, doc)) this.previewFollow.bind(doc, restoreTop, signal);
        if (doc && this.previewLinks) {
            setupPreviewLinks(doc, path, this.previewLinks, signal);
        }
        this.setupPreviewDropHandlers();
    }

    scrollPreviewToHeading(heading: string): void {
        const doc = this.preview?.contentDocument;
        if (doc) scrollToPreviewHeading(doc, heading);
    }

    private setupPreviewDropHandlers(): void {
        if (!this.preview) {
            return;
        }

        if (!this.previewDropHandlersBound) {
            this.previewDropHandlersBound = true;
            this.unsubscribe.push(
                this.addEventListener(this.preview, 'load', () => this.setupPreviewDropHandlersInternal()),
                this.addEventListener(this.preview, 'dragover', (e) => this.handlePreviewDragOver(e)),
                this.addEventListener(this.preview, 'drop', (e) => this.handlePreviewDrop(e, 'iframe-element'))
            );
            if (this.previewBody) {
                this.unsubscribe.push(
                    this.addEventListener(this.previewBody, 'dragover', (e) => this.handlePreviewDragOver(e)),
                    this.addEventListener(this.previewBody, 'drop', (e) => this.handlePreviewDrop(e, 'iframe-element'))
                );
            }
            this.bindPreviewDragState();
        }

        if (this.preview.contentDocument || this.preview.contentWindow?.document) {
            this.setupPreviewDropHandlersInternal();
        }
    }

    private setupPreviewDropHandlersInternal(): void {
        const iframeDoc = this.preview?.contentDocument || this.preview?.contentWindow?.document;
        if (iframeDoc === this.previewDropDoc) return;

        this.previewDrop?.abort();
        this.previewDrop = null;
        this.previewDropDoc = iframeDoc ?? null;
        if (!iframeDoc) return;

        const PreviewAbort = iframeDoc.defaultView?.AbortController ?? AbortController;
        this.previewDrop = new PreviewAbort();
        const { signal } = this.previewDrop;
        iframeDoc.addEventListener('dragover', (e) => this.handlePreviewDragOver(e), { signal });
        iframeDoc.addEventListener('drop', (e) => this.handlePreviewDrop(e, 'iframe-doc'), { signal });
    }

    private setEditorReadOnly(path: string, files: ReturnType<typeof useDocStore.getState>['files']): void {
        if (!this.editor) {
            return;
        }
        const readOnly = /\.(board\.md|pdf)$/i.test(path)
            || files.some((file) => file.path === path && file.readOnly === true);
        this.editor.readOnly = readOnly;
        this.editor.classList.toggle('board-source-readonly', readOnly);
    }

    private updateAudioPlayer(content: string): void {
        updateAudioPlayerFromContent(this.api, content, this.audioPlayerContainer, this.audioPlayer).catch((error) => {
            console.error('Failed to update audio player:', error);
        });
    }

    private clearPdf(): void {
        this.pdfLoadRequestId++;
        this.pdfRenderRequestId++;
        this.clearPdfScroll();
        this.pdfPageRatios.clear();
        this.pdfDoc = null;
        this.pdfPageCount = 0;
        this.updatePdfPageInfo('');
        this.updatePdfControlsState();
        void this.pdfLife.close().catch(error => console.error('Failed to close PDF:', error));
    }

    private async updatePdfPreview(path: string): Promise<void> {
        if (!this.pdfCanvasContainer) {
            return;
        }
        this.clearPdf();
        const requestId = this.pdfLoadRequestId;
        this.showPdfEmpty('PDFを読み込み中...');
        try {
            const pdfUrl = await this.api.GetPdfFileURL(path);
            if (requestId !== this.pdfLoadRequestId) {
                return;
            }
            const doc = await this.pdfLife.load(getDocument({
                url: new URL(pdfUrl, window.location.href).toString(),
                cMapUrl: '/pdfjs/cmaps/',
                cMapPacked: true,
                standardFontDataUrl: '/pdfjs/standard_fonts/',
            }));
            if (!doc || requestId !== this.pdfLoadRequestId) {
                return;
            }
            this.pdfDoc = doc;
            this.pdfPageCount = doc.numPages;
            this.pdfPageNumber = 1;
            this.pdfSpreadIndex = 0;
            this.pdfViewMode = this.pdfPageCount <= 1 ? 'scroll' : 'single';
            this.syncPdfPagingFromModeChange();
            this.updatePdfSelectLabels();
            this.updatePdfControlsState();
            this.renderPdfPages();
        } catch (error) {
            if (requestId === this.pdfLoadRequestId) {
                this.clearPdf();
                console.error('Failed to load PDF:', error);
                this.showPdfEmpty('PDFの読み込みに失敗しました');
            }
        }
    }

    private renderPdfPages(): void {
        const container = this.pdfCanvasContainer;
        if (!this.pdfDoc || !container) {
            return;
        }

        const isSingle = this.pdfViewMode === 'single';
        const isScroll = this.pdfViewMode === 'scroll';
        if (isScroll && this.pdfSlots.length) {
            this.schedulePdfScroll();
            return;
        }

        const requestId = ++this.pdfRenderRequestId;
        this.clearPdfScroll();
        void this.pdfLife.clearPages();
        const isCoverOnly = this.pdfViewMode === 'spread' && this.pdfCoverEnabled && this.pdfSpreadIndex === 0;
        container.classList.toggle('single', isSingle);
        container.classList.toggle('scroll', isScroll);
        container.classList.toggle('cover-only', isCoverOnly);
        this.hidePdfEmpty();

        if (isScroll) {
            this.setupPdfScroll(container);
        } else {
            void this.renderPagedPdf(requestId, container, isSingle, isCoverOnly).catch(error => {
                if (requestId === this.pdfRenderRequestId) {
                    this.showPdfRenderError(error);
                }
            });
        }
    }

    private setupPdfScroll(container: HTMLElement): void {
        const scroll = this.pdfScrollContainer;
        if (!scroll) {
            return;
        }
        this.pdfSlots = Array.from({ length: this.pdfPageCount }, (_, index) => {
            const slot = document.createElement('div');
            slot.className = 'pdf-page-slot';
            const ratio = this.pdfPageRatios.get(index + 1);
            if (ratio !== undefined) {
                slot.style.aspectRatio = String(ratio);
            }
            scroll.append(slot);
            return slot;
        });
        container.scrollTop = 0;
        this.updatePdfPageInfo(`全${this.pdfPageCount}ページ`);
        if (typeof ResizeObserver !== 'undefined') {
            this.pdfScrollObserver = new ResizeObserver(() => this.schedulePdfScroll());
            this.pdfScrollObserver.observe(container);
        }
        this.schedulePdfScroll();
    }

    private clearPdfScroll(): void {
        if (this.pdfScrollFrame !== undefined) {
            cancelAnimationFrame(this.pdfScrollFrame);
            this.pdfScrollFrame = undefined;
        }
        this.pdfScrollObserver?.disconnect();
        this.pdfScrollObserver = undefined;
        for (const page of this.pdfScrollCanvases.keys()) {
            this.releasePdfScrollPage(page);
        }
        this.pdfSlots.forEach(slot => slot.remove());
        this.pdfSlots = [];
        this.pdfScrollWidth = 0;
    }

    private schedulePdfScroll(): void {
        if (!this.pdfSlots.length || this.pdfScrollFrame !== undefined) {
            return;
        }
        this.pdfScrollFrame = requestAnimationFrame(() => {
            this.pdfScrollFrame = undefined;
            this.renderPdfScroll();
        });
    }

    private renderPdfScroll(): void {
        const container = this.pdfCanvasContainer;
        const width = this.pdfScrollContainer?.clientWidth ?? 0;
        if (!container || !this.pdfSlots.length || width <= 0 || container.clientHeight <= 0) {
            return;
        }
        if (width !== this.pdfScrollWidth) {
            this.pdfScrollWidth = width;
            for (const page of this.pdfScrollCanvases.keys()) {
                this.releasePdfScrollPage(page);
            }
        }

        const top = container.getBoundingClientRect().top + container.clientTop;
        const bottom = top + container.clientHeight;
        // Find the first slot in view without measuring every page on scroll.
        let first = 0;
        let end = this.pdfSlots.length - 1;
        while (first < end) {
            const middle = Math.floor((first + end) / 2);
            if (this.pdfSlots[middle]!.getBoundingClientRect().bottom <= top) {
                first = middle + 1;
            } else {
                end = middle;
            }
        }
        let last = first;
        while (last + 1 < this.pdfSlots.length
            && this.pdfSlots[last + 1]!.getBoundingClientRect().top < bottom) {
            last++;
        }

        const start = Math.max(0, first - PDF_SCROLL_BUFFER);
        end = Math.min(this.pdfSlots.length - 1, last + PDF_SCROLL_BUFFER);
        const pages: number[] = [];
        for (let index = first; index <= last; index++) {
            pages.push(index + 1);
        }
        for (let distance = 1; distance <= PDF_SCROLL_BUFFER; distance++) {
            if (first - distance >= start) {
                pages.push(first - distance + 1);
            }
            if (last + distance <= end) {
                pages.push(last + distance + 1);
            }
        }
        const visibleCount = last - first + 1;
        const wanted = new Set(pages.slice(0, Math.max(visibleCount, PDF_CANVAS_LIMIT)));

        for (const page of this.pdfScrollCanvases.keys()) {
            if (!wanted.has(page)) {
                this.releasePdfScrollPage(page);
            }
        }

        const requestId = this.pdfRenderRequestId;
        for (const page of wanted) {
            if (this.pdfScrollCanvases.has(page)) {
                continue;
            }
            const slot = this.pdfSlots[page - 1]!;
            const canvas = this.pdfLife.canvas(slot, 'pdf-scroll-canvas');
            this.pdfScrollCanvases.set(page, canvas);
            const isCurrent = () => this.pdfScrollCanvases.get(page) === canvas;
            void this.renderPdfPageToCanvas(page, canvas, width, Infinity, requestId, isCurrent, ratio => {
                if (this.pdfPageRatios.get(page) !== ratio) {
                    this.pdfPageRatios.set(page, ratio);
                    slot.style.aspectRatio = String(ratio);
                    this.schedulePdfScroll();
                }
            }).catch(error => {
                if (isCurrent()) {
                    this.showPdfRenderError(error);
                }
            });
        }
    }

    private releasePdfScrollPage(page: number): void {
        const canvas = this.pdfScrollCanvases.get(page)!;
        this.pdfScrollCanvases.delete(page);
        this.pdfLife.release(canvas);
    }

    private showPdfRenderError(error: unknown): void {
        this.clearPdfScroll();
        void this.pdfLife.clearPages();
        console.error('Failed to render PDF:', error);
        this.showPdfEmpty('PDFの表示に失敗しました');
    }

    private async renderPagedPdf(requestId: number, container: HTMLElement, single: boolean, cover: boolean): Promise<void> {
        let pages: number[];
        if (single) {
            this.pdfPageNumber = Math.min(Math.max(1, this.pdfPageNumber), this.pdfPageCount);
            pages = [this.pdfPageNumber];
        } else if (cover) {
            pages = [1];
        } else {
            const start = this.pdfCoverEnabled
                ? 2 + (this.pdfSpreadIndex - 1) * 2
                : 1 + this.pdfSpreadIndex * 2;
            const { leftPage, rightPage } = this.getSpreadPages(start);
            pages = [leftPage, rightPage].filter(page => page !== null);
        }

        const width = container.clientWidth / (single ? 1 : 2);
        const height = container.clientHeight;
        this.updatePdfPageInfo(`${pages.join('-')} / ${this.pdfPageCount}`);
        for (const page of pages) {
            if (requestId !== this.pdfRenderRequestId) {
                return;
            }
            const canvas = this.pdfLife.canvas(container);
            if (cover) {
                canvas.style.gridColumn = this.pdfBinding === 'rtl' ? '1' : '2';
            }
            await this.renderPdfPageToCanvas(page, canvas, width, height, requestId);
        }
    }

    private getSpreadPages(startPage: number): { leftPage: number | null; rightPage: number | null } {
        const pageA = startPage;
        const pageB = startPage + 1 <= this.pdfPageCount ? startPage + 1 : null;

        if (!pageB) {
            if (this.pdfBinding === 'rtl') {
                return { leftPage: null, rightPage: pageA };
            }
            return { leftPage: pageA, rightPage: null };
        }

        const oddPage = pageA % 2 === 1 ? pageA : pageB;
        const evenPage = pageA % 2 === 0 ? pageA : pageB;

        if (this.pdfBinding === 'rtl') {
            return { leftPage: evenPage, rightPage: oddPage };
        }
        return { leftPage: oddPage, rightPage: evenPage };
    }

    private async renderPdfPageToCanvas(
        pageNumber: number,
        canvas: HTMLCanvasElement,
        maxWidth: number,
        maxHeight: number,
        requestId: number,
        isCurrent = () => true,
        onRatio?: (ratio: number) => void
    ): Promise<void> {
        if (!this.pdfDoc) {
            return;
        }
        const page = await this.pdfDoc.getPage(pageNumber);
        if (requestId !== this.pdfRenderRequestId || !isCurrent()) {
            return;
        }
        const viewport = page.getViewport({ scale: 1 });
        onRatio?.(viewport.width / viewport.height);
        const scale = Math.min(maxWidth / viewport.width, maxHeight / viewport.height);
        const scaledViewport = page.getViewport({ scale: Math.max(scale, 0.1) });
        canvas.width = Math.floor(scaledViewport.width);
        canvas.height = Math.floor(scaledViewport.height);
        const context = canvas.getContext('2d');
        if (!context) {
            return;
        }
        context.clearRect(0, 0, canvas.width, canvas.height);
        await this.pdfLife.render(canvas, page.render({ canvas, canvasContext: context, viewport: scaledViewport }));
    }

    private handlePdfArrow(direction: 'left' | 'right'): void {
        if (this.pdfViewMode === 'scroll') {
            return;
        }
        const shouldGoNext =
            this.pdfViewMode === 'single' ? direction === 'right' : this.pdfBinding === 'rtl' ? direction === 'left' : direction === 'right';
        if (shouldGoNext) {
            this.goToNextPdfPage();
        } else {
            this.goToPreviousPdfPage();
        }
    }

    private goToPreviousPdfPage(): void {
        if (!this.pdfDoc) {
            return;
        }
        if (this.pdfViewMode === 'scroll') {
            return;
        }
        if (this.pdfViewMode === 'single') {
            this.pdfPageNumber = Math.max(1, this.pdfPageNumber - 1);
        } else {
            if (this.pdfCoverEnabled && this.pdfSpreadIndex === 0) {
                return;
            }
            this.pdfSpreadIndex = Math.max(0, this.pdfSpreadIndex - 1);
        }
        this.renderPdfPages();
    }

    private goToNextPdfPage(): void {
        if (!this.pdfDoc) {
            return;
        }
        if (this.pdfViewMode === 'scroll') {
            return;
        }
        if (this.pdfViewMode === 'single') {
            this.pdfPageNumber = Math.min(this.pdfPageCount, this.pdfPageNumber + 1);
        } else {
            const maxIndex = this.getMaxSpreadIndex();
            if (this.pdfSpreadIndex < maxIndex) {
                this.pdfSpreadIndex += 1;
            }
        }
        this.renderPdfPages();
    }

    private getMaxSpreadIndex(): number {
        if (!this.pdfDoc) {
            return 0;
        }
        if (this.pdfCoverEnabled) {
            const remaining = Math.max(0, this.pdfPageCount - 1);
            return Math.ceil(remaining / 2);
        }
        return Math.max(0, Math.ceil(this.pdfPageCount / 2) - 1);
    }

    private syncPdfPagingFromModeChange(): void {
        if (this.pdfViewMode === 'scroll') {
            return;
        }
        if (this.pdfViewMode === 'single') {
            const current = this.getCurrentSpreadPrimaryPage();
            this.pdfPageNumber = current || 1;
            return;
        }

        if (this.pdfCoverEnabled && this.pdfPageNumber === 1) {
            this.pdfSpreadIndex = 0;
            return;
        }

        const startPage = Math.max(this.pdfCoverEnabled ? 2 : 1, this.pdfPageNumber);
        this.pdfSpreadIndex = this.pdfCoverEnabled
            ? Math.floor((startPage - 2) / 2) + 1
            : Math.floor((startPage - 1) / 2);

        const maxIndex = this.getMaxSpreadIndex();
        if (this.pdfSpreadIndex > maxIndex) {
            this.pdfSpreadIndex = maxIndex;
        }
    }

    private getCurrentSpreadPrimaryPage(): number | null {
        if (this.pdfViewMode === 'single') {
            return this.pdfPageNumber;
        }
        if (this.pdfCoverEnabled && this.pdfSpreadIndex === 0) {
            return 1;
        }
        const startPage = this.pdfCoverEnabled
            ? 2 + (this.pdfSpreadIndex - 1) * 2
            : 1 + this.pdfSpreadIndex * 2;
        return Math.min(startPage, this.pdfPageCount);
    }

    private togglePdfSelect(trigger: HTMLButtonElement): void {
        const wrapper = trigger.closest('.pdf-select');
        if (!wrapper) {
            return;
        }
        const isOpen = wrapper.classList.contains('open');
        this.closePdfSelects();
        if (!isOpen) {
            wrapper.classList.add('open');
        }
    }

    private closePdfSelects(): void {
        document.querySelectorAll('.pdf-select.open').forEach((element) => {
            element.classList.remove('open');
        });
    }

    private updatePdfSelectLabels(): void {
        if (this.pdfViewModeBtn) {
            const label =
                this.pdfViewMode === 'spread'
                    ? '見開き'
                    : this.pdfViewMode === 'scroll'
                      ? 'スクロール'
                      : '単ページ';
            this.pdfViewModeBtn.textContent = label;
        }
        if (this.pdfBindingBtn) {
            this.pdfBindingBtn.textContent = this.pdfBinding === 'ltr' ? '左開き' : '右開き';
        }
    }

    private updatePdfPageInfo(label: string): void {
        if (this.pdfPageInfo) {
            this.pdfPageInfo.textContent = label;
        }
    }

    private updatePdfControlsState(): void {
        const hasPdf = !!this.pdfDoc;
        const isScroll = this.pdfViewMode === 'scroll';
        const isSpread = this.pdfViewMode === 'spread';

        if (this.pdfPrevBtn) {
            this.pdfPrevBtn.disabled = !hasPdf || isScroll || this.pdfPageCount <= 1;
        }
        if (this.pdfNextBtn) {
            this.pdfNextBtn.disabled = !hasPdf || isScroll || this.pdfPageCount <= 1;
        }
        if (this.pdfCoverToggle) {
            this.pdfCoverToggle.disabled = !hasPdf || !isSpread;
        }
        if (this.pdfViewModeBtn) {
            this.pdfViewModeBtn.disabled = !hasPdf;
        }
        if (this.pdfBindingBtn) {
            this.pdfBindingBtn.disabled = !hasPdf || !isSpread;
        }
    }

    private showPdfEmpty(message: string): void {
        if (this.pdfEmpty) {
            this.pdfEmpty.textContent = message;
            this.pdfEmpty.style.display = 'block';
        }
    }

    private hidePdfEmpty(): void {
        if (this.pdfEmpty) {
            this.pdfEmpty.style.display = 'none';
        }
    }

    private setPdfMode(isPdf: boolean): void {
        if (!this.element) {
            return;
        }
        this.element.classList.toggle('pdf-mode', isPdf);
        if (this.pdfPane) {
            this.pdfPane.style.display = isPdf ? 'flex' : 'none';
        }
    }

    private updateRecordingUI(isRecording: boolean, micLevel: number, transcript: { partial: string; final: string[] }): void {
        // タブ内の録音ボタン
        if (this.recordingBtn) {
            if (isRecording) {
                this.recordingBtn.classList.add('recording');
                const label = this.recordingBtn.querySelector('.recording-label');
                if (label) label.textContent = '録音中';
            } else {
                this.recordingBtn.classList.remove('recording');
                const label = this.recordingBtn.querySelector('.recording-label');
                if (label) label.textContent = '録音';
            }
        }

        // フッターの録音ボタン
        if (this.recordingBtnFooter) {
            if (isRecording) {
                this.recordingBtnFooter.classList.add('recording');
                const label = this.recordingBtnFooter.querySelector('span:last-child');
                if (label) label.textContent = '録音中';
            } else {
                this.recordingBtnFooter.classList.remove('recording');
                const label = this.recordingBtnFooter.querySelector('span:last-child');
                if (label) label.textContent = '録音';
            }
        }

        if (this.recordingIndicator) {
            this.recordingIndicator.style.display = isRecording ? 'flex' : 'none';
        }

        if (this.recordingIndicatorFooter) {
            this.recordingIndicatorFooter.style.display = isRecording ? 'flex' : 'none';
        }

        if (this.micLevelFill) {
            this.micLevelFill.style.width = `${micLevel}%`;
        }

        if (this.micLevelFillFooter) {
            this.micLevelFillFooter.style.width = `${micLevel}%`;
        }

        if (this.realtimeTranscript) {
            this.realtimeTranscript.style.display = isRecording ? 'flex' : 'none';
        }

        if (this.realtimeTranscriptContent) {
            const finalText = transcript.final.join('\n');
            const partialText = transcript.partial ? `<div class="transcript-partial">${transcript.partial}</div>` : '';
            this.realtimeTranscriptContent.innerHTML = finalText + partialText;
        }
    }

    private hasEditableDocument(): boolean {
        const { currentPath } = useDocStore.getState();
        return !!this.editor && !this.editor.readOnly && /\.(md|markdown)$/i.test(currentPath);
    }

    private handlePaste(event: ClipboardEvent): void {
        const data = event.clipboardData;
        const editor = this.editor;
        if (!editor || !data || !this.hasEditableDocument()) return;

        const images = getClipboardImages(data);
        if (images.length) {
            event.preventDefault();
            void this.importEditorFiles(images, true);
            return;
        }

        const table = convertClipboardTableToMarkdown({
            html: data.getData('text/html'),
            text: data.getData('text/plain'),
        });
        if (!table) return;

        event.preventDefault();
        const { selectionStart: start, selectionEnd: end, value } = editor;
        const before = value.slice(0, start);
        const after = value.slice(end);
        const leading = before ? (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') : '';
        const trailing = after ? (after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n') : '';
        this.replaceEditorRange(editor, leading + table + trailing, start, end);
        useUIStore.getState().setStatusMessage('表をMarkdown形式で貼り付けました', 2000);
    }

    private async importEditorFiles(files: { file: File; name: string }[], paste: boolean): Promise<void> {
        const editor = this.editor;
        if (!editor) return;
        const { selectionStart: startOffset, selectionEnd: endOffset, value: startValue } = editor;
        const { currentPath: startPath, documentRevision } = useDocStore.getState();
        const status = useUIStore.getState().setStatusMessage;
        const snippets: string[] = [];
        let failed = false;
        status(paste ? '画像を取り込み中…' : 'ファイルを取り込み中…');

        for (const { file, name } of files) {
            try {
                const source = paste ? undefined : (file as File & { path?: string }).path;
                if (!paste && /\.csv$/i.test(name)) {
                    const path = source ? await this.api.ImportCsvFile(source)
                        : await this.api.ImportCsvBase64(name, await readBase64(file));
                    snippets.push('@import(type="csv", path="' + path + '")');
                } else {
                    const path = source ? await this.api.ImportImageFile(source)
                        : await this.api.ImportImageBase64(name, await readBase64(file));
                    snippets.push(formatMarkdownImage(path, name));
                }
            } catch (error) {
                console.error('Editor file import failed:', error);
                failed = true;
            }
        }

        const current = useDocStore.getState();
        if (snippets.length) {
            if (this.editor !== editor || editor.readOnly || current.currentPath !== startPath) {
                status('ファイルはギャラリーに保存しました。文書には挿入できませんでした', 4000);
                return;
            }
            const { selectionStart, selectionEnd, value } = editor;
            const replaceSelection = paste && current.documentRevision === documentRevision &&
                value === startValue && selectionStart === startOffset && selectionEnd === endOffset;
            const end = paste ? selectionEnd : selectionStart;
            const start = replaceSelection ? selectionStart : end;
            let markdown = snippets.join('\n');
            if (markdown.startsWith('@import(') && start > 0 && value[start - 1] !== '\n') markdown = '\n' + markdown;
            if (snippets[snippets.length - 1]?.startsWith('@import(') && value[end] !== '\n') markdown += '\n';
            this.replaceEditorRange(editor, markdown, start, end);
        }
        status(failed ? '取り込めなかったファイルがあります' : paste ? '画像を貼り付けました' : 'ファイルを挿入しました', 3000);
    }

    private replaceEditorRange(editor: HTMLTextAreaElement, markdown: string, start: number, end: number): void {
        editor.setRangeText(markdown, start, end, 'end');
        useDocStore.getState().editMarkdown(editor.value);
        void this.updatePreview();
    }

    private insertCsvAtCursor(path: string): void {
        if (!this.editor || this.editor.readOnly) {
            return;
        }

        const cursorPos = this.editor.selectionStart ?? this.editor.value.length;
        const csvMarkdown = `@import(type="csv", path="${path}")\n`;
        const currentValue = this.editor.value;
        const nextValue = currentValue.slice(0, cursorPos) + csvMarkdown + currentValue.slice(cursorPos);
        this.editor.value = nextValue;
        const nextCursor = cursorPos + csvMarkdown.length;
        this.editor.setSelectionRange(nextCursor, nextCursor);

        useDocStore.getState().editMarkdown(nextValue);
        this.updatePreview();
    }

    private insertCsvAfterElement(path: string, element: Element): void {
        if (!this.editor || this.editor.readOnly) {
            return;
        }
        const markdownContent = this.editor.value;
        const position = this.findMarkdownPositionFromElement(element, markdownContent);
        const csvMarkdown = `\n\n@import(type="csv", path="${path}")\n`;
        const insertAt = position === -1 ? markdownContent.length : position;
        const nextValue = markdownContent.slice(0, insertAt) + csvMarkdown + markdownContent.slice(insertAt);
        this.editor.value = nextValue;
        const nextCursor = insertAt + csvMarkdown.length;
        this.editor.setSelectionRange(nextCursor, nextCursor);
        this.editor.focus();

        useDocStore.getState().editMarkdown(nextValue);
        this.updatePreview();
    }

    private insertImageAtCursor(path: string, name: string): void {
        if (!this.editor || this.editor.readOnly) {
            return;
        }
        const cursorPos = this.editor.selectionStart ?? this.editor.value.length;
        const nameWithoutExt = name.replace(/\.[^/.]+$/, '');
        const imageMarkdown = `![${nameWithoutExt}](${path} "${name}")`;
        const currentValue = this.editor.value;
        const nextValue = currentValue.slice(0, cursorPos) + imageMarkdown + currentValue.slice(cursorPos);
        this.editor.value = nextValue;
        const nextCursor = cursorPos + imageMarkdown.length;
        this.editor.setSelectionRange(nextCursor, nextCursor);

        useDocStore.getState().editMarkdown(nextValue);
        this.updatePreview();
    }

    private async insertImageAfterElement(path: string, name: string, element: Element): Promise<void> {
        if (!this.editor || this.editor.readOnly) {
            return;
        }
        const markdownContent = this.editor.value;
        const position = this.findMarkdownPositionFromElement(element, markdownContent);
        const nameWithoutExt = name.replace(/\.[^/.]+$/, '');
        const imageMarkdown = `\n\n![${nameWithoutExt}](${path} "${name}")\n`;
        const insertAt = position === -1 ? markdownContent.length : position;
        const nextValue = markdownContent.slice(0, insertAt) + imageMarkdown + markdownContent.slice(insertAt);
        this.editor.value = nextValue;

        const nextCursor = insertAt + imageMarkdown.length;
        this.editor.setSelectionRange(nextCursor, nextCursor);
        this.editor.focus();

        useDocStore.getState().editMarkdown(nextValue);
        this.updatePreview();
    }

    private findMarkdownPositionFromElement(element: Element, markdownContent: string): number {
        if (!element || !markdownContent) {
            return -1;
        }

        let currentElement: Element | null = element;
        let attempts = 0;
        const maxAttempts = 10;

        while (currentElement && attempts < maxAttempts) {
            if (currentElement.tagName && /^H[1-6]$/.test(currentElement.tagName)) {
                const level = parseInt(currentElement.tagName.charAt(1), 10);
                const headingText = currentElement.textContent?.trim();
                if (headingText) {
                    const escapedText = headingText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const headingPattern = new RegExp(`^#{${level}}\\s+${escapedText}`, 'm');
                    const match = markdownContent.match(headingPattern);
                    if (match) {
                        const headingEnd = markdownContent.indexOf('\n', match.index + match[0].length);
                        return headingEnd !== -1 ? headingEnd : markdownContent.length;
                    }
                }
            }

            if (currentElement.tagName === 'P' || currentElement.tagName === 'DIV') {
                const elementText = currentElement.textContent?.trim();
                if (elementText) {
                    const searchText = elementText.substring(0, Math.min(100, elementText.length));
                    const escapedSearch = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const regex = new RegExp(escapedSearch.replace(/\s+/g, '\\s+'), 'm');
                    const match = markdownContent.match(regex);
                    if (match) {
                        const lineEnd = markdownContent.indexOf('\n', match.index);
                        return lineEnd !== -1 ? lineEnd : markdownContent.length;
                    }
                }
            }

            if (currentElement.tagName === 'LI') {
                const itemText = currentElement.textContent?.trim();
                if (itemText) {
                    const escapedText = itemText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const listPattern = new RegExp(`^[\\s\\-*+\\d\\.]+\\s+${escapedText.substring(0, 50)}`, 'm');
                    const match = markdownContent.match(listPattern);
                    if (match) {
                        const lineEnd = markdownContent.indexOf('\n', match.index);
                        return lineEnd !== -1 ? lineEnd : markdownContent.length;
                    }
                }
            }

            currentElement = currentElement.parentElement;
            attempts += 1;
        }

        return markdownContent.length;
    }

    private getNameFromPath(path: string): string {
        const name = path.split('/').pop();
        return name || 'image';
    }

    private handlePreviewDragOver(event: DragEvent): void {
        const types = Array.from(event.dataTransfer?.types || []);
        if (types.includes('Files') || types.includes('application/json') || types.includes('text/plain')) {
            event.preventDefault();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = 'copy';
            }
        }
    }

    private async handlePreviewDrop(
        event: DragEvent,
        source: 'iframe-doc' | 'iframe-element'
    ): Promise<void> {
        const now = Date.now();
        if (now - this.lastPreviewDropTs < 150) {
            return;
        }
        this.lastPreviewDropTs = now;
        event.preventDefault();
        event.stopPropagation();

        const files = Array.from(event.dataTransfer?.files || []);
        if (files.length > 0) {
            window.dispatchEvent(new CustomEvent('karte-file-drop', { detail: { files } }));
            return;
        }

        const dragItem =
            this.getDragItemFromDataTransfer(event.dataTransfer) ??
            this.getDragItemFromGlobals() ??
            this.getDragItemFromDom();
        if (!dragItem) {
            console.error('Failed to get item data from drag');
            return;
        }
        this.clearGlobalDragData();

        const iframeDoc = this.preview?.contentDocument || this.preview?.contentWindow?.document;
        if (!iframeDoc || !this.preview) {
            if (dragItem.type === 'csv') {
                this.insertCsvAtCursor(dragItem.path);
            } else {
                this.insertImageAtCursor(dragItem.path, dragItem.name);
            }
            return;
        }

        try {
            let element: Element | null = null;
            if (source === 'iframe-doc') {
                element = iframeDoc.elementFromPoint(event.clientX, event.clientY);
            } else {
                const rect = this.preview.getBoundingClientRect();
                element = iframeDoc.elementFromPoint(event.clientX - rect.left, event.clientY - rect.top);
            }

            if (dragItem.type === 'csv') {
                if (element) {
                    this.insertCsvAfterElement(dragItem.path, element);
                } else {
                    this.insertCsvAtCursor(dragItem.path);
                }
                return;
            }

            if (element) {
                await this.insertImageAfterElement(dragItem.path, dragItem.name, element);
            } else {
                this.insertImageAtCursor(dragItem.path, dragItem.name);
            }
        } catch (error) {
            console.error('Failed to handle drop in preview:', error);
        }
    }

    private getDragItemFromDataTransfer(
        dataTransfer: DataTransfer | null
    ): { type: 'csv' | 'image'; path: string; name: string } | null {
        if (!dataTransfer) {
            return null;
        }
        const json = dataTransfer.getData('application/json');
        if (json) {
            try {
                const payload = JSON.parse(json) as { type?: string; path?: string; name?: string };
                if (payload.type === 'csv' && payload.path) {
                    return { type: 'csv', path: payload.path, name: payload.name || this.getNameFromPath(payload.path) };
                }
                if (payload.path) {
                    return { type: 'image', path: payload.path, name: payload.name || this.getNameFromPath(payload.path) };
                }
            } catch (error) {
                console.error('Failed to parse drag data:', error);
            }
        }
        const text = dataTransfer.getData('text/plain');
        if (text) {
            const isCsv = text.toLowerCase().endsWith('.csv');
            if (isCsv) {
                return { type: 'csv', path: text, name: this.getNameFromPath(text) };
            }
            return { type: 'image', path: text, name: this.getNameFromPath(text) };
        }
        return null;
    }

    private bindPreviewDragState(): void {
        if (!this.previewBody) {
            return;
        }

        const isPotentialDrag = (event: DragEvent): boolean => {
            const types = Array.from(event.dataTransfer?.types || []);
            return types.length === 0 || types.includes('Files') || types.includes('application/json') || types.includes('text/plain');
        };

        const show = () => {
            if (!this.previewBody) {
                return;
            }
            this.previewBody.classList.add('preview-drop-active');
        };

        const hide = () => {
            if (!this.previewBody) {
                return;
            }
            this.previewBody.classList.remove('preview-drop-active');
        };

        const onDragEnter = (event: DragEvent) => {
            if (!isPotentialDrag(event)) {
                return;
            }
            this.previewDragDepth += 1;
            show();
        };

        const onDragLeave = (event: DragEvent) => {
            if (!isPotentialDrag(event)) {
                return;
            }
            this.previewDragDepth = Math.max(0, this.previewDragDepth - 1);
            if (this.previewDragDepth === 0) {
                hide();
            }
        };

        const onDrop = (event: DragEvent) => {
            if (!isPotentialDrag(event)) {
                return;
            }
            this.previewDragDepth = 0;
            hide();
        };

        window.addEventListener('dragenter', onDragEnter);
        window.addEventListener('dragleave', onDragLeave);
        window.addEventListener('drop', onDrop);
        window.addEventListener('dragend', onDrop);

        this.unsubscribe.push(() => {
            window.removeEventListener('dragenter', onDragEnter);
            window.removeEventListener('dragleave', onDragLeave);
            window.removeEventListener('drop', onDrop);
            window.removeEventListener('dragend', onDrop);
        });
    }

    private getDragItemFromGlobals(): { type: 'csv' | 'image'; path: string; name: string } | null {
        const win = window as any;
        if (win.currentDragCsvData?.path && win.currentDragCsvData?.name) {
            return { type: 'csv', path: win.currentDragCsvData.path, name: win.currentDragCsvData.name };
        }
        if (win.currentDragImageData?.path && win.currentDragImageData?.name) {
            return { type: 'image', path: win.currentDragImageData.path, name: win.currentDragImageData.name };
        }
        return null;
    }

    private getDragItemFromDom(): { type: 'csv' | 'image'; path: string; name: string } | null {
        const csvSource = document.querySelector('.csv-item[style*="opacity: 0.5"]');
        if (csvSource) {
            const path = csvSource.getAttribute('data-csv-path') || '';
            const name = csvSource.getAttribute('data-csv-name') || this.getNameFromPath(path);
            if (path) {
                return { type: 'csv', path, name };
            }
        }
        const imageSource = document.querySelector('.image-thumbnail[style*="opacity: 0.5"]');
        if (imageSource) {
            const path = imageSource.getAttribute('data-image-path') || '';
            const name = imageSource.getAttribute('data-image-name') || this.getNameFromPath(path);
            if (path) {
                return { type: 'image', path, name };
            }
        }
        return null;
    }

    private clearGlobalDragData(): void {
        const win = window as any;
        win.currentDragImageData = null;
        win.currentDragCsvData = null;
    }

    private async toggleRecording(): Promise<void> {
        const asrStore = useASRStore.getState();

        if (asrStore.isRecording) {
            // 録音停止
            eventLogger.log('EditorLayout', 'recording-stop-start');
            try {
                const audioPath = await this.api.StopRecording();
                asrStore.setIsRecording(false);
                eventLogger.log('EditorLayout', 'recording-stop-success', { audioPath });

                // オーディオプレーヤーを表示
                if (this.audioPlayerContainer && this.audioPlayer) {
                    const audioURL = await this.api.GetAudioFileURL(audioPath);
                    this.audioPlayer.src = audioURL;
                    this.audioPlayerContainer.style.display = 'block';
                }
            } catch (error) {
                console.error('Failed to stop recording:', error);
                eventLogger.log('EditorLayout', 'recording-stop-error', { error: String(error) });
                useUIStore.getState().setStatusMessage('録音の停止に失敗しました', 3000);
            }
        } else {
            // 録音開始
            eventLogger.log('EditorLayout', 'recording-start');

            // ASRステータスを確認
            try {
                const asrStatus = await this.api.GetASRStatus();
                asrStore.setStatus(asrStatus);
                if (!asrStatus.initialized && !asrStatus.initializing) {
                    eventLogger.log('EditorLayout', 'recording-start-error', {
                        error: 'ASR service not ready',
                        status: asrStatus
                    });
                    useUIStore.getState().setStatusMessage(
                        'ASRサービスが利用できません。デスクトップアプリで実行してください。',
                        5000
                    );
                    return;
                }
            } catch (error) {
                console.error('Failed to get ASR status:', error);
                eventLogger.log('EditorLayout', 'recording-start-error', {
                    error: 'Failed to get ASR status',
                    details: String(error)
                });
                useUIStore.getState().setStatusMessage('ASRサービスの状態を取得できませんでした', 3000);
                return;
            }

            try {
                await this.api.StartRecording();
                asrStore.setIsRecording(true);
                asrStore.setRecordingTranscriptPath(null);
                asrStore.clearRealtimeTranscript();
                eventLogger.log('EditorLayout', 'recording-start-success');
            } catch (error) {
                console.error('Failed to start recording:', error);
                eventLogger.log('EditorLayout', 'recording-start-error', { error: String(error) });
                let errorMsg = '録音の開始に失敗しました';
                if (error) {
                    if (error instanceof Error) {
                        errorMsg = error.message;
                    } else {
                        errorMsg = String(error);
                    }
                }
                useUIStore.getState().setStatusMessage(errorMsg, 3000);
            }
        }
    }

    private async handleSave(): Promise<void> {
        if (this.editor?.readOnly) return;
        const docStore = useDocStore.getState();
        if (!docStore.currentPath) {
            eventLogger.log('EditorLayout', 'save-error', { error: 'no-file-selected' });
            useUIStore.getState().setStatusMessage('ファイルが選択されていません', 2000);
            return;
        }

        try {
            eventLogger.log('EditorLayout', 'save-start', { path: docStore.currentPath });
            await this.api.SaveFile(docStore.currentPath, docStore.markdownContent);
            docStore.clearUnsavedChanges();
            eventLogger.log('EditorLayout', 'save-success', { path: docStore.currentPath });
            useUIStore.getState().setStatusMessage('保存しました', 2000);
        } catch (error) {
            console.error('Save failed:', error);
            eventLogger.log('EditorLayout', 'save-error', { error: String(error) });
            useUIStore.getState().setStatusMessage('保存に失敗しました', 3000);
        }
    }

    destroy(): void {
        this.previewRequest++;
        this.previewFollow.cancel();
        this.previewFrame?.abort();
        this.previewFrame = null;
        this.previewDrop?.abort();
        this.previewDrop = null;
        this.previewDropDoc = null;
        this.previewDropHandlersBound = false;
        this.clearPdf();
        this.unsubscribe.forEach((unsub) => unsub());
        this.unsubscribe = [];
    }
}
