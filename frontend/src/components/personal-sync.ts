import type { PersonalStatus, WailsAppAPI } from '../types/wails-api';
import { useDocStore, useUIStore } from '../stores/index';
import { isPersonalNote } from '../utils/file-label';

type PersonalAPI = Pick<WailsAppAPI,
    'PersonalStatus' | 'TestPersonal' | 'SavePersonal' | 'DisconnectPersonal' | 'SyncPersonal' | 'OpenPersonalFolder'>;

export function bindPersonalSync(panel: HTMLDetailsElement, api: PersonalAPI, refresh: () => Promise<void>): void {
    const form = panel.querySelector('form')!;
    const base = form.querySelector<HTMLInputElement>('input[name="base"]')!;
    const id = form.querySelector<HTMLInputElement>('input[name="id"]')!;
    const key = form.querySelector<HTMLInputElement>('input[name="key"]')!;
    const test = panel.querySelector<HTMLButtonElement>('[data-personal-test]')!;
    const disconnect = panel.querySelector<HTMLButtonElement>('[data-personal-disconnect]')!;
    const sync = panel.querySelector<HTMLButtonElement>('[data-personal-sync]')!;
    const folder = panel.querySelector<HTMLButtonElement>('[data-personal-folder]')!;
    const show = panel.querySelector<HTMLButtonElement>('[data-personal-show]')!;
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
        show.hidden = !connected;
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

    const update = (action: () => Promise<PersonalStatus>, pending = '', updateForm = true) => {
        const doc = useDocStore.getState();
        if (isPersonalNote(doc.currentPath) && doc.hasUnsavedChanges) {
            error.textContent = '編集中の Personal ノートを保存してから操作してください．';
            return;
        }
        void run(async () => {
            render(await action(), updateForm);
            await refresh();
        }, pending);
    };

    panel.addEventListener('toggle', () => {
        if (panel.open && !connected) void run(async () => render(await api.PersonalStatus()));
    });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        update(() => api.SavePersonal(base.value, id.value, key.value), '接続を確認しています．');
    });
    test.addEventListener('click', () => {
        if (!form.reportValidity()) return;
        void run(async () => {
            await api.TestPersonal(base.value, id.value, key.value);
            status.textContent = '接続できました．';
        }, '接続を確認しています．');
    });
    disconnect.addEventListener('click', () => {
        update(() => api.DisconnectPersonal());
    });
    sync.addEventListener('click', () => {
        update(() => api.SyncPersonal(), '同期しています．', false);
    });
    show.addEventListener('click', () => {
        const doc = useDocStore.getState();
        if (!doc.files.some(file => isPersonalNote(file.path))) {
            error.textContent = '同期済みのノートがありません．「今すぐ同期」を押してください．';
            return;
        }
        doc.setSearchQuery('');
        const ui = useUIStore.getState();
        ui.setActiveTab('editor');
        ui.setHomeVisible(false);
        ui.setSidebarVisible(true);
        panel.open = false;
        const menu = panel.closest<HTMLDetailsElement>('.more-controls');
        if (menu) menu.open = false;
        document.querySelector<HTMLButtonElement>('#tree [data-path^="karte-personal/"]')?.focus();
    });
    folder.addEventListener('click', () => {
        void run(() => api.OpenPersonalFolder());
    });
}
