import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  await expect(page.locator('#editor')).toHaveValue(/This is a mock file content/);
  await expect(page.frameLocator('#preview').getByText(/This is a mock file content/)).toBeVisible();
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

test('reopens the exact recent document after hiding the file tree', async ({ page }) => {
  const path = 'content/exact.md';
  await page.addInitScript(({ path }) => {
    localStorage.setItem('karte.recentDocs', JSON.stringify([path]));
    localStorage.setItem('karte.research-wall.preview.v1', JSON.stringify({
      documents: { [path]: '# 当日の予定\n\n会場は二階です．' }, boards: {}, media: {}, metadata: {},
    }));
  }, { path });
  await page.goto('/');
  const rail = page.getByRole('navigation', { name: '主な画面' });
  const recent = page.locator(`#homeRecent [data-path="${path}"]`);
  for (const attempt of [1, 2]) {
    if (attempt === 2) {
      const files = rail.getByRole('button', { name: 'ファイル' });
      await files.click();
      await expect(files).toHaveAttribute('aria-expanded', 'false');
      await rail.getByRole('button', { name: 'ホーム' }).click();
    }
    await recent.click();
    await expect(page.locator('#editor')).toHaveValue('# 当日の予定\n\n会場は二階です．');
    await expect(page.locator('#tree .item.active')).toHaveAttribute('data-path', path);
    await expect(page.frameLocator('#preview').getByRole('heading', { name: '当日の予定' })).toBeVisible();
  }
});

test('opens a recent PDF in preview with the editor read only', async ({ page }) => {
  const path = 'content/survey.pdf';
  const pdf = readFileSync(resolve(__dirname, '../../examples/crazy-wall/assets/warehouse-survey.pdf'));
  await page.addInitScript(({ path, url }) => {
    localStorage.setItem('karte.recentDocs', JSON.stringify([path]));
    localStorage.setItem('karte.research-wall.preview.v1', JSON.stringify({
      documents: {}, boards: {}, media: { [path]: { kind: 'pdf', title: '調査資料', url } }, metadata: {},
    }));
  }, { path, url: `data:application/pdf;base64,${pdf.toString('base64')}` });
  await page.goto('/');
  await page.getByRole('button', { name: /調査資料/ }).click();
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#editor')).not.toBeEditable();
  await expect(page.locator('#tree .item.active')).toHaveAttribute('data-path', path);
  await expect(page.locator('#pdfPane')).toBeFocused();
  await expect(page.locator('#pdfPane canvas').first()).toBeVisible();
});

for (const theme of ['light', 'dark', 'hc']) {
  test(`centers the rail icons and meets selection contrast in ${theme}`, async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('配色').selectOption(theme);
    const rail = page.getByRole('navigation', { name: '主な画面' });
    await expect(rail.getByRole('button', { name: 'ホーム' })).toHaveAttribute('aria-current', 'page');
    expect((await rail.boundingBox())!.width).toBe(72);
    const measurements = await rail.locator('button:visible').evaluateAll((buttons) => buttons.map((button) => {
      const box = button.getBoundingClientRect();
      const svg = button.querySelector('svg')!.getBoundingClientRect();
      const label = button.querySelector('.rail-label')!.getBoundingClientRect();
      return {
        labelDx: Math.abs(label.x + label.width / 2 - box.x - box.width / 2),
        gap: label.y - svg.bottom,
        width: box.width, height: box.height, iconWidth: svg.width, iconHeight: svg.height,
        dx: Math.abs(svg.x + svg.width / 2 - box.x - box.width / 2),
      };
    }));
    expect(measurements).toHaveLength(6);
    for (const { width, height, iconWidth, iconHeight, dx, labelDx, gap } of measurements) {
      expect([width, height, iconWidth, iconHeight]).toEqual([64, 56, 20, 20]);
      expect(dx).toBeLessThanOrEqual(0.5);
      expect(labelDx).toBeLessThanOrEqual(0.5);
      expect(gap).toBe(4);
    }
    const colors = await rail.evaluate((nav) => ({
      indicator: getComputedStyle(nav.querySelector('[aria-current]')!, '::before').backgroundColor,
      background: getComputedStyle(nav).backgroundColor,
    }));
    const luminance = (rgb: string) => {
      const linear = rgb.match(/\d+/g)!.slice(0, 3).map((value) => {
        const channel = Number(value) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };
    const values = [luminance(colors.indicator), luminance(colors.background)];
    expect((Math.max(...values) + 0.05) / (Math.min(...values) + 0.05)).toBeGreaterThanOrEqual(3);
  });
}

test('desktop controls have usable targets and room for keyboard focus', async ({ page }) => {
  await page.goto('/');
  const board = page.locator('.rail [data-rail="board"]');
  await expect(board).toHaveText('ボード');
  await expect(board).toHaveAccessibleName('コルクボード');
  await page.locator('#homeRecent button').first().click();
  await expect(page.locator('#tree .item.active')).toBeVisible();
  await page.locator('.more-controls > summary').click();
  const targets = await page.locator(':is(.rail, .bar, #tree) button:visible').evaluateAll((buttons) =>
    buttons.map((button) => {
      const { width, height } = button.getBoundingClientRect();
      return { name: button.getAttribute('aria-label') || button.textContent, width, height };
    }),
  );
  for (const { name, width, height } of targets) {
    expect(width, name ?? '').toBeGreaterThanOrEqual(24);
    expect(height, name ?? '').toBeGreaterThanOrEqual(24);
  }
  await page.locator('.more-controls > summary').click();

  for (const selector of ['.rail [aria-current]', '#tree .item.active', '#sidebarToggle', '#homeView .home-card[data-home="board"]']) {
    if (selector.startsWith('#homeView')) await page.locator('.rail [data-rail="home"]').click();
    await page.keyboard.press('Tab');
    const target = page.locator(selector);
    await target.focus();
    await expect(target).toHaveCSS('outline-style', 'solid');
    await expect(target).toHaveCSS('outline-width', '2px');
    await expect(target).toHaveCSS('outline-offset', '2px');
    expect(await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const bounds = parent.getBoundingClientRect();
        const { overflowX, overflowY } = getComputedStyle(parent);
        if (overflowX !== 'visible' && (box.left - 4 < bounds.left || box.right + 4 > bounds.right)) return false;
        if (overflowY !== 'visible' && (box.top - 4 < bounds.top || box.bottom + 4 > bounds.bottom)) return false;
      }
      return true;
    })).toBe(true);
  }
});
