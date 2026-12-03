import { test, expect } from '@playwright/test';

for (const width of [1280, 900]) {
  test(`keeps desktop controls on one row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    const controls = page.locator('.bar-right > :not([hidden])');
    await expect(page.locator('#googleLogin')).toBeVisible();
    const bounds = await controls.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, bottom, right } = node.getBoundingClientRect();
        return { center: (top + bottom) / 2, right };
      }),
    );
    expect(bounds.length).toBeGreaterThan(1);
    for (const { center, right } of bounds) {
      expect(Math.abs(center - bounds[0].center)).toBeLessThan(1);
      expect(right).toBeLessThanOrEqual(width);
    }
    await page.locator('.rail [data-rail="files"]').click();
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('#preview')).toBeVisible();
    await expect(page.locator('#galleryArea')).toBeHidden();
    await expect(page.locator('#editorFooter')).toBeHidden();
    await page.getByText('その他', { exact: true }).click();
    await page.getByRole('button', { name: '画像ギャラリー' }).click();
    await expect(page.locator('#imageGalleryContainer')).toBeVisible();
    await page.getByRole('button', { name: '画像ギャラリー' }).click();
    await page.getByRole('button', { name: 'CSV管理' }).click();
    await expect(page.locator('#csvGalleryContainer')).toBeVisible();
  });
}

test('applies the chosen theme to the Markdown preview', async ({ page }) => {
  await page.goto('/');
  await page.locator('#homeRecent [data-path="content/README.md"]').click();
  const body = page.frameLocator('#preview').locator('body');
  const theme = page.getByLabel('配色');
  await expect(body).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await theme.selectOption({ label: '暗い' });
  await expect(body).toHaveCSS('background-color', 'rgb(25, 25, 29)');
  await expect(body).toHaveCSS('color', 'rgb(244, 244, 245)');
  await theme.selectOption({ label: 'コントラスト強' });
  await expect(body).toHaveCSS('color', 'rgb(0, 0, 0)');
});
