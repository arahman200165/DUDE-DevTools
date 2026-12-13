import { expect, test, type Page } from '@playwright/test';
import { chooseScenario, discardSample, launchSample, openSampleSettings, openSaveSphere, sampleBadge, searchSaveSphere } from './sample-data-helpers';

test('Quick Simulation stays isolated and survives refresh, restart, and discard', async ({ page }) => {
  await page.goto('/settings/general');
  await page.evaluate(() => sessionStorage.setItem('sample-data-acceptance:ordinary', 'untouched'));

  const enabled = page.getByRole('checkbox', { name: 'Enable sample data generator' });
  await expect(enabled).not.toBeChecked();
  await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: /^Sample Data/ })).toHaveCount(0);

  await enabled.check();
  const sampleNav = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: /^Sample Data/ });
  await sampleNav.click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: 'Quick Simulation' }).check();

  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Launch sample session' }).click();
  const samplePage = await popupPromise;
  await expect(samplePage).toHaveURL(/[?&]dude-sample=[0-9a-f-]{36}/);
  await expect(samplePage.getByText('Sample', { exact: true })).toBeVisible({ timeout: 30_000 });

  // The launch tab is a separate, disposable environment; Settings remains open in the ordinary tab.
  await expect(page).toHaveURL(/\/settings\/sample-data$/);
  await expect(page.getByText('Sample', { exact: true })).toHaveCount(0);
  expect(await samplePage.evaluate(() => sessionStorage.getItem('sample-data-acceptance:ordinary'))).toBeNull();

  await samplePage.getByRole('link', { name: 'SaveSphere', exact: true }).click();
  await samplePage.getByRole('button', { name: 'New note', exact: true }).click();
  const title = samplePage.getByRole('textbox', { name: 'Title', exact: true });
  await expect(title).toBeEditable();
  const revision = samplePage.getByText(/^Revision \d+$/);
  const previousRevision = await revision.textContent();
  await title.fill('Atlas sample acceptance edit');
  await title.press('Enter');
  await expect(revision).not.toHaveText(previousRevision!);
  await samplePage.reload();
  await expect(title).toHaveValue('Atlas sample acceptance edit');

  const badge = samplePage.getByText('Sample', { exact: true });
  await badge.click();
  const seedLine = samplePage.locator('app-sample-session-badge').getByText(/Quick Simulation · Seed \d+/);
  const initialSeed = await seedLine.textContent();
  const initialSession = new URL(samplePage.url()).searchParams.get('dude-sample');
  await samplePage.getByText('Restart with the same dataset', { exact: true }).click();
  await samplePage.getByRole('button', { name: 'Confirm discard' }).click();

  await expect.poll(() => new URL(samplePage.url()).searchParams.get('dude-sample')).not.toBe(initialSession);
  await expect(samplePage.getByText('Sample', { exact: true })).toBeVisible({ timeout: 30_000 });
  await samplePage.getByText('Sample', { exact: true }).click();
  await expect(samplePage.locator('app-sample-session-badge').getByText(/Quick Simulation · Seed \d+/)).toHaveText(initialSeed!);
  await samplePage.reload();
  await expect(samplePage.getByText('Sample', { exact: true })).toBeVisible({ timeout: 30_000 });

  await samplePage.getByText('Sample', { exact: true }).click();
  await samplePage.getByRole('button', { name: 'Exit and discard' }).click();
  await samplePage.getByRole('button', { name: 'Confirm discard' }).click();
  await expect.poll(async () => samplePage.isClosed() || await samplePage.getByRole('heading', { name: 'Sample session ended' }).isVisible().catch(() => false)).toBe(true);
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('sample-data-acceptance:ordinary'))).toBe('untouched');
});

/** Opens the first result of a SaveSphere search whose title matches `title`. */
async function openResult(samplePage: Page, query: string, title: RegExp): Promise<void> {
  const results = await searchSaveSphere(samplePage, query);
  await results.getByRole('link', { name: title }).first().click();
}

test('Developer Showcase is populated: Home, SaveSphere notes, search, backlinks and a 338-record report', async ({ page }) => {
  test.setTimeout(180_000);
  await openSampleSettings(page);
  await chooseScenario(page, 'Developer Showcase');
  await expect(page.getByRole('combobox', { name: /^Scenario/ })).toHaveValue('developer-showcase');
  await expect(page.getByText(/^338 records/)).toBeVisible();
  const sample = await launchSample(page);

  // Home (the sample tab opens on the Dashboard) renders panels, not an empty state.
  await expect(sample.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(sample.locator('app-home-canvas app-dashboard-panel').first()).toBeVisible();

  // The report: 8 groups whose requested counts add up to the preset's 338 records.
  await sampleBadge(sample).click();
  await expect(sample.locator('app-sample-session-badge').getByText('Developer Showcase', { exact: true })).toBeVisible();
  await sample.getByText('Generation report', { exact: true }).click();
  await expect(sample.getByText('Processing results are simulated.')).toBeVisible();
  const cells = await sample.locator('app-sample-session-badge dl dd').allTextContents();
  expect(cells).toHaveLength(8);
  const counts = cells.map((cell) => {
    const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(cell);
    expect(match, `report cell "${cell}"`).not.toBeNull();
    return { created: Number(match![1]), requested: Number(match![2]) };
  });
  const requested = counts.reduce((sum, c) => sum + c.requested, 0);
  const created = counts.reduce((sum, c) => sum + c.created, 0);
  expect(requested).toBe(338);
  expect(created).toBeGreaterThanOrEqual(Math.floor(338 * 0.95));
  expect(created).toBeLessThanOrEqual(338);
  await sampleBadge(sample).click(); // close the menu again

  // SaveSphere: the list holds Atlas notes.
  await openSaveSphere(sample);
  await expect(sample.getByRole('list', { name: 'Items', exact: true }).getByRole('link', { name: /Atlas/ }).first()).toBeVisible();

  // Search 'Atlas' returns results, and a result opens a note.
  const results = await searchSaveSphere(sample, 'Atlas');
  const resultCount = await results.getByRole('listitem').count();
  expect(resultCount).toBeGreaterThan(0);

  // Backlinks: the connected-records graph means some Atlas result has at least one backlink.
  const attempts = Math.min(resultCount, 20);
  let backlinkTitle: string | null = null;
  for (let index = 0; index < attempts && backlinkTitle === null; index++) {
    const list = await searchSaveSphere(sample, 'Atlas');
    await list.getByRole('link').nth(index).click();
    const backlinks = sample.getByTestId('savesphere-backlinks');
    await expect(backlinks.getByRole('list', { name: 'Items that link here' })).toBeVisible({ timeout: 30_000 });
    const sources = backlinks.getByRole('list', { name: 'Items that link here' }).getByRole('link');
    if ((await sources.count()) > 0) backlinkTitle = (await sources.first().textContent())?.trim() ?? '';
    else await sample.goBack();
  }
  expect(backlinkTitle, `one of the first ${attempts} Atlas results has a backlink`).not.toBeNull();
  await expect(sample.getByRole('textbox', { name: 'Title', exact: true })).not.toHaveValue('');
});

test('an annotated PDF renders with its annotation layer, and an ink note persists across a refresh', async ({ page }) => {
  test.setTimeout(240_000);
  await openSampleSettings(page);
  const sample = await launchSample(page);
  await openSaveSphere(sample);

  // Annotated PDF: the file item opens in the viewer (a search hit inside an annotation lands there directly).
  await openResult(sample, 'Atlas annotated specification', /Atlas annotated specification/);
  const viewerLink = sample.getByTestId('savesphere-open-pdf');
  const viewerPage = sample.getByTestId('savesphere-pdf-page');
  await expect(viewerLink.or(viewerPage)).toBeVisible({ timeout: 30_000 });
  if (await viewerLink.isVisible()) await viewerLink.click();
  await expect(viewerPage).toBeVisible();
  await expect(sample.getByTestId('savesphere-pdf-page-count')).toHaveText(/^of \d+$/, { timeout: 60_000 });
  await expect(sample.getByTestId('savesphere-pdf-frame').locator('canvas.pdfv-canvas').first()).toBeVisible({ timeout: 60_000 });
  await expect(sample.getByTestId('savesphere-pdf-annotation-tools')).toBeVisible({ timeout: 30_000 });
  await sample.getByTestId('savesphere-pdf-panel-toggle').click();
  await sample.getByRole('tab', { name: 'Notes' }).click();
  await expect(sample.getByTestId('savesphere-pdf-annotations')).toBeVisible();
  await expect(sample.getByTestId('savesphere-pdf-no-annotations')).toHaveCount(0);

  // Ink note: strokes render, a title edit is journaled, and both survive a refresh of the sample tab.
  await openSaveSphere(sample);
  await openResult(sample, 'Atlas handwritten release notes', /Atlas handwritten release notes/);
  const strokes = sample.locator('[data-ink-block] path[data-stroke-id]');
  await expect(strokes.first()).toBeAttached({ timeout: 60_000 });
  const strokeCount = await strokes.count();
  expect(strokeCount).toBeGreaterThan(0);

  const title = sample.getByRole('textbox', { name: 'Title', exact: true });
  const edited = 'Atlas ink persistence check';
  const revision = sample.getByText(/^Revision \d+$/);
  const previousRevision = await revision.textContent();
  await title.fill(edited);
  await title.press('Enter');
  await expect(revision).not.toHaveText(previousRevision!);

  await sample.reload();
  await expect(sampleBadge(sample)).toBeVisible({ timeout: 60_000 });
  await expect(title).toHaveValue(edited);
  await expect(strokes.first()).toBeAttached({ timeout: 60_000 });
  await expect(strokes).toHaveCount(strokeCount);

  // Reopen from the library rather than relying on the restored route.
  await sample.getByRole('link', { name: /All items/ }).click();
  await openResult(sample, 'Atlas ink persistence check', /Atlas ink persistence check/);
  await expect(strokes.first()).toBeAttached({ timeout: 60_000 });
  await expect(strokes).toHaveCount(strokeCount);

  await discardSample(sample);
});

test('Stress Test (5,000 records) launches and the UI stays interactive', async ({ page }) => {
  test.setTimeout(420_000);
  await openSampleSettings(page);
  await page.getByRole('combobox', { name: /^Scenario/ }).selectOption({ label: 'Stress Test' });
  await expect(page.getByText(/^5000 records/)).toBeVisible();
  const sample = await launchSample(page, { readyTimeout: 300_000 });
  await sample.bringToFront();

  // requestAnimationFrame gap sampler plus long-task observer, running while we drive the UI.
  await sample.evaluate(() => {
    const probe = { maxFrameGap: 0, maxLongTask: 0, last: performance.now(), stop: false };
    (window as unknown as { __responsiveness: typeof probe }).__responsiveness = probe;
    const tick = (now: number): void => {
      probe.maxFrameGap = Math.max(probe.maxFrameGap, now - probe.last);
      probe.last = now;
      if (!probe.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) probe.maxLongTask = Math.max(probe.maxLongTask, entry.duration);
      }).observe({ entryTypes: ['longtask'] });
    } catch {
      /* the long-task entry type is optional */
    }
  });

  const started = Date.now();
  await sample.getByRole('link', { name: 'SaveSphere', exact: true }).click();
  await expect(sample.getByRole('list', { name: 'Items', exact: true })).toBeVisible({ timeout: 15_000 });
  const search = sample.getByRole('searchbox', { name: 'Search notes and files' });
  await search.click({ timeout: 5_000 });
  await search.fill('Atlas');
  await expect(sample.getByRole('list', { name: 'Matching items' })).toBeVisible({ timeout: 15_000 });
  const interactionMs = Date.now() - started;

  const probe = await sample.evaluate(() => {
    const state = (window as unknown as { __responsiveness: { maxFrameGap: number; maxLongTask: number; stop: boolean } }).__responsiveness;
    state.stop = true;
    return { maxFrameGap: state.maxFrameGap, maxLongTask: state.maxLongTask };
  });
  test.info().annotations.push({ type: 'responsiveness', description: `navigate+search ${interactionMs} ms, worst frame gap ${Math.round(probe.maxFrameGap)} ms, longest task ${Math.round(probe.maxLongTask)} ms` });
  // Generous bounds: the point is "not frozen", not a frame-rate budget on a loaded Windows machine.
  expect(interactionMs, 'navigating to SaveSphere and searching completes promptly').toBeLessThan(20_000);
  expect(probe.maxFrameGap, 'no frame gap of 3 s or more while interacting').toBeLessThan(3_000);

  await discardSample(sample);
});
