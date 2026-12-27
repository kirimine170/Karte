import { shallow } from 'zustand/vanilla/shallow';
import { BaseComponent } from './component-base';
import { useUIStore, useDocStore, useBoardStore } from '../stores/index';
import { filterFilesByQuery } from '../logic';
import type { BoardDocument, FileItem, WailsAppAPI } from '../types/wails-api';
import { eventLogger } from '../utils/event-logger';
import { fileCaptions, fileTitle, inboxMonth, isPersonalNote, shortPath } from '../utils/file-label';
import { missingDocumentMessage } from '../utils/preview-links';
import { updateDocumentPreview } from '../utils/preview-renderer';

export class Sidebar extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;
    private refreshRevision = 0;
    private openRevision = 0;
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
            const label = this.refreshButton.querySelector('[data-refresh-label]') ?? this.refreshButton;
            label.textContent = refreshing ? '更新中．．．' : '一覧を更新';
        }
        this.tree?.setAttribute('aria-busy', String(refreshing));
    }

    async refreshPersonal(): Promise<void> {
        await this.refreshFileList();
        const doc = useDocStore.getState();
        if (!isPersonalNote(doc.currentPath) || doc.hasUnsavedChanges) return;
        if (!doc.files.some(file => file.path === doc.currentPath)) {
            doc.setCurrentPath('');
            doc.setMarkdownContent('');
            return;
        }
        await updateDocumentPreview(this.api, { reload: true });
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

        const previous = new Map(Array.from(this.tree.querySelectorAll<HTMLDetailsElement>('details[data-month]'),
            (month) => [month.dataset.month, month.open]));
        const filtered = filterFilesByQuery(files, query);
        const captions = fileCaptions(filtered);
        const folders = new Map<string, HTMLElement>();
        const months = new Map<string, HTMLDetailsElement>();
        this.tree.replaceChildren();

        if (!files.length) {
            const guide = this.createElement('p', 'file-list-empty');
            guide.textContent = '文書はまだありません．新規作成するか，受信箱から開けます．';
            this.tree.append(guide);
        }

        for (const file of filtered) {
            const personal = isPersonalNote(file.path);
            // Local folder keys are relative to content/ and never start with a slash.
            const folderPath = personal ? '/karte-personal' : file.path.replace(/^content\//, '').split('/').slice(0, -1).join('/');
            const month = inboxMonth(file.path);
            let group = folders.get(folderPath);
            if (!group) {
                group = this.createElement('div', 'tree-folder');
                group.dataset.folderPath = folderPath;
                folders.set(folderPath, group);
                if (month) {
                    let section = months.get(month);
                    if (!section) {
                        section = document.createElement('details');
                        section.dataset.month = month;
                        const heading = document.createElement('summary');
                        heading.className = 'tree-heading';
                        heading.textContent = `受信箱 ${month}`;
                        section.append(heading);
                        months.set(month, section);
                    }
                    section.append(group);
                } else {
                    const heading = this.createElement('div', 'tree-heading');
                    heading.textContent = personal ? 'Karte Personal' : folderPath ? shortPath(folderPath) : '文書';
                    if (!personal && heading.textContent !== folderPath && folderPath) {
                        heading.title = folderPath;
                        heading.tabIndex = 0;
                        heading.setAttribute('aria-description', folderPath);
                    }
                    group.append(heading);
                }
            }

            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'item';
            item.dataset.path = file.path;
            item.title = personal ? `Karte Personal · ${fileTitle(file)}` : file.path;
            item.setAttribute('aria-description', item.title);
            if (file.path === currentPath) {
                item.classList.add('active');
                item.setAttribute('aria-current', 'true');
            }

            const label = this.createElement('span', 'tree-label');
            const title = this.createElement('span', 'tree-title');
            title.textContent = fileTitle(file);
            label.append(title);
            const captionText = captions.get(file.path);
            if (captionText) {
                const caption = this.createElement('small', 'tree-path');
                caption.textContent = captionText;
                label.append(caption);
            }
            item.append(label);
            group.append(item);
        }

        const documents = folders.get('');
        if (documents) this.tree.append(documents);
        const sortedMonths = [...months.keys()].sort().reverse();
        for (const [index, month] of sortedMonths.entries()) {
            const section = months.get(month)!;
            section.open = Boolean(query || section.querySelector('.active')) || (previous.get(month) ?? index === 0);
            this.tree.append(section);
        }
        for (const [path, group] of folders) {
            if (path && !inboxMonth(path + '/')) this.tree.append(group);
        }
    }

    async openFile(path: string, failureMessage = 'ファイルの読み込みに失敗しました', onMissing?: () => void): Promise<boolean> {
        const docStore = useDocStore.getState();
        const revision = ++this.openRevision;
        const isPdf = path.toLowerCase().endsWith('.pdf');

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
            if (onMissing && !docStore.files.some((file) => file.path === path)) {
                const files = (await this.api.GetFileList()) ?? [];
                if (revision !== this.openRevision) return false;
                docStore.setFiles(files);
                if (!files.some((file) => file.path === path)) {
                    onMissing();
                    useUIStore.getState().setStatusMessage(missingDocumentMessage);
                    return false;
                }
            }
            eventLogger.log('Sidebar', 'file-load-start', { path });
            const board = path.toLowerCase().endsWith('.board.md') ? await this.api.LoadBoard(path) : undefined;
            const content = board ? board.rawContent : await this.api.LoadFile(path);
            if (isPdf && onMissing) await this.api.GetPdfFileURL(path);
            if (revision !== this.openRevision) return false;
            if (isPersonalNote(path) && !useDocStore.getState().files.some(file => file.path === path)) return false;
            if (board && !onMissing) {
                this.applyBoardDocument(board);
                useUIStore.getState().setHomeVisible(false);
                eventLogger.log('Sidebar', 'board-load-success', { path });
                return true;
            }
            if (board) useBoardStore.getState().setBoard(board);
            const ui = useUIStore.getState();
            if (onMissing) {
                docStore.setSearchQuery('');
                ui.setSidebarVisible(true);
            }
            ui.setActiveTab('editor');
            ui.setHomeVisible(false);
            docStore.setCurrentPath(path, Boolean(board));
            if (onMissing) this.tree?.querySelector('.item.active')?.scrollIntoView?.({ block: 'nearest' });
            if (isPdf) {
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
            if (onMissing && revision === this.openRevision && useDocStore.getState().currentPath === path &&
                (board || isPdf || useDocStore.getState().files.some((file) => file.path === path && file.readOnly === true))) {
                document.getElementById(isPdf ? 'pdfPane' : 'preview')?.focus();
            }
            return revision === this.openRevision;
        } catch (error) {
            console.error('Failed to load file:', error);
            eventLogger.log('Sidebar', 'file-load-error', { path, error: String(error) });
            if (onMissing && revision === this.openRevision) {
                try {
                    const files = (await this.api.GetFileList()) ?? [];
                    if (revision !== this.openRevision) return false;
                    if (!files.some((file) => file.path === path)) {
                        docStore.setFiles(files);
                        onMissing();
                        useUIStore.getState().setStatusMessage(missingDocumentMessage);
                        return false;
                    }
                } catch {
                    // 一覧を確認できないときは履歴を残す．
                }
            }
            if (revision === this.openRevision) useUIStore.getState().setStatusMessage(failureMessage);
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
        this.openRevision++;
        this.unsubscribe.forEach((unsub) => unsub());
        this.unsubscribe = [];
    }
}
