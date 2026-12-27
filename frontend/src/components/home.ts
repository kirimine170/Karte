import { useDocStore, useUIStore } from '../stores/index';
import { fileCaptions, fileTitle, isPersonalNote } from '../utils/file-label';
import { observeTabAvailability } from '../utils/tab-availability';

const recentKey = 'karte.recentDocs';
const recentLimit = 6;

function readRecent(): string[] {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(recentKey) ?? '[]');
        return Array.isArray(saved)
            ? [...new Set(saved.filter((path): path is string => typeof path === 'string' && path.length > 0))].slice(0, recentLimit)
            : [];
    } catch {
        return [];
    }
}

function hasHistory(): boolean {
    try {
        return localStorage.getItem(recentKey) !== null;
    } catch {
        return false;
    }
}

export class Home {
    private readonly main = document.getElementById('mainContainer')!;
    private readonly view = document.getElementById('homeView')!;
    private readonly events = new AbortController();
    private readonly cleanup: (() => void)[] = [];
    private recent = readRecent();
    private useSuggestions = !hasHistory();
    private opening = false;

    constructor(
        private readonly openDocument: (path: string, onMissing: () => void) => Promise<boolean>,
        private readonly setRailUnread: (count: number) => void,
    ) {}

    init(): void {
        this.cleanup.push(observeTabAvailability(this.main));

        const syncView = () => {
            const visible = useUIStore.getState().homeVisible;
            this.main.classList.toggle('home-mode', visible);
            this.view.hidden = !visible;
            if (visible) this.renderDate();
        };
        this.cleanup.push(useUIStore.subscribe((state, previous) => {
            if (state.homeVisible !== previous.homeVisible) syncView();
        }));
        syncView();

        const status = this.view.querySelector('[data-home-status]');
        this.cleanup.push(useUIStore.subscribe((state, previous) => {
            if (status && state.statusMessage !== previous.statusMessage) status.textContent = state.statusMessage;
        }));

        this.cleanup.push(useDocStore.subscribe((state, previous) => {
            if (state.currentPath && state.currentPath !== previous.currentPath) {
                this.remember(state.currentPath);
                if (useUIStore.getState().homeVisible) useUIStore.getState().setHomeVisible(false);
            }
            if (state.files !== previous.files || state.currentPath !== previous.currentPath) this.renderFiles();
        }));
        this.renderFiles();
        this.observeUnread();

        this.view.addEventListener('click', (event) => {
            const button = event.target instanceof Element ? event.target.closest('button') : null;
            if (!button || button.hidden) return;
            const ui = useUIStore.getState();
            const docs = useDocStore.getState();
            switch (button.dataset.home) {
                case 'board':
                case 'accounting':
                    ui.setActiveTab(button.dataset.home);
                    ui.setHomeVisible(false);
                    break;
                case 'inbox':
                    ui.setHomeVisible(false);
                    document.getElementById('inboxBtn')?.click();
                    break;
                case 'shared':
                    docs.setSearchQuery('');
                    ui.setActiveTab('editor');
                    ui.setSidebarVisible(true);
                    ui.setHomeVisible(false);
                    this.main.querySelector<HTMLElement>('[data-folder-path="shared"], [data-folder-path^="shared/"]')
                        ?.scrollIntoView({ block: 'start' });
                    document.getElementById('q')?.focus({ preventScroll: true });
                    break;
                default:
                    if (button.dataset.path) void this.openRecent(button.dataset.path);
            }
        }, { signal: this.events.signal });
    }

    private renderDate(): void {
        const now = new Date();
        const format = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
        const time = this.view.querySelector('time')!;
        time.dateTime = now.toISOString();
        time.textContent = format.format(now);
        this.view.querySelector('[data-home-zone]')!.textContent = `ZONE / ${format.resolvedOptions().timeZone}`;
    }

    private async openRecent(path: string): Promise<void> {
        if (this.opening) return;
        this.opening = true;
        try {
            const opened = await this.openDocument(path, () => {
                this.useSuggestions = false;
                this.recent = this.recent.filter((item) => item !== path);
                this.saveRecent();
                this.renderFiles();
            });
            if (opened) {
                this.remember(path);
                this.renderFiles();
            }
        } finally {
            this.opening = false;
        }
    }

    private remember(path: string): void {
        this.useSuggestions = false;
        this.recent = [path, ...this.recent.filter((item) => item !== path)].slice(0, recentLimit);
        this.saveRecent();
    }

    private saveRecent(): void {
        try {
            localStorage.setItem(recentKey, JSON.stringify(this.recent));
        } catch {
            // 保存できないときも，開いている間は履歴を使う．
        }
    }

    private renderFiles(): void {
        const { files, currentPath } = useDocStore.getState();
        const byPath = new Map(files.map((file) => [file.path, file]));
        const displayed = this.useSuggestions ? files.slice(0, recentLimit)
            : this.recent.filter(path => !isPersonalNote(path) || byPath.has(path))
                .map((path) => byPath.get(path) ?? { path, title: '' });
        const captions = fileCaptions(displayed);
        const list = this.view.querySelector('#homeRecent')!;
        list.replaceChildren(...displayed.map((file) => {
            const item = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.path = file.path;
            button.title = isPersonalNote(file.path) ? `Karte Personal · ${fileTitle(file)}` : file.path;
            button.setAttribute('aria-description', button.title);
            if (file.path === currentPath) button.setAttribute('aria-current', 'true');
            const title = document.createElement('span');
            title.textContent = fileTitle(file);
            button.append(title);
            const captionText = captions.get(file.path);
            if (captionText) {
                const caption = document.createElement('small');
                caption.textContent = captionText;
                button.append(caption);
            }
            item.append(button);
            return item;
        }));
        this.view.querySelector<HTMLElement>('#homeEmpty')!.hidden = displayed.length > 0;

        const folders = new Set(files.flatMap(({ path }) => path.match(/^(?:content\/)?shared\/([^/]+)\//)?.[1] ?? []));
        this.view.querySelector('#homeFolders')!.textContent = folders.size
            ? `${folders.size} 件のフォルダ`
            : '共有フォルダはありません．';
    }

    private observeUnread(): void {
        const badge = document.querySelector<HTMLElement>('#inboxBtn [data-inbox-count]')!;
        const count = this.view.querySelector('#homeUnread')!;
        const sync = () => {
            const unread = badge.hidden ? 0 : Number(badge.textContent) || 0;
            count.textContent = `未読 ${unread} 件`;
            this.setRailUnread(unread);
        };
        const observer = new MutationObserver(sync);
        observer.observe(badge, { attributes: true, attributeFilter: ['hidden'], childList: true, characterData: true, subtree: true });
        this.cleanup.push(() => observer.disconnect());
        sync();
    }

    destroy(): void {
        this.events.abort();
        for (const stop of this.cleanup) stop();
    }
}
