import { expect, test } from '@playwright/test';

test('Personal notes stay in the editor across sync and disappear on disconnect', async ({ page }) => {
    // Keep the real editor, sidebar and sync panel. Replace only the desktop bridge.
    await page.route('**/src/api/wails-api.ts*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `
            import { createBrowserApi } from '/src/test-support/browser-api.ts';
            export const getWailsRuntimeAPI = async () => ({ EventsOn: () => () => {} });
            export async function getWailsAppAPI() {
                const api = createBrowserApi();
                const path = 'karte-personal/example.md';
                const local = await api.GetFileList();
                const status = { connected: true, handle: 'test-user', keySaved: true, persistent: true };
                let body = '';
                let runs = 0;
                return Object.assign(api, {
                    PersonalStatus: async () => status,
                    SyncPersonal: async () => {
                        runs++;
                        if (runs === 1) body = '# 受信した本文';
                        if (runs === 2 && body === '保存後の本文') body = 'Web からの更新';
                        return status;
                    },
                    DisconnectPersonal: async () => Object.assign(status, { connected: false, handle: '', keySaved: false }),
                    GetFileList: async () => body && status.connected
                        ? [...local, { path, title: '個人のノート', searchText: body }] : local,
                    LoadFile: async id => id === path ? body : '通常の本文',
                    SavePersonalNote: async (id, previous, next) => {
                        if (id !== path || body !== previous) throw Error('stale');
                        body = next;
                    },
                    SaveFile: async () => { throw Error('wrong save path'); },
                });
            }
        `,
    }));
    await page.goto('/');
    const panel = page.locator('#personalSync');
    const openPanel = async () => {
        await page.locator('.more-controls > summary').click();
        await panel.locator('summary').click();
    };
    const sync = panel.getByRole('button', { name: '今すぐ同期' });
    const show = panel.getByRole('button', { name: 'ファイルで表示' });
    const note = page.locator('#tree .item', { hasText: '個人のノート' });
    const editor = page.locator('#editor');
    await openPanel();
    await sync.click();
    await show.click();
    await expect(page.locator('#tree .tree-heading', { hasText: 'Karte Personal' })).toBeVisible();
    await expect(note).toBeFocused();
    await page.locator('#q').fill('受信した本文');
    await expect(page.locator('#tree .item')).toHaveCount(1);
    await note.click();
    await expect(editor).toHaveValue('# 受信した本文');
    await expect(page.frameLocator('#preview').getByText('受信した本文')).toBeVisible();
    await editor.fill('保存後の本文');
    await openPanel();
    await sync.click();
    await expect(panel.locator('[data-personal-error]')).toContainText('保存してから');
    await show.click();
    await page.locator('#saveBtn').click();
    await expect(page.locator('#saveBtn')).not.toHaveClass(/unsaved/);
    await page.locator('#q').fill('保存後の本文');
    await expect(note).toBeVisible();
    await openPanel();
    await sync.click();
    await expect(editor).toHaveValue('Web からの更新');
    await panel.getByRole('button', { name: '切断' }).click();
    await expect(editor).toHaveValue('');
    await page.locator('.more-controls > summary').click();
    await page.locator('#q').fill('');
    await expect(note).toHaveCount(0);
    await expect(page.locator('#tree .item').first()).toBeVisible();
    await page.locator('[data-rail=home]').click();
    await expect(page.locator('#homeRecent [data-path^="karte-personal/"]')).toHaveCount(0);
});
