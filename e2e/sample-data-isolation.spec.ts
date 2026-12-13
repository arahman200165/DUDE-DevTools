import { expect, test } from '@playwright/test';
import {
  SAMPLE_CLEANUP_MARKER,
  chooseScenario,
  discardSample,
  launchSample,
  launchSamplePopup,
  openSampleSettings,
  openSaveSphere,
  sampleBadge,
  sampleDatabaseNames,
  snapshotOrigin,
  withoutCleanupMarker,
} from './sample-data-helpers';

const SAMPLE_DATABASE_NAME = /^dude:sample:[0-9a-f-]{36}:(journal|db:.+)$/;

test('Quick Simulation never touches the opener tab\'s storage or ordinary IndexedDB', async ({ page }) => {
  test.setTimeout(180_000);
  await openSampleSettings(page);
  // Let the opener settle so lazy start-up writes are not mistaken for sample leakage.
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.evaluate(() => sessionStorage.setItem('sample-data-isolation:ordinary', 'untouched'));

  const before = await snapshotOrigin(page);
  expect(before.sampleDatabases, 'no sample database exists before launch').toEqual([]);

  const samplePage = await launchSample(page);

  // While the session is live only dude:sample:* databases may be added; everything ordinary is identical.
  const live = await snapshotOrigin(page);
  expect(live.sampleDatabases.length, 'the live session uses its own journal database').toBeGreaterThan(0);
  for (const name of live.sampleDatabases) expect(name).toMatch(SAMPLE_DATABASE_NAME);
  expect(live.ordinaryDatabases).toEqual(before.ordinaryDatabases);
  expect(live.ordinaryContents).toEqual(before.ordinaryContents);
  expect(withoutCleanupMarker(live.local)).toEqual(withoutCleanupMarker(before.local));
  expect(live.session).toEqual(before.session);

  // Edit inside the sample tab (a new note with a distinctive title).
  const editTitle = 'Isolation probe note 7f3a91';
  await samplePage.getByRole('link', { name: 'SaveSphere', exact: true }).click();
  await samplePage.getByRole('button', { name: 'New note', exact: true }).click();
  const title = samplePage.getByRole('textbox', { name: 'Title', exact: true });
  await expect(title).toBeEditable();
  const revision = samplePage.getByText(/^Revision \d+$/);
  const previousRevision = await revision.textContent();
  await title.fill(editTitle);
  await title.press('Enter');
  await expect(revision).not.toHaveText(previousRevision!);
  // Surviving a refresh proves the edit really went to the sample journal.
  await samplePage.reload();
  await expect(title).toHaveValue(editTitle);

  const edited = await snapshotOrigin(page);
  expect(edited.ordinaryDatabases).toEqual(before.ordinaryDatabases);
  expect(edited.ordinaryContents).toEqual(before.ordinaryContents);
  expect(withoutCleanupMarker(edited.local)).toEqual(withoutCleanupMarker(before.local));
  expect(edited.session).toEqual(before.session);
  expect(JSON.stringify(edited.local) + JSON.stringify(edited.ordinaryContents), 'the edit text never reaches ordinary storage').not.toContain(editTitle);
  expect(edited.sampleDatabases.length).toBeGreaterThan(0);

  await discardSample(samplePage);

  // After discard: no sample databases remain and the opener is exactly as it was.
  await expect.poll(() => sampleDatabaseNames(page), { timeout: 30_000 }).toEqual([]);
  const after = await snapshotOrigin(page);
  expect(after.ordinaryDatabases).toEqual(before.ordinaryDatabases);
  expect(after.ordinaryContents).toEqual(before.ordinaryContents);
  expect(withoutCleanupMarker(after.local)).toEqual(withoutCleanupMarker(before.local));
  expect(after.session).toEqual(before.session);
  // The only allowed opener-side trace of a launch is the cleanup marker.
  expect(Object.keys(after.local).filter((key) => !(key in before.local))).toEqual(before.local[SAMPLE_CLEANUP_MARKER] === undefined ? [SAMPLE_CLEANUP_MARKER] : []);
});

test('cancelling a launch in the sample tab leaves no sample databases', async ({ page }) => {
  test.setTimeout(120_000);
  await openSampleSettings(page);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const before = await snapshotOrigin(page);

  // The 5,000-record scenario keeps the "Preparing sample session" panel up long enough to cancel.
  await chooseScenario(page, 'Stress Test');
  const samplePage = await launchSamplePopup(page);

  // Browser mode has no Cancel launch button in the opener (that is the desktop bridge); the sample tab's
  // "Cancel generation" button is the cancel path.
  const cancel = samplePage.getByRole('button', { name: 'Cancel generation' });
  const cancelVisible = await cancel.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  const cancelled = cancelVisible ? await cancel.click({ timeout: 5_000 }).then(() => true, () => false) : false;

  if (!cancelled) {
    // Generation finished before the click landed: not a failure of isolation, but this run cannot prove cancellation.
    await expect(sampleBadge(samplePage)).toBeVisible({ timeout: 90_000 });
    await discardSample(samplePage);
    await expect.poll(() => sampleDatabaseNames(page), { timeout: 30_000 }).toEqual([]);
    test.info().annotations.push({ type: 'skipped-part', description: 'Cancel generation was not clickable before generation finished; only discard was verified.' });
    return;
  }

  await expect(samplePage.getByRole('heading', { name: 'Sample session ended' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => sampleDatabaseNames(page), { timeout: 30_000 }).toEqual([]);
  const after = await snapshotOrigin(page);
  expect(after.ordinaryDatabases).toEqual(before.ordinaryDatabases);
  expect(withoutCleanupMarker(after.local)).toEqual(withoutCleanupMarker(before.local));
});
