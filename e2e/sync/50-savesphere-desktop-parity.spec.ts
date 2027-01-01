import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { HubClient } from '@dude-devtools/api-client';
import { PASSWORD, hubClient, ownerApi, provisionOverAdminPipe, spawnExtraHub, type ExtraHub } from '../hub/hub-helpers';
import { makeRoot, removeRoot } from './savesphere-helpers';
import { enrollThroughUi, firstSyncThroughUi, launchDesktop, newPairingString, removeProfile, type Desktop } from './sync-helpers';

/**
 * SaveSphere desktop parity drill (32-SS6, Milestone 1113; PD-289) on one real desktop against its own provisioned TEST Hub: the graph drawn from the replica, a new canvas made on the desktop
 * that reaches the Hub, and vault search and revision restore. The portable logic has its own specs; this proves the screens are wired in the packaged app. No AI provider is configured.
 */
test.describe.configure({ mode: 'serial' });

let root = '';
let hub: ExtraHub;
let desktop: Desktop;
let api: HubClient;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  root = makeRoot();
  const dataDir = path.join(root, 'hub');
  const env = { DUDE_HUB_TEST_PLAIN_SECRETS: '1' };
  hub = await spawnExtraHub(dataDir, env);
  const setupToken = readFileSync(path.join(dataDir, 'config', 'setup-token'), 'utf8').trim();
  await hubClient(hub.target).bootstrap({ setupToken, ownerDisplayName: 'Drill Owner', environmentName: 'Desktop parity', password: PASSWORD });
  await provisionOverAdminPipe(dataDir);
  await hub.stop();
  hub = await spawnExtraHub(dataDir, env);
  api = await ownerApi(hub.target);

  const source = await api.saveSphereCreateItem(undefined, { type: 'note', title: 'Graph source' });
  const linked = await api.saveSphereCreateItem(undefined, { type: 'note', title: 'Graph target' });
  await api.saveSphereCreateLink(undefined, { fromItemId: source.id, toItemId: linked.id, kind: 'related' });
  await api.saveSphereVaultCreate(undefined);
  await api.saveSphereVaultLock(undefined);

  desktop = await launchDesktop('parity');
  await enrollThroughUi(desktop, await newPairingString(hub.target));
  await firstSyncThroughUi(desktop);
  await desktop.goto('/settings/sync');
  await desktop.page.getByTestId('savesphere-replica-enable').click();
  await desktop.page.getByTestId('savesphere-replica-confirm').click();
  await expect(desktop.page.getByTestId('savesphere-replica-facts')).toBeVisible({ timeout: 90_000 });
  await desktop.page.getByTestId('savesphere-replica-sync').click();
});

test.afterAll(async () => {
  await desktop?.close();
  if (desktop) removeProfile(desktop);
  await hub?.stop().catch(() => undefined);
  removeRoot(root);
});

test('the graph is drawn from this device’s copy', async () => {
  // The first sync of the copy runs in the background, so the page is reloaded until it holds both notes.
  await expect(async () => {
    await desktop.goto('/savesphere/graph');
    const page = desktop.page.getByTestId('savesphere-graph-page');
    // A linked note's title also appears as its neighbour's link, so each note is looked for as its own table row.
    await page.getByTestId('savesphere-graph-list-toggle').click({ timeout: 5_000 });
    await expect(page.getByTestId('savesphere-graph-row-open').filter({ hasText: 'Graph source' })).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('savesphere-graph-row-open').filter({ hasText: 'Graph target' })).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 90_000 });
});

test('a canvas made on the desktop reaches the Hub', async () => {
  await desktop.goto('/savesphere');
  await desktop.page.getByTestId('savesphere-new-canvas').click();
  await expect(desktop.page).toHaveURL(/\/savesphere\/[0-9a-f-]{36}/);
  await desktop.goto('/settings/sync');
  await desktop.page.getByTestId('savesphere-replica-sync').click();
  await expect.poll(async () => (await api.saveSphereListItems(undefined, { type: 'canvas' })).items.length, { timeout: 60_000 }).toBe(1);
});

test('the vault unlocks with the owner password, is searched, and restores an earlier revision', async () => {
  await desktop.goto('/savesphere/vault');
  const page = desktop.page;
  // A secure note's body is hidden until Reveal, and hides again after a restore or 30 seconds.
  const expectBody = async (text: string): Promise<void> => {
    await expect(async () => {
      const reveal = page.getByTestId('dvault-reveal-body');
      if (await reveal.isVisible()) await reveal.click();
      await expect(page.getByTestId('dvault-field-body')).toHaveText(text, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  };
  await page.getByTestId('dvault-password').fill(PASSWORD);
  await page.getByTestId('dvault-unlock').click();
  await page.getByTestId('dvault-new').click();
  await page.getByTestId('dvault-title-input').fill('Safe combination');
  await page.getByTestId('dvault-body-input').fill('first wording');
  await page.getByTestId('dvault-save').click();
  await expectBody('first wording');

  await page.getByTestId('dvault-edit').click();
  await page.getByTestId('dvault-body-input').fill('second wording');
  await page.getByTestId('dvault-save').click();
  await expectBody('second wording');

  await page.getByTestId('dvault-search').fill('no such words');
  await expect(page.getByTestId('dvault-list')).toContainText('Nothing matches that search.');
  await page.getByTestId('dvault-search').fill('combination');
  await expect(page.getByTestId('dvault-list').getByRole('button', { name: /Safe combination/ })).toBeVisible();

  await page.getByTestId('dvault-restore-revision-1').click();
  await expectBody('first wording');
  await page.getByTestId('dvault-lock').click();
  await expect(page.getByTestId('dvault-unlock-form')).toBeVisible();
});
