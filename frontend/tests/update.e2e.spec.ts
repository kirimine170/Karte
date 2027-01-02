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
