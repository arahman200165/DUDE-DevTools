import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { HubClient } from '@dude-devtools/api-client';
import {
  PASSWORD, confirmIfAsked, hubClient, openHubBrowser, ownerApi, provisionOverAdminPipe, signInAsOwner, spawnExtraHub, type ExtraHub,
} from './hub-helpers';

/**
 * SaveSphere vault and transfer drill (32-SS6, Milestone 1113; PD-286, PD-287), all through the Hub web app: a vault with encrypted files, "Move to vault" of a note with an attachment, then export
 * format 2 with the sealed vault on one Hub and import into a second, empty Hub, whose bytes are compared with what went in.
 *
 * One tab per Hub: leaving the vault page locks the vault, so "Move to vault", export and import unlock it in place and lock it again when they are done.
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
/** The one tab on the source Hub. */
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

/** Opens the vault page in a new tab and creates the vault. */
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

/** "Lock now" before a full page load, so the next step does not depend on a request sent while the page unloads. */
async function lockVault(page: Page): Promise<void> {
  await page.getByTestId('vault-lock').click();
  await expect(page.getByTestId('vault-locked')).toBeVisible();
}

/** Unlocks on the vault page; the password is asked for only when the session is no longer stepped up. */
async function unlockVaultPage(page: Page): Promise<void> {
  const unlocked = page.getByTestId('vault-unlocked');
  await page.getByTestId('vault-unlock').click();
  await confirmIfAsked(page, () => unlocked.isVisible());
  await expect(unlocked).toBeVisible();
}

/** Unlocks inside the dialog that needs the vault. */
async function unlockInPlace(page: Page): Promise<void> {
  const box = page.getByTestId('vault-unlock-inline');
  await page.getByTestId('vault-unlock-inline-button').click();
  await confirmIfAsked(page, async () => !(await box.isVisible()));
  await expect(box).toHaveCount(0);
}

const expectVaultLocked = (api: HubClient): Promise<void> => expect.poll(async () => (await api.saveSphereVaultStatus(undefined)).state, { timeout: 30_000 }).toBe('locked');

const vaultRow = (page: Page, title: string) => page.getByTestId('vault-list').getByRole('button', { name: new RegExp(title) });

/** Downloads the named file of the open vault item. */
const vaultFileBytes = (page: Page, name: string): Promise<Buffer> =>
  downloadBytes(page, () => page.getByTestId('vault-files').getByRole('button', { name: `Download ${name}` }).click());

/** A secure note's text is secret: the open item shows a mask until "Show" is pressed (PD-175). */
async function expectNoteBody(page: Page, text: string): Promise<void> {
  await page.getByTestId('vault-reveal-body').click();
  await expect(page.getByTestId('vault-value-body')).toContainText(text);
}

/** The ids the Hub's search finds for a word: what the Hub holds of a note's body, not what an editor shows. */
const foundIds = (api: HubClient, word: string) => async (): Promise<string[]> => (await api.saveSphereSearch(undefined, word)).results.map((hit) => hit.item.id);

/** Writes a note through the editor, and goes on only once the Hub holds the text: a later step must not be where lost typing shows up. */
async function writeNote(page: Page, api: HubClient, title: string, body: string, word: string, file: typeof KEPT_FILE): Promise<string> {
  const { id } = await api.saveSphereCreateItem(undefined, { type: 'note', title });
  await page.goto(`/savesphere/${id}`);
  const editor = page.locator('.ProseMirror').first();
  await editor.click();
  await expect(editor).toBeFocused();
  await page.keyboard.type(body);
  await expect(editor).toContainText(body);
  await expect.poll(foundIds(api, word), { timeout: 30_000 }).toContain(id);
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
  work = await openVault(source);
  await work.getByTestId('vault-new-secure-note').click();
  await work.getByTestId('vault-item-form').getByTestId('vault-title').fill('Passport');
  await work.getByTestId('vault-form-save').click();
  await expect(work.getByTestId('vault-item-view')).toBeVisible();

  const files = work.getByTestId('vault-files');
  await files.getByTestId('vault-file-input').setInputFiles([VAULT_FILE, { name: 'spare.bin', mimeType: VAULT_FILE.mimeType, buffer: Buffer.from('spare') }]);
  await expect(files.getByRole('button', { name: 'Download spare.bin' })).toBeVisible({ timeout: 30_000 });
  expect(await vaultFileBytes(work, VAULT_FILE.name)).toEqual(VAULT_FILE.buffer);

  await files.getByRole('button', { name: 'Delete… spare.bin' }).click();
  const confirmBox = work.getByTestId('vault-file-delete-confirm-box');
  await expect(confirmBox).toContainText('spare.bin');
  await confirmBox.getByRole('button', { name: 'Cancel' }).click();
  await expect(files.getByRole('button', { name: 'Download spare.bin' })).toBeVisible();
  await files.getByRole('button', { name: 'Delete… spare.bin' }).click();
  await work.getByTestId('vault-file-delete-apply').click();
  await expect(files.getByRole('button', { name: 'Download spare.bin' })).toHaveCount(0);
  await lockVault(work);
});

test('Move to vault previews, needs the acknowledgement, and takes the text and the file out of the library', async () => {
  keptId = await writeNote(work, source.api, KEPT_TITLE, 'Departure is on the ninth.', 'ninth', KEPT_FILE);
  movedId = await writeNote(work, source.api, MOVED_TITLE, 'A private quokka sentence.', 'quokka', MOVED_FILE);

  await work.getByTestId('savesphere-move-preview').click();
  await unlockInPlace(work);
  const panel = work.getByTestId('savesphere-move');
  await confirmIfAsked(work, () => panel.isVisible());
  // The file list is a disclosure, collapsed until asked for.
  await expect(panel).not.toContainText(MOVED_FILE.name);
  await panel.getByRole('button', { name: /Files that move into the vault/ }).click();
  await expect(panel).toContainText(MOVED_FILE.name);
  await expect(panel.getByTestId('savesphere-move-warnings')).toContainText('backups');
  await expect(panel.getByTestId('savesphere-move-confirm')).toBeDisabled();
  await panel.getByTestId('savesphere-move-ack').check();
  await panel.getByTestId('savesphere-move-confirm').click();
  await expect(work).toHaveURL(/\/savesphere\/vault$/, { timeout: 30_000 });

  await expect(source.api.saveSphereGetItem(undefined, movedId)).rejects.toMatchObject({ status: 404 });
  expect((await source.api.saveSphereSearch(undefined, 'quokka')).results).toEqual([]);

  // The unlock made for the move ended with it.
  await expect(work.getByTestId('vault-locked')).toBeVisible();
  await expectVaultLocked(source.api);
  await unlockVaultPage(work);
  await vaultRow(work, MOVED_TITLE).click();
  await expectNoteBody(work, 'A private quokka sentence.');
  expect(await vaultFileBytes(work, MOVED_FILE.name)).toEqual(MOVED_FILE.buffer);
  await lockVault(work);
});

test('export with the vault is reviewed, sealed with a passphrase and downloaded', async () => {
  test.setTimeout(180_000);
  await work.goto('/settings/savesphere');
  const panel = work.getByTestId('dude-export');
  await panel.getByTestId('dude-export-vault').check();
  await unlockInPlace(work);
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
  await expectVaultLocked(source.api);
  // The vault part is sealed: nothing of it is readable in the package file.
  expect(gunzipSync(readFileSync(packageFile)).includes('quokka')).toBe(false);
});

test('a second, empty Hub imports the package: the library, its file and the vault arrive byte for byte', async () => {
  test.setTimeout(300_000);
  target = await startHub('target');
  const page = await openVault(target);
  await lockVault(page);
  await page.goto('/settings/savesphere');
  const panel = page.getByTestId('dude-import');
  await panel.getByTestId('dude-import-file').setInputFiles(packageFile);
  await panel.getByTestId('dude-import-review').click();
  await expect(panel.getByTestId('dude-import-nothing')).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByTestId('dude-import-count-items')).toHaveText('1');
  await expect(panel.getByTestId('dude-import-mode-into-empty')).toBeChecked();
  await panel.getByTestId('dude-import-vault-include').check();
  await expect(panel.getByTestId('dude-import-start')).toBeDisabled();
  await unlockInPlace(page);
  await panel.getByTestId('dude-import-pass').fill(EXPORT_PASSPHRASE);
  await panel.getByTestId('dude-import-start').click();
  const row = panel.getByTestId('dude-import-row');
  await confirmIfAsked(page, () => row.isVisible());
  await expect(row).toContainText('Imported', { timeout: 90_000 });
  await expectVaultLocked(target.api);

  // The library keeps its identifiers; the note that moved into the vault is not part of it.
  expect((await target.api.saveSphereGetItem(undefined, keptId)).title).toBe(KEPT_TITLE);
  await expect(target.api.saveSphereGetItem(undefined, movedId)).rejects.toMatchObject({ status: 404 });
  // The Hub's own copy first, so a failure says whether the package or the page lost the body.
  await expect.poll(foundIds(target.api, 'ninth'), { timeout: 30_000 }).toContain(keptId);
  await page.goto(`/savesphere/${keptId}`);
  await expect(page.locator('.ProseMirror').first()).toContainText('Departure is on the ninth.', { timeout: 30_000 });
  const attachment = page.getByTestId('savesphere-attachments').getByRole('link', { name: KEPT_FILE.name });
  expect(await downloadBytes(page, () => attachment.click())).toEqual(KEPT_FILE.buffer);

  await page.goto('/savesphere/vault');
  await unlockVaultPage(page);
  await vaultRow(page, 'Passport').click();
  expect(await vaultFileBytes(page, VAULT_FILE.name)).toEqual(VAULT_FILE.buffer);
  await vaultRow(page, MOVED_TITLE).click();
  await expectNoteBody(page, 'A private quokka sentence.');
  expect(await vaultFileBytes(page, MOVED_FILE.name)).toEqual(MOVED_FILE.buffer);
});
