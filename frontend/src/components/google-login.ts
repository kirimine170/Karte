import type { GoogleAccountStatus, WailsAppAPI } from '../types/wails-api';

export const openGoogleSetup = 'google-setup-open';
export const googleAccountChanged = 'google-account-changed';

export function bindGoogleLogin(panel: HTMLDetailsElement, api: WailsAppAPI, signal: AbortSignal): void {
    const summary = panel.querySelector('summary')!;
    const guide = panel.querySelector<HTMLElement>('[data-google-guide]')!;
    const later = panel.querySelector<HTMLButtonElement>('[data-google-later]')!;
    const status = panel.querySelector<HTMLElement>('[data-google-status]')!;
    const signIn = panel.querySelector<HTMLButtonElement>('[data-google-sign-in]')!;
    const signOut = panel.querySelector<HTMLButtonElement>('[data-google-sign-out]')!;
    const syncHelp = panel.querySelector<HTMLElement>('[data-google-sync-help]')!;
    const form = panel.querySelector<HTMLFormElement>('[data-google-config]')!;
    const id = form.elements.namedItem('clientId') as HTMLInputElement;
    const secret = form.elements.namedItem('clientSecret') as HTMLInputElement;
    const save = form.querySelector('button')!;

    const render = (value: GoogleAccountStatus) => {
        summary.textContent = value.connected ? 'Google同期（ログイン済み）' : 'Google同期';
        guide.hidden = !value.showGuide;
        signOut.hidden = syncHelp.hidden = !value.connected;
        signIn.hidden = value.connected || !value.configured || !value.clientStorage;
        form.hidden = value.connected || value.configured || !value.clientStorage;
        status.textContent = value.accountError || (value.connected
            ? value.email || 'ログイン済み'
            : !value.clientStorage
                ? 'このOSではGoogleログインの情報を安全に保存できません．'
                : value.configured ? '未ログイン' : '');
    };
    const run = async (operation: () => Promise<GoogleAccountStatus | void>) => {
        if (signIn.disabled) return;
        later.disabled = signIn.disabled = signOut.disabled = save.disabled = true;
        try {
            const value = await operation();
            if (value) render(value);
        } catch (error) {
            status.textContent = String(error);
        } finally {
            later.disabled = signIn.disabled = signOut.disabled = save.disabled = false;
        }
    };

    panel.hidden = false;
    void run(async () => {
        const value = await api.GoogleAccountStatus();
        if (value.showGuide && !signal.aborted) panel.open = true;
        return value;
    });

    document.addEventListener(openGoogleSetup, () => {
        panel.open = true;
        summary.focus();
        void run(() => api.GoogleAccountStatus());
    }, { signal });
    document.addEventListener(googleAccountChanged, () => {
        void run(() => api.GoogleAccountStatus());
    }, { signal });
    panel.addEventListener('toggle', () => {
        if (!panel.open) form.reset();
    }, { signal });
    later.addEventListener('click', () => void run(async () => {
        await api.DismissGoogleLoginGuide();
        guide.hidden = true;
        panel.open = false;
        summary.focus();
    }), { signal });
    signIn.addEventListener('click', () => void run(async () => {
        status.textContent = 'ブラウザーでGoogleログインを完了してください．';
        const value = await api.SignInGoogle();
        document.dispatchEvent(new Event(googleAccountChanged));
        return value;
    }), { signal });
    signOut.addEventListener('click', () => void run(async () => {
        await api.SignOutGoogle();
        const value = await api.GoogleAccountStatus();
        document.dispatchEvent(new Event(googleAccountChanged));
        return value;
    }), { signal });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(async () => {
            const value = await api.SaveGoogleClientConfig(id.value, secret.value);
            form.reset();
            document.dispatchEvent(new Event(googleAccountChanged));
            return value;
        });
    }, { signal });
}
