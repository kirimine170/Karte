import { icon } from './icons';
import { useUIStore } from '../stores/index';

const items = [
    { name: 'home', label: 'ホーム', glyph: 'house' },
    { name: 'files', label: 'ファイル', glyph: 'folder' },
    { name: 'inbox', label: '受信箱', glyph: 'inbox' },
    { name: 'board', label: 'ボード', fullLabel: 'コルクボード', glyph: 'layout-grid' },
    { name: 'accounting', label: '会計', glyph: 'calculator' },
    { name: 'image', label: '画像', glyph: 'image' },
    { name: 'csv', label: '表（CSV）', glyph: 'file-spreadsheet' },
    { name: 'graph', label: 'グラフ', glyph: 'share-2' },
] as const;

export class Rail {
    private readonly nav = document.querySelector<HTMLElement>('#mainContainer > .rail')!;
    private readonly inbox = document.querySelector<HTMLDialogElement>('#inboxPanel')!;
    private unsubscribe?: () => void;
    private observer?: MutationObserver;

    init(): void {
        for (const item of items) {
            const { name, label, glyph } = item;
            const fullLabel = 'fullLabel' in item ? item.fullLabel : label;
            const button = document.createElement('button');
            button.type = 'button';
            button.title = fullLabel;
            button.setAttribute('aria-label', fullLabel);
            button.dataset.rail = name;
            if (name === 'board' || name === 'accounting') button.dataset.needsTab = name;
            if (name === 'inbox') button.setAttribute('aria-haspopup', 'dialog');
            if (name === 'files') button.setAttribute('aria-controls', 'tree');
            button.innerHTML = `<span class="rail-icon">${icon(glyph)}</span><span class="rail-label">${label}</span>`;
            button.addEventListener('click', () => {
                if (button.hidden) return;
                const ui = useUIStore.getState();
                switch (name) {
                    case 'home':
                        if (!ui.homeVisible) ui.setHomeVisible(true);
                        break;
                    case 'files':
                        document.getElementById('sidebarToggle')?.click();
                        break;
                    case 'inbox':
                        ui.setHomeVisible(false);
                        document.getElementById('inboxBtn')?.click();
                        break;
                    default:
                        ui.setActiveTab(name);
                        ui.setHomeVisible(false);
                }
            });
            this.nav.append(button);
        }

        const sync = () => {
            const { homeVisible, activeTab, sidebarVisible } = useUIStore.getState();
            const current = this.inbox.open ? 'inbox' : homeVisible ? 'home' : activeTab === 'editor' ? 'files' : activeTab;
            for (const button of this.nav.querySelectorAll('button')) {
                if (button.dataset.rail === current) button.setAttribute('aria-current', 'page');
                else button.removeAttribute('aria-current');
            }
            const fullView = this.nav.parentElement?.matches('.workspace-mode, .postlab-mode, .accounting-mode, .media-view');
            this.nav.querySelector('[data-rail="files"]')
                ?.setAttribute('aria-expanded', String(!homeVisible && !fullView && sidebarVisible));
        };
        this.unsubscribe = useUIStore.subscribe(sync);
        this.observer = new MutationObserver(sync);
        this.observer.observe(this.inbox, { attributes: true, attributeFilter: ['open'] });
        sync();
    }

    setUnread(count: number): void {
        const button = this.nav.querySelector('[data-rail="inbox"]');
        button?.toggleAttribute('data-unread', count > 0);
        button?.setAttribute('aria-description', `未読 ${count} 件`);
    }

    destroy(): void {
        this.unsubscribe?.();
        this.observer?.disconnect();
        this.nav.replaceChildren();
    }
}
