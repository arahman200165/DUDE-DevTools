import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createHubClient, type HubClient, type HubTransport } from '@dude-devtools/api-client';
import {
  PASSWORD, freePort, hubClient, openHubBrowser, pinnedTransport, spawnExtraHub, startFakeIdp, submitWithRetry, trackDiagnostics,
  type ExtraHub, type FakeIdpProcess, type PageDiagnostics,
} from './hub-helpers';

/**
 * SaveSphere sharing drill (32-SS6, Milestone 1084): its own Hub with the fake Google provider, and three kinds of browser. The owner shares a note from the Hub web app; a guest redeems the invite,
 * co-edits, comments, opens the developer tools and is revoked; anonymous visitors use a public link with a password, which expires and is revoked. Every guest and public page is watched for CSP
 * violations and console errors.
 */
test.describe.configure({ mode: 'serial' });

const GUEST = { sub: 'sharing-drill-guest', email: 'sharing.guest@example.com' };
const LINK_PASSWORD = 'open sesame drill';

let root = '';
let idp: FakeIdpProcess;
let hub: ExtraHub;
let browser: Browser;
let owner: Page;
let guestContext: BrowserContext;
let guest: Page;
let guestSeen: PageDiagnostics;
let api: HubClient;
let sharedId = '';
let secretId = '';

/** The owner's cookie session over the pinned transport (content is made this way; sharing itself goes through the UI). */
async function ownerApi(): Promise<HubClient> {
  const target = hub.target;
  const inner = pinnedTransport(target);
  const signedIn = await inner.request({ method: 'POST', path: '/api/v1/auth/sign-in', body: { password: PASSWORD }, headers: { origin: target.url } });
  expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200);
  const cookie = /__Host-dude_session=([^;,\s]+)/.exec(signedIn.headers['set-cookie'] ?? '')![1]!;
  const csrf = (signedIn.body as { csrfToken: string }).csrfToken;
  const transport: HubTransport = {
    request: (req) => inner.request({ ...req, headers: { cookie: `__Host-dude_session=${cookie}`, origin: target.url, ...(req.method === 'GET' ? {} : { 'x-dude-csrf': csrf }), ...req.headers } }),
  };
  return createHubClient(transport, { clientProtocol: 1, minHubProtocol: 1 });
}

/**
 * Creates SaveSphere's storage with the admin method `dude-devtools-hub provision` calls, over the Hub's own pipe (this user owns it). The CLI itself insists on an elevated Windows terminal, which a test run
 * does not have; a restart then brings the queue and workers up.
 */
async function provisionOverAdminPipe(dataDir: string): Promise<void> {
  const endpoint = (JSON.parse(readFileSync(path.join(dataDir, 'run', 'admin-endpoint.json'), 'utf8')) as { path: string }).path;
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = connect(endpoint, () => socket.write(`${JSON.stringify({ id: 1, method: 'provision.run', params: {} })}\n`));
    createInterface({ input: socket }).once('line', (line) => {
      socket.end();
      resolve(line);
    });
    socket.once('error', reject);
  });
  expect((JSON.parse(answer) as { ok: boolean }).ok, answer).toBe(true);
}

/** Plays Google: the browser's navigation to the provider is approved by the fake and sent back to the Hub's callback. */
async function fakeGoogle(context: BrowserContext): Promise<void> {
  await context.route('https://accounts.google.com/**', async (route) => {
    const approved = await idp.control<{ callbackUrl: string }>('authorize', { authorizationUrl: route.request().url(), account: GUEST });
    // A page that refreshes itself, not a 302: a fulfilled redirect is not followed as a real cross-site navigation.
    await route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><meta http-equiv="refresh" content="0;url=${approved.callbackUrl.replaceAll('&', '&amp;')}">` });
  });
}

/** Console errors the browser prints by itself for a refusal the step provokes on purpose. */
const refusal = (statuses: string): RegExp => new RegExp(`Failed to load resource: the server responded with a status of (?:${statuses})\\b`);

async function expectClean(seen: PageDiagnostics, where: string, allowed: readonly RegExp[] = []): Promise<void> {
  expect(await seen.cspViolations(), `CSP violations: ${where}`).toEqual([]);
  expect(seen.consoleErrors.filter((line) => !allowed.some((rule) => rule.test(line))), `console errors: ${where}`).toEqual([]);
  await seen.clear();
}

/** Every storage name of this page's origin, read from the browser itself: the page's own `localStorage` is the renaming shim in guest tools mode. */
async function storageNames(page: Page): Promise<{ local: string[]; session: string[]; databases: string[]; workers: number }> {
  const cdp = await page.context().newCDPSession(page);
  const { origin } = new URL(page.url());
  const items = async (isLocalStorage: boolean): Promise<string[]> =>
    (await cdp.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: origin, isLocalStorage } })).entries.map((entry) => entry[0]!);
  const local = await items(true);
  const session = await items(false);
  const { databaseNames } = await cdp.send('IndexedDB.requestDatabaseNames', { securityOrigin: origin });
  await cdp.detach();
  return { local, session, databases: databaseNames, workers: await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length) };
}

/** "Shared with me", then the share, then the item in it. */
async function openSharedPlan(page: Page): Promise<void> {
  await page.getByRole('link', { name: /Shared plan/ }).click();
  await expect(page).toHaveURL(/\/shared\/shares\//);
  await page.getByRole('list', { name: 'Shared items' }).getByRole('link', { name: /Shared plan/ }).click();
  await expect(page).toHaveURL(/\/shared\/items\//);
}

/** Invites and public links want a recent password; answers the prompt when the Hub asks for it. */
async function confirmIfAsked(page: Page, done: () => Promise<boolean>): Promise<void> {
  const prompt = page.getByTestId('step-up-password');
  await expect.poll(async () => (await prompt.isVisible()) || (await done()), { timeout: 30_000 }).toBe(true);
  if (await prompt.isVisible()) {
    await prompt.fill(PASSWORD);
    await page.getByTestId('step-up-confirm').click();
  }
}

const editorOf = (page: Page) => page.locator('.ProseMirror').first();

test.beforeAll(async () => {
  test.setTimeout(180_000);
  root = mkdtempSync(path.join(tmpdir(), 'dude-devtools-hub-e2e-sharing-'));
  const dataDir = path.join(root, 'hub');
  idp = await startFakeIdp();
  const port = await freePort();
  // Google sign-in must be configured with the origin the browser uses, so the port is chosen before the first start.
  mkdirSync(path.join(dataDir, 'config', 'secrets'), { recursive: true });
  writeFileSync(path.join(dataDir, 'config', 'hub.json'), JSON.stringify({ oidc: { issuer: 'https://accounts.google.com', clientId: idp.clientId, redirectOrigin: `https://localhost:${port}` } }));
  writeFileSync(path.join(dataDir, 'config', 'secrets', 'oidc.clientSecret.secret'), idp.clientSecret);
  const env = { DUDE_HUB_TEST_PLAIN_SECRETS: '1', DUDE_HUB_TEST_OIDC_IDP_URL: idp.url };
  hub = await spawnExtraHub(dataDir, env, port);

  const setupToken = readFileSync(path.join(dataDir, 'config', 'setup-token'), 'utf8').trim();
  await hubClient(hub.target).bootstrap({ setupToken, ownerDisplayName: 'Drill Owner', environmentName: 'Sharing drill', password: PASSWORD });
  await provisionOverAdminPipe(dataDir);
  await hub.stop();
  hub = await spawnExtraHub(dataDir, env, port);
  api = await ownerApi();

  const opened = await openHubBrowser(hub.target);
  browser = opened.browser;
  owner = opened.page;
});

test.afterAll(async () => {
  await browser?.close().catch(() => undefined);
  await hub?.stop().catch(() => undefined);
  idp?.stop();
  try {
    if (root !== '') rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    // A leftover temp directory is harmless.
  }
});

// The specs open their own browser, which Playwright does not photograph by itself.
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return;
  const pages = browser.contexts().flatMap((context) => context.pages());
  for (const [n, page] of pages.entries()) await page.screenshot({ path: info.outputPath(`page-${n}.png`) }).catch(() => undefined);
});

test('the owner signs in, turns sharing on, writes a note and invites a guest to it', async () => {
  // With Google configured the password sits behind a disclosure.
  await owner.goto('/hub/sign-in');
  await owner.getByText('Other ways to sign in').click();
  await submitWithRetry(owner, /\/hub\/sign-in/, PASSWORD);
  await expect(owner).not.toHaveURL(/\/hub\/sign-in/);
  await owner.goto('/settings/savesphere');
  await owner.getByTestId('savesphere-sharing-enabled').check();
  await expect(owner.getByTestId('savesphere-sharing-enabled')).toBeChecked();

  secretId = (await api.saveSphereCreateItem(undefined, { type: 'note', title: 'Secret diary' })).id;
  sharedId = (await api.saveSphereCreateItem(undefined, { type: 'note', title: 'Shared plan' })).id;

  // The shared note links to the unshared one: a guest and a visitor must be told "Private item" and nothing else.
  await api.saveSphereCreateLink(undefined, { fromItemId: sharedId, toItemId: secretId, kind: 'related' });
  await owner.goto(`/savesphere/${sharedId}`);
  await editorOf(owner).click();
  await owner.keyboard.type('Written by the owner.');

  await owner.getByTestId('share-open').click();
  const dialog = owner.getByTestId('share-dialog');
  await dialog.locator('[data-capability="edit"]').check();
  await dialog.locator('[data-capability="comment"]').check();
  await dialog.getByTestId('share-save').click();
  await expect(dialog.getByTestId('share-save')).toHaveText('Save changes');
  await dialog.getByTestId('share-email').fill(GUEST.email);
  await dialog.getByTestId('share-invite').click();
  const link = dialog.getByTestId('share-invite-link').locator('input');
  await confirmIfAsked(owner, () => link.isVisible());
  const invite = await link.inputValue();
  expect(invite).toContain('/shared#invite=');
  await dialog.getByTestId('share-close').click();

  guestContext = await browser.newContext({ baseURL: hub.target.url });
  await fakeGoogle(guestContext);
  guest = await guestContext.newPage();
  guestSeen = await trackDiagnostics(guest);
  await guest.goto(invite);
  await expect(guest.getByRole('heading', { name: 'You have been invited' })).toBeVisible();
  expect(guest.url()).not.toContain('invite=');
});

test('the guest redeems the invite with Google and sees only what was shared', async () => {
  await guest.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(guest.getByRole('heading', { name: 'Shared with me' })).toBeVisible({ timeout: 30_000 });
  await expect(guest.getByText(GUEST.email)).toBeVisible();
  await openSharedPlan(guest);
  await expect(editorOf(guest)).toContainText('Written by the owner.', { timeout: 30_000 });
  await expect(guest.getByText('Private item')).toBeVisible();
  await expect(guest.getByText('Secret diary')).toHaveCount(0);
  await expectClean(guestSeen, 'invite, sign-in and the shared note', [refusal('401')]);
});

test('the guest edits while the owner watches, and the owner answers', async () => {
  await owner.goto(`/savesphere/${sharedId}`);
  await expect(editorOf(owner)).toContainText('Written by the owner.');
  await expect(guest.getByTestId('guest-note-state')).toBeVisible();

  await editorOf(guest).click();
  await guest.keyboard.press('Control+End');
  await guest.keyboard.type(' Added by the guest.');
  await expect(editorOf(owner)).toContainText('Added by the guest.', { timeout: 15_000 });

  await editorOf(owner).click();
  await owner.keyboard.press('Control+End');
  await owner.keyboard.type(' Owner again.');
  await expect(editorOf(guest)).toContainText('Owner again.', { timeout: 15_000 });

  // Who is here (PD-275).
  await expect(owner.getByTestId('item-presence')).toContainText('Also here:', { timeout: 15_000 });
  await expect(owner.getByTestId('item-presence')).not.toContainText('@');
  await expect(guest.getByTestId('item-presence')).toContainText('Also here:', { timeout: 15_000 });

  await guest.reload();
  await expect(editorOf(guest)).toContainText('Added by the guest.', { timeout: 30_000 });
  await expect(editorOf(guest)).toContainText('Owner again.');
  await expectClean(guestSeen, 'co-editing');
});

test('the guest comments and the owner reads it and replies', async () => {
  await guest.locator('#item-comments-new').fill('A comment from the guest.');
  await guest.getByRole('button', { name: 'Add comment' }).click();
  await expect(guest.getByText('A comment from the guest.')).toBeVisible();

  await owner.reload();
  await expect(owner.getByText('A comment from the guest.')).toBeVisible({ timeout: 30_000 });
  const reply = owner.getByPlaceholder('Reply…');
  await reply.fill('The owner answers.');
  await owner.getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(owner.getByText('The owner answers.')).toBeVisible();
  await expect(guest.getByText('The owner answers.')).toBeVisible({ timeout: 30_000 });
  await expectClean(guestSeen, 'comments');
});

test('guest tools mode keeps its storage apart from the owner’s', async () => {
  test.setTimeout(150_000);
  await guest.getByRole('link', { name: 'Developer tools' }).click();
  await expect(guest).toHaveURL(/\/app$/);
  await expect(guest.getByRole('link', { name: 'Shared with me' })).toBeVisible({ timeout: 30_000 });
  await guest.goto('/tools/base64');
  await expect(guest.getByRole('link', { name: 'Shared with me' })).toBeVisible({ timeout: 30_000 });
  await guest.locator('textarea').first().fill('guest tools text');
  await guest.waitForTimeout(1_500);

  const names = await storageNames(guest);
  expect(names.local.length + names.databases.length, 'the tools stored something').toBeGreaterThan(0);
  // The one exception: the boot's Hub authority record (PD-071), written for every visitor before anyone is known (Milestone 1066).
  for (const name of [...names.local, ...names.session]) expect(name, 'web storage key').toMatch(/^dude-guest:|^dude-devtools:v1:__device__:hubAuthority$/);
  for (const name of names.databases) expect(name, 'database').toMatch(/^dude-guest:/);
  expect(names.workers).toBe(0);
  // No owner surface answers a guest.
  expect(await guest.evaluate(async () => (await fetch('/api/v1/savesphere/items')).status)).toBe(401);
  await expectClean(guestSeen, 'guest tools mode', [refusal('401|403|404')]);

  await guest.getByRole('link', { name: 'Shared with me' }).click();
  await expect(guest.getByRole('heading', { name: 'Shared with me' })).toBeVisible();
  await openSharedPlan(guest);
  await expect(editorOf(guest)).toContainText('Owner again.', { timeout: 30_000 });
});

test('removing the guest cuts them off within seconds', async () => {
  await owner.goto(`/savesphere/${sharedId}`);
  await owner.getByTestId('share-open').click();
  const member = owner.getByTestId('share-member');
  await expect(member).toHaveCount(1);
  await member.getByTestId('share-confirm-arm').click();
  await expect(member.getByTestId('share-confirm-no')).toBeFocused();
  // Arming is not removing.
  await expect(editorOf(guest)).toHaveAttribute('contenteditable', 'true');
  const at = Date.now();
  await member.getByTestId('share-confirm-yes').click();
  await expect(guest.locator('.ProseMirror')).toHaveCount(0, { timeout: 5_000 });
  expect(Date.now() - at, 'milliseconds until the open editor was gone').toBeLessThan(5_000);
  await expect(member).toHaveCount(0);
  await owner.getByTestId('share-close').click();

  await guest.reload();
  await expect(guest.getByText('This is not shared with you, or is no longer shared.')).toBeVisible({ timeout: 30_000 });
  await expect(guest.getByText('Written by the owner.')).toHaveCount(0);
  await guest.goto('/shared');
  await expect(guest.getByText('Nothing is shared with you right now.')).toBeVisible();
  await expectClean(guestSeen, 'after removal', [refusal('401|403|404'), /WebSocket/]);
  await guestContext.close();
});

async function makeLink(options: { password?: string } = {}): Promise<string> {
  await owner.goto(`/savesphere/${sharedId}`);
  await owner.getByTestId('share-open').click();
  const dialog = owner.getByTestId('share-dialog');
  await dialog.getByTestId('share-tab-link').click();
  if (options.password !== undefined) await dialog.getByLabel(/^Password/).fill(options.password);
  await dialog.getByTestId('share-link-create').click();
  const created = dialog.getByTestId('share-link-created').locator('input');
  await confirmIfAsked(owner, () => created.isVisible());
  const url = await created.inputValue();
  await dialog.getByTestId('share-close').click();
  return url;
}

async function visitor(): Promise<{ context: BrowserContext; page: Page; seen: PageDiagnostics }> {
  const context = await browser.newContext({ baseURL: hub.target.url });
  const page = await context.newPage();
  return { context, page, seen: await trackDiagnostics(page) };
}

test('a public link opens with its password, shows only what is shared, and stops when revoked', async () => {
  const url = await makeLink({ password: LINK_PASSWORD });
  expect(url).toContain('/s/#');
  const { context, page, seen } = await visitor();
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'This link needs a password' })).toBeVisible();
  expect(page.url()).not.toContain('#');
  await page.getByLabel('Password', { exact: true }).fill('not the password');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('status').filter({ hasText: /password/i })).toBeVisible();
  await expectClean(seen, 'a wrong link password', [refusal('401|403')]);

  await page.getByLabel('Password', { exact: true }).fill(LINK_PASSWORD);
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { name: 'Shared plan' })).toBeVisible({ timeout: 30_000 });
  await expect(editorOf(page)).toContainText('Added by the guest.');
  await expect(editorOf(page)).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByText('Private item')).toBeVisible();
  for (const hidden of ['Secret diary', 'A comment from the guest.', 'The owner answers.', GUEST.email, 'Version history']) await expect(page.getByText(hidden)).toHaveCount(0);
  // The link's cookie opens nothing else.
  expect(await page.evaluate(async (id) => (await fetch(`/api/v1/savesphere/items/${id}`)).status, secretId)).toBe(401);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Shared plan' })).toBeVisible({ timeout: 30_000 });
  await expectClean(seen, 'the open public link', [refusal('401')]);

  await owner.goto(`/savesphere/${sharedId}`);
  await owner.getByTestId('share-open').click();
  await owner.getByTestId('share-tab-link').click();
  const row = owner.getByTestId('share-link');
  await expect(row).toHaveCount(1);
  await row.getByTestId('share-confirm-arm').click();
  await row.getByTestId('share-confirm-yes').click();
  await expect(row).toHaveCount(0);
  await owner.getByTestId('share-close').click();

  await page.reload();
  await expect(page.getByRole('heading', { name: /This (link is not available|visit has ended)/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Written by the owner.')).toHaveCount(0);
  await expectClean(seen, 'the revoked link', [refusal('401|403|404')]);
  await context.close();
});

test('a public link stops at its expiry', async () => {
  const link = await api.saveSphereCreatePublicLink(undefined, { target: { kind: 'item', id: sharedId }, expiresInDays: 1 });
  const { context, page, seen } = await visitor();
  await page.goto(link.path);
  await expect(page.getByRole('heading', { name: 'Shared plan' })).toBeVisible({ timeout: 15_000 });
  await expectClean(seen, 'a link before its expiry', [refusal('401')]);
  // A day is the shortest expiry the Hub makes, so the stored time is moved into the past instead of waiting for it.
  const db = new DatabaseSync(path.join(hub.target.dataDir, 'data', 'savesphere.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  expect(Number(db.prepare('UPDATE public_links SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1_000).toISOString(), link.link.id).changes)).toBe(1);
  db.close();
  await page.reload();
  await expect(page.getByRole('heading', { name: /This (link is not available|visit has ended)/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Written by the owner.')).toHaveCount(0);
  await expectClean(seen, 'an expired link, reloaded', [refusal('401|403|404')]);
  const again = await visitor();
  await again.page.goto(link.path);
  await expect(again.page.getByRole('heading', { name: 'This link is not available' })).toBeVisible();
  await expectClean(again.seen, 'an expired link, opened anew', [refusal('401|403|404')]);
  await again.context.close();
  await context.close();
});
