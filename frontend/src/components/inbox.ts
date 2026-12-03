import { convertMarkdownToHtml } from '../logic';
import type { EphyProposal, InboxEvent, InboxItem, WailsAppAPI } from '../types/wails-api';

type Folder = 'inbox' | 'review' | 'trash' | 'sent' | 'threads';

interface Row {
    id: string;
    sender: string;
    subject: string;
    at: string;
    unread: boolean;
}

const dateFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
const eventLabels: Record<InboxEvent['type'], string> = {
    received: '受信', read: '既読にした', unread: '未読に戻した', trashed: 'ゴミ箱に移した',
    restored: 'ゴミ箱から戻した', filed: 'ファイルした', returned: '受信箱に戻した', edited: '編集した',
};
const sensitivityLabels: Record<string, string> = {
    public: '公開', internal: '内部向け', confidential: '機密', restricted: '閲覧制限あり',
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label: string, action: () => void): HTMLButtonElement {
    const node = element('button', label);
    node.type = 'button';
    node.className = 'btn';
    node.addEventListener('click', action);
    return node;
}

function dateText(value: string): string {
    const date = Date.parse(value);
    return Number.isNaN(date) ? '日時不明' : dateFormat.format(date);
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function labels(value: unknown): string {
    return Array.isArray(value) ? value.map(text).filter(Boolean).join('、') : '';
}

// Copy only formatting and text from the inert template. Received content cannot load resources or run scripts.
const formatting = new Set([
    'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'strong', 'i', 'em', 'del',
    'pre', 'code', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);

function markdown(body: string): HTMLElement {
    const template = element('template');
    template.innerHTML = convertMarkdownToHtml(body);
    const output = element('div');
    output.className = 'inbox-body';

    function copy(source: ParentNode, target: HTMLElement): void {
        for (const child of source.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
                target.append(child.textContent ?? '');
            } else if (child instanceof HTMLElement) {
                if (formatting.has(child.localName)) {
                    const node = document.createElement(child.localName);
                    copy(child, node);
                    target.append(node);
                } else if (child.localName === 'a') {
                    copy(child, target);
                } else if (child instanceof HTMLImageElement) {
                    target.append(child.alt);
                }
            }
        }
    }
    copy(template.content, output);
    return output;
}

function messageRow(item: InboxItem): Row {
    return {
        id: item.id, sender: item.from.id, subject: item.subject,
        at: item.received_at, unread: !item.state.read,
    };
}

function proposalRow(proposal: EphyProposal): Row {
    const front = proposal.proposed_frontmatter;
    return {
        id: proposal.candidate_id,
        sender: '',
        subject: text(front?.subject) || text(front?.title) || '確認が必要な文書',
        at: proposal.created_at,
        unread: false,
    };
}

export class Inbox {
    private readonly events = new AbortController();
    private folder: Folder = 'inbox';
    private selected = '';
    private selection = 0;
    private messages: InboxItem[] = [];
    private trash: InboxItem[] = [];
    private proposals: EphyProposal[] = [];
    private reviewHasErrors = false;
    private timer?: number;
    private pending?: Promise<void>;
    private change?: Promise<void>;
    private listKey = '';

    private readonly openButton = document.querySelector<HTMLButtonElement>('#inboxBtn')!;
    private readonly count = this.openButton.querySelector<HTMLElement>('[data-inbox-count]')!;
    private readonly panel = document.querySelector<HTMLDialogElement>('#inboxPanel')!;
    private readonly list = this.panel.querySelector<HTMLElement>('[data-inbox-list]')!;
    private readonly detail = this.panel.querySelector<HTMLElement>('[data-inbox-detail]')!;
    private readonly error = this.panel.querySelector<HTMLElement>('[data-inbox-error]')!;
    private readonly folders = this.panel.querySelectorAll<HTMLButtonElement>('[data-folder]');

    constructor(
        private readonly api: WailsAppAPI,
        private readonly openReview: (id?: string) => void,
        private readonly openDocument: (path: string) => void,
    ) {}

    init(): void {
        const { signal } = this.events;
        this.openButton.addEventListener('click', () => {
            this.panel.showModal();
            this.showError('');
            this.renderList();
            void this.refreshNow();
        }, { signal });
        this.panel.addEventListener('close', () => this.clearSelection(), { signal });
        for (const folder of this.folders) {
            folder.addEventListener('click', () => {
                this.folder = folder.dataset.folder as Folder;
                for (const node of this.folders) {
                    node.setAttribute('aria-pressed', String(node === folder));
                }
                this.clearSelection();
                this.renderList();
            }, { signal });
        }
        void this.refresh();
        this.timer = window.setInterval(() => void this.refresh(), 5000);
    }

    destroy(): void {
        this.events.abort();
        window.clearInterval(this.timer);
        if (this.panel.open) this.panel.close();
    }

    private async refreshNow(): Promise<void> {
        await this.pending;
        await this.refresh();
    }

    private refresh(): Promise<void> | undefined {
        if (this.pending || this.change || this.events.signal.aborted) return this.pending;
        this.pending = this.loadLists().finally(() => { this.pending = undefined; });
        return this.pending;
    }

    private async loadLists(): Promise<void> {
        const opened = this.panel.open;
        const results = await Promise.allSettled([
            this.api.ListInbox(),
            opened ? this.api.ListInboxTrash() : Promise.resolve(this.trash),
            opened ? this.api.ListEphyProposals() : Promise.resolve(null),
        ] as const);
        if (this.events.signal.aborted) return;
        const [messages, trash, review] = results;
        if (messages.status === 'fulfilled') {
            this.messages = (messages.value ?? []).filter((item) => item.state.status === 'inbox');
            const unread = this.messages.filter((item) => !item.state.read).length;
            this.count.textContent = String(unread);
            this.count.hidden = !unread;
            this.openButton.setAttribute('aria-label', `受信箱、未読 ${unread}件`);
        }
        if (!opened || !this.panel.open) return;
        if (trash.status === 'fulfilled') this.trash = trash.value ?? [];
        if (review.status === 'fulfilled') {
            this.proposals = review.value?.proposals?.map(({ proposal }) => proposal) ?? [];
            this.reviewHasErrors = Boolean(review.value?.errors?.length);
        }
        this.showError(results.some((result) => result.status === 'rejected') ? '一覧の一部を読み込めませんでした。' : '');
        this.renderList();
    }

    private showError(message: string): void {
        this.error.textContent = message;
        this.error.hidden = !message;
    }

    private clearSelection(): void {
        this.selection++;
        this.selected = '';
        this.detail.replaceChildren(element('p', '一覧から読みたい項目を選んでください。'));
    }

    private renderList(): void {
        const messages = this.folder === 'trash' ? this.trash : this.messages;
        const rows = this.folder === 'review' ? this.proposals.map(proposalRow)
            : this.folder === 'inbox' || this.folder === 'trash' ? messages.map(messageRow) : [];
        if (!this.detail.hasChildNodes() || (this.selected && !rows.some(({ id }) => id === this.selected))) {
            this.clearSelection();
        }
        const reviewNotice = this.folder === 'review' && this.reviewHasErrors;
        const key = JSON.stringify([this.folder, rows, reviewNotice]);
        if (key !== this.listKey) {
            this.listKey = key;
            const focused = this.list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.item : undefined;
            const entries = rows.map((row) => {
                const node = button('', () => void this.openItem(row.id));
                node.className = 'inbox-row';
                node.dataset.item = row.id;
                const sender = row.sender || '差出人不明';
                node.append(
                    element('span', row.unread ? `● 未読 · ${sender}` : sender),
                    element('strong', row.subject),
                    element('time', dateText(row.at)),
                );
                if (row.unread) node.classList.add('unread');
                return node;
            });
            const placeholder = this.folder === 'sent' || this.folder === 'threads' ? 'この機能はこれからです。' : '項目はありません。';
            this.list.replaceChildren(...(entries.length || reviewNotice ? entries : [element('p', placeholder)]));
            if (reviewNotice) {
                const notice = element('p');
                notice.append(button('候補レビューのお知らせを見る', () => this.handoff()));
                this.list.append(notice);
            }
            if (focused) {
                const activeFolder = this.panel.querySelector<HTMLButtonElement>('[data-folder][aria-pressed="true"]');
                (entries.find((node) => node.dataset.item === focused) ?? activeFolder)?.focus();
            }
        }
        for (const node of this.list.querySelectorAll<HTMLButtonElement>('[data-item]')) {
            node.setAttribute('aria-pressed', String(node.dataset.item === this.selected));
        }
    }

    private async openItem(id: string): Promise<void> {
        const selection = ++this.selection;
        this.selected = id;
        this.renderList();
        if (this.folder === 'review') {
            const proposal = this.proposals.find((item) => item.candidate_id === id);
            if (!proposal) return;
            const row = proposalRow(proposal);
            this.renderDetail(row, '作成日時', proposal.proposed_body, [
                `機密度  ${sensitivityLabels[proposal.sensitivity] ?? proposal.sensitivity}`,
            ], button('候補レビューで開く', () => this.handoff(id)));
            return;
        }

        const fromInbox = this.folder === 'inbox';
        this.detail.replaceChildren(element('p', '本文を読み込んでいます。'));
        try {
            await this.change;
            if (!this.isSelected(selection)) return;
            const item = await this.api.ReadInboxItem(id);
            if (!this.isSelected(selection)) return;
            this.showMessage(item);
            if (fromInbox && !item.state.read && !item.state.trashed) {
                await this.changeItem(selection, () => this.api.MarkInboxRead(id, true), id);
            }
        } catch {
            if (this.isSelected(selection)) this.detail.replaceChildren(element('p', '本文を読み込めませんでした。'));
        }
    }

    private handoff(id?: string): void {
        this.panel.close();
        this.openReview(id);
    }

    private isSelected(selection: number): boolean {
        return this.panel.open && this.selection === selection;
    }

    private async changeItem(selection: number, action: () => Promise<void>, reloadId?: string): Promise<void> {
        if (this.change) return;
        const controls = this.detail.querySelectorAll<HTMLButtonElement>('button');
        for (const control of controls) control.disabled = true;
        this.change = this.applyChange(selection, action, reloadId);
        try {
            await this.change;
        } finally {
            this.change = undefined;
            for (const control of controls) control.disabled = false;
            await this.refresh();
        }
    }

    private async applyChange(selection: number, action: () => Promise<void>, reloadId?: string): Promise<void> {
        try {
            await this.pending;
            if (!this.isSelected(selection)) return;
            await action();
            if (reloadId && this.isSelected(selection)) {
                const item = await this.api.ReadInboxItem(reloadId);
                if (this.isSelected(selection)) this.showMessage(item);
            }
        } catch {
            if (this.isSelected(selection)) this.detail.append(element('p', '変更を反映できませんでした。'));
        }
    }

    private editMessage(item: InboxItem, selection: number): void {
        if (this.change || !this.isSelected(selection)) return;
        const open = () => {
            if (!this.isSelected(selection)) return;
            this.panel.close();
            this.openDocument(item.path);
        };
        if (this.folder === 'inbox' && !item.state.read && !item.state.trashed) {
            void this.changeItem(selection, async () => {
                await this.api.MarkInboxRead(item.id, true);
                open();
            });
        } else {
            open();
        }
    }

    private showMessage(item: InboxItem): void {
        const { id, state, metadata } = item;
        const selection = this.selection;
        const move = state.trashed
            ? button('ゴミ箱から戻す', () => void this.changeItem(selection, () => this.api.RestoreInboxItem(id)))
            : button('ゴミ箱に移す', () => void this.changeItem(selection, () => this.api.TrashInboxItem(id)));
        const actions = element('div');
        actions.className = 'inbox-actions';
        actions.append(button('Karteで編集', () => this.editMessage(item, selection)));
        if (!state.trashed) {
            actions.append(button(state.read ? '未読に戻す' : '既読にする',
                () => void this.changeItem(selection, () => this.api.MarkInboxRead(id, !state.read), id)));
        }
        actions.append(move);
        const visibility = labels(metadata?.visibility) || labels(metadata?.visibility_tags);
        const tags = labels(metadata?.labels);
        const extra = [];
        if (visibility) extra.push(`公開範囲  ${visibility}`);
        if (tags) extra.push(`ラベル  ${tags}`);
        this.renderDetail(messageRow(item), '受信日時', item.body, extra, actions);

        const history = element('ol');
        const events = [...(item.events ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        for (const event of events) {
            history.append(element('li', `${dateText(event.at)} · ${eventLabels[event.type] ?? event.type} · ${event.actor}`));
        }
        if (events.length) this.detail.append(element('h3', '履歴'), history);
    }

    private renderDetail(row: Row, timeLabel: string, body: string, extra: string[], actions: HTMLElement): void {
        this.detail.replaceChildren(
            element('h2', row.subject),
            element('p', `差出人  ${row.sender || '不明'}`),
            element('p', `${timeLabel}  ${dateText(row.at)}`),
            ...extra.map((line) => element('p', line)),
            actions,
            body.trim() ? markdown(body) : element('p', '本文はありません。'),
        );
        this.detail.scrollTop = 0;
    }
}
