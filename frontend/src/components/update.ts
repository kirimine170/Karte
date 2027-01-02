import type { UpdateCheck, UpdateProgress, WailsAppAPI, WailsRuntimeAPI } from '../types/wails-api';

type UpdateAPI = Pick<WailsAppAPI, 'GetAppVersion' | 'IsTranslocated' | 'CheckForUpdate' |
    'DownloadUpdate' | 'OpenUpdateFolder' | 'OpenUpdateNotes' | 'DismissUpdate' |
    'GetAutoUpdateCheck' | 'SetAutoUpdateCheck'>;
type Release = Extract<UpdateCheck, { status: 'available' }>;

const messages = {
    available: '新しい版があります．',
    unpublished: 'まだ公開された版はありません．',
    current: '最新です．',
    failed: '確認できませんでした．',
    skipped: '確認できませんでした．',
};

const install = {
    darwin: 'Karte を終了し，ZIP を展開して，「アプリケーション」フォルダの古い Karte.app と入れ替えてください．隔離属性が付いたアプリでは，開発元を確認できないという警告が出ることがあります．入手元を信頼できる場合は，開こうとした後に「システム設定」の「プライバシーとセキュリティ」で「このまま開く」を選べます．',
    windows: 'ZIP を展開し，Karte を終了してから古いファイルと入れ替えてください．起動時に SmartScreen の警告が出ることがあります．',
    linux: 'Karte を終了し，ZIP を展開して古いファイルと入れ替えてください．',
};

export function bindUpdate(menu: HTMLElement, api: UpdateAPI, runtime: WailsRuntimeAPI, signal: AbortSignal): void {
    const more = menu.closest('details')!;
    const summary = more.querySelector('summary')!;
    const badge = summary.querySelector<HTMLElement>('[data-update-badge]')!;
    const version = menu.querySelector<HTMLElement>('[data-update-version]')!;
    const checkButton = menu.querySelector<HTMLButtonElement>('[data-update-check]')!;
    const showButton = menu.querySelector<HTMLButtonElement>('[data-update-show]')!;
    const autoToggle = menu.querySelector<HTMLInputElement>('[data-update-auto]')!;
    const autoError = menu.querySelector<HTMLElement>('[data-update-auto-error]')!;
    let autoEnabled = false;
    let autoGeneration = 0;
    const dialog = document.querySelector<HTMLDialogElement>('#updateDialog')!;
    const detail = dialog.querySelector<HTMLElement>('[data-update-release]')!;
    const status = dialog.querySelector<HTMLElement>('[data-update-status]')!;
    const current = detail.querySelector<HTMLElement>('[data-update-current]')!;
    const next = detail.querySelector<HTMLElement>('[data-update-next]')!;
    const published = detail.querySelector<HTMLTimeElement>('[data-update-date]')!;
    const guide = detail.querySelector<HTMLElement>('[data-update-guide]')!;
    const location = detail.querySelector<HTMLElement>('[data-update-translocation]')!;
    const download = detail.querySelector<HTMLButtonElement>('[data-update-download]')!;
    const folder = detail.querySelector<HTMLButtonElement>('[data-update-folder]')!;
    const notes = detail.querySelector<HTMLButtonElement>('[data-update-notes]')!;
    const later = detail.querySelector<HTMLButtonElement>('[data-update-later]')!;
    const progress = detail.querySelector<HTMLProgressElement>('[data-update-progress]')!;
    const downloadStatus = detail.querySelector<HTMLElement>('[data-update-download-status]')!;
    const error = detail.querySelector<HTMLElement>('[data-update-error]')!;
    let offer: Release | undefined;
    let checking = false;
    let manualChecks = 0;
    let autoPending = false;
    let lastDismissed = '';
    let deferredCheck: UpdateCheck | undefined;
    let downloading = false;
    let installHelp = '';

    const setError = (message = '') => {
        error.textContent = message;
        error.hidden = !message;
    };

    const show = () => {
        more.open = false;
        summary.focus();
        if (!dialog.open) dialog.showModal();
    };

    const renderNotice = () => {
        badge.hidden = !offer?.notify;
        showButton.hidden = !offer;
    };

    const renderRelease = (release: Release) => {
        detail.hidden = false;
        status.textContent = messages.available;
        next.textContent = release.version;
        const date = new Date(release.publishedAt);
        published.textContent = date.toLocaleDateString('ja-JP', { dateStyle: 'long' });
        published.dateTime = release.publishedAt;
        guide.textContent = release.downloadable ? installHelp : 'この端末に合う配布ファイルはありません．';
        download.hidden = !release.downloadable || !!release.savedName;
        download.disabled = downloading;
        folder.hidden = !release.savedName;
        later.hidden = !release.notify;
        if (!downloading) {
            progress.hidden = true;
            downloadStatus.hidden = !release.savedName;
            downloadStatus.textContent = release.savedName ? `確かめた ZIP を保存しました． ${release.savedName}` : '';
        }
    };

    const check = async (manual: boolean) => {
        if (manual) {
            if (checking || downloading) return;
            manualChecks++;
            checking = checkButton.disabled = true;
            detail.hidden = true;
            setError();
            status.textContent = '確認しています．';
            show();
        } else {
            if (!autoEnabled) return;
            autoPending = true;
        }
        const startedAutomatic = autoGeneration;
        const startedManual = manualChecks;
        const overlappingManual = !manual && checking;
        let result: UpdateCheck;
        try {
            result = await api.CheckForUpdate(manual);
        } catch (reason) {
            console.error('アップデートの確認に失敗しました．', reason);
            result = { status: 'failed' };
        } finally {
            if (manual) checking = checkButton.disabled = false;
            else autoPending = false;
        }
        if (signal.aborted || (!manual && (overlappingManual || startedManual !== manualChecks || startedAutomatic !== autoGeneration))) return;
        if (!manual && downloading) {
            deferredCheck = result;
            return;
        }
        apply(result, manual);
    };

    const apply = (result: UpdateCheck, manual: boolean) => {
        if (result.status === 'available') {
            if (offer?.version === result.version && !offer.notify && offer.notify !== result.notify && lastDismissed === result.version) {
                result = { ...result, notify: false };
            }
            offer = result;
            renderNotice();
            if (manual) renderRelease(result);
            else if (dialog.open && !detail.hidden) renderRelease(result);
        } else {
            if (result.status === 'current' || result.status === 'unpublished') {
                offer = undefined;
                renderNotice();
                if (!manual && dialog.open && !detail.hidden) {
                    detail.hidden = true;
                    status.textContent = messages[result.status];
                }
            }
            if (manual) status.textContent = messages[result.status];
        }
    };

    const run = async (action: () => Promise<void>) => {
        setError();
        try {
            await action();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
    };

    checkButton.addEventListener('click', () => void check(true), { signal });
    showButton.addEventListener('click', () => {
        if (!offer) return;
        setError();
        renderRelease(offer);
        show();
    }, { signal });
    download.addEventListener('click', () => {
        const release = offer;
        if (!release?.downloadable || downloading) return;
        downloading = download.disabled = checkButton.disabled = true;
        progress.hidden = false;
        progress.removeAttribute('value');
        downloadStatus.hidden = false;
        downloadStatus.textContent = 'ダウンロードを始めています．';
        void run(async () => {
            try {
                release.savedName = await api.DownloadUpdate(release.version);
            } finally {
                downloading = checkButton.disabled = false;
                renderRelease(release);
                if (deferredCheck) {
                    const deferred = deferredCheck;
                    deferredCheck = undefined;
                    if (deferred.status === 'available' && deferred.version === release.version && release.savedName) {
                        deferred.savedName = release.savedName;
                    }
                    if (!signal.aborted) apply(deferred, false);
                }
                if (dialog.open && release.savedName && !folder.hidden) folder.focus();
            }
        });
    }, { signal });
    folder.addEventListener('click', () => {
        const release = offer;
        if (release) void run(() => api.OpenUpdateFolder(release.version));
    }, { signal });
    notes.addEventListener('click', () => {
        const release = offer;
        if (release) void run(() => api.OpenUpdateNotes(release.version));
    }, { signal });
    later.addEventListener('click', () => {
        const release = offer;
        if (!release) return;
        later.disabled = true;
        void run(async () => {
            try {
                await api.DismissUpdate(release.version);
                release.notify = false;
                lastDismissed = release.version;
                if (offer?.version === release.version) {
                    offer.notify = false;
                }
                if (deferredCheck?.status === 'available' && deferredCheck.version === release.version) {
                    deferredCheck = { ...deferredCheck, notify: false };
                }
                renderNotice();
                if (offer?.version === release.version) dialog.close();
            } finally {
                later.disabled = false;
            }
        });
    }, { signal });

    const stopProgress = runtime.EventsOn('update-progress', (event) => {
        const { version, bytes, total } = event as UpdateProgress;
        if (!downloading || version !== offer?.version || total <= 0) return;
        progress.max = total;
        progress.value = bytes;
        downloadStatus.textContent = bytes >= total
            ? 'サイズと SHA-256 を確かめています．'
            : `ダウンロード中 ${Math.floor(bytes / total * 100)}％`;
    });
    signal.addEventListener('abort', stopProgress, { once: true });

    void api.GetAppVersion().then(async (app) => {
        current.textContent = app.version.replace(/^v/, '');
        version.textContent = app.commit
            ? `版 ${current.textContent}（${app.commit.slice(0, 7)}）`
            : `版 ${current.textContent}`;
        installHelp = install[app.os as keyof typeof install] ?? '';
        if (offer?.downloadable !== false) guide.textContent = installHelp;
        if (app.os === 'darwin') location.hidden = !await api.IsTranslocated();
    }).catch(() => {
        version.textContent = '版番号を読み込めませんでした．';
        current.textContent = '不明';
    });
    // 1 時間ごとに確認し，前回から 24 時間経っていればバックエンドが配信元に問い合わせる．
    const automaticInterval = 60 * 60 * 1000;
    let timer: number | undefined;
    let lastAutomatic = Date.now();

    const clearTimer = () => {
        window.clearTimeout(timer);
        timer = undefined;
    };

    const automatic = async () => {
        clearTimer();
        if (signal.aborted || !autoEnabled) return;
        lastAutomatic = Date.now();
        try {
            if (!checking && !downloading && !autoPending) await check(false);
        } finally {
            schedule();
        }
    };

    const schedule = () => {
        clearTimer();
        if (!signal.aborted && autoEnabled) timer = window.setTimeout(() => void automatic(), automaticInterval);
    };

    const resume = () => {
        if (document.visibilityState === 'hidden' || signal.aborted || autoPending || !autoEnabled) return;
        const elapsed = Date.now() - lastAutomatic;
        if (elapsed >= automaticInterval || elapsed < 0) void automatic();
    };

    const showAutoError = (message = '') => {
        autoError.textContent = message;
        autoError.hidden = !message;
    };

    autoToggle.addEventListener('change', async () => {
        const previous = autoEnabled;
        const enabled = autoToggle.checked;
        autoToggle.disabled = true;
        showAutoError();
        if (!enabled) {
            autoEnabled = false;
            autoGeneration++;
            deferredCheck = undefined;
            clearTimer();
        }
        try {
            await api.SetAutoUpdateCheck(enabled);
            autoEnabled = enabled;
        } catch (reason) {
            console.error('自動確認の設定を保存できませんでした．', reason);
            autoEnabled = previous;
            autoToggle.checked = previous;
            showAutoError('自動確認の設定を保存できませんでした．');
        } finally {
            autoToggle.disabled = false;
        }
        if (signal.aborted) return;
        if (autoEnabled && !previous) {
            void automatic();
        } else if (autoEnabled && timer === undefined) {
            schedule();
        } else if (!autoEnabled) {
            clearTimer();
        }
    }, { signal });

    if (!signal.aborted) {
        window.addEventListener('focus', resume, { signal });
        document.addEventListener('visibilitychange', resume, { signal });
        void api.GetAutoUpdateCheck().then((enabled) => {
            if (signal.aborted) return;
            autoEnabled = enabled;
            autoToggle.checked = enabled;
            autoToggle.disabled = false;
            if (enabled) void automatic();
        }).catch((reason) => {
            if (signal.aborted) return;
            console.error('自動確認の設定を読み込めませんでした．', reason);
            autoToggle.indeterminate = true;
            autoToggle.checked = false;
            showAutoError('自動確認の設定を読み込めませんでした．');
        });
    }
    signal.addEventListener('abort', clearTimer, { once: true });
}
