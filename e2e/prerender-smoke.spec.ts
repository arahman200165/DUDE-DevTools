import { expect, test, type Page } from '@playwright/test';

// PD-207 (Phase 32-DX, D6): the prerendered public pages are the SEO shell a crawler sees, and the browser app (no hydration)
// replaces them on bootstrap. The first block reads the prerendered HTML with JavaScript off; the second checks the app boots
// into the real page at the same URL with the head intact. The webServer serves the existing production build (no rebuild).

// Tags every element the HTML parser adds (document still loading). The browser app boots after parsing, so an H1 without the tag
// was created by Angular: that proves the prerendered DOM was replaced rather than merely left in place.
async function trackParserInsertedHeadings(page: Page): Promise<void> {
  await page.addInitScript(() => {
    new MutationObserver((records) => {
      if (document.readyState !== 'loading') return;
      for (const record of records) {
        record.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) {
            (node as HTMLElement & { __parsed?: boolean }).__parsed = true;
            node.querySelectorAll('h1').forEach((heading) => ((heading as HTMLElement & { __parsed?: boolean }).__parsed = true));
          }
        });
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

async function expectHeadingRenderedByApp(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => (document.querySelector('h1') as (HTMLElement & { __parsed?: boolean }) | null)?.__parsed === true)).toBe(false);
}

test.describe('prerendered HTML without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('/tools/json/ has the tool H1 and a How to use section', async ({ page }) => {
    await page.goto('/tools/json/');
    await expect(page.getByRole('heading', { level: 1, name: 'JSON Formatter and Validator' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /How to use/ })).toBeVisible();
  });

  test('/ has the landing headline', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Your everyday developer toolbox.');
  });

  test('/tools/category/data/ has the category H1', async ({ page }) => {
    await page.goto('/tools/category/data/');
    await expect(page.getByRole('heading', { level: 1, name: 'Data tools' })).toBeVisible();
  });

  test('/desktop/ has the Windows H1', async ({ page }) => {
    await page.goto('/desktop/');
    await expect(page.getByRole('heading', { level: 1, name: 'DUDE-DevTools for Windows' })).toBeVisible();
  });
});

test.describe('after the browser app bootstraps', () => {
  test('/tools/json/ shows the real tool UI and keeps its canonical', async ({ page }) => {
    await page.goto('/tools/json/');
    await expect(page.locator('app-sidebar')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'JSON Formatter' })).toBeVisible();
    await expect(page.locator('app-seo-tool-page')).toHaveCount(0);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://dudetools.top/tools/json/');
  });

  test('/tools/category/data/ stays on its URL and keeps the category H1', async ({ page }) => {
    await trackParserInsertedHeadings(page);
    await page.goto('/tools/category/data/');
    await expectHeadingRenderedByApp(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Data tools' })).toBeVisible();
    await expect(page).toHaveURL(/\/tools\/category\/data\/?$/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://dudetools.top/tools/category/data/');
  });

  test('/desktop/ keeps its H1 after bootstrap', async ({ page }) => {
    await trackParserInsertedHeadings(page);
    await page.goto('/desktop/');
    await expectHeadingRenderedByApp(page);
    await expect(page.getByRole('heading', { level: 1, name: 'DUDE-DevTools for Windows' })).toBeVisible();
    await expect(page).toHaveURL(/\/desktop\/?$/);
  });

  test('/app shows the Deck, is noindex and has no canonical', async ({ page }) => {
    await page.goto('/app');
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  });
});
