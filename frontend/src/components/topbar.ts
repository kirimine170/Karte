import { saveDocument, saveErrorMessage } from '../utils/save-document';
import { BaseComponent } from './component-base';
import { useUIStore, useDocStore, useExportStore, useModalStore, useCustomCssStore } from '../stores/index';
import type { WailsAppAPI } from '../types/wails-api';
import { getPrintoutFromMarkdown, setPrintoutInMarkdown } from '../utils/printout-frontmatter';
import { updateDocumentPreview } from '../utils/preview-renderer';
import { eventLogger } from '../utils/event-logger';

export class Topbar extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;

    // DOM要素
    private sidebarToggleBtn: HTMLButtonElement | null = null;
    private galleryToggleBtn: HTMLButtonElement | null = null;
    private csvToggleBtn: HTMLButtonElement | null = null;
    private workspaceToggleBtn: HTMLButtonElement | null = null;
    private themeSelect: HTMLSelectElement | null = null;
    private hardwrapCheckbox: HTMLInputElement | null = null;
    private saveBtn: HTMLButtonElement | null = null;
    private newBtn: HTMLButtonElement | null = null;
    private webClipBtn: HTMLButtonElement | null = null;
    private printoutSelect: HTMLSelectElement | null = null;
    private exportPdfBtn: HTMLButtonElement | null = null;
    private customCssBtn: HTMLButtonElement | null = null;
    private customCssStatus: HTMLElement | null = null;

    constructor(api: WailsAppAPI, parent?: HTMLElement) {
        super(parent);
        this.api = api;
    }

    init(): void {
        eventLogger.log('Topbar', 'init');

        const bar = document.querySelector('.bar');
        if (!bar) {
            console.error('Topbar: .bar element not found');
            return;
        }
        this.element = bar as HTMLElement;

        // DOM要素の取得
        this.sidebarToggleBtn = document.getElementById('sidebarToggle') as HTMLButtonElement;
        this.galleryToggleBtn = document.getElementById('galleryToggle') as HTMLButtonElement;
        this.csvToggleBtn = document.getElementById('csvToggle') as HTMLButtonElement;
        this.workspaceToggleBtn = document.getElementById('workspaceToggle') as HTMLButtonElement;
        this.themeSelect = document.getElementById('theme') as HTMLSelectElement;
        this.hardwrapCheckbox = document.getElementById('hardwrap') as HTMLInputElement;
        this.saveBtn = document.getElementById('saveBtn') as HTMLButtonElement;
        this.newBtn = document.getElementById('newBtn') as HTMLButtonElement;
        this.webClipBtn = document.getElementById('webClipBtn') as HTMLButtonElement;
        this.printoutSelect = document.querySelector('#printoutSelect');
        this.exportPdfBtn = document.getElementById('exportPdfBtn') as HTMLButtonElement;
        this.customCssBtn = document.getElementById('customCssBtn') as HTMLButtonElement;
        this.customCssStatus = document.getElementById('customCssStatus');

        // デバッグ: ボタンの存在確認
        console.log('Topbar buttons:', {
            sidebarToggle: !!this.sidebarToggleBtn,
            galleryToggle: !!this.galleryToggleBtn,
            csvToggle: !!this.csvToggleBtn,
            workspaceToggle: !!this.workspaceToggleBtn
        });

        // イベントリスナーの設定
        this.setupEventListeners();

        // 状態の購読
        this.subscribeToStores();

        // 初期状態の反映
        this.updateUI();
    }

    private setupEventListeners(): void {
        const docStore = useDocStore.getState();
        const modalStore = useModalStore.getState();
        const uiStore = useUIStore.getState();

        // サイドバートグル
        if (this.sidebarToggleBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.sidebarToggleBtn, 'click', () => {
                    const uiStore = useUIStore.getState();
                    const currentState = uiStore.sidebarVisible;
                    const fullView = document.getElementById('mainContainer')
                        ?.matches('.workspace-mode, .postlab-mode, .accounting-mode, .media-view');
                    const showTree = uiStore.homeVisible || fullView;
                    const newState = showTree || !currentState;
                    if (showTree) {
                        uiStore.setActiveTab('editor');
                        uiStore.setHomeVisible(false);
                    }
                    eventLogger.log('Topbar', 'sidebar-toggle', {
                        currentState,
                        newState,
                        visible: newState
                    });
                    uiStore.setSidebarVisible(newState);
                })
            );
        } else {
            console.error('Topbar: sidebarToggleBtn not found');
        }

        // ギャラリートグル
        if (this.galleryToggleBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.galleryToggleBtn, 'click', () => {
                    const uiStore = useUIStore.getState();
                    const currentState = uiStore.imageGalleryVisible;
                    const newState = !currentState;
                    eventLogger.log('Topbar', 'gallery-toggle', {
                        currentState,
                        newState,
                        visible: newState
                    });
                    if (uiStore.activeTab === 'image' || uiStore.activeTab === 'csv') {
                        uiStore.setImageGalleryVisible(uiStore.activeTab !== 'image');
                        uiStore.setActiveTab('editor');
                    } else {
                        uiStore.setImageGalleryVisible(newState);
                    }
                })
            );
        } else {
            console.error('Topbar: galleryToggleBtn not found');
        }

        // CSVトグル
        if (this.csvToggleBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.csvToggleBtn, 'click', () => {
                    const uiStore = useUIStore.getState();
                    const currentState = uiStore.csvGalleryVisible;
                    const newState = !currentState;
                    eventLogger.log('Topbar', 'csv-toggle', {
                        currentState,
                        newState,
                        visible: newState
                    });
                    if (uiStore.activeTab === 'image' || uiStore.activeTab === 'csv') {
                        uiStore.setCsvGalleryVisible(uiStore.activeTab !== 'csv');
                        uiStore.setActiveTab('editor');
                    } else {
                        uiStore.setCsvGalleryVisible(newState);
                    }
                })
            );
        } else {
            console.error('Topbar: csvToggleBtn not found');
        }

        if (this.workspaceToggleBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.workspaceToggleBtn, 'click', () => {
                    const current = useUIStore.getState();
                    const canUseWorkspace = current.activeTab === 'graph' || current.activeTab === 'board';
                    if (!canUseWorkspace) {
                        current.setStatusMessage('グラフまたはコルクボード表示中に切り替えてください', 2000);
                        return;
                    }
                    const next = !current.workspaceMode;
                    eventLogger.log('Topbar', 'workspace-toggle', {
                        activeTab: current.activeTab,
                        workspaceMode: next
                    });
                    current.setWorkspaceMode(next);
                })
            );
        } else {
            console.error('Topbar: workspaceToggleBtn not found');
        }

        // テーマ変更
        if (this.themeSelect) {
            this.unsubscribe.push(
                this.addEventListener(this.themeSelect, 'change', (e) => {
                    const target = e.target as HTMLSelectElement;
                    const theme = target.value as 'light' | 'dark' | 'hc';
                    eventLogger.log('Topbar', 'theme-change', { theme });
                    uiStore.setTheme(theme);
                })
            );
            this.unsubscribe.push(
                this.addEventListener(this.themeSelect, 'input', (e) => {
                    const target = e.target as HTMLSelectElement;
                    const theme = target.value as 'light' | 'dark' | 'hc';
                    eventLogger.log('Topbar', 'theme-change', { theme });
                    uiStore.setTheme(theme);
                })
            );
        }

        // ハードラップ
        if (this.hardwrapCheckbox) {
            this.unsubscribe.push(
                this.addEventListener(this.hardwrapCheckbox, 'change', (e) => {
                    const target = e.target as HTMLInputElement;
                    eventLogger.log('Topbar', 'hardwrap-change', { enabled: target.checked });
                    uiStore.setHardWrap(target.checked);
                })
            );
        }

        // 保存ボタン
        if (this.saveBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.saveBtn, 'click', async () => {
                    eventLogger.log('Topbar', 'save-click');
                    await this.handleSave();
                })
            );
        }

        // 新規ボタン
        if (this.newBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.newBtn, 'click', async () => {
                    eventLogger.log('Topbar', 'new-file-click');
                    const docStore = useDocStore.getState();
                    if (docStore.hasUnsavedChanges) {
                        modalStore.showUnsavedConfirmModal(
                            async () => {
                                const saved = await this.handleSave();
                                if (saved) {
                                    modalStore.showFilenameModal();
                                }
                            },
                            () => {
                                docStore.clearUnsavedChanges();
                                modalStore.showFilenameModal();
                            }
                        );
                        return;
                    }
                    modalStore.showFilenameModal();
                })
            );
        }

        if (this.webClipBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.webClipBtn, 'click', async () => {
                    eventLogger.log('Topbar', 'web-clip-click');
                    const docStore = useDocStore.getState();
                    if (docStore.hasUnsavedChanges) {
                        modalStore.showUnsavedConfirmModal(
                            async () => {
                                const saved = await this.handleSave();
                                if (saved) {
                                    modalStore.showWebClipModal();
                                }
                            },
                            () => {
                                docStore.clearUnsavedChanges();
                                modalStore.showWebClipModal();
                            }
                        );
                        return;
                    }
                    modalStore.showWebClipModal();
                })
            );
        }

        if (this.printoutSelect) {
            const select = this.printoutSelect;
            this.unsubscribe.push(this.addEventListener(select, 'change', async () => {
                if (select.disabled) return;
                const doc = useDocStore.getState();
                const paper = select.value;
                const next = setPrintoutInMarkdown(doc.markdownContent, paper);
                if (next === doc.markdownContent) return;
                doc.editMarkdown(next);
                uiStore.setStatusMessage(paper === 'infinite' ? '連続表示に変更しました' : '組版用紙を ' + paper + ' に変更しました', 2000);
                try {
                    await updateDocumentPreview(this.api);
                } catch (error) {
                    console.error('Failed to update printout preview:', error);
                    uiStore.setStatusMessage('プレビューを更新できませんでした', 3000);
                }
            }));
        }

        // PDFエクスポートボタン
        if (this.exportPdfBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.exportPdfBtn, 'click', async () => {
                    eventLogger.log('Topbar', 'export-pdf-click');
                    await this.handleExportPDF();
                })
            );
        }

        // カスタムCSSボタン
        if (this.customCssBtn) {
            this.unsubscribe.push(
                this.addEventListener(this.customCssBtn, 'click', async () => {
                    eventLogger.log('Topbar', 'custom-css-click');
                    await this.handleCustomCSS();
                })
            );
        }
    }

    private subscribeToStores(): void {
        // UI Store
        this.unsubscribe.push(
            useUIStore.subscribe((state) => {
                if (this.themeSelect) {
                    this.themeSelect.value = state.theme;
                }
                if (this.hardwrapCheckbox) {
                    this.hardwrapCheckbox.checked = state.hardWrap;
                }

                // ボタンのアクティブ状態を更新
                if (this.sidebarToggleBtn) {
                    if (state.sidebarVisible) {
                        this.sidebarToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
                    } else {
                        this.sidebarToggleBtn.style.backgroundColor = '';
                    }
                }

                if (this.galleryToggleBtn) {
                    if (state.activeTab === 'image' || (state.activeTab !== 'csv' && state.imageGalleryVisible)) {
                        this.galleryToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
                    } else {
                        this.galleryToggleBtn.style.backgroundColor = '';
                    }
                }

                if (this.csvToggleBtn) {
                    if (state.activeTab === 'csv' || (state.activeTab !== 'image' && state.csvGalleryVisible)) {
                        this.csvToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
                    } else {
                        this.csvToggleBtn.style.backgroundColor = '';
                    }
                }

                if (this.workspaceToggleBtn) {
                    const enabled = state.activeTab === 'graph' || state.activeTab === 'board';
                    this.workspaceToggleBtn.disabled = !enabled;
                    this.workspaceToggleBtn.style.opacity = enabled ? '1' : '0.45';
                    this.workspaceToggleBtn.style.backgroundColor = enabled && state.workspaceMode
                        ? 'var(--color-lavender-100)'
                        : '';
                }
            })
        );

        // Doc Store
        this.unsubscribe.push(
            useDocStore.subscribe((state) => state.hasUnsavedChanges, (hasUnsavedChanges) => {
                if (this.saveBtn) {
                    this.toggleClass(this.saveBtn, 'unsaved', hasUnsavedChanges);
                }
            })
        );

        this.unsubscribe.push(useDocStore.subscribe((state, previous) => {
            if (state.currentPath !== previous.currentPath || state.markdownContent !== previous.markdownContent ||
                state.files !== previous.files) {
                this.updatePrintout();
            }
        }));

        // Custom CSS Store
        this.unsubscribe.push(
            useCustomCssStore.subscribe((state) => {
                this.updateCustomCssStatus(state.customCss);
            })
        );
    }

    private updatePrintout(): void {
        if (!this.printoutSelect) return;
        const { currentPath, markdownContent, files } = useDocStore.getState();
        this.printoutSelect.disabled = !currentPath || /\.(pdf|board\.md)$/i.test(currentPath) ||
            files.some((file) => file.path === currentPath && file.readOnly === true);
        this.printoutSelect.value = currentPath && !/\.pdf$/i.test(currentPath)
            ? getPrintoutFromMarkdown(markdownContent) : 'infinite';
    }

    private updateUI(): void {
        this.updatePrintout();
        const uiStore = useUIStore.getState();
        const docStore = useDocStore.getState();

        if (this.themeSelect) {
            this.themeSelect.value = uiStore.theme;
        }
        if (this.hardwrapCheckbox) {
            this.hardwrapCheckbox.checked = uiStore.hardWrap;
        }
        if (this.saveBtn) {
            this.toggleClass(this.saveBtn, 'unsaved', docStore.hasUnsavedChanges);
        }
        this.updateCustomCssStatus(useCustomCssStore.getState().customCss);

        // ボタンの初期状態を反映
        if (this.sidebarToggleBtn) {
            if (uiStore.sidebarVisible) {
                this.sidebarToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
            }
        }
        if (this.galleryToggleBtn) {
            if (uiStore.imageGalleryVisible) {
                this.galleryToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
            }
        }
        if (this.csvToggleBtn) {
            if (uiStore.csvGalleryVisible) {
                this.csvToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
            }
        }
        if (this.workspaceToggleBtn) {
            const enabled = uiStore.activeTab === 'graph' || uiStore.activeTab === 'board';
            this.workspaceToggleBtn.disabled = !enabled;
            this.workspaceToggleBtn.style.opacity = enabled ? '1' : '0.45';
            if (enabled && uiStore.workspaceMode) {
                this.workspaceToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
            }
        }
    }

    private updateCustomCssStatus(css: string): void {
        if (!this.customCssStatus) {
            return;
        }
        this.customCssStatus.textContent = css ? 'CSSを適用中' : '';
    }


    private async handleSave(): Promise<boolean> {
        const docStore = useDocStore.getState();
        if (!docStore.currentPath) {
            eventLogger.log('Topbar', 'save-error', { error: 'no-file-selected' });
            useUIStore.getState().setStatusMessage('ファイルが選択されていません', 2000);
            return false;
        }

        if (docStore.currentPath.toLowerCase().endsWith('.pdf')) {
            eventLogger.log('Topbar', 'save-error', { error: 'pdf-readonly' });
            useUIStore.getState().setStatusMessage('PDF閲覧中は保存できません', 2000);
            return false;
        }

        if (docStore.currentPath.toLowerCase().endsWith('.board.md')) {
            eventLogger.log('Topbar', 'save-skip', { path: docStore.currentPath, reason: 'board-autosave' });
            useUIStore.getState().setStatusMessage('コルクボードは GUI 変更時に自動保存されます', 2000);
            return true;
        }

        if (docStore.files.some((file) => file.path === docStore.currentPath && file.readOnly === true)) {
            useUIStore.getState().setStatusMessage('読み取り専用の文書です．', 2000);
            return false;
        }

        try {
            eventLogger.log('Topbar', 'save-start', { path: docStore.currentPath });
            const message = await saveDocument(this.api);
            eventLogger.log('Topbar', 'save-success', { path: docStore.currentPath });
            useUIStore.getState().setStatusMessage(message, 3000);
            return true;
        } catch (error) {
            console.error('Save failed:', error);
            eventLogger.log('Topbar', 'save-error', { error: String(error) });
            useUIStore.getState().setStatusMessage(saveErrorMessage(docStore.currentPath, error), 5000);
            return false;
        }
    }

    private async handleExportPDF(): Promise<void> {
        const docStore = useDocStore.getState();
        const exportStore = useExportStore.getState();

        if (!docStore.currentPath) {
            eventLogger.log('Topbar', 'export-pdf-error', { error: 'no-content' });
            useUIStore.getState().setStatusMessage('エクスポートするコンテンツがありません', 2000);
            return;
        }
        if (docStore.hasUnsavedChanges && !(await this.handleSave())) {
            return;
        }

        try {
            eventLogger.log('Topbar', 'export-pdf-start');
            exportStore.setPdfExportProgress(true, 0, 'PDFを生成中...');
            const path = await this.api.ExportPDF(docStore.currentPath);
            exportStore.setPdfExportProgress(false);
            eventLogger.log('Topbar', 'export-pdf-success', { path });
            useUIStore.getState().setStatusMessage(`PDFをエクスポートしました: ${path}`, 3000);
        } catch (error) {
            console.error('PDF export failed:', error);
            eventLogger.log('Topbar', 'export-pdf-error', { error: String(error) });
            exportStore.setPdfExportProgress(false);
            useUIStore.getState().setStatusMessage('PDFエクスポートに失敗しました', 3000);
        }
    }

    private async getRenderedPreviewHtml(): Promise<string | null> {
        const iframe = document.getElementById('preview') as HTMLIFrameElement | null;
        const doc = iframe?.contentDocument;
        const root = doc?.documentElement;
        if (!root) {
            return null;
        }
        const printoutMode = root.getAttribute('data-printout')?.toLowerCase();
        if (printoutMode && printoutMode !== 'infinite') {
            await this.waitForPrintoutReady(iframe);
        }
        const html = root.outerHTML || '';
        if (!html.trim()) {
            return null;
        }
        if (html.toLowerCase().startsWith('<!doctype html')) {
            return html;
        }
        return `<!doctype html>\n${html}`;
    }

    private async waitForPrintoutReady(iframe: HTMLIFrameElement, timeoutMs = 2000): Promise<void> {
        const started = Date.now();
        while (Date.now() - started < timeoutMs) {
            const win = iframe.contentWindow as (Window & { __kartePrintoutReady?: boolean | string }) | null;
            if (!win) {
                return;
            }
            if (win.__kartePrintoutReady === true) {
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        const win = iframe.contentWindow as (Window & { __kartePrintoutReady?: boolean | string; __kartePrintoutError?: string }) | null;
        const state = win?.__kartePrintoutReady;
        const error = win?.__kartePrintoutError;
        console.warn('[Topbar] waitForPrintoutReady timeout', { timeoutMs, state, error });
        eventLogger.log('Topbar', 'printout-ready-timeout', {
            timeoutMs,
            state: state === undefined ? 'undefined' : String(state),
            error: error || '',
        });
    }

    private async handleCustomCSS(): Promise<void> {
        const modalStore = useModalStore.getState();
        try {
            eventLogger.log('Topbar', 'custom-css-open');
            const css = await this.api.GetCustomCSS();
            useCustomCssStore.getState().setCustomCss(css);
            modalStore.setCustomCssModalValue(css);
            modalStore.showCustomCssModal();
            eventLogger.log('Topbar', 'custom-css-opened');
        } catch (error) {
            console.error('Get custom CSS failed:', error);
            eventLogger.log('Topbar', 'custom-css-error', { error: String(error) });
            useUIStore.getState().setStatusMessage('カスタムCSSの取得に失敗しました', 3000);
        }
    }

    destroy(): void {
        this.unsubscribe.forEach((unsub) => unsub());
        this.unsubscribe = [];
    }
}
