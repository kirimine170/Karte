import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import html from '../../../index.html?raw';
import { bindGoogleLogin } from '../google-login';
import type { GoogleAccountStatus, GoogleSyncStatus, WailsAppAPI, GoogleFolderTarget } from '../../types/wails-api';

const pending = { connected: false, configured: false, clientStorage: true, showGuide: true };
let events: AbortController;
let panel: HTMLDetailsElement;
let listeners: Map<string, (...args: unknown[]) => void>;
const runtime = {
    EventsOn: (event: string, callback: (...args: unknown[]) => void) => {
        listeners.set(event, callback);
        return () => { listeners.delete(event); };
    },
    BrowserOpenURL: vi.fn(),
};
const off = { enabled: false, conflicts: 0 };
const connected = { ...pending, connected: true, configured: true, showGuide: false };

function button(selector: string): HTMLButtonElement {
    return panel.querySelector<HTMLButtonElement>(selector)!;
}

beforeEach(() => {
    localStorage.clear();
    const template = new DOMParser().parseFromString(html, 'text/html');
    panel = template.querySelector<HTMLDetailsElement>('#googleLogin')!;
    document.body.append(panel);
    events = new AbortController();
    listeners = new Map();
});

afterEach(() => {
    events.abort();
    panel.remove();
});

it('opens the guide once and remembers Later through the app API', async () => {
    let dismissed = false;
    const api = {
        GoogleAccountStatus: vi.fn(async () => ({ ...pending, showGuide: !dismissed })),
        DismissGoogleLoginGuide: vi.fn(async () => { dismissed = true; }),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(panel.open).toBe(true));
    panel.querySelector<HTMLButtonElement>('[data-google-later]')!.click();
    await vi.waitFor(() => expect(panel.open).toBe(false));
    expect(api.DismissGoogleLoginGuide).toHaveBeenCalledOnce();

    events.abort();
    events = new AbortController();
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(api.GoogleAccountStatus).toHaveBeenCalledTimes(2));
    expect(panel.open).toBe(false);
    panel.querySelector('summary')!.click();
    expect(panel.open).toBe(true);
    expect(panel.querySelector<HTMLElement>('[data-google-guide]')!.hidden).toBe(true);
});

it('saves the pasted client settings and enables sign-in immediately', async () => {
    const configured = { ...pending, configured: true, showGuide: false };
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue({ ...pending, showGuide: false }),
        SaveGoogleClientConfig: vi.fn().mockResolvedValue(configured),
        SignInGoogle: vi.fn().mockResolvedValue({ ...connected, email: 'fixture@example.invalid', autoSync: { state: 'enabled', name: 'main' } }),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue({ ...off, enabled: true, name: 'main' }),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    panel.querySelector('summary')!.click();
    const form = panel.querySelector<HTMLFormElement>('[data-google-config]')!;
    await vi.waitFor(() => expect(form.hidden).toBe(false));
    const id = form.elements.namedItem('clientId') as HTMLInputElement;
    const secret = form.elements.namedItem('clientSecret') as HTMLInputElement;
    id.value = 'fixture-id';
    secret.value = 'fixture-secret';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    const signIn = panel.querySelector<HTMLButtonElement>('[data-google-sign-in]')!;
    await vi.waitFor(() => expect(signIn.hidden).toBe(false));
    expect(api.SaveGoogleClientConfig).toHaveBeenCalledWith('fixture-id', 'fixture-secret');
    expect(id.value).toBe('');
    expect(secret.value).toBe('');
    signIn.click();
    await vi.waitFor(() => expect(panel.querySelector('[data-sync-notice]')!.textContent).toBe('同期をオンにしたよ（main）'));
    expect(panel.querySelector('[data-sync-status]')!.textContent).toContain('同期 オン（main）');
    expect(button('[data-sync-now]').hidden).toBe(false);
});

it('shows the current sync state in candidate review and links to the same settings', async () => {
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(connected),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue({ ...off, enabled: true, name: 'main' }),
        ListDecisionLog: vi.fn().mockResolvedValue([]),
    };
    const template = new DOMParser().parseFromString(html, 'text/html');
    const decisions = template.querySelector<HTMLDetailsElement>('#decisionLog')!;
    document.body.append(decisions);
    try {
        const { DecisionLog } = await import('../decision-log');
        bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
        decisions.open = true;
        new DecisionLog(decisions, api as unknown as WailsAppAPI, runtime, vi.fn(), events.signal);
        const section = decisions.querySelector('#decisionGoogleAccount')!;
        await vi.waitFor(() => expect(section.querySelector('[data-sync-status]')!.textContent).toBe('同期 オン（main）'));
        expect(section.querySelector('input')).toBeNull();
        section.querySelector('a')!.click();
        expect(panel.open).toBe(true);
    } finally {
        decisions.remove();
    }
});

it('lets a user correct saved client settings after a failed sign-in', async () => {
    const configured = { ...pending, configured: true, clientSaved: true, showGuide: false };
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(configured),
        GoogleClientConfigStatus: vi.fn().mockResolvedValue(configured),
        SaveGoogleClientConfig: vi.fn().mockResolvedValue(configured),
        SignInGoogle: vi.fn().mockRejectedValue(new Error('Googleのオフラインアクセスを許可できませんでした')),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    panel.querySelector('summary')!.click();
    const form = panel.querySelector<HTMLFormElement>('[data-google-config]')!;
    const edit = panel.querySelector<HTMLButtonElement>('[data-google-edit]')!;
    const signIn = panel.querySelector<HTMLButtonElement>('[data-google-sign-in]')!;
    await vi.waitFor(() => expect(signIn.hidden).toBe(false));
    expect(form.hidden).toBe(true);
    expect(edit.hidden).toBe(false);
    signIn.click();
    await vi.waitFor(() => expect(panel.querySelector('[data-google-status]')!.textContent).toContain('許可できませんでした'));
    expect(edit.hidden).toBe(false);
    edit.click();
    await vi.waitFor(() => expect(form.hidden).toBe(false));
    expect(api.GoogleClientConfigStatus).toHaveBeenCalledOnce();
    (form.elements.namedItem('clientId') as HTMLInputElement).value = 'corrected-id';
    (form.elements.namedItem('clientSecret') as HTMLInputElement).value = 'corrected-secret';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(api.SaveGoogleClientConfig).toHaveBeenCalledWith('corrected-id', 'corrected-secret'));
    await vi.waitFor(() => expect(form.hidden).toBe(true));
});

it('lets a user clear saved client settings', async () => {
    const configured = { ...pending, configured: true, clientSaved: true, showGuide: false };
    const cleared = { ...pending, configured: false, clientSaved: false, showGuide: false };
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(configured),
        ClearGoogleClientConfig: vi.fn().mockResolvedValue(cleared),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    panel.querySelector('summary')!.click();
    const form = panel.querySelector<HTMLFormElement>('[data-google-config]')!;
    const clear = panel.querySelector<HTMLButtonElement>('[data-google-clear]')!;
    await vi.waitFor(() => expect(clear.hidden).toBe(false));
    expect(form.hidden).toBe(true);
    clear.click();
    await vi.waitFor(() => expect(api.ClearGoogleClientConfig).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(form.hidden).toBe(false));
    expect(clear.hidden).toBe(true);
});

it('refreshes after startup discovery and connects to the selected named target', async () => {
    const modified_time = '2026-12-01T09:00:00Z';
    const choice: GoogleAccountStatus = { ...connected, autoSync: { state: 'choose', targets: [
        { name: 'fixture', hash: 'first', versions: 2, modified_time },
        { name: '', hash: 'old', versions: 1, modified_time },
    ] } };
    let finishInitial!: (status: GoogleAccountStatus) => void;
    const api = {
        GoogleAccountStatus: vi.fn().mockImplementationOnce(() => new Promise<GoogleAccountStatus>((resolve) => {
            finishInitial = resolve;
        })).mockResolvedValue(choice),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue(off),
        SetGoogleDecisionSync: vi.fn().mockResolvedValue({ ...off, enabled: true, name: 'fixture' }),
        SyncGoogleDecisions: vi.fn().mockResolvedValue({ enabled: true, name: 'fixture', last_sync: modified_time, conflicts: 1 }),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    listeners.get('google-sync-setup')!();
    finishInitial(connected);
    // The first status request was already in flight when startup discovery finished.
    await vi.waitFor(() => expect(button('[data-sync-targets] button')?.textContent).toBe('fixture'));
    const choices = panel.querySelector<HTMLElement>('[data-sync-choice]')!;
    expect(choices.textContent).toContain('最終更新');
    expect(choices.textContent).toContain('名前がわからない同期先');
    expect(panel.querySelector<HTMLDetailsElement>('[data-sync-details]')!.open).toBe(false);
    expect(panel.querySelector('[data-sync-manual] input')).not.toBeNull();
    button('[data-sync-targets] button').click();
    await vi.waitFor(() => expect(panel.querySelector('[data-sync-status]')!.textContent).toContain('競合 1件'));
    expect(api.SetGoogleDecisionSync).toHaveBeenCalledWith('fixture', true);
    expect(api.SyncGoogleDecisions).toHaveBeenCalledOnce();
    expect(choices.hidden).toBe(true);
});

it('stops, resumes and syncs a linked workspace using its saved name', async () => {
    let sync: GoogleSyncStatus = { ...off, name: 'main', enabled: true };
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(connected),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn(async () => sync),
        SetGoogleDecisionSync: vi.fn(async (_name: string, enabled: boolean) => {
            sync = { ...sync, enabled };
            return sync;
        }),
        SyncGoogleDecisions: vi.fn(async () => ({ ...sync, last_sync: '2026-12-01T10:00:00Z' })),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(button('[data-sync-stop]').hidden).toBe(false));
    button('[data-sync-stop]').click();
    await vi.waitFor(() => expect(button('[data-sync-resume]').hidden).toBe(false));
    expect(api.SetGoogleDecisionSync).toHaveBeenCalledWith('main', false);
    expect(button('[data-sync-now]').hidden).toBe(true);
    button('[data-sync-resume]').click();
    await vi.waitFor(() => expect(api.SyncGoogleDecisions).toHaveBeenCalledOnce());
    expect(api.SetGoogleDecisionSync).toHaveBeenCalledWith('main', true);
    await vi.waitFor(() => expect(panel.querySelector<HTMLElement>('[data-google-sync]')!.inert).toBe(false));
    button('[data-sync-now]').click();
    await vi.waitFor(() => expect(api.SyncGoogleDecisions).toHaveBeenCalledTimes(2));
});

it('offers retry after denial and lets the user confirm a second item separately', async () => {
    const denied = {
        ...pending, configured: true, clientSaved: true, keychainDenied: true,
    };
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(denied),
        RetryGoogleKeychain: vi.fn()
            .mockResolvedValueOnce(denied)
            .mockResolvedValueOnce({ ...denied, keychainDenied: false, clientConfigPending: true })
            .mockResolvedValueOnce(connected),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue(off),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);

    const retry = button('[data-google-retry]');
    await vi.waitFor(() => expect(retry.hidden).toBe(false));
    expect(panel.open).toBe(true);
    for (const selector of ['guide', 'sign-in', 'edit', 'clear', 'config']) {
        expect(panel.querySelector<HTMLElement>(`[data-google-${selector}]`)!.hidden).toBe(true);
    }
    expect(panel.querySelector('[data-google-status]')!.textContent).toContain('キーチェーンからGoogleのログイン情報を読み込めませんでした');
    expect(panel.querySelector('[data-google-status]')!.textContent).toContain('「常に許可」');
    retry.click();
    retry.click();
    expect(retry.disabled).toBe(true);
    await vi.waitFor(() => expect(retry.disabled).toBe(false));
    expect(api.RetryGoogleKeychain).toHaveBeenCalledOnce();
    expect(retry.hidden).toBe(false);

    retry.click();
    await vi.waitFor(() => expect(retry.textContent).toBe('保存した設定を確認'));
    expect(button('[data-google-sign-in]').hidden).toBe(true);
    retry.click();
    await vi.waitFor(() => expect(button('[data-google-sign-out]').hidden).toBe(false));
    expect(retry.hidden).toBe(true);
    expect(api.RetryGoogleKeychain).toHaveBeenCalledTimes(3);
    expect(api.GoogleAccountStatus).toHaveBeenCalledOnce();
});

it('refreshes account status after a background keychain denial', async () => {
    const api = {
        GoogleAccountStatus: vi.fn()
            .mockResolvedValueOnce(connected)
            .mockResolvedValue({
                ...pending, configured: true, keychainDenied: true,
                accountError: 'キーチェーンへのアクセスが許可されませんでした．',
            }),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue({ enabled: true, name: 'main', conflicts: 0 }),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(button('[data-google-sign-out]').hidden).toBe(false));
    listeners.get('google-account-status')!();
    await vi.waitFor(() => expect(button('[data-google-retry]').hidden).toBe(false));
    expect(api.GoogleAccountStatus).toHaveBeenCalledTimes(2);
    expect(panel.open).toBe(true);
    expect(panel.querySelector('[data-google-status]')!.textContent).toContain('キーチェーン');
});

it('refreshes account status when the panel is opened', async () => {
    const api = {
        GoogleAccountStatus: vi.fn()
            .mockResolvedValueOnce({ ...connected, showGuide: false })
            .mockResolvedValue({
                ...pending, configured: true, keychainDenied: true,
                accountError: 'キーチェーンへのアクセスが許可されませんでした．',
            }),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue(off),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(button('[data-google-sign-out]').hidden).toBe(false));
    expect(panel.open).toBe(false);
    panel.querySelector('summary')!.click();
    await vi.waitFor(() => expect(button('[data-google-retry]').hidden).toBe(false));
    expect(api.GoogleAccountStatus).toHaveBeenCalledTimes(2);
});


it('adds a shared folder and lets the user sync, pause, resume, and remove it', async () => {
    let folders: GoogleFolderTarget[] = [];
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(connected),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue(off),
        GoogleFolderTargets: vi.fn(async () => folders),
        AddGoogleFolder: vi.fn(async () => {
            folders = [{ name: 'team', folder_id: 'folder', enabled: true, conflicts: 0 }];
        }),
        SyncGoogleFolder: vi.fn(async () => {
            folders = [{ ...folders[0], conflicts: 2, conflict_files: ['a.md'], last_sync: '2026-12-01T09:00:00Z' }];
        }),
        SetGoogleFolderEnabled: vi.fn(async (_name: string, enabled: boolean) => {
            folders = [{ ...folders[0], enabled }];
        }),
        RemoveGoogleFolder: vi.fn(async () => { folders = []; }),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    const form = panel.querySelector<HTMLFormElement>('[data-folder-add]')!;
    const list = panel.querySelector('[data-folder-targets]')!;
    await vi.waitFor(() => expect(button('[data-google-sign-out]').disabled).toBe(false));
    expect(panel.textContent).toContain('追加のときにGoogleが出す許可はDrive全体です');
    expect(panel.textContent).toContain('選んだフォルダだけ');
    expect(list.textContent).toBe('');
    (form.elements.namedItem('folderName') as HTMLInputElement).value = 'team';
    (form.elements.namedItem('folderID') as HTMLInputElement).value = 'https://drive.google.com/drive/folders/folder';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(list.textContent).toContain('同期 オン'));
    expect(api.AddGoogleFolder).toHaveBeenCalledWith('team', 'https://drive.google.com/drive/folders/folder');
    button('[aria-label="teamの今すぐ同期"]').click();
    await vi.waitFor(() => expect(list.textContent).toContain('競合 2件'));
    expect(api.SyncGoogleFolder).toHaveBeenCalledWith('team');
    expect(list.textContent).toContain('競合したファイル：a.md ほか');

    button('[aria-label="teamの同期を止める"]').click();
    await vi.waitFor(() => expect(list.textContent).toContain('同期 オフ'));
    expect(api.SetGoogleFolderEnabled).toHaveBeenCalledWith('team', false);
    button('[aria-label="teamの同期を再開"]').click();
    await vi.waitFor(() => expect(list.textContent).toContain('同期 オン'));
    expect(api.SetGoogleFolderEnabled).toHaveBeenCalledWith('team', true);
    listeners.get('google-folder-sync')?.('Google Driveに接続できません');
    await vi.waitFor(() => expect(panel.querySelector('[data-folder-error]')!.textContent).toContain('接続できません'));
    listeners.get('google-folder-sync')?.('');
    await vi.waitFor(() => expect(panel.querySelector('[data-folder-error]')!.textContent).toBe(''));
    await vi.waitFor(() => expect(button('[data-google-sign-out]').disabled).toBe(false));
    button('[aria-label="teamの一覧から外す"]').click();
    await vi.waitFor(() => expect(list.textContent).toBe(''));
    expect(api.RemoveGoogleFolder).toHaveBeenCalledWith('team');
});

it('keeps the panel closed on the next launch after automatic sync was announced', async () => {
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue({
            ...connected, autoSync: { state: 'enabled', name: 'main' },
        }),
        GoogleDecisionSyncStatus: vi.fn().mockResolvedValue({ ...off, enabled: true, name: 'main' }),
        GoogleFolderTargets: vi.fn().mockResolvedValue([]),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(panel.open).toBe(true));

    events.abort();
    events = new AbortController();
    panel.remove();
    panel = new DOMParser().parseFromString(html, 'text/html').querySelector<HTMLDetailsElement>('#googleLogin')!;
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal, runtime);
    await vi.waitFor(() => expect(panel.querySelector('summary')!.textContent).toBe('Google同期（オン）'));
    expect(panel.open).toBe(false);
    expect(panel.querySelector('[data-sync-notice]')!.textContent).toBe('');
});
