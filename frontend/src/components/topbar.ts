import { BaseComponent } from './component-base';
import { useUIStore, useDocStore, useExportStore, useModalStore, useCustomCssStore } from '../stores/index';
import type { WailsAppAPI } from '../types/wails-api';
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
    private exportPdfBtn: HTMLButtonElement | null = null;
    private exportPackageBtn: HTMLButtonElement | null = null;
    private importPackageBtn: HTMLButtonElement | null = null;
    private packageBusy = false;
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
        this.exportPdfBtn = document.getElementById('exportPdfBtn') as HTMLButtonElement;
        this.exportPackageBtn = document.querySelector<HTMLButtonElement>('#exportPackageBtn');
        this.importPackageBtn = document.querySelector<HTMLButtonElement>('#importPackageBtn');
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
                    const newState = !currentState;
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
                    uiStore.setImageGalleryVisible(newState);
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
                    uiStore.setCsvGalleryVisible(newState);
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
        if (this.exportPackageBtn) {
            this.unsubscribe.push(this.addEventListener(this.exportPackageBtn, 'click', () => {
                const { currentPath, hasUnsavedChanges } = useDocStore.getState();
                if (hasUnsavedChanges) {
                    useUIStore.getState().setStatusMessage('文書を保存してからパッケージを書き出してください', 4500);
                    return;
                }
                void this.runPackageAction(() => this.api.ExportPortablePackage(currentPath), 'パッケージを書き出しました');
            }));
        }
        if (this.importPackageBtn) {
            this.unsubscribe.push(this.addEventListener(this.importPackageBtn, 'click', () => {
                void this.runPackageAction(() => this.api.ImportPortablePackage(), '文書を取り込みました。ファイル一覧で確認できます');
            }));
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
                    if (state.imageGalleryVisible) {
                        this.galleryToggleBtn.style.backgroundColor = 'var(--color-lavender-100)';
                    } else {
                        this.galleryToggleBtn.style.backgroundColor = '';
                    }
                }

                if (this.csvToggleBtn) {
                    if (state.csvGalleryVisible) {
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
                this.updatePackageButtons();
            })
        );

        // Custom CSS Store
        this.unsubscribe.push(
            useCustomCssStore.subscribe((state) => {
                this.updateCustomCssStatus(state.customCss);
            })
        );
    }

    private updateUI(): void {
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
        this.updatePackageButtons();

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
        this.customCssStatus.textContent = css ? 'Custom CSS active' : '';
    }

    private updatePackageButtons(): void {
        const path = useDocStore.getState().currentPath.toLowerCase();
        if (this.exportPackageBtn) {
            this.exportPackageBtn.disabled = this.packageBusy || !this.api.ExportPortablePackage ||
                !path.endsWith('.md') || path.endsWith('.board.md');
        }
        if (this.importPackageBtn) {
            this.importPackageBtn.disabled = this.packageBusy || !this.api.ImportPortablePackage;
        }
    }

    private async runPackageAction(action: () => Promise<boolean>, successMessage: string): Promise<void> {
        if (this.packageBusy) return;
        this.packageBusy = true;
        this.updatePackageButtons();
        try {
            if (await action()) {
                useUIStore.getState().setStatusMessage(successMessage, 4500);
            }
        } catch (error) {
            const message = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
            useUIStore.getState().setStatusMessage(message || 'パッケージの処理に失敗しました', 6000);
        } finally {
            this.packageBusy = false;
            this.updatePackageButtons();
        }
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

        try {
            eventLogger.log('Topbar', 'save-start', { path: docStore.currentPath });
            await this.api.SaveFile(docStore.currentPath, docStore.markdownContent);
            docStore.clearUnsavedChanges();
            eventLogger.log('Topbar', 'save-success', { path: docStore.currentPath });
            useUIStore.getState().setStatusMessage('保存しました', 2000);
            return true;
        } catch (error) {
            console.error('Save failed:', error);
            eventLogger.log('Topbar', 'save-error', { error: String(error) });
            useUIStore.getState().setStatusMessage('保存に失敗しました', 3000);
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
