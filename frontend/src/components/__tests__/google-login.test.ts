import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import html from '../../../index.html?raw';
import { bindGoogleLogin } from '../google-login';
import type { WailsAppAPI } from '../../types/wails-api';

const pending = { connected: false, configured: false, clientStorage: true, showGuide: true };
let events: AbortController;
let panel: HTMLDetailsElement;

beforeEach(() => {
    const template = new DOMParser().parseFromString(html, 'text/html');
    panel = template.querySelector<HTMLDetailsElement>('#googleLogin')!;
    document.body.append(panel);
    events = new AbortController();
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
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal);
    await vi.waitFor(() => expect(panel.open).toBe(true));
    panel.querySelector<HTMLButtonElement>('[data-google-later]')!.click();
    await vi.waitFor(() => expect(panel.open).toBe(false));
    expect(api.DismissGoogleLoginGuide).toHaveBeenCalledOnce();

    events.abort();
    events = new AbortController();
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal);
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
        SignInGoogle: vi.fn().mockResolvedValue({ ...configured, connected: true, email: 'fixture@example.invalid' }),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal);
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
    await vi.waitFor(() => expect(panel.querySelector('summary')!.textContent).toContain('ログイン済み'));
});

it('opens the same settings from candidate review and refreshes its login action after saving', async () => {
    const configured = { ...pending, configured: true, showGuide: false };
    let value = { ...pending, showGuide: false };
    const api = {
        GoogleAccountStatus: vi.fn(async () => value),
        SaveGoogleClientConfig: vi.fn(async () => { value = configured; return value; }),
        SignInGoogle: vi.fn(async () => { value = { ...configured, connected: true }; return value; }),
        GoogleDecisionSyncStatus: vi.fn(async () => ({ enabled: false, conflicts: 0 })),
    };
    const template = new DOMParser().parseFromString(html, 'text/html');
    const decisions = template.querySelector<HTMLDetailsElement>('#decisionLog')!;
    document.body.append(decisions);
    try {
        const { DecisionLog } = await import('../decision-log');
        bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal);
        const runtime = { EventsOn: () => vi.fn(), BrowserOpenURL: vi.fn() };
        new DecisionLog(decisions, api as unknown as WailsAppAPI, runtime, vi.fn(), events.signal);
        decisions.querySelector<HTMLDetailsElement>('#decisionGoogleAccount')!.open = true;
        const action = decisions.querySelector<HTMLButtonElement>('[data-google-sign-in]')!;
        await vi.waitFor(() => expect(action.textContent).toBe('Googleログインの設定を開く'));
        action.click();
        expect(panel.open).toBe(true);
        expect(api.SignInGoogle).not.toHaveBeenCalled();
        const form = panel.querySelector<HTMLFormElement>('[data-google-config]')!;
        (form.elements.namedItem('clientId') as HTMLInputElement).value = 'fixture-id';
        (form.elements.namedItem('clientSecret') as HTMLInputElement).value = 'fixture-secret';
        await vi.waitFor(() => expect(form.querySelector('button')!.disabled).toBe(false));
        form.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(action.textContent).toBe('Googleでログイン'));
        action.click();
        await vi.waitFor(() => expect(panel.querySelector('summary')!.textContent).toContain('ログイン済み'));
    } finally {
        decisions.remove();
    }
});

it('lets a user correct saved client settings after a failed sign-in', async () => {
    const configured = { ...pending, configured: true, clientSaved: true, showGuide: false };
    const api = {
        GoogleAccountStatus: vi.fn().mockResolvedValue(configured),
        SaveGoogleClientConfig: vi.fn().mockResolvedValue(configured),
        SignInGoogle: vi.fn().mockRejectedValue(new Error('Googleのオフラインアクセスを許可できませんでした')),
    };
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal);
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
    expect(form.hidden).toBe(false);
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
    bindGoogleLogin(panel, api as unknown as WailsAppAPI, events.signal);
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
