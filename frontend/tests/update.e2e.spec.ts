import { expect, test } from '@playwright/test';

test('手動で確認すると，公開前，最新版，確認失敗の結果が表示される', async ({ page }) => {
    await page.route('**/src/api/wails-api.ts*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
            import { createBrowserApi } from '/src/test-support/browser-api.ts';
            export const getWailsRuntimeAPI = async () => ({ EventsOn: () => () => {} });
            export async function getWailsAppAPI() {
                const statuses = ['unpublished', 'current', 'failed'];
                let checks = 0;
                return Object.assign(createBrowserApi(), {
                    GetAppVersion: async () => ({ version: 'v0.9.0', commit: 'abc1234567890', os: 'linux', arch: 'amd64' }),
                    CheckForUpdate: async (manual) => ({ status: manual ? statuses[checks++] : 'failed' }),
                });
            }
        `,
    }));
    await page.goto('/');
    const more = page.locator('.more-controls > summary');
    const dialog = page.getByRole('dialog', { name: 'アップデート' });
    await more.click();
    await expect(page.getByText('版 0.9.0（abc1234）')).toBeVisible();
    const check = page.getByRole('button', { name: 'アップデートを確認' });
    for (const [index, message] of ['まだ公開された版はありません．', '最新です．', '確認できませんでした．'].entries()) {
        if (index > 0) await more.click();
        await expect(check).toBeVisible();
        await expect(dialog).toBeHidden();
        await check.click();
        await expect(dialog.getByRole('status')).toHaveText(message);
        await dialog.getByRole('button', { name: '閉じる' }).click();
        await expect(more).toBeFocused();
    }
});

test('起動時の通知から詳細を開き，検証済み ZIP の保存場所を開ける', async ({ page }) => {
    await page.route('**/src/api/wails-api.ts*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
            import { createBrowserApi } from '/src/test-support/browser-api.ts';
            const events = new Map();
            export const getWailsRuntimeAPI = async () => ({
                EventsOn(name, callback) {
                    events.set(name, callback);
                    return () => events.delete(name);
                },
            });
            export async function getWailsAppAPI() {
                const version = '0.9.1';
                let savedName = '';
                let fail = true;
                return Object.assign(createBrowserApi(), {
                    GetAppVersion: async () => ({ version: '0.0.0-dev+abc1234', commit: 'abc1234567890', os: 'darwin', arch: 'arm64' }),
                    IsTranslocated: async () => true,
                    CheckForUpdate: async () => ({
                        status: 'available', version, publishedAt: '2027-01-02T12:00:00Z',
                        downloadable: true, notify: sessionStorage.dismissed !== version, savedName,
                    }),
                    DownloadUpdate: async (requested) => {
                        if (requested !== version) throw Error('wrong version');
                        if (fail) {
                            fail = false;
                            throw Error('ダウンロードの SHA-256 が配布情報と一致しません．');
                        }
                        events.get('update-progress')?.({ version, bytes: 10, total: 50 });
                        await new Promise((resolve) => { window.finishUpdate = resolve; });
                        return savedName = 'Karte-macOS-apple-silicon.zip';
                    },
                    OpenUpdateFolder: async (requested) => { sessionStorage.openedFolder = requested; },
                    OpenUpdateNotes: async (requested) => { sessionStorage.openedNotes = requested; },
                    DismissUpdate: async (requested) => { sessionStorage.dismissed = requested; },
                });
            }
        `,
    }));
    await page.goto('/');
    const more = page.locator('.more-controls > summary');
    const dialog = page.getByRole('dialog', { name: 'アップデート' });
    const badge = more.getByText('更新あり');
    await expect(badge).toBeVisible();
    await expect(dialog).toBeHidden();
    await more.click();
    await expect(page.getByText('版 0.0.0-dev+abc1234（abc1234）')).toBeVisible();
    await page.getByRole('button', { name: 'アップデートの詳細' }).click();
    await expect(dialog.getByText('新しい版があります．')).toBeVisible();
    await expect(dialog.getByText('0.9.1')).toBeVisible();
    await expect(dialog.locator('time')).toHaveAttribute('datetime', '2027-01-02T12:00:00Z');
    await expect(dialog.getByText('先に Karte を', { exact: false })).toBeVisible();
    await expect(dialog.getByText('隔離属性', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: 'リリースノートを開く' }).click();
    expect(await page.evaluate(() => sessionStorage.openedNotes)).toBe('0.9.1');

    const download = dialog.getByRole('button', { name: 'ダウンロードして確かめる' });
    const folder = dialog.getByRole('button', { name: '保存場所を開く' });
    await download.click();
    await expect(dialog.getByRole('alert')).toContainText('SHA-256');
    await expect(folder).toBeHidden();
    await download.click();
    const progress = dialog.getByRole('progressbar');
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute('value', '10');
    await expect(dialog.getByText('ダウンロード中 20％')).toBeVisible();
    await page.evaluate(() => (window as Window & { finishUpdate: () => void }).finishUpdate());
    await expect(dialog.getByText('確かめた ZIP を保存しました． Karte-macOS-apple-silicon.zip')).toBeVisible();
    await expect(progress).toBeHidden();
    await folder.click();
    expect(await page.evaluate(() => sessionStorage.openedFolder)).toBe('0.9.1');
    await dialog.getByRole('button', { name: 'あとで' }).click();
    await expect(dialog).toBeHidden();
    await expect(badge).toBeHidden();

    await page.reload();
    await more.click();
    await expect(page.getByRole('button', { name: 'アップデートの詳細' })).toBeVisible();
    await expect(badge).toBeHidden();
    await page.getByRole('button', { name: 'アップデートを確認' }).click();
    await expect(dialog.getByText('新しい版があります．')).toBeVisible();
});


test('手動確認の後も自動確認を繰り返し，再読み込み後も更新の通知を表示する', async ({ page }) => {
    const hour = 60 * 60 * 1000;
    await page.clock.install({ time: new Date('2027-01-02T12:00:00Z') });
    await page.route('**/src/api/wails-api.ts*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
            import { createBrowserApi } from '/src/test-support/browser-api.ts';
            export const getWailsRuntimeAPI = async () => ({ EventsOn: () => () => {} });
            export async function getWailsAppAPI() {
                return Object.assign(createBrowserApi(), {
                    GetAppVersion: async () => ({ version: '0.9.0', commit: 'abc1234567890', os: 'linux', arch: 'amd64' }),
                    CheckForUpdate: async (manual) => {
                        sessionStorage.autoChecks = String(Number(sessionStorage.autoChecks || 0) + (manual ? 0 : 1));
                        const last = Number(sessionStorage.lastCheck || 0);
                        if (!manual && last && Date.now() - last < 24 * 60 * 60 * 1000) {
                            return sessionStorage.savedOffer ? JSON.parse(sessionStorage.savedOffer) : { status: 'skipped' };
                        }
                        sessionStorage.lastCheck = String(Date.now());
                        const version = sessionStorage.publishedVersion;
                        if (version) {
                            const offer = {
                                status: 'available', version, publishedAt: '2027-01-02T12:00:00Z',
                                downloadable: true, notify: sessionStorage.dismissed !== version,
                            };
                            sessionStorage.savedOffer = JSON.stringify(offer);
                            return offer;
                        }
                        sessionStorage.removeItem('savedOffer');
                        return { status: 'current' };
                    },
                    DismissUpdate: async (version) => {
                        sessionStorage.dismissed = version;
                        const offer = JSON.parse(sessionStorage.savedOffer);
                        offer.notify = false;
                        sessionStorage.savedOffer = JSON.stringify(offer);
                    },
                });
            }
        `,
    }));
    await page.goto('/');
    const badge = page.locator('.more-controls > summary').getByText('更新あり');
    const dialog = page.getByRole('dialog', { name: 'アップデート' });
    const checks = () => page.evaluate(() => Number(sessionStorage.autoChecks || 0));
    await expect.poll(checks).toBe(1);

    await page.locator('.more-controls > summary').click();
    await page.getByRole('button', { name: 'アップデートを確認' }).click();
    await expect(dialog.getByRole('status')).toHaveText('最新です．');
    await dialog.getByRole('button', { name: '閉じる' }).click();

    await page.evaluate(() => { sessionStorage.publishedVersion = '0.9.1'; });
    await page.clock.fastForward(hour);
    await expect.poll(checks).toBe(2);
    await expect(badge).toBeHidden();
    await page.clock.fastForward(24 * hour);
    await expect(badge).toBeVisible();
    await expect(dialog).toBeHidden();

    await page.reload();
    await expect(badge).toBeVisible();

    await page.evaluate(() => { sessionStorage.publishedVersion = '0.9.2'; });
    await page.clock.fastForward(24 * hour);
    await expect(badge).toBeVisible();
    await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.savedOffer).version)).toBe('0.9.2');
    await page.locator('.more-controls > summary').click();
    await page.getByRole('button', { name: 'アップデートの詳細' }).click();
    await expect(dialog.getByText('0.9.2', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'あとで' }).click();
    await expect(badge).toBeHidden();

    await page.clock.fastForward(24 * hour);
    await expect(badge).toBeHidden();
    await page.evaluate(() => { sessionStorage.removeItem('publishedVersion'); });
    await page.clock.fastForward(24 * hour);
    await page.locator('.more-controls > summary').click();
    await expect(page.getByRole('button', { name: 'アップデートの詳細' })).toBeHidden();
});


test('自動確認のオンとオフを保存し，オフでも手動で確認できる', async ({ page }) => {
    const hour = 60 * 60 * 1000;
    await page.clock.install({ time: new Date('2027-01-02T12:00:00Z') });
    await page.route('**/src/api/wails-api.ts*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
            import { createBrowserApi } from '/src/test-support/browser-api.ts';
            export const getWailsRuntimeAPI = async () => ({ EventsOn: () => () => {} });
            export async function getWailsAppAPI() {
                return Object.assign(createBrowserApi(), {
                    GetAppVersion: async () => ({ version: '0.9.0', commit: 'abc1234567890', os: 'linux', arch: 'amd64' }),
                    GetAutoUpdateCheck: async () => localStorage.autoUpdate !== 'off',
                    SetAutoUpdateCheck: async (enabled) => {
                        if (localStorage.failAutoUpdate) throw Error('save failed');
                        localStorage.autoUpdate = enabled ? 'on' : 'off';
                    },
                    CheckForUpdate: async (manual) => {
                        const key = manual ? 'manualChecks' : 'autoChecks';
                        localStorage[key] = String(Number(localStorage[key] || 0) + 1);
                        return { status: 'current' };
                    },
                });
            }
        `,
    }));
    const counts = () => page.evaluate(() => ({
        auto: Number(localStorage.autoChecks || 0),
        manual: Number(localStorage.manualChecks || 0),
    }));
    await page.goto('/');
    await expect.poll(counts).toEqual({ auto: 1, manual: 0 });
    const more = page.locator('.more-controls > summary');
    const toggle = page.getByRole('checkbox', { name: '自動でアップデートを確認する' });
    const dialog = page.getByRole('dialog', { name: 'アップデート' });
    await more.click();
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(toggle).toBeEnabled();
    expect(await page.evaluate(() => localStorage.autoUpdate)).toBe('off');

    const advance = async () => {
        await page.clock.fastForward(48 * hour);
        await page.evaluate(() => {
            window.dispatchEvent(new Event('focus'));
            document.dispatchEvent(new Event('visibilitychange'));
        });
    };
    await advance();
    expect(await counts()).toEqual({ auto: 1, manual: 0 });

    await page.reload();
    await more.click();
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toBeChecked();
    await advance();
    expect(await counts()).toEqual({ auto: 1, manual: 0 });

    await page.getByRole('button', { name: 'アップデートを確認' }).click();
    await expect(dialog.getByRole('status')).toHaveText('最新です．');
    await dialog.getByRole('button', { name: '閉じる' }).click();
    expect(await counts()).toEqual({ auto: 1, manual: 1 });
    await more.click();
    await expect(toggle).not.toBeChecked();

    await page.evaluate(() => { localStorage.failAutoUpdate = '1'; });
    await toggle.click();
    await expect(page.locator('[data-update-auto-error]')).toHaveText('自動確認の設定を保存できませんでした．');
    await expect(toggle).not.toBeChecked();
    expect(await counts()).toEqual({ auto: 1, manual: 1 });

    await page.evaluate(() => { localStorage.removeItem('failAutoUpdate'); });
    await toggle.check();
    await expect.poll(counts).toEqual({ auto: 2, manual: 1 });
    await expect(page.locator('[data-update-auto-error]')).toBeHidden();
    await page.clock.fastForward(hour);
    await expect.poll(counts).toEqual({ auto: 3, manual: 1 });

    await page.reload();
    await more.click();
    await expect(toggle).toBeEnabled();
    await expect(toggle).toBeChecked();
    await expect.poll(counts).toEqual({ auto: 4, manual: 1 });
});
