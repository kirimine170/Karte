import type { GoogleAccountStatus, GoogleFolderTarget, GoogleSyncStatus, WailsAppAPI, WailsRuntimeAPI } from '../types/wails-api';

export const openGoogleSetup = 'google-setup-open';
export const googleAccountChanged = 'google-account-changed';

export function googleSyncText(value: GoogleSyncStatus): string {
    return `同期 ${value.enabled ? 'オン' : 'オフ'}${value.name ? `（${value.name}）` : ''}`;
}

export function bindGoogleLogin(
    panel: HTMLDetailsElement, api: WailsAppAPI, signal: AbortSignal, runtime: WailsRuntimeAPI,
): void {
    const summary = panel.querySelector('summary')!;
    const guide = panel.querySelector<HTMLElement>('[data-google-guide]')!;
    const later = panel.querySelector<HTMLButtonElement>('[data-google-later]')!;
    const status = panel.querySelector<HTMLElement>('[data-google-status]')!;
    const retry = panel.querySelector<HTMLButtonElement>('[data-google-retry]')!;
    const signIn = panel.querySelector<HTMLButtonElement>('[data-google-sign-in]')!;
    const signOut = panel.querySelector<HTMLButtonElement>('[data-google-sign-out]')!;
    const privacy = panel.querySelector<HTMLElement>('[data-google-privacy]')!;
    const sync = panel.querySelector<HTMLElement>('[data-google-sync]')!;
    const syncStatus = sync.querySelector<HTMLElement>('[data-sync-status]')!;
    const notice = sync.querySelector<HTMLElement>('[data-sync-notice]')!;
    const syncError = sync.querySelector<HTMLElement>('[data-sync-error]')!;
    const now = sync.querySelector<HTMLButtonElement>('[data-sync-now]')!;
    const stopSync = sync.querySelector<HTMLButtonElement>('[data-sync-stop]')!;
    const resume = sync.querySelector<HTMLButtonElement>('[data-sync-resume]')!;
    const choice = sync.querySelector<HTMLElement>('[data-sync-choice]')!;
    const targets = sync.querySelector<HTMLUListElement>('[data-sync-targets]')!;
    const details = sync.querySelector<HTMLDetailsElement>('[data-sync-details]')!;
    const manual = sync.querySelector<HTMLFormElement>('[data-sync-manual]')!;
    const name = manual.elements.namedItem('syncName') as HTMLInputElement;
    const folderForm = sync.querySelector<HTMLFormElement>('[data-folder-add]')!;
    const folderTargets = sync.querySelector<HTMLUListElement>('[data-folder-targets]')!;
    const folderStatus = sync.querySelector<HTMLElement>('[data-folder-status]')!;
    const folderError = sync.querySelector<HTMLElement>('[data-folder-error]')!;
    const form = panel.querySelector<HTMLFormElement>('[data-google-config]')!;
    const id = form.elements.namedItem('clientId') as HTMLInputElement;
    const secret = form.elements.namedItem('clientSecret') as HTMLInputElement;
    const save = form.querySelector('button')!;
    const edit = panel.querySelector<HTMLButtonElement>('[data-google-edit]')!;
    const clear = panel.querySelector<HTMLButtonElement>('[data-google-clear]')!;
    let editing = false;
    let account: GoogleAccountStatus;
    let syncValue: GoogleSyncStatus;
    let refreshPending = false;
    const noticeKey = 'karte.googleSyncNotified';
    let alreadyNotified = false;
    try {
        alreadyNotified = localStorage.getItem(noticeKey) === '1';
    } catch {
        // Keep the notice once per session if storage is unavailable.
    }
    let shownAutoEnable = false;
    let skipOpenRefresh = false;
    let renderedFolders = '';
    let folderRefreshPending = false;

    const renderFolders = (values: GoogleFolderTarget[]) => {
        const next = JSON.stringify(values);
        if (next === renderedFolders) return;
        renderedFolders = next;
        folderTargets.replaceChildren();
        for (const target of values) {
            const row = document.createElement('li');
            const state = target.enabled ? '同期 オン' : '同期 オフ';
            const last = target.last_sync ? new Date(target.last_sync).toLocaleString('ja-JP') : 'まだありません';
            const label = document.createElement('p');
            label.textContent = `${target.name} ／ ${state} ／ 最終同期 ${last} ／ 競合 ${target.conflicts}件`;
            row.append(label);
            if (target.conflicts > 0) {
                const files = document.createElement('p');
                const names = (target.conflict_files ?? []).join('、');
                const more = target.conflicts > (target.conflict_files?.length ?? 0) ? ' ほか' : '';
                files.textContent = `競合したファイル：${names}${more}（手元とGoogle Driveの両方が変わっています。Google Docsなどで開き直した場合も出ることがあります）`;
                row.append(files);
            }
            if (target.error && target.enabled) {
                const error = document.createElement('p');
                error.textContent = target.error;
                row.append(error);
            }
            const action = (text: string, operation: () => Promise<void>) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn';
                button.textContent = text;
                button.setAttribute('aria-label', `${target.name}の${text}`);
                button.addEventListener('click', () => runFolder(operation));
                row.append(button);
            };
            if (target.enabled) {
                action('今すぐ同期', () => api.SyncGoogleFolder(target.name));
            }
            action(target.enabled ? '同期を止める' : '同期を再開',
                () => api.SetGoogleFolderEnabled(target.name, !target.enabled));
            action('一覧から外す', () => api.RemoveGoogleFolder(target.name));
            folderTargets.append(row);
        }
    };

    const refreshFolders = async () => {
        try {
            renderFolders(await api.GoogleFolderTargets());
        } catch (error) {
            folderError.textContent = String(error);
        }
    };

    const renderSync = (value: GoogleSyncStatus) => {
        syncValue = value;
        const auto = account.autoSync;
        const enabled = value.enabled && auto?.state === 'enabled'
            && (shownAutoEnable || !alreadyNotified)
            ? `同期をオンにしたよ（${auto.name}）` : '';
        const choosing = !value.name && auto?.state === 'choose';
        summary.textContent = choosing ? 'Google同期（選択待ち）' : value.enabled ? 'Google同期（オン）' : 'Google同期';
        notice.textContent = enabled || (auto?.state === 'error' ? `自動で同期をオンにできませんでした．${auto.error}` : '');
        if (enabled && !shownAutoEnable && !signal.aborted) {
            shownAutoEnable = true;
            try {
                localStorage.setItem(noticeKey, '1');
            } catch {
                // The panel can still open once in this session.
            }
            panel.open = true;
        }
        syncStatus.textContent = [
            googleSyncText(value),
            `最終同期 ${value.last_sync ? new Date(value.last_sync).toLocaleString('ja-JP') : 'まだありません'}`,
            `競合 ${value.conflicts}件`,
        ].join(' ／ ');
        now.hidden = stopSync.hidden = !value.enabled;
        resume.hidden = value.enabled || !value.name;
        details.hidden = Boolean(value.name);
        choice.hidden = !choosing;
        if (choosing && !targets.children.length) {
            for (const target of auto.targets) {
                const row = document.createElement('li');
                const updated = target.modified_time ? new Date(target.modified_time).toLocaleString('ja-JP') : '不明';
                if (target.name) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'btn';
                    button.textContent = target.name;
                    button.addEventListener('click', () => setSync(target.name, true), { signal });
                    row.append(button, ` 最終更新 ${updated}`);
                } else {
                    row.textContent = `名前がわからない同期先 ／ 最終更新 ${updated}．名前がわかる場合は「詳細」から入力してください．`;
                }
                targets.append(row);
            }
        }
        if (!choosing) targets.replaceChildren();
    };

    const render = async (value: GoogleAccountStatus) => {
        if (account?.autoSync !== value.autoSync) targets.replaceChildren();
        account = value;
        const needsAccess = value.keychainDenied || value.clientConfigPending;
        if (needsAccess && !panel.open) {
            skipOpenRefresh = true;
            panel.open = true;
        }
        const canEdit = !needsAccess && !value.connected && value.clientStorage;
        if (!value.connected) {
            summary.textContent = 'Google同期';
        }
        guide.hidden = Boolean(needsAccess) || !value.showGuide;
        retry.hidden = !needsAccess;
        retry.textContent = value.clientConfigPending ? '保存した設定を確認' : 'もう一度試す';
        signOut.hidden = sync.hidden = !value.connected;
        privacy.hidden = Boolean(needsAccess) || value.connected;
        signIn.hidden = Boolean(needsAccess) || value.connected || !value.configured || !value.clientStorage;
        if (!canEdit) editing = false;
        form.hidden = !canEdit || (value.configured && !editing);
        edit.hidden = !canEdit || !value.configured || !form.hidden;
        clear.hidden = !canEdit || !value.clientSaved;
        status.textContent = value.keychainDenied
            ? 'キーチェーンからGoogleのログイン情報を読み込めませんでした．もう一度試し，システムの確認画面で「常に許可」を選んでください．'
            : value.accountError || (value.connected
            ? value.email || 'ログイン済み'
            : !value.clientStorage
                ? 'このOSではGoogleログインの情報を安全に保存できません．'
                : value.configured ? '未ログイン' : '');
        if (value.connected) {
            await Promise.all([
                api.GoogleDecisionSyncStatus().then(renderSync),
                refreshFolders(),
            ]);
        } else {
            renderFolders([]);
            folderForm.reset();
            folderError.textContent = '';
        }
    };
    const run = async (operation: () => Promise<GoogleAccountStatus | void>, feedback = status) => {
        if (signIn.disabled) return;
        retry.disabled = later.disabled = signIn.disabled = signOut.disabled = save.disabled = edit.disabled = clear.disabled = true;
        sync.inert = true;
        try {
            const value = await operation();
            if (value) await render(value);
        } catch (error) {
            feedback.textContent = String(error);
        } finally {
            retry.disabled = later.disabled = signIn.disabled = signOut.disabled = save.disabled = edit.disabled = clear.disabled = false;
            sync.inert = false;
            if (refreshPending && !signal.aborted) {
                refreshPending = false;
                refresh();
            } else if (folderRefreshPending && account?.connected && !signal.aborted) {
                folderRefreshPending = false;
                void run(refreshFolders, folderError);
            }
        }
    };

    const runFolder = (operation: () => Promise<void>) => void run(async () => {
        folderError.textContent = '';
        try {
            await operation();
        } finally {
            folderStatus.textContent = '';
            await refreshFolders();
        }
    }, folderError);

    folderForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const data = new FormData(folderForm);
        runFolder(async () => {
            folderStatus.textContent = 'アクセスの確認が出たら、ブラウザーで許可してください。';
            await api.AddGoogleFolder(String(data.get('folderName')), String(data.get('folderID')));
            folderForm.reset();
        });
    }, { signal });

    const refresh = () => {
        if (signIn.disabled) refreshPending = true;
        else void run(() => api.GoogleAccountStatus());
    };
    const syncNow = async () => {
        renderSync(await api.SyncGoogleDecisions());
        document.dispatchEvent(new Event(googleAccountChanged));
    };
    const setSync = (target: string, enabled: boolean) => void run(async () => {
        syncError.textContent = '';
        const value = await api.SetGoogleDecisionSync(target, enabled);
        delete account.autoSync;
        renderSync(value);
        document.dispatchEvent(new Event(googleAccountChanged));
        if (enabled) await syncNow();
    }, syncError);
    now.addEventListener('click', () => void run(async () => {
        syncError.textContent = '';
        await syncNow();
    }, syncError), { signal });
    stopSync.addEventListener('click', () => setSync(syncValue.name ?? '', false), { signal });
    resume.addEventListener('click', () => setSync(syncValue.name ?? '', true), { signal });
    manual.addEventListener('submit', (event) => {
        event.preventDefault();
        setSync(name.value, true);
    }, { signal });
    const stopSetup = runtime.EventsOn('google-sync-setup', refresh);
    const stopAccount = runtime.EventsOn('google-account-status', refresh);
    const stopUpdates = runtime.EventsOn('google-decision-sync', () => {
        if (!signIn.disabled && account?.connected) {
            void run(async () => renderSync(await api.GoogleDecisionSyncStatus()), syncError);
        }
    });
    const stopFolders = runtime.EventsOn('google-folder-sync', (error: unknown) => {
        if (!account?.connected) return;
        if (typeof error === 'string') folderError.textContent = error;
        if (signIn.disabled) folderRefreshPending = true;
        else void run(refreshFolders, folderError);
    });
    signal.addEventListener('abort', () => {
        stopSetup();
        stopAccount();
        stopUpdates();
        stopFolders();
    }, { once: true });

    panel.hidden = false;
    void run(async () => {
        const value = await api.GoogleAccountStatus();
        if ((value.showGuide || value.keychainDenied || value.clientConfigPending) && !signal.aborted) {
            skipOpenRefresh = true;
            panel.open = true;
        }
        return value;
    });

    document.addEventListener(openGoogleSetup, () => {
        editing = true;
        panel.open = true;
        summary.focus();
        refresh();
    }, { signal });
    panel.addEventListener('toggle', () => {
        if (!panel.open) {
            skipOpenRefresh = false;
            editing = false;
            form.reset();
            details.open = false;
            return;
        }
        if (skipOpenRefresh) {
            skipOpenRefresh = false;
            return;
        }
        if (!signIn.disabled) refresh();
    }, { signal });
    edit.addEventListener('click', () => void run(async () => {
        editing = true;
        await render(await api.GoogleClientConfigStatus());
        if (!form.hidden) id.focus();
    }), { signal });
    retry.addEventListener('click', () => void run(async () => {
        const value = await api.RetryGoogleKeychain();
        document.dispatchEvent(new Event(googleAccountChanged));
        return value;
    }), { signal });
    clear.addEventListener('click', () => void run(async () => {
        const value = await api.ClearGoogleClientConfig();
        editing = false;
        form.reset();
        document.dispatchEvent(new Event(googleAccountChanged));
        return value;
    }), { signal });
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
        syncError.textContent = '';
        targets.replaceChildren();
        manual.reset();
        document.dispatchEvent(new Event(googleAccountChanged));
        return value;
    }), { signal });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(async () => {
            const value = await api.SaveGoogleClientConfig(id.value, secret.value);
            editing = false;
            form.reset();
            document.dispatchEvent(new Event(googleAccountChanged));
            return value;
        });
    }, { signal });
}
