import { shallow } from 'zustand/vanilla/shallow';
import { BaseComponent } from './component-base';
import { useUIStore, useDocStore, useBoardStore } from '../stores/index';
import { filterFilesByQuery, type FileItem } from '../logic';
import type { BoardDocument, WailsAppAPI } from '../types/wails-api';
import { eventLogger } from '../utils/event-logger';
import { updateDocumentPreview } from '../utils/preview-renderer';

export class Sidebar extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;
    private refreshRevision = 0;
    private announceRefresh = false;

    // DOM要素
    private searchInput: HTMLInputElement | null = null;
    private tree: HTMLElement | null = null;
    private refreshButton: HTMLButtonElement | null = null;
    private refreshStatus: HTMLElement | null = null;

    constructor(api: WailsAppAPI, parent?: HTMLElement) {
        super(parent);
        this.api = api;
    }

    init(): void {
        eventLogger.log('Sidebar', 'init');
        
        const side = document.querySelector('.side');
        if (!side) {
            console.error('Sidebar: .side element not found');
            return;
        }
        this.element = side as HTMLElement;

        // DOM要素の取得
        this.searchInput = document.getElementById('q') as HTMLInputElement;
        this.tree = document.getElementById('tree');
        this.refreshButton = document.getElementById('fileListRefreshBtn') as HTMLButtonElement | null;
        this.refreshStatus = document.getElementById('fileListStatus');

        // イベントリスナーの設定
        this.setupEventListeners();

        // 状態の購読
        this.subscribeToStores();

        // 初期状態の反映
        const uiStore = useUIStore.getState();
        const mainContainer = document.getElementById('mainContainer');
        if (mainContainer) {
            this.toggleClass(mainContainer, 'sidebar-hidden', !uiStore.sidebarVisible);
        }

        // ファイルリストの読み込み
        void this.refreshFileList();
    }

    private setupEventListeners(): void {
        const docStore = useDocStore.getState();

        if (this.refreshButton) {
            this.unsubscribe.push(this.addEventListener(this.refreshButton, 'click', () => {
                void this.refreshFileList(true);
            }));
        }
        if (this.tree) {
            this.unsubscribe.push(this.addEventListener(this.tree, 'click', (event) => {
                const item = event.target instanceof Element ? event.target.closest<HTMLElement>('.item[data-path]') : null;
                if (item?.dataset.path && this.tree?.contains(item)) {
                    void this.openFile(item.dataset.path);
                }
            }));
        }

        // 検索入力
        if (this.searchInput) {
            this.unsubscribe.push(
                this.addEventListener(this.searchInput, 'input', (e) => {
                    const target = e.target as HTMLInputElement;
                    eventLogger.log('Sidebar', 'search-input', { query: target.value });
                    docStore.setSearchQuery(target.value);
                })
            );
        }
    }

    private subscribeToStores(): void {
        // UI Store - サイドバーの表示/非表示
        this.unsubscribe.push(
            useUIStore.subscribe((state) => {
                const mainContainer = document.getElementById('mainContainer');
                if (mainContainer) {
                    this.toggleClass(mainContainer, 'sidebar-hidden', !state.sidebarVisible);
                }
            })
        );

        // Doc Store - ファイルリストと検索クエリ
        this.unsubscribe.push(
            useDocStore.subscribe(
                ({ files, searchQuery, currentPath }) => [files, searchQuery, currentPath] as const,
                ([files, searchQuery, currentPath]) => {
                    if (this.searchInput && this.searchInput.value !== searchQuery) {
                        this.searchInput.value = searchQuery;
                    }
                    this.renderFileList(files, searchQuery, currentPath);
                },
                { equalityFn: shallow },
            )
        );
    }

    // Shared by the explicit button and application events．Only the list changes．
    async refreshFileList(announce = false): Promise<void> {
        const revision = ++this.refreshRevision;
        this.announceRefresh ||= announce;
        this.setRefreshing(true);
        if (this.announceRefresh) this.setRefreshStatus('一覧を更新中．．．', 'loading');
        try {
            eventLogger.log('Sidebar', 'load-file-list-start');
            // Wails encodes an empty Go slice as null in existing Karte builds．
            const files = (await this.api.GetFileList()) ?? [];
            if (revision !== this.refreshRevision) return;
            useDocStore.getState().setFiles(files);
            eventLogger.log('Sidebar', 'load-file-list-success', { count: files.length });
            if (this.announceRefresh || this.refreshStatus?.hidden === false) {
                this.setRefreshStatus(`一覧を更新しました（全${files.length}件）`, 'success');
            }
        } catch (error) {
            if (revision !== this.refreshRevision) return;
            console.error('Failed to load file list:', error);
            eventLogger.log('Sidebar', 'load-file-list-error');
            this.setRefreshStatus('一覧を更新できませんでした．もう一度お試しください．', 'error');
            useUIStore.getState().setStatusMessage('ファイルリストの読み込みに失敗しました', 3000);
        } finally {
            if (revision === this.refreshRevision) {
                this.announceRefresh = false;
                this.setRefreshing(false);
            }
        }
    }

    private setRefreshing(refreshing: boolean): void {
        if (this.refreshButton) {
            this.refreshButton.disabled = refreshing;
            this.refreshButton.textContent = refreshing ? '更新中．．．' : '一覧を更新';
        }
        this.tree?.setAttribute('aria-busy', String(refreshing));
    }

    private setRefreshStatus(message: string, state: string): void {
        if (!this.refreshStatus) return;
        this.refreshStatus.textContent = message;
        this.refreshStatus.dataset.state = state;
        this.refreshStatus.hidden = false;
    }

    private renderFileList(files: FileItem[], query: string, currentPath: string): void {
        if (!this.tree) {
            return;
        }

        // 検索でフィルタリング
        const filteredFiles = filterFilesByQuery(files, query);

        // ファイルリストをクリア
        this.tree.innerHTML = '';

        if (!files.length) {
            const guide = this.createElement('p', 'file-list-empty');
            guide.textContent = '文書はまだありません．新規作成するか，受信箱から開けます．';
            this.tree.append(guide);
        }

        // ファイルアイテムをレンダリング
        const folders = new Map<string, HTMLElement>();
        filteredFiles.forEach((file) => {
            const path = file.path.replace(/^content\//, '');
            const parts = path.split('/');
            const folderPath = parts.slice(0, -1).join('/');
            let group = folders.get(folderPath);
            if (!group) {
                group = this.createElement('div', 'tree-folder');
                group.dataset.folderPath = folderPath;
                const heading = this.createElement('div', 'tree-heading');
                heading.textContent = folderPath ? `${folderPath} /` : '文書';
                group.append(heading);
                this.tree?.append(group);
                folders.set(folderPath, group);
            }
            const item = this.createElement('div', 'item');
            item.dataset.path = file.path;

            // 現在のファイルかどうか
            if (file.path === currentPath) {
                item.classList.add('active');
            }

            // 未保存インジケーター（将来実装）
            const unsavedDot = this.createElement('span', 'unsaved-dot');
            item.appendChild(unsavedDot);

            const label = this.createElement('span', 'tree-label');
            const title = this.createElement('span', 'tree-title');
            title.textContent = file.title || parts[parts.length - 1] || path;
            const caption = this.createElement('small', 'tree-path');
            caption.textContent = path;
            label.append(title, caption);
            item.append(label);
            group.append(item);
        });
    }

    async openFile(path: string, failureMessage = 'ファイルの読み込みに失敗しました'): Promise<boolean> {
        const docStore = useDocStore.getState();

        eventLogger.log('Sidebar', 'file-select', { path });

        // 未保存の変更がある場合は確認
        if (docStore.hasUnsavedChanges) {
            eventLogger.log('Sidebar', 'file-select-unsaved-warning', { path });
            // TODO: 未保存確認モーダルを表示
            const confirmed = window.confirm('未保存の変更があります。保存せずに続行しますか？');
            if (!confirmed) {
                eventLogger.log('Sidebar', 'file-select-cancelled', { path });
                return false;
            }
        }

        try {
            eventLogger.log('Sidebar', 'file-load-start', { path });
            if (path.toLowerCase().endsWith('.board.md')) {
                const board = await this.api.LoadBoard(path);
                this.applyBoardDocument(board);
                useUIStore.getState().setHomeVisible(false);
                eventLogger.log('Sidebar', 'board-load-success', { path });
                return true;
            }
            // ファイルを読み込む
            const content = await this.api.LoadFile(path);
            const ui = useUIStore.getState();
            ui.setActiveTab('editor');
            ui.setHomeVisible(false);
            docStore.setCurrentPath(path);
            if (path.toLowerCase().endsWith('.pdf')) {
                docStore.setMarkdownContent('');
                docStore.setPreviewHtml('');
                docStore.clearUnsavedChanges();
            } else {
                docStore.setMarkdownContent(content);
                docStore.clearUnsavedChanges();
                eventLogger.log('Sidebar', 'file-load-success', { path, contentLength: content.length });

                // プレビューを更新
                await this.updatePreview();
            }
            return true;
        } catch (error) {
            console.error('Failed to load file:', error);
            eventLogger.log('Sidebar', 'file-load-error', { path, error: String(error) });
            useUIStore.getState().setStatusMessage(failureMessage, 3000);
            return false;
        }
    }

    private async updatePreview(): Promise<void> {
        try {
            await updateDocumentPreview(this.api);
        } catch (error) {
            console.error('Failed to update preview:', error);
        }
    }

    private applyBoardDocument(board: BoardDocument): void {
        useBoardStore.getState().setBoard(board);
        useDocStore.getState().setCurrentPath(board.path);
        useDocStore.getState().setMarkdownContent(board.rawContent);
        useDocStore.getState().setPreviewHtml('');
        useDocStore.getState().clearUnsavedChanges();
        useUIStore.getState().setActiveTab('board');
    }

    destroy(): void {
        this.refreshRevision++;
        this.unsubscribe.forEach((unsub) => unsub());
        this.unsubscribe = [];
    }
}
