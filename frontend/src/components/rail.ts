import { useUIStore } from '../stores/index';

const items = [
    { name: 'home', label: 'ホーム', icon: 'M3 11l9-8 9 8M5 10v11h14V10M10 21v-7h4v7' },
    { name: 'files', label: 'ファイル', icon: 'M3 6h7l2 2h9v12H3z' },
    { name: 'inbox', label: '受信箱', icon: 'M3 6h18v13H3zM3 6l9 7 9-7' },
    { name: 'board', label: 'コルクボード', icon: 'M4 4h16v16H4zM11 4v16M11 12h9' },
    { name: 'accounting', label: '会計', icon: 'M5 3h14v18H5zM8 8h8m-8 4h8m-8 4h8' },
    { name: 'graph', label: 'グラフ', icon: 'M8 11l8-5M8 13l8 5M8 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm13-7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zm0 14a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z' },
] as const;

export class Rail {
    private readonly nav = document.querySelector<HTMLElement>('#mainContainer > .rail')!;
    private readonly inbox = document.querySelector<HTMLDialogElement>('#inboxPanel')!;
    private unsubscribe?: () => void;
    private observer?: MutationObserver;

    init(): void {
        for (const { name, label, icon } of items) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = label;
            button.setAttribute('aria-label', label);
            button.dataset.rail = name;
            if (name === 'board' || name === 'accounting') button.dataset.needsTab = name;
            if (name === 'inbox') button.setAttribute('aria-haspopup', 'dialog');
            if (name === 'files') button.setAttribute('aria-controls', 'tree');
            button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon}"/></svg>`;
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
            const fullView = this.nav.parentElement?.matches('.workspace-mode, .postlab-mode, .accounting-mode');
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
