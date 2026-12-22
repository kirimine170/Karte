import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

async function expectStacked(page: Page, second: string) {
  const editor = await page.locator('.editor-pane-wrapper').boundingBox();
  const surface = await page.locator(second).boundingBox();
  expect(editor).not.toBeNull();
  expect(surface).not.toBeNull();
  expect(editor!.width).toBeGreaterThan(400);
  expect(Math.abs(editor!.x - surface!.x)).toBeLessThan(1);
  expect(Math.abs(editor!.width - surface!.width)).toBeLessThan(1);
  expect(surface!.y).toBeGreaterThanOrEqual(editor!.y + editor!.height);
  expect(await page.locator('#contentArea').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
}

test('keeps document identity and save state visible with the file tree closed', async ({ page }) => {
  await page.goto('/');
  await page.locator('#homeRecent [data-path="content/README.md"]').click();
  await page.locator('.rail [data-rail="files"]').click();
  await expect(page.locator('#tree')).toBeHidden();
  await expect(page.locator('#documentTitle')).toHaveText('README');
  await expect(page.locator('#documentPath')).toHaveText('content/README.md');
  await expect(page.locator('#documentState')).toHaveText('保存済み');
  await page.getByRole('textbox', { name: 'READMEのソース', exact: true }).fill('# README\n\n編集中のメモ．');
  await expect(page.locator('#documentState')).toHaveText('未保存');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#documentState')).toHaveText('保存済み');
  await expect(page.locator('#documentTitle')).toBeVisible();
});

test('stacks the editor and preview without clipping compact-window controls', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 800 });
  await page.goto('/');
  await page.locator('#homeRecent [data-path="content/README.md"]').click();
  await expect(page.locator('.side')).toHaveCSS('width', '220px');
  await expectStacked(page, '.preview-pane');
  const bounds = await page.locator('.bar-right > :not([hidden])').evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { left: box.left, right: box.right };
    }),
  );
  for (const box of bounds) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(760);
  }
  await page.locator('#preview').scrollIntoViewIfNeeded();
  await expect(page.locator('#preview')).toBeInViewport();
  await page.getByText('その他', { exact: true }).click();
  await expect(page.getByRole('button', { name: '画像ギャラリー' })).toBeInViewport();
  await page.getByRole('button', { name: '画像ギャラリー' }).click();
  await expectStacked(page, '#galleryArea');
  await page.locator('#galleryArea').scrollIntoViewIfNeeded();
  await expect(page.locator('#galleryArea')).toBeInViewport();
});

test('keeps PDF documents readable in a compact window', async ({ page }) => {
  const path = 'content/survey.pdf';
  const pdf = readFileSync(resolve(__dirname, '../../examples/crazy-wall/assets/warehouse-survey.pdf'));
  await page.setViewportSize({ width: 760, height: 800 });
  await page.addInitScript(({ path, url }) => {
    localStorage.setItem('karte.recentDocs', JSON.stringify([path]));
    localStorage.setItem('karte.research-wall.preview.v1', JSON.stringify({
      documents: {}, boards: {}, metadata: {},
      media: { [path]: { kind: 'pdf', title: '調査資料', url } },
    }));
  }, { path, url: `data:application/pdf;base64,${pdf.toString('base64')}` });
  await page.goto('/');
  await page.getByRole('button', { name: /調査資料/ }).click();
  await expect(page.locator('#documentState')).toHaveText('読み取り専用');
  await expect(page.locator('#editor')).not.toBeEditable();
  await expectStacked(page, '#pdfPane');
  await page.locator('#pdfPane').scrollIntoViewIfNeeded();
  await expect(page.locator('#pdfPane canvas').first()).toBeVisible();
  await page.getByText('その他', { exact: true }).click();
  await page.getByRole('button', { name: '画像ギャラリー' }).click();
  await expectStacked(page, '#pdfPane');
  await expectStacked(page, '#galleryArea');
});

test('inherits the current theme when opening the board and follows later changes', async ({ page }) => {
  await page.goto('/');
  const theme = page.getByLabel('配色');
  await theme.selectOption('dark');
  await page.locator('.rail [data-rail="board"]').click();
  const wall = page.frameLocator('.research-wall-frame');
  for (const [value, color] of [
    ['dark', 'rgb(244, 244, 245)'],
    ['light', 'rgb(24, 24, 27)'],
    ['hc', 'rgb(0, 0, 0)'],
  ]) {
    await theme.selectOption(value);
    await expect(wall.locator('html')).toHaveAttribute('data-theme', value);
    await expect(wall.locator('body')).toHaveCSS('color', color);
    await expect(wall.getByRole('button', { name: 'ボードを開く', exact: true })).toBeVisible();
  }
});

test('keeps the more menu on screen when board navigation wraps the toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 800 });
  await page.goto('/');
  await page.locator('.rail [data-rail="board"]').click();
  await expect(page.frameLocator('.research-wall-frame').getByRole('button', { name: 'ボードを開く', exact: true })).toBeVisible();
  await page.locator('.rail [data-rail="accounting"]').click();
  await page.getByText('その他', { exact: true }).click();
  const menu = page.locator('.more-panel');
  await expect(menu).toBeInViewport();
  const bounds = (await menu.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(760);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
  await expect(page.getByRole('button', { name: '画像ギャラリー' })).toBeInViewport();
});
