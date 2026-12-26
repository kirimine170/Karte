import type { PersonalStatus, WailsAppAPI } from '../types/wails-api';

type PersonalAPI = Pick<WailsAppAPI,
    'PersonalStatus' | 'TestPersonal' | 'SavePersonal' | 'DisconnectPersonal' | 'SyncPersonal' | 'OpenPersonalFolder'>;

export function bindPersonalSync(panel: HTMLDetailsElement, api: PersonalAPI): void {
    const form = panel.querySelector('form')!;
    const base = form.querySelector<HTMLInputElement>('input[name="base"]')!;
    const id = form.querySelector<HTMLInputElement>('input[name="id"]')!;
    const key = form.querySelector<HTMLInputElement>('input[name="key"]')!;
    const test = panel.querySelector<HTMLButtonElement>('[data-personal-test]')!;
    const disconnect = panel.querySelector<HTMLButtonElement>('[data-personal-disconnect]')!;
    const sync = panel.querySelector<HTMLButtonElement>('[data-personal-sync]')!;
    const folder = panel.querySelector<HTMLButtonElement>('[data-personal-folder]')!;
    const controls = [...panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')];
    const status = panel.querySelector<HTMLElement>('[data-personal-status]')!;
    const help = panel.querySelector<HTMLElement>('[data-personal-help]')!;
    const result = panel.querySelector<HTMLElement>('[data-personal-result]')!;
    const conflicts = panel.querySelector<HTMLUListElement>('[data-personal-conflicts]')!;
    const error = panel.querySelector<HTMLElement>('[data-personal-error]')!;
    const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    let connected = false;
    let busy = false;

    const render = (value: PersonalStatus, updateForm = true) => {
        connected = value.connected;
        help.hidden = !connected;
        if (updateForm) {
            base.value = value.connected ? value.base : '';
            id.value = value.handle ? '@' + value.handle : '';
            key.value = '';
            key.placeholder = value.keySaved ? '保存済み' : value.connected ? 'この起動中のみ設定済み' : 'kp_…';
        }
        save.textContent = value.persistent ? '接続を保存' : 'この起動中だけ接続';
        status.textContent = value.connected ? `接続先を設定済み（@${value.handle}）．` : '未接続です．';
        if (!value.persistent) status.textContent += ' この環境ではキーを起動中だけ使います．';
        const last = value.last;
        result.textContent = last
            ? `最終同期 ${new Date(last.at).toLocaleString('ja-JP')}．受信 ${last.pulled} 件，送信 ${last.pushed} 件，`
                + `削除はローカル ${last.localDeleted} 件・Personal ${last.remoteDeleted} 件，競合 ${last.conflicts?.length ?? 0} 件．`
            : '';
        const items = (last?.conflicts ?? []).map((message) => {
            const item = document.createElement('li');
            item.textContent = message;
            return item;
        });
        conflicts.replaceChildren(...items);
        conflicts.hidden = items.length === 0;
        error.textContent = value.error ?? last?.error ?? '';
    };

    const run = async (action: () => Promise<void>, pending = '') => {
        if (busy) return;
        busy = true;
        controls.forEach((control) => { control.disabled = true; });
        error.textContent = '';
        if (pending) status.textContent = pending;
        try {
            await action();
        } catch (reason) {
            if (pending) status.textContent = connected ? '接続先を設定済みです．' : '未接続です．';
            error.textContent = reason instanceof Error ? reason.message : String(reason);
        } finally {
            busy = false;
            controls.forEach((control) => { control.disabled = false; });
            disconnect.disabled = sync.disabled = folder.disabled = !connected;
        }
    };

    panel.addEventListener('toggle', () => {
        if (panel.open && !connected) void run(async () => render(await api.PersonalStatus()));
    });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(async () => render(await api.SavePersonal(base.value, id.value, key.value)), '接続を確認しています．');
    });
    test.addEventListener('click', () => {
        if (!form.reportValidity()) return;
        void run(async () => {
            await api.TestPersonal(base.value, id.value, key.value);
            status.textContent = '接続できました．';
        }, '接続を確認しています．');
    });
    disconnect.addEventListener('click', () => {
        void run(async () => render(await api.DisconnectPersonal()));
    });
    sync.addEventListener('click', () => {
        void run(async () => render(await api.SyncPersonal(), false), '同期しています．');
    });
    folder.addEventListener('click', () => {
        void run(() => api.OpenPersonalFolder());
    });
}
