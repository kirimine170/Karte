import { expect, test, type Page } from '@playwright/test';

// The desktop bridge is replaced, but the editor, sidebar and preview frame are real.
// PreviewMarkdownForPath returns marker HTML, because the Go renderer is covered by Go tests.
async function useDocuments(page: Page, options: { failRenderTest?: boolean } = {}) {
  const failure = options.failRenderTest
    ? "throw new Error('failed to render markdown: chart sales.csv');"
    : '';
  await page.route('**/src/api/wails-api.ts*', route => route.fulfill({
    contentType: 'text/javascript',
    body: [
      "import { createBrowserApi } from '/src/test-support/browser-api.ts';",
      "export const getWailsRuntimeAPI = async () => ({ EventsOn: () => () => {} });",
      "export async function getWailsAppAPI() {",
      "  const api = createBrowserApi();",
      "  const docs = {",
      "    'content/drive-test.md': '# Karte Drive 接続テスト\\n\\n検証用Markdownです．',",
      "    'content/render-test.md': '---\\ndoc_id: \"5582c4cb\"\\nprintout: \"infinite\"\\n---\\n# 描画テスト（数式・Mermaid・グラフ）\\n\\n$E = mc^2$\\n',",
      "  };",
      "  return Object.assign(api, {",
      "    GetFileList: async () => [",
      "      { path: 'content/drive-test.md', title: 'Karte Drive 接続テスト', modTime: '2026-06-06T08:00:00.000Z' },",
      "      { path: 'content/render-test.md', title: '描画テスト（数式・Mermaid・グラフ）', modTime: '2026-06-07T08:00:00.000Z' },",
      "    ],",
      "    LoadFile: async (path) => docs[path] ?? '',",
      "    PreviewMarkdownForPath: async (path) => {",
      "      if (path === 'content/render-test.md') {",
      failure,
      "        return '<h1>描画テスト（数式・Mermaid・グラフ）</h1><p data-rendered=\"math\">E = mc^2</p><div class=\"karte-mermaid\" data-mermaid=\"flowchart LR\">図</div>';",
      "      }",
      "      return '<h1>Karte Drive 接続テスト</h1><p>検証用Markdownです．</p>';",
      "    },",
      "  });",
      "}",
    ].join('\n'),
  }));
}

async function openFromTree(page: Page, path: string) {
  const item = page.locator('#tree .item[data-path="' + path + '"]');
  if (!(await item.isVisible().catch(() => false))) {
    await page.locator('[data-rail=files]').click().catch(() => {});
  }
  await item.click();
}

test('switching to a note with math and Mermaid redraws the preview', async ({ page }) => {
  await useDocuments(page);
  await page.goto('/');
  await page.locator('#homeRecent [data-path="content/drive-test.md"]').click();
  const frame = page.frameLocator('#preview');
  await expect(frame.locator('h1')).toHaveText('Karte Drive 接続テスト');

  await openFromTree(page, 'content/render-test.md');
  await expect(page.locator('#editor')).toHaveValue(/描画テスト/);
  await expect(frame.locator('h1')).toHaveText('描画テスト（数式・Mermaid・グラフ）');
  await expect(frame.locator('[data-rendered="math"]')).toBeVisible();
  await expect(frame.locator('.karte-mermaid')).toBeVisible();
  await expect(frame.locator('body')).not.toContainText('Karte Drive 接続テスト');
});

test('a failed preview shows an error instead of the previous document', async ({ page }) => {
  await useDocuments(page, { failRenderTest: true });
  await page.goto('/');
  await page.locator('#homeRecent [data-path="content/drive-test.md"]').click();
  const frame = page.frameLocator('#preview');
  await expect(frame.locator('h1')).toHaveText('Karte Drive 接続テスト');

  await openFromTree(page, 'content/render-test.md');
  await expect(page.locator('#editor')).toHaveValue(/描画テスト/);
  await expect(frame.locator('[data-preview-error]')).toContainText('chart sales.csv');
  await expect(frame.locator('body')).not.toContainText('Karte Drive 接続テスト');
});
