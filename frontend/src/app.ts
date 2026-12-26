// メインアプリケーション
import { Topbar } from './components/topbar';
import { Home } from './components/home';
import { Rail } from './components/rail';
import { Sidebar } from './components/sidebar';
import { MainTabs } from './components/main-tabs';
import { EditorLayout } from './components/editor-layout';
import { GraphView } from './components/graph-view';
import { ResearchWall } from './components/research-wall';
import { AccountingView } from './components/accounting-view';
import { RAGEvalPanel } from './components/rag-eval';
import { ModalHost } from './components/modal-host';
import { OverlayHost } from './components/overlay-host';
import { ImageGallery } from './components/image-gallery';
import { CsvGallery } from './components/csv-gallery';
import { bindGoogleLogin } from './components/google-login';
import { EphyReview } from './components/ephy-review';
import { Inbox } from './components/inbox';
import { PostLab } from './components/post-lab';
import { getWailsAppAPI, getWailsRuntimeAPI } from './api/wails-api';
import { useUIStore, useDocStore, useASRStore, useExportStore, useModalStore, useCustomCssStore, useBoardStore } from './stores/index';
import { getASRStatusPollingDecision, markASRInitializationStopped } from './utils/asr-status';
import type { BoardDocument, WailsAppAPI, WailsRuntimeAPI } from './types/wails-api';
import type { Theme } from './types/ui-state';
import { eventLogger } from './utils/event-logger';
import { updateDocumentPreview } from './utils/preview-renderer';
import { missingDocumentMessage } from './utils/preview-links';

export class App {
    private api: WailsAppAPI | null = null;
    private runtime: WailsRuntimeAPI | null = null;
    private components: {
        home: Home | null;
        rail: Rail | null;
        topbar: Topbar | null;
        sidebar: Sidebar | null;
        mainTabs: MainTabs | null;
        editorLayout: EditorLayout | null;
        graphView: GraphView | null;
        boardView: ResearchWall | null;
        accountingView: AccountingView | null;
        ragEval: RAGEvalPanel | null;
        modalHost: ModalHost | null;
        overlayHost: OverlayHost | null;
        imageGallery: ImageGallery | null;
        csvGallery: CsvGallery | null;
        ephyReview: EphyReview | null;
        inbox: Inbox | null;
        postLab: PostLab | null;
    } = {
            home: null,
            rail: null,
            topbar: null,
            sidebar: null,
            mainTabs: null,
            editorLayout: null,
            graphView: null,
            boardView: null,
            accountingView: null,
            ragEval: null,
            modalHost: null,
            overlayHost: null,
            imageGallery: null,
            csvGallery: null,
            ephyReview: null,
            inbox: null,
            postLab: null,
        };

    private readonly googleLoginEvents = new AbortController();

    async init(): Promise<void> {
        console.log('Initializing Karte application...');

        try {
            // Wails APIの取得
            this.api = await getWailsAppAPI();
            this.runtime = await getWailsRuntimeAPI();
            void this.showTranslocationNotice().catch((error) => {
                console.error('Failed to check app location:', error);
            });

            // EventLoggerにAPIを設定
            if (this.api) {
                eventLogger.setApi({
                    SaveEventLogs: async (logsJson: string) => {
                        try {
                            await this.api!.SaveEventLogs(logsJson);
                            return true;
                        } catch (error) {
                            console.error('Failed to save event logs:', error);
                            return false;
                        }
                    }
                });
                // 自動保存を開始（60秒ごと）
                eventLogger.startAutoSave(60000);
            }

            // コンポーネントの初期化
            await this.initComponents();
            this.setupThemeSelector();

            // Wailsイベントの設定
            this.setupWailsEvents();

            // ASRステータスの確認
            await this.updateASRStatus();

            console.log('Initialization completed successfully');
        } catch (error) {
            console.error('Failed to initialize:', error);
            useUIStore.getState().setStatusMessage('初期化に失敗しました', 5000);
        }
    }

    private async showTranslocationNotice(): Promise<void> {
        const notice = document.getElementById('translocationNotice');
        if (!notice || !await this.api?.IsTranslocated()) return;
        notice.querySelector('button')?.addEventListener('click', () => {
            notice.hidden = true;
        }, { once: true });
        notice.hidden = false;
    }

    private async initComponents(): Promise<void> {
        if (!this.api) {
            throw new Error('Wails API not initialized');
        }

        // コンポーネントの初期化
        this.components.topbar = new Topbar(this.api);
        this.components.topbar.init();
        const googleLogin = document.querySelector<HTMLDetailsElement>('#googleLogin');
        if (googleLogin) bindGoogleLogin(googleLogin, this.api, this.googleLoginEvents.signal, this.runtime!);

        this.components.sidebar = new Sidebar(this.api);
        this.components.sidebar.init();

        this.components.mainTabs = new MainTabs();
        this.components.mainTabs.init();

        const api = this.api;
        this.components.editorLayout = new EditorLayout(api, undefined, {
            listFiles: () => api.GetFileList(),
            openExternal: (url) => this.runtime?.BrowserOpenURL(url),
            openDocument: async (path, heading) => {
                const opened = await this.components.sidebar?.openFile(path, missingDocumentMessage);
                if (opened && heading && useDocStore.getState().currentPath === path && !/\.(board\.md|pdf)$/i.test(path)) {
                    this.components.editorLayout?.scrollPreviewToHeading(heading);
                }
            },
            showMissing: () => useUIStore.getState().setStatusMessage(missingDocumentMessage, 3000),
        });
        this.components.editorLayout.init();

        this.components.graphView = new GraphView(this.api);
        this.components.graphView.init();

        this.components.boardView = new ResearchWall(this.api, this.runtime!);
        this.components.boardView.init();

        this.components.accountingView = new AccountingView();
        this.components.accountingView.init();

        this.components.ragEval = new RAGEvalPanel(this.api);
        this.components.ragEval.init();

        this.components.modalHost = new ModalHost(this.api);
        this.components.modalHost.init();

        this.components.overlayHost = new OverlayHost(this.api);
        this.components.overlayHost.init();

        this.components.imageGallery = new ImageGallery(this.api);
        this.components.imageGallery.init();

        this.components.csvGallery = new CsvGallery(this.api);
        this.components.csvGallery.init();

        this.components.ephyReview = new EphyReview(this.api);
        this.components.ephyReview.init();
        const review = this.components.ephyReview;
        this.components.inbox = new Inbox(
            this.api,
            (id) => void review.open(id),
            (path) => void this.components.sidebar?.openFile(path),
        );
        this.components.inbox.init();

        const sidebar = this.components.sidebar;
        const rail = new Rail();
        this.components.rail = rail;
        rail.init();
        this.components.home = new Home((path, onMissing) => sidebar.openFile(path, undefined, onMissing), (count) => rail.setUnread(count));
        this.components.home.init();

        this.components.postLab = new PostLab(this.api);
        this.components.postLab.init();

        await this.loadCustomCss();
    }

    private setupThemeSelector(): void {
        const select = document.getElementById('theme') as HTMLSelectElement | null;
        if (!select) {
            return;
        }
        const applyTheme = () => {
            const theme = select.value as Theme;
            useUIStore.getState().setTheme(theme);
        };
        select.value = useUIStore.getState().theme;
        select.addEventListener('change', applyTheme);
        select.addEventListener('input', applyTheme);
        useUIStore.subscribe((state) => {
            if (select.value !== state.theme) {
                select.value = state.theme;
            }
        });
    }

    private async refreshFileList(): Promise<void> {
        await this.components.sidebar?.refreshFileList();
    }

    private externalReloadId = 0;
    private mountedBoardReloadId = 0;

    private changedPaths(value: unknown): string[] {
        if (typeof value === 'string' && value !== '') {
            return [value];
        }
        if (Array.isArray(value)) {
            return value.filter((path): path is string => typeof path === 'string' && path !== '');
        }
        return [];
    }

    private applyExternalFileChanges(value: unknown): void {
        const paths = this.changedPaths(value);
        const current = useDocStore.getState().currentPath;
        const boardPath = useBoardStore.getState().board?.path ?? '';
        if (current && paths.includes(current)) {
            if (this.openDocumentMovedOn(current) || this.boardHasUnsavedEdits(current)) {
                this.noticeDriveChangeIfEditing(current);
            } else {
                const reloadId = ++this.externalReloadId;
                this.reloadOpenDocument(current, reloadId).catch((error) => {
                    console.error('Failed to reload the open document after a Drive change:', error);
                });
            }
        } else {
            this.refreshPreview();
        }
        if (boardPath && paths.includes(boardPath) && boardPath !== current) {
            if (this.components.boardView?.hasUnsavedChanges()) {
                useUIStore.getState().setStatusMessage(
                    'Google Drive側でボードが変わりました．未保存の編集はそのまま残しています．',
                    5000,
                );
                return;
            }
            const reloadId = ++this.mountedBoardReloadId;
            this.reloadMountedBoard(boardPath, reloadId).catch((error) => {
                console.error('Failed to reload the open board after a Drive change:', error);
            });
        }
    }

    private async reloadMountedBoard(path: string, reloadId: number): Promise<void> {
        if (!this.api) {
            return;
        }
        const board = await this.api.LoadBoard(path);
        if (reloadId !== this.mountedBoardReloadId || useBoardStore.getState().board?.path !== path || this.components.boardView?.hasUnsavedChanges()) {
            if (this.components.boardView?.hasUnsavedChanges()) {
                useUIStore.getState().setStatusMessage(
                    'Google Drive側でボードが変わりました．未保存の編集はそのまま残しています．',
                    5000,
                );
            }
            return;
        }
        useBoardStore.getState().setBoard(board);
    }

    private openDocumentMovedOn(path: string): boolean {
        const state = useDocStore.getState();
        return state.currentPath !== path || state.hasUnsavedChanges;
    }

    private boardHasUnsavedEdits(path: string): boolean {
        return path.toLowerCase().endsWith('.board.md') && Boolean(this.components.boardView?.hasUnsavedChanges());
    }

    private noticeDriveChangeIfEditing(path: string): void {
        if (useDocStore.getState().currentPath === path && (useDocStore.getState().hasUnsavedChanges || this.boardHasUnsavedEdits(path))) {
            useUIStore.getState().setStatusMessage(
                'Google Drive側でこの文書が変わりました．未保存の編集はそのまま残しています．',
                5000,
            );
        }
    }

    private async reloadOpenDocument(path: string, reloadId: number): Promise<void> {
        if (!this.api) {
            return;
        }
        if (path.toLowerCase().endsWith('.board.md')) {
            const board = await this.api.LoadBoard(path);
            if (reloadId !== this.externalReloadId || this.openDocumentMovedOn(path) || this.boardHasUnsavedEdits(path)) {
                this.noticeDriveChangeIfEditing(path);
                return;
            }
            this.applyBoardDocument(board, { keepView: true });
            if (useDocStore.getState().boardPreview) {
                await updateDocumentPreview(this.api);
            }
            return;
        }
        const content = await this.api.LoadFile(path);
        if (reloadId !== this.externalReloadId || this.openDocumentMovedOn(path)) {
            this.noticeDriveChangeIfEditing(path);
            return;
        }
        useDocStore.getState().setCurrentPath(path);
        useDocStore.getState().clearUnsavedChanges();
        if (path.toLowerCase().endsWith('.pdf')) {
            useDocStore.getState().setMarkdownContent('');
            useDocStore.getState().setPreviewHtml('');
            return;
        }
        useDocStore.getState().setMarkdownContent(content);
        await updateDocumentPreview(this.api);
    }

    private async loadFileByPath(path: string): Promise<void> {
        if (!this.api) {
            return;
        }
        if (path.toLowerCase().endsWith('.board.md')) {
            const board = await this.api.LoadBoard(path);
            this.applyBoardDocument(board, { keepView: true });
            if (useDocStore.getState().boardPreview) {
                await updateDocumentPreview(this.api);
            }
            return;
        }
        const content = await this.api.LoadFile(path);
        useDocStore.getState().setCurrentPath(path);
        useDocStore.getState().clearUnsavedChanges();
        if (path.toLowerCase().endsWith('.pdf')) {
            useDocStore.getState().setMarkdownContent('');
            useDocStore.getState().setPreviewHtml('');
        } else {
            useDocStore.getState().setMarkdownContent(content);
            await updateDocumentPreview(this.api);
        }
    }

    private applyBoardDocument(board: BoardDocument, options?: { keepView?: boolean }): void {
        const keepView = options?.keepView === true;
        const doc = useDocStore.getState();
        useBoardStore.getState().setBoard(board);
        doc.setCurrentPath(board.path, keepView ? doc.boardPreview : false);
        doc.setMarkdownContent(board.rawContent);
        if (!keepView) {
            doc.setPreviewHtml('');
            useUIStore.getState().setActiveTab('board');
        }
        doc.clearUnsavedChanges();
    }

    private setupWailsEvents(): void {
        if (!this.runtime || !this.api) {
            return;
        }

        // ファイル変更イベント
        this.runtime.EventsOn('file-changed', (path: unknown) => {
            console.log('File changed:', path);
            this.refreshFileList().catch((error) => {
                console.error('Failed to refresh file list after file change:', error);
            });
            this.applyExternalFileChanges(path);
            this.refreshGraph();
        });

        this.runtime.EventsOn('media-notes-changed', (data: unknown) => {
            const { paths } = data as { paths: string[] };
            if (paths.includes(useDocStore.getState().currentPath)) void this.refreshPreview();
            void this.refreshGraph();
        });

        // リンク更新イベント
        this.runtime.EventsOn('link-updated', (data: unknown) => {
            console.log('Link updated:', data);
            this.refreshPreview();
        });

        // コンフリクト検出イベント
        this.runtime.EventsOn('conflict-detected', (conflictInfo: unknown) => {
            console.log('Conflict detected:', conflictInfo);
            // TODO: コンフリクトモーダルを表示
        });

        // 自動マージ成功イベント
        this.runtime.EventsOn('auto-merge-success', (data: unknown) => {
            console.log('Auto-merge succeeded:', data);
            // TODO: ファイルを再読み込み
        });

        // オーディオインポートイベント
        this.runtime.EventsOn('audio-imported', (data: unknown) => {
            console.log('Audio imported:', data);
            const label = (data as { original_name?: string; path?: string })?.original_name
                || (data as { original_name?: string; path?: string })?.path
                || 'audio';
            useUIStore.getState().setStatusMessage(`音声ファイルを保存しました: ${label}`, 3000);
        });

        // オーディオトランスクリプションイベント
        this.runtime.EventsOn('audio-transcribed', (data: unknown) => {
            console.log('Audio transcribed:', data);
            const payload = data as { error?: string; transcriptPath?: string };
            if (payload?.error) {
                useExportStore.getState().setTranscriptionProgress(false);
                useUIStore.getState().setStatusMessage(`文字起こしに失敗: ${payload.error}`, 5000);
                return;
            }
            useExportStore.getState().setTranscriptionProgress(false);
            useUIStore.getState().setStatusMessage('文字起こしが完了しました', 3000);
            if (payload?.transcriptPath && useUIStore.getState().activeTab !== 'board') {
                this.refreshFileList().catch((error) => {
                    console.error('Failed to refresh file list after transcription:', error);
                });
                this.loadFileByPath(payload.transcriptPath).catch((error) => {
                    console.error('Failed to load transcript:', error);
                });
                useUIStore.getState().setActiveTab('editor');
            } else {
                this.refreshFileList().catch((error) => {
                    console.error('Failed to refresh file list after transcription:', error);
                });
            }
        });

        // オーディオトランスクリプション進捗イベント
        this.runtime.EventsOn('audio-transcribe-progress', (data: unknown) => {
            console.log('Audio transcribe progress:', data);
            const payload = data as { progress?: number; message?: string };
            const progress = typeof payload?.progress === 'number' ? payload.progress : 0;
            const message = payload?.message || '文字起こし中...';
            useExportStore.getState().setTranscriptionProgress(true, progress, message);
        });

        this.runtime.EventsOn('recording-transcript-final', (data: unknown) => {
            console.log('Recording transcript final:', data);
            const payload = data as { text?: string; transcriptPath?: string };
            if (payload?.text) {
                useASRStore.getState().appendFinalTranscript(payload.text);
            }
            if (payload?.transcriptPath) {
                useASRStore.getState().setRecordingTranscriptPath(payload.transcriptPath);
            }
        });

        this.runtime.EventsOn('recording-stopped', (data: unknown) => {
            console.log('Recording stopped:', data);
            const payload = data as { error?: string; audioPath?: string; transcriptPath?: string };
            useASRStore.getState().setIsRecording(false);

            if (payload?.error) {
                useUIStore.getState().setStatusMessage(`録音の停止に失敗しました: ${payload.error}`, 5000);
                return;
            }

            if (payload?.transcriptPath) {
                useASRStore.getState().setRecordingTranscriptPath(payload.transcriptPath);
                this.refreshFileList().catch((error) => {
                    console.error('Failed to refresh file list after recording:', error);
                });
                this.loadFileByPath(payload.transcriptPath).catch((error) => {
                    console.error('Failed to load recording transcript:', error);
                });
                useUIStore.getState().setActiveTab('editor');
                useUIStore.getState().setStatusMessage('録音と文字起こしが完了しました', 3000);
            } else {
                this.refreshFileList().catch((error) => {
                    console.error('Failed to refresh file list after recording:', error);
                });
                useUIStore.getState().setStatusMessage('録音が完了しました', 3000);
            }
        });

        // 画像インポートイベント
        this.runtime.EventsOn('image-imported', (data: unknown) => {
            console.log('Image imported:', data);
            if (this.components.imageGallery) {
                this.components.imageGallery.refresh();
            }
        });

        // CSVインポートイベント
        this.runtime.EventsOn('csv-imported', (data: unknown) => {
            console.log('CSV imported:', data);
            if (this.components.csvGallery) {
                this.components.csvGallery.refresh();
            }
        });

        // PDFエクスポート進捗イベント
        this.runtime.EventsOn('pdf-export-progress', (data: unknown) => {
            const progress = data as { stage?: string; currentImage?: number; totalImages?: number } | null;
            const update = useExportStore.getState().setPdfExportProgress;
            switch (progress?.stage) {
                case 'converting-images': {
                    const total = Math.max(0, progress.totalImages ?? 0);
                    const current = Math.max(0, Math.min(total, progress.currentImage ?? 0));
                    update(true, total ? Math.round(current / total * 70) : 0, '画像を変換中 (' + current + '/' + total + ')');
                    break;
                }
                case 'loading-webview':
                    update(true, 80, '文書を読み込み中…');
                    break;
                case 'generating-pdf':
                    update(true, 95, 'PDFを生成中…');
                    break;
            }
        });

        // PDFエクスポート完了イベント
        this.runtime.EventsOn('pdf-export-completed', (data: unknown) => {
            console.log('PDF export completed:', data);
            useExportStore.getState().setPdfExportProgress(false);
            useUIStore.getState().setStatusMessage('PDFエクスポートが完了しました', 3000);
        });

        // PDF表示エラーイベント
        this.runtime.EventsOn('pdf-open-error', (data: unknown) => {
            console.log('PDF open error:', data);
            const message = (data as { error?: string })?.error || 'PDFの表示に失敗しました';
            useUIStore.getState().setStatusMessage(message, 4000);
        });

        // PDFエクスポートエラーイベント
        this.runtime.EventsOn('pdf-export-error', (data: unknown) => {
            console.log('PDF export error:', data);
            useExportStore.getState().setPdfExportProgress(false);
            const payload = data as { message?: string; error?: string };
            const message = payload?.message || payload?.error || 'PDFエクスポートに失敗しました';
            useUIStore.getState().setStatusMessage(message, 4000);
        });

        this.setupCloseGuard();
    }

    private setupCloseGuard(): void {
        if (!this.runtime || !this.api) {
            return;
        }

        this.runtime.EventsOn('check-unsaved-before-close', async () => {
            if (this.components.accountingView && !await this.components.accountingView.confirmClose()) return;
            if (this.components.boardView?.hasUnsavedChanges() && !await this.components.boardView.flush()) {
                useUIStore.getState().setStatusMessage('ボードを保存できませんでした．ボードで保存エラーを確認してください．', 5000);
                return;
            }
            const docStore = useDocStore.getState();
            if (!docStore.hasUnsavedChanges) {
                this.api?.AllowClose();
                return;
            }

            const modalStore = useModalStore.getState();
            if (modalStore.unsavedConfirmModal.visible) {
                return;
            }

            modalStore.showUnsavedConfirmModal(
                async () => {
                    const saved = await this.saveCurrentFile();
                    if (saved) {
                        this.api?.AllowClose();
                    }
                },
                () => {
                    docStore.clearUnsavedChanges();
                    this.api?.AllowClose();
                }
            );
        });

        if (typeof window !== 'undefined' && !(window as any).go) {
            window.addEventListener('beforeunload', (event) => {
                if (useDocStore.getState().hasUnsavedChanges) {
                    event.preventDefault();
                    event.returnValue = '';
                }
            });
        }
    }

    private async saveCurrentFile(): Promise<boolean> {
        if (!this.api) {
            return false;
        }

        const docStore = useDocStore.getState();
        if (!docStore.currentPath) {
            useUIStore.getState().setStatusMessage('ファイルが選択されていません', 2000);
            return false;
        }

        if (docStore.currentPath.toLowerCase().endsWith('.board.md')) return await this.components.boardView?.flush() ?? false;

        if (docStore.currentPath.toLowerCase().endsWith('.pdf')) {
            useUIStore.getState().setStatusMessage('PDF閲覧中は保存できません', 2000);
            return false;
        }

        if (docStore.files.some((file) => file.path === docStore.currentPath && file.readOnly === true)) {
            useUIStore.getState().setStatusMessage('読み取り専用の文書です．', 2000);
            return false;
        }

        try {
            await this.api.SaveFile(docStore.currentPath, docStore.markdownContent);
            docStore.clearUnsavedChanges();
            useUIStore.getState().setStatusMessage('保存しました', 2000);
            return true;
        } catch (error) {
            console.error('Save failed:', error);
            useUIStore.getState().setStatusMessage('保存に失敗しました', 3000);
            return false;
        }
    }

    private async updateASRStatus(): Promise<void> {
        if (!this.api) {
            return;
        }

        try {
            const status = await this.api.GetASRStatus();
            useASRStore.getState().setStatus(status);

            // 初期化されていない場合は定期的にチェック
            if (status.initializing) {
                const startedAt = Date.now();
                const interval = setInterval(async () => {
                    try {
                        const newStatus = await this.api!.GetASRStatus();
                        const decision = getASRStatusPollingDecision(newStatus, Date.now() - startedAt);
                        if (decision === 'timeout') {
                            useASRStore.getState().setStatus(markASRInitializationStopped(newStatus));
                            useUIStore.getState().setStatusMessage('ASRの初期化がタイムアウトしました', 5000);
                            clearInterval(interval);
                            return;
                        }
                        useASRStore.getState().setStatus(newStatus);
                        if (decision === 'complete') {
                            clearInterval(interval);
                        }
                    } catch (error) {
                        const currentStatus = useASRStore.getState().status;
                        useASRStore.getState().setStatus(markASRInitializationStopped(currentStatus));
                        useUIStore.getState().setStatusMessage('ASRの初期化状態を取得できませんでした', 5000);
                        clearInterval(interval);
                        console.error('Failed to poll ASR status:', error);
                    }
                }, 2000);
            }
        } catch (error) {
            console.error('Failed to update ASR status:', error);
        }
    }

    private async refreshPreview(): Promise<void> {
        const docStore = useDocStore.getState();
        if (!docStore.currentPath || !this.api) {
            return;
        }
        if (docStore.currentPath.toLowerCase().endsWith('.pdf') || docStore.currentPath.toLowerCase().endsWith('.board.md')) {
            return;
        }

        try {
            await updateDocumentPreview(this.api, { reload: true });
        } catch (error) {
            console.error('Failed to refresh preview:', error);
        }
    }

    private async loadCustomCss(): Promise<void> {
        if (!this.api) {
            return;
        }
        try {
            const css = await this.api.GetCustomCSS();
            useCustomCssStore.getState().setCustomCss(css);
        } catch (error) {
            console.error('Failed to load custom CSS:', error);
        }
    }

    private async refreshGraph(): Promise<void> {
        if (this.components.graphView) {
            await this.components.graphView.refresh();
        }
    }

    destroy(): void {
        this.googleLoginEvents.abort();
        // 最終的なログを保存
        if (this.api) {
            eventLogger.saveToBackend().catch(err => {
                console.error('Failed to save logs on destroy:', err);
            });
        }

        // 自動保存を停止
        eventLogger.stopAutoSave();

        // コンポーネントのクリーンアップ
        Object.values(this.components).forEach((component) => {
            if (component) {
                component.destroy();
            }
        });
    }
}
