import type { Db } from '@dude-devtools/sqlite-store';
import { openCopilotFixture } from '../../copilot/copilot-fixture.js';
import type { CopilotFixture } from '../../copilot/copilot-fixture.js';
import { createResurfaceService } from '../../resurface/resurface-service.js';
import { createNotifyService } from '../notify-service.js';
import type { NotifyService } from '../notify-service.js';
import { createDigestService } from '../digest/digest-service.js';
import type { DigestService } from '../digest/digest-service.js';
import { FAKE_SEND_ACCESS_TOKEN, FakeGoogle } from '../../mail/gmail/fake-google.js';
import { FAKE_GRAPH_ACCESS_MARKER, FakeGraph } from '../../mail/graph/fake-graph.js';
import { DigestSendError } from '../../mail/mail-send-access.js';
import type { MailSendAccess, OpenedMailSend } from '../../mail/mail-send-access.js';

/**
 * Shared harness of the Track D notification gate suites (32-SS5, Milestone 1045, PD-260, PD-264). Spec-only: a fake Gmail and Graph behind the connectors' send access, a wire log of EVERY byte the digest hands to a
 * provider, and one seeded "world" whose titles, notes, tags, property values and notebook names carry unique sentinels.
 */
export const OWNER = { kind: 'owner' as const, id: 'owner-1' };
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const HUB = 'https://hub.example.test';
export const ADDRESS = 'owner@example.test';
export const id = (n: number): string => `01890000-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** Every free-text place of an item, each with its own sentinel. None of them may ever leave the Hub on any channel. */
export const S = {
  title: 'SENT-TITLE-Quarterly-Salary-31a7',
  note: 'SENT-NOTE-Merger-Plan-42b8',
  tag: 'SENT-TAG-Medical-53c9',
  notebook: 'SENT-NOTEBOOK-Divorce-64d0',
  property: 'SENT-PROPERTY-Passport-75e1',
  propertyName: 'SENT-PROPNAME-Diagnosis-86f2',
  task: 'SENT-TASK-Fire-Alice-97a3',
  taskProperty: 'SENT-TASKPROP-Lawsuit-08b4',
  card: 'SENT-CARD-Password-19c5',
  trashed: 'SENT-TRASHED-2ad6',
  archived: 'SENT-ARCHIVED-3be7',
  moved: 'SENT-MOVED-INTO-VAULT-4cf8',
  conflict: 'SENT-CONFLICT-5d09',
  vaultOnly: 'SENT-VAULT-ONLY-6e1a',
} as const;
export const SENTINELS: readonly string[] = Object.values(S);
export const SENTINEL_PREFIX = /SENT-[A-Z]+/;

export interface WireCall { provider: 'gmail' | 'microsoft'; url: string; method: string; headers: string; body: string | null }

export interface SendWorld {
  google: FakeGoogle;
  graph: FakeGraph;
  grants: Set<string>;
  hub: { url: string | undefined };
  /** The address the providers report for the connected account (what the senders address the message to). */
  address: { value: string };
  openFailure: { code: DigestSendError['code'] | null };
  /** `true` makes the next provider calls throw a `TimeoutError` instead of answering. */
  timeout: { on: boolean };
  revoked: string[];
  wire: WireCall[];
  /** The connector surface `createDigestService` takes. */
  deps(options?: { imap?: boolean }): {
    gmail: { send: MailSendAccess; list: () => { connections: Array<{ id: string; accountHint: string }> } };
    graph: { send: MailSendAccess; list: () => { connections: Array<{ id: string; accountHint: string }> } };
    imap?: { list: () => { connections: Array<{ id: string; usernameHint: string }> } };
    hubUrl: () => string | undefined;
    random: (size: number) => Buffer;
  };
}

export function createSendWorld(clock: () => number): SendWorld {
  const google = new FakeGoogle();
  google.email = ADDRESS;
  const graph = new FakeGraph();
  graph.email = ADDRESS;
  const grants = new Set<string>();
  const revoked: string[] = [];
  const wire: WireCall[] = [];
  const timeout = { on: false };
  const address = { value: ADDRESS };
  const openFailure: { code: DigestSendError['code'] | null } = { code: null };
  const hub: { url: string | undefined } = { url: HUB };
  const wrap = (provider: WireCall['provider'], fetch: (url: string, init?: RequestInit) => Promise<Response>) => (url: string, init?: RequestInit): Promise<Response> => {
    wire.push({ provider, url, method: (init?.method ?? 'GET').toUpperCase(), headers: JSON.stringify(init?.headers ?? {}), body: typeof init?.body === 'string' ? init.body : null });
    if (timeout.on) return Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    return fetch(url, init);
  };
  const access = (provider: 'gmail' | 'microsoft'): MailSendAccess => ({
    hasSendGrant: (connectionId) => grants.has(connectionId),
    startConsent: (connectionId) => ({ pendingId: `pending-${connectionId}`, authorizationUrl: `https://accounts.example.test/auth?c=${connectionId}`, redirectUri: `${HUB}/cb`, expiresAt: new Date(clock() + 600_000).toISOString() }),
    revoke: (connectionId) => { grants.delete(connectionId); revoked.push(connectionId); return Promise.resolve({ providerRevoked: provider === 'gmail' }); },
    open: (connectionId): Promise<OpenedMailSend> => {
      if (openFailure.code !== null) return Promise.reject(new DigestSendError(openFailure.code));
      if (!grants.has(connectionId)) return Promise.reject(new DigestSendError('send-scope-missing'));
      return Promise.resolve(provider === 'gmail'
        ? { provider: 'gmail', address: address.value, getToken: () => Promise.resolve(FAKE_SEND_ACCESS_TOKEN), apiBase: 'https://gmail.googleapis.com/gmail/v1/users/me', fetch: wrap('gmail', google.fetch) }
        : { provider: 'microsoft', address: address.value, getToken: () => Promise.resolve(`${FAKE_GRAPH_ACCESS_MARKER}-0`), apiBase: 'https://graph.microsoft.com/v1.0', fetch: wrap('microsoft', graph.fetch) });
    },
  });
  return {
    google, graph, grants, hub, address, openFailure, timeout, revoked, wire,
    deps: (options = {}) => ({
      gmail: { send: access('gmail'), list: () => ({ connections: [{ id: 'g1', accountHint: 'o***@example.test' }] }) },
      graph: { send: access('microsoft'), list: () => ({ connections: [{ id: 'm1', accountHint: 'o***@example.test' }] }) },
      ...(options.imap === true ? { imap: { list: () => ({ connections: [{ id: 'i1', usernameHint: 'o***@example.test' }] }) } } : {}),
      hubUrl: () => hub.url, random: (size: number) => Buffer.alloc(size, 7),
    }),
  };
}

// ---- reading what went out ----------------------------------------------------------------------------------------------------------------------

export interface ParsedMime { headers: string[]; parts: string[]; raw: string }

/** A message as bytes: its header lines (until the first blank line) and every base64 part decoded. */
export function parseMime(raw: string): ParsedMime {
  const split = raw.indexOf('\r\n\r\n');
  const headers = raw.slice(0, split).split('\r\n');
  const parts = [...raw.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)].map((m) => Buffer.from(m[1]!.replace(/\r\n/g, ''), 'base64').toString('utf8'));
  return { headers, parts, raw };
}

/** The decoded Gmail messages and Graph bodies the providers received, in order. */
export function sentMimes(world: SendWorld): ParsedMime[] {
  return world.google.sent.map((s) => parseMime(Buffer.from(s.raw, 'base64url').toString('utf8')));
}
export function sentGraphBodies(world: SendWorld): Array<{ message: { subject: string; body: { contentType: string; content: string }; toRecipients: Array<{ emailAddress: { address: string } }> } & Record<string, unknown>; saveToSentItems: boolean }> {
  return world.graph.sent.map((s) => JSON.parse(s.body!) as never);
}

/** EVERY byte of everything the digest handed to a provider, with all encodings undone, as one string for a sentinel scan. */
export function everythingSent(world: SendWorld): string {
  const out: string[] = [];
  for (const call of world.wire) {
    out.push(call.url, call.method, call.headers);
    if (call.body === null) continue;
    out.push(call.body);
    if (call.provider === 'gmail') {
      const raw = (JSON.parse(call.body) as { raw?: string }).raw ?? '';
      const mime = parseMime(Buffer.from(raw, 'base64url').toString('utf8'));
      out.push(mime.raw, ...mime.parts);
    }
  }
  return out.join('\n');
}

// ---- the world ----------------------------------------------------------------------------------------------------------------------------------

/** The counts `seedWorld` leaves due, by the portable rules: one of each of reminder, task and cards (everything else is excluded or not due). */
export const WORLD_COUNTS = { reminder: 1, task: 1, cards: 1, review: 0 } as const;
export const WORLD_IDS = { note: id(1), task: id(2), card: id(3), trashed: id(4), archived: id(5), moved: id(6), vaultOnly: id(7), conflict: id(8) } as const;
const VAULT_ROW = "INSERT INTO vault_items(id, type, revision, title_nonce, title_ciphertext, nonce, ciphertext, created_at, updated_at) VALUES(?, 'secure-note', 1, zeroblob(24), zeroblob(16), zeroblob(24), ?, 't', 't')";

/** Puts the world into a `savesphere.db`. Everything with a sentinel in it is either counted (and so must still leak nothing) or excluded (and so must not even be counted). */
export function seedWorld(db: Db, nowMs: number): void {
  const stamp = new Date(nowMs).toISOString();
  const past = new Date(nowMs - HOUR).toISOString();
  const today = stamp.slice(0, 10);
  const item = (itemId: string, title: string, over: { type?: string; trashed?: boolean; archived?: boolean; conflictOf?: string } = {}): void => {
    db.prepare('INSERT INTO items(id, type, title, created_at, updated_at, trashed_at, archived, conflict_of) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(itemId, over.type ?? 'note', title, stamp, stamp, over.trashed === true ? stamp : null, over.archived === true ? 1 : 0, over.conflictOf ?? null);
  };
  const block = (itemId: string, text: string): void => { db.prepare('INSERT INTO doc_blocks(item_id, ordinal, block_id, kind, text, hash) VALUES(?, 0, ?, ?, ?, ?)').run(itemId, `b-${itemId.slice(-4)}`, 'paragraph', text, `h-${itemId.slice(-4)}`); };
  const reminder = (itemId: string): void => { db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)").run(`r-${itemId.slice(-4)}`, itemId, past, stamp, stamp); };

  // The counted note: sentinels in its title, body text, tag, notebook and a custom text property (whose NAME carries a sentinel too).
  item(WORLD_IDS.note, S.title);
  block(WORLD_IDS.note, S.note);
  db.prepare('INSERT INTO tags(id, name, created_at) VALUES(?, ?, ?)').run('tag-1', S.tag, stamp);
  db.prepare('INSERT INTO item_tags(item_id, tag_id, added_at) VALUES(?, ?, ?)').run(WORLD_IDS.note, 'tag-1', stamp);
  db.prepare('INSERT INTO collections(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)').run('col-1', S.notebook, stamp, stamp);
  db.prepare('INSERT INTO collection_members(item_id, collection_id, added_at) VALUES(?, ?, ?)').run(WORLD_IDS.note, 'col-1', stamp);
  db.prepare("INSERT INTO property_defs(id, type_id, name, kind, config, builtin, position, revision, created_at, updated_at) VALUES('custom:secret', 'builtin:note', ?, 'text', '{}', 0, 0, 1, ?, ?)").run(S.propertyName, stamp, stamp);
  db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, revision, updated_at) VALUES(?, ?, ?, 1, ?)').run(WORLD_IDS.note, 'custom:secret', S.property, stamp);
  reminder(WORLD_IDS.note);

  // The counted task (due today, open) and the counted card (due an hour ago).
  item(WORLD_IDS.task, S.task, { type: 'task' });
  db.prepare("INSERT INTO item_properties(item_id, property_id, value_json, revision, updated_at) VALUES(?, 'builtin:task:status', '\"todo\"', 1, ?)").run(WORLD_IDS.task, stamp);
  db.prepare("INSERT INTO item_properties(item_id, property_id, value_date, revision, updated_at) VALUES(?, 'builtin:task:due', ?, 1, ?)").run(WORLD_IDS.task, today, stamp);
  db.prepare('INSERT INTO item_properties(item_id, property_id, value_text, revision, updated_at) VALUES(?, ?, ?, 1, ?)').run(WORLD_IDS.task, 'custom:secret', S.taskProperty, stamp);
  item(WORLD_IDS.card, S.card);
  db.prepare("INSERT INTO card_state(item_id, ordinal, kind, due, state, updated_at) VALUES(?, 0, 'basic', ?, 'review', ?)").run(WORLD_IDS.card, past, stamp);

  // Never counted: trash, archive, a conflict copy, a note that was moved INTO the vault after its reminder was set, and a vault item with no items row at all.
  item(WORLD_IDS.trashed, S.trashed, { trashed: true });
  reminder(WORLD_IDS.trashed);
  item(WORLD_IDS.archived, S.archived, { archived: true });
  reminder(WORLD_IDS.archived);
  item(WORLD_IDS.conflict, S.conflict, { conflictOf: WORLD_IDS.note });
  reminder(WORLD_IDS.conflict);
  item(WORLD_IDS.moved, S.moved);
  reminder(WORLD_IDS.moved);
  db.prepare(VAULT_ROW).run(WORLD_IDS.moved, Buffer.alloc(16, 99));
  db.prepare(VAULT_ROW).run(WORLD_IDS.vaultOnly, Buffer.from(S.vaultOnly));
}

// ---- the digest service over a controllable clock -----------------------------------------------------------------------------------------------

export interface ServiceRig {
  f: CopilotFixture;
  world: SendWorld;
  service: DigestService;
  notify: NotifyService;
  /** Gives the owner a grant on `g1` and turns the daily digest on (08:00 unless told otherwise). */
  enable(over?: Partial<Parameters<DigestService['update']>[0]>): ReturnType<DigestService['update']>;
  /** Adds an overdue reminder on a fresh note (one more due thing). */
  due(n?: number): void;
  sent(): number;
  close(): void;
}

/** The real digest service on a real `savesphere.db` with a controllable clock (starts 2026-12-01T00:00Z) and the fake providers. */
export function openServiceRig(options: { imap?: boolean } = {}): ServiceRig {
  const f = openCopilotFixture();
  const world = createSendWorld(f.vault.now);
  const notify = createNotifyService({ ctx: f.notes.ctx });
  const resurface = createResurfaceService({ ctx: f.notes.ctx, items: f.notes.items });
  const service = createDigestService({ ctx: f.notes.ctx, resurface, notify, ...world.deps(options) });
  return {
    f, world, service, notify,
    enable: (over = {}) => { world.grants.add('g1'); return service.update({ enabled: true, cadence: 'daily', time: '08:00', weekday: 1, accountId: 'g1', ...over }, OWNER); },
    due: (n = 1) => {
      const itemId = id(100 + n);
      f.addItem(itemId, { title: `Gate item ${n}`, blocks: [] });
      const at = new Date(f.vault.now() - HOUR).toISOString();
      f.db.prepare("INSERT INTO reminders(id, item_id, kind, at, state, updated_at, created_at) VALUES(?, ?, 'custom', ?, 'pending', ?, ?)").run(`rg-${n}`, itemId, at, at, at);
    },
    sent: () => world.google.sent.length + world.graph.sent.length,
    close: () => { f.close(); },
  };
}
