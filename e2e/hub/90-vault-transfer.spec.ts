import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { HubClient } from '@dude-devtools/api-client';
import {
  PASSWORD, confirmIfAsked, hubClient, openHubBrowser, ownerApi, provisionOverAdminPipe, signInAsOwner, spawnExtraHub, type ExtraHub,
} from './hub-helpers';

/**
 * SaveSphere vault and transfer drill (32-SS6, Milestone 1113; PD-286, PD-287), all through the Hub web app: a vault with encrypted files, "Move to vault" of a note with an attachment, then export
 * format 2 with the sealed vault on one Hub and import into a second, empty Hub, whose bytes are compared with what went in.
 *
 * Two tabs: leaving the vault page locks the vault on the Hub, so the tab that unlocked it stays on that page while a second tab does the work.
 */
test.describe.configure({ mode: 'serial' });

const EXPORT_PASSPHRASE = 'vault transfer drill passphrase 2026';
const VAULT_FILE = { name: 'passport-scan.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31) % 256)) };
const MOVED_FILE = { name: 'moved-evidence.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('plain bytes that move into the vault with their note') };
const KEPT_FILE = { name: 'kept-report.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('plain bytes that stay with their note and travel in the package') };
const MOVED_TITLE = 'Moving diary';
const KEPT_TITLE = 'Travel plan';

interface DrillHub {
  readonly hub: ExtraHub;
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly api: HubClient;
}

let root = '';
let packageFile = '';
let source: DrillHub;
let target: DrillHub;
/** The tab that unlocked the vault and stays on its page, and the tab that does everything else. */
let vaultTab: Page;
let work: Page;
let movedId = '';
let keptId = '';

/** A provisioned Hub with an owner and its own Chromium, signed in. */
async function startHub(name: string): Promise<DrillHub> {
  const dataDir = path.join(root, name);
  const env = { DUDE_HUB_TEST_PLAIN_SECRETS: '1' };
  let hub = await spawnExtraHub(dataDir, env);
  const setupToken = readFileSync(path.join(dataDir, 'config', 'setup-token'), 'utf8').trim();
  await hubClient(hub.target).bootstrap({ setupToken, ownerDisplayName: 'Drill Owner', environmentName: name, password: PASSWORD });
  await provisionOverAdminPipe(dataDir);
  await hub.stop();
  hub = await spawnExtraHub(dataDir, env);
  const { browser, context, page } = await openHubBrowser(hub.target);
  // Downloads then go through the browser's own download, which Playwright can read; the file picker cannot be driven.
  await context.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
  await signInAsOwner(page, PASSWORD);
  await page.close();
  return { hub, browser, context, api: await ownerApi(hub.target) };
}

/** Opens the vault page in a new tab, creating the vault the first time. */
async function openVault(drill: DrillHub): Promise<Page> {
  const page = await drill.context.newPage();
  await page.goto('/savesphere/vault');
  await page.getByTestId('vault-create').click();
  const key = page.getByTestId('vault-recovery-key');
  await confirmIfAsked(page, () => key.isVisible());
  await expect(key).toBeVisible();
  await page.getByTestId('vault-recovery-ack').check();
  await page.getByTestId('vault-recovery-continue').click();
  await expect(page.getByTestId('vault-unlocked')).toBeVisible();
  return page;
}

async function downloadBytes(page: Page, click: () => Promise<void>): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  return readFileSync(await download.path());
}

const vaultRow = (page: Page, title: string) => page.getByTestId('vault-list').getByRole('button', { name: new RegExp(title) });

/** Downloads the named file of the open vault item. */
const vaultFileBytes = (page: Page, name: string): Promise<Buffer> =>
  downloadBytes(page, () => page.getByTestId('vault-files').getByRole('button', { name: `Download ${name}` }).click());

async function writeNote(page: Page, api: HubClient, title: string, body: string, file: typeof KEPT_FILE): Promise<string> {
  const { id } = await api.saveSphereCreateItem(undefined, { type: 'note', title });
  await page.goto(`/savesphere/${id}`);
  await page.locator('.ProseMirror').first().click();
  await page.keyboard.type(body);
  await page.locator('input[aria-label="Choose files to attach"]').setInputFiles(file);
  await expect(page.getByTestId('savesphere-attachments').getByRole('link', { name: file.name })).toBeVisible({ timeout: 30_000 });
  return id;
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(path.join(tmpdir(), 'dude-devtools-hub-e2e-transfer-'));
  packageFile = path.join(root, 'library.tar.gz');
  source = await startHub('source');
});

test.afterAll(async () => {
  for (const drill of [source, target]) {
    await drill?.browser.close().catch(() => undefined);
    await drill?.hub.stop().catch(() => undefined);
  }
  try {
    if (root !== '') rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    // A leftover temp directory is harmless.
  }
});

test('the vault holds an item with an encrypted file, downloads the same bytes, and deletes only behind the confirm', async () => {
  vaultTab = await openVault(source);
  await vaultTab.getByTestId('vault-new-secure-note').click();
  await vaultTab.getByTestId('vault-item-form').getByTestId('vault-title').fill('Passport');
  await vaultTab.getByTestId('vault-form-save').click();
  await expect(vaultTab.getByTestId('vault-item-view')).toBeVisible();

  const files = vaultTab.getByTestId('vault-files');
  await files.getByTestId('vault-file-input').setInputFiles([VAULT_FILE, { name: 'spare.bin', mimeType: VAULT_FILE.mimeType, buffer: Buffer.from('spare') }]);
  await expect(files.getByRole('button', { name: 'Download spare.bin' })).toBeVisible({ timeout: 30_000 });
  expect(await vaultFileBytes(vaultTab, VAULT_FILE.name)).toEqual(VAULT_FILE.buffer);

  await files.getByRole('button', { name: 'Delete… spare.bin' }).click();
  const confirmBox = vaultTab.getByTestId('vault-file-delete-confirm-box');
  await expect(confirmBox).toContainText('spare.bin');
  await confirmBox.getByRole('button', { name: 'Cancel' }).click();
  await expect(files.getByRole('button', { name: 'Download spare.bin' })).toBeVisible();
  await files.getByRole('button', { name: 'Delete… spare.bin' }).click();
  await vaultTab.getByTestId('vault-file-delete-apply').click();
  await expect(files.getByRole('button', { name: 'Download spare.bin' })).toHaveCount(0);
});

test('Move to vault previews, needs the acknowledgement, and takes the text and the file out of the library', async () => {
  work = await source.context.newPage();
  keptId = await writeNote(work, source.api, KEPT_TITLE, 'Departure is on the ninth.', KEPT_FILE);
  movedId = await writeNote(work, source.api, MOVED_TITLE, 'A private quokka sentence.', MOVED_FILE);

  await work.getByTestId('savesphere-move-preview').click();
  const panel = work.getByTestId('savesphere-move');
  await confirmIfAsked(work, () => panel.isVisible());
  await expect(panel).toContainText(MOVED_FILE.name);
  await expect(panel.getByTestId('savesphere-move-warnings')).toContainText('backups');
  await expect(panel.getByTestId('savesphere-move-confirm')).toBeDisabled();
  await panel.getByTestId('savesphere-move-ack').check();
  await panel.getByTestId('savesphere-move-confirm').click();
  await expect(work).toHaveURL(/\/savesphere\/vault$/, { timeout: 30_000 });

  await expect(source.api.saveSphereGetItem(undefined, movedId)).rejects.toMatchObject({ status: 404 });
  expect((await source.api.saveSphereSearch(undefined, 'quokka')).results).toEqual([]);

  // The move lands on the vault page of the working tab, which now holds the unlocked vault; it stays there.
  vaultTab = work;
  await vaultRow(vaultTab, MOVED_TITLE).click();
  await expect(vaultTab.getByTestId('vault-value-body')).toContainText('A private quokka sentence.');
  expect(await vaultFileBytes(vaultTab, MOVED_FILE.name)).toEqual(MOVED_FILE.buffer);
});

test('export with the vault is reviewed, sealed with a passphrase and downloaded', async () => {
  test.setTimeout(180_000);
  work = await source.context.newPage();
  await work.goto('/settings/savesphere');
  const panel = work.getByTestId('dude-export');
  await panel.getByTestId('dude-export-vault').check();
  await panel.getByTestId('dude-export-review').click();
  const count = panel.getByTestId('dude-export-count-items');
  await confirmIfAsked(work, () => count.isVisible());
  await expect(count).toHaveText('1');
  await panel.getByTestId('dude-export-pass').fill(EXPORT_PASSPHRASE);
  await panel.getByTestId('dude-export-pass2').fill(EXPORT_PASSPHRASE);
  await panel.getByTestId('dude-export-start').click();
  const link = panel.getByTestId('dude-export-download');
  await confirmIfAsked(work, () => link.isVisible());
  await expect(link).toBeVisible({ timeout: 90_000 });
  await expect(panel.getByTestId('dude-export-row')).toContainText('Includes the vault');
  const [download] = await Promise.all([work.waitForEvent('download'), link.click()]);
  await download.saveAs(packageFile);
  // The vault part is sealed: nothing of it is readable in the package file.
  expect(readFileSync(packageFile).includes('quokka')).toBe(false);
});

test('a second, empty Hub imports the package: the library, its file and the vault arrive byte for byte', async () => {
  test.setTimeout(300_000);
  target = await startHub('target');
  const targetVault = await openVault(target);
  const page = await target.context.newPage();
  await page.goto('/settings/savesphere');
  const panel = page.getByTestId('dude-import');
  await panel.getByTestId('dude-import-file').setInputFiles(packageFile);
  await panel.getByTestId('dude-import-review').click();
  await expect(panel.getByTestId('dude-import-nothing')).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByTestId('dude-import-count-items')).toHaveText('1');
  await expect(panel.getByTestId('dude-import-mode-into-empty')).toBeChecked();
  await panel.getByTestId('dude-import-vault-include').check();
  await expect(panel.getByTestId('dude-import-start')).toBeDisabled();
  await panel.getByTestId('dude-import-pass').fill(EXPORT_PASSPHRASE);
  await panel.getByTestId('dude-import-start').click();
  const row = panel.getByTestId('dude-import-row');
  await confirmIfAsked(page, () => row.isVisible());
  await expect(row).toContainText('Imported', { timeout: 90_000 });

  // The library keeps its identifiers; the note that moved into the vault is not part of it.
  expect((await target.api.saveSphereGetItem(undefined, keptId)).title).toBe(KEPT_TITLE);
  await expect(target.api.saveSphereGetItem(undefined, movedId)).rejects.toMatchObject({ status: 404 });
  await page.goto(`/savesphere/${keptId}`);
  await expect(page.locator('.ProseMirror').first()).toContainText('Departure is on the ninth.', { timeout: 30_000 });
  const attachment = page.getByTestId('savesphere-attachments').getByRole('link', { name: KEPT_FILE.name });
  expect(await downloadBytes(page, () => attachment.click())).toEqual(KEPT_FILE.buffer);

  // Reload the vault list in place (leaving the page would lock it): to the trash and back.
  await targetVault.getByTestId('vault-view-trash').click();
  await targetVault.getByRole('button', { name: 'Items', exact: true }).click();
  await vaultRow(targetVault, 'Passport').click();
  expect(await vaultFileBytes(targetVault, VAULT_FILE.name)).toEqual(VAULT_FILE.buffer);
  await vaultRow(targetVault, MOVED_TITLE).click();
  await expect(targetVault.getByTestId('vault-value-body')).toContainText('A private quokka sentence.');
  expect(await vaultFileBytes(targetVault, MOVED_FILE.name)).toEqual(MOVED_FILE.buffer);
});
