import { googleAccountChanged, googleSyncText, openGoogleSetup } from './google-login';
import type { DecisionRecord, WailsAppAPI, WailsRuntimeAPI } from '../types/wails-api';

const statusLabels: Record<DecisionRecord['status'], string> = {
    open: '未決', decided: '決定', withdrawn: '撤回', superseded: '置換',
};

export class DecisionLog {
    private records: DecisionRecord[] = [];
    private readonly business: HTMLSelectElement;
    private readonly status: HTMLSelectElement;
    private readonly rows: HTMLElement;
    private readonly feedback: HTMLElement;

    constructor(
        private readonly root: HTMLDetailsElement,
        private readonly api: WailsAppAPI,
        private readonly runtime: WailsRuntimeAPI,
        refreshProposals: () => Promise<void>,
        signal: AbortSignal,
    ) {
        this.business = root.querySelector<HTMLSelectElement>('#decisionBusiness')!;
        this.status = root.querySelector<HTMLSelectElement>('#decisionStatus')!;
        this.rows = root.querySelector('#decisionRows')!;
        this.feedback = root.querySelector('#decisionFeedback')!;
        for (const [id, label] of Object.entries(statusLabels)) {
            this.status.add(new Option(label, id));
        }
        this.status.value = 'open';
        const exportForm = root.querySelector<HTMLFormElement>('#decisionExportForm')!;
        exportForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const button = exportForm.querySelector<HTMLButtonElement>('button')!;
            const recipient = exportForm.querySelector<HTMLSelectElement>('select')!;
            button.disabled = true;
            this.feedback.textContent = '';
            try {
                if (await this.api.ExportDecisionLog(recipient.value)) {
                    this.feedback.textContent = '決定ログを書き出しました．';
                }
            } catch {
                this.feedback.textContent = '決定ログを書き出せませんでした．';
            } finally {
                button.disabled = false;
            }
        }, { signal });
        this.bindGoogleAccount(signal);
        this.business.addEventListener('change', () => this.render(), { signal });
        this.status.addEventListener('change', () => this.render(), { signal });
        root.addEventListener('toggle', () => void this.refresh(), { signal });
        const form = root.querySelector<HTMLFormElement>('#decisionImportForm')!;
        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const button = form.querySelector<HTMLButtonElement>('button')!;
            const source = form.querySelector<HTMLInputElement>('input')!;
            button.disabled = true;
            this.feedback.textContent = '';
            try {
                const result = await this.api.ImportDecisionSummary(source.value);
                if (result) {
                    this.feedback.textContent = `候補 ${result.added}件を追加，出典 ${result.merged}件を統合，変更なし ${result.unchanged}件．`;
                    await refreshProposals();
                }
            } catch (error) {
                this.feedback.textContent = `取り込みに失敗しました．${String(error)}`;
            } finally {
                button.disabled = false;
            }
        }, { signal });
    }

    private bindGoogleAccount(signal: AbortSignal): void {
        const panel = this.root.querySelector<HTMLElement>('#decisionGoogleAccount');
        if (!panel) return;
        const status = panel.querySelector<HTMLElement>('[data-sync-status]')!;
        panel.querySelector('a')!.addEventListener('click', (event) => {
            event.preventDefault();
            document.dispatchEvent(new Event(openGoogleSetup));
        }, { signal });
        let request = 0;
        const refresh = async () => {
            if (!this.root.open) return;
            const current = ++request;
            let message;
            try {
                const account = await this.api.GoogleAccountStatus();
                message = account.keychainDenied ? 'キーチェーンへのアクセスが許可されませんでした．'
                    : account.clientConfigPending ? '保存したGoogleの設定を確認してください．'
                    : account.connected ? googleSyncText(await this.api.GoogleDecisionSyncStatus()) : 'Googleに未ログイン';
            } catch {
                message = '同期の状態を読み込めませんでした．';
            }
            if (!signal.aborted && current === request) status.textContent = message;
        };
        const onSync = () => {
            void refresh();
            void this.refresh();
        };
        this.root.addEventListener('toggle', () => void refresh(), { signal });
        document.addEventListener(googleAccountChanged, onSync, { signal });
        const stopSync = this.runtime.EventsOn('google-decision-sync', onSync);
        const stopSetup = this.runtime.EventsOn('google-sync-setup', () => void refresh());
        signal.addEventListener('abort', () => {
            stopSync();
            stopSetup();
        }, { once: true });
        void refresh();
    }

    async refresh(): Promise<void> {
        if (!this.root.open) return;
        try {
            this.records = await this.api.ListDecisionLog();
            const previous = this.business.value;
            const labels = new Map(this.records.map((record) => [record.business, record.business_label || record.business]));
            this.business.replaceChildren(new Option('すべて', ''));
            for (const [id, label] of Array.from(labels).sort((a, b) => a[1].localeCompare(b[1], 'ja'))) {
                this.business.add(new Option(label, id));
            }
            this.business.value = labels.has(previous) ? previous : '';
            this.render();
        } catch {
            this.records = [];
            this.rows.textContent = '決定ログを読み込めませんでした．';
        }
    }

    private render(): void {
        const rows = this.records.filter((record) =>
            (!this.business.value || record.business === this.business.value) &&
            (!this.status.value || record.status === this.status.value)
        );
        this.rows.replaceChildren();
        if (rows.length === 0) {
            this.rows.textContent = '該当する記録はありません．';
            return;
        }
        const list = document.createElement('ul');
        for (const record of rows) {
            const row = document.createElement('li');
            const text = document.createElement('p');
            text.textContent = record.content;
            const metadata = document.createElement('small');
            metadata.textContent = `${record.business_label || record.business} · ${statusLabels[record.status]} · ${record.date} · 更新 ${new Date(record.updated_at).toLocaleDateString('ja-JP')}`;
            row.append(text, metadata);
            const actions = document.createElement('div');
            record.sources.forEach(({ url }, index) => {
                const link = document.createElement('a');
                link.href = url;
                link.textContent = record.sources.length === 1 ? '出典' : `出典 ${index + 1}`;
                link.addEventListener('click', (event) => {
                    event.preventDefault();
                    this.runtime.BrowserOpenURL(url);
                });
                actions.append(link, ' ');
            });
            if (record.status === 'open' || record.status === 'decided') {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn-secondary';
                button.textContent = '撤回';
                button.addEventListener('click', async () => {
                    if (!window.confirm('この記録を撤回しますか？')) return;
                    button.disabled = true;
                    try {
                        await this.api.WithdrawDecision(record.decision_id);
                        this.feedback.textContent = '記録を撤回しました．';
                        await this.refresh();
                    } catch {
                        this.feedback.textContent = '記録を撤回できませんでした．';
                        button.disabled = false;
                    }
                });
                actions.append(button);
            }
            const identity = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = '記録ID';
            const ids = document.createElement('code');
            ids.textContent = [record.decision_id, record.supersedes && `置換元 ${record.supersedes}`, record.replaced_by && `置換先 ${record.replaced_by}`].filter(Boolean).join(' · ');
            identity.append(summary, ids);
            row.append(actions, identity);
            list.append(row);
        }
        this.rows.append(list);
    }
}
