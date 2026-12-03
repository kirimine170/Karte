import { expect, test } from '@playwright/test';

test('opens work from home and follows main tab visibility', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const home = page.getByRole('region', { name: 'Karte' });
  const rail = page.getByRole('navigation', { name: '主な画面' });
  const homeIcon = rail.getByRole('button', { name: 'ホーム' });

  await expect(home).toBeVisible();
  await expect(homeIcon).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#editor')).toBeHidden();
  await expect(home.getByRole('heading', { name: '最近の文書' })).toBeVisible();
  for (const name of ['受信箱', 'コルクボード', '会計', '共有フォルダ']) {
    await expect(home.getByRole('button', { name })).toBeVisible();
  }

  await home.getByRole('button', { name: 'コルクボード' }).click();
  await expect(page.locator('#board-tab')).toBeVisible();
  await expect(rail.getByRole('button', { name: 'コルクボード' })).toHaveAttribute('aria-current', 'page');
  const files = rail.getByRole('button', { name: 'ファイル' });
  await expect(files).toHaveAttribute('aria-expanded', 'false');
  await files.click();
  await expect(page.locator('#tree')).toBeVisible();
  await homeIcon.click();
  await expect(home).toBeVisible();

  await home.locator('#homeRecent button').first().click();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#preview')).toBeVisible();
  await expect(page.locator('#tree .item.active')).toHaveAttribute('data-path', 'content/README.md');
  await files.click();
  await expect(files).toHaveAttribute('aria-expanded', 'false');
  await files.click();
  await expect(files).toHaveAttribute('aria-expanded', 'true');

  await homeIcon.click();
  const accounting = page.locator('.tabs [data-tab="accounting"]');
  await accounting.evaluate((button) => { button.hidden = true; });
  await expect(rail.locator('[data-needs-tab="accounting"]')).toBeHidden();
  await expect(home.locator('[data-needs-tab="accounting"]')).toBeHidden();

  const controls = page.locator('.bar-right > :not([hidden])');
  const bounds = await controls.evaluateAll((nodes) => nodes.map((node) => {
    const { top, bottom, right } = node.getBoundingClientRect();
    return { center: (top + bottom) / 2, right };
  }));
  expect(bounds.length).toBeGreaterThan(1);
  for (const { center, right } of bounds) {
    expect(Math.abs(center - bounds[0].center)).toBeLessThan(1);
    expect(right).toBeLessThanOrEqual(1280);
  }
});

test('opens the shared folders in the file tree', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('karte.research-wall.preview.v1', JSON.stringify({
    documents: { 'content/shared/plans/plan.md': '# 計画メモ' },
    boards: {}, media: {}, metadata: {},
  })));
  await page.goto('/');
  const shared = page.getByRole('button', { name: '共有フォルダ', exact: true });
  await expect(shared).toHaveAccessibleDescription('1 件のフォルダ');
  await shared.click();
  await expect(page.locator('#q')).toBeFocused();
  await expect(page.locator('#tree [data-folder-path="shared/plans"] .item')).toBeVisible();
});
