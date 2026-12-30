import { SAVESPHERE_COPILOT_LIMITS } from '@dude-devtools/contracts/hub';
import type { Db } from '@dude-devtools/sqlite-store';

/**
 * The Copilot's threads (32-SS5, Milestone 1035, PD-258): one `copilot_threads` row per conversation (migration 0036). The row holds a title, the provider and model of the latest turn and the messages as JSON: per turn the
 * question, the model's answer text, its claims with the VERIFIED citations as item and block IDS (never a copy of a passage), the source label and the counts. Hub-only: never in the change feed, a replica, an export or a support
 * copy (`SAVESPHERE_SCRUBBED_TABLES`). Reads are TOTAL: a row whose JSON is unreadable is a thread with no turns, never an exception.
 *
 * These functions are plain statements; the service wraps them in ONE `commit` with the audit row, so a thread and its event are written together.
 */
export interface StoredCitation { itemId: string; blockId: string }
export interface StoredClaim { text: string; citations: StoredCitation[]; unsupported: boolean; answerStart: number | null; answerEnd: number | null }
export interface StoredTurn {
  id: string;
  question: string;
  answer: string;
  claims: StoredClaim[];
  source: 'notes' | 'general-knowledge';
  mixed: boolean;
  hasUnsupported: boolean;
  passageCount: number;
  itemCount: number;
  at: string;
  /** Set when guest writing was in what the model saw, this turn or an earlier one it was given (PD-280). Never sent to a client. */
  guest?: GuestTaint;
}
export interface GuestTaint { shares: string[]; items: string[] }
export interface ThreadRow { id: string; title: string; providerId: string; model: string; turns: number; createdAt: string; updatedAt: string }
export interface StoredThread extends ThreadRow { messages: StoredTurn[] }

/** The largest serialized messages a thread may hold (the column allows 4 MiB; this leaves room for the next turn). */
export const THREAD_MAX_BYTES = 3_500_000;

interface RawRow { id: string; title: string; provider_id: string; model: string; turns: number | bigint; messages: string; created_at: string; updated_at: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
const int = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);

function decodeTurn(value: unknown): StoredTurn | null {
  if (!isRecord(value)) return null;
  const id = str(value['id'], 64);
  if (id === '') return null;
  const claims: StoredClaim[] = [];
  if (Array.isArray(value['claims'])) {
    for (const raw of value['claims'].slice(0, SAVESPHERE_COPILOT_LIMITS.claims)) {
      if (!isRecord(raw)) continue;
      const citations: StoredCitation[] = [];
      if (Array.isArray(raw['citations'])) for (const c of raw['citations'].slice(0, 8)) if (isRecord(c) && typeof c['itemId'] === 'string' && typeof c['blockId'] === 'string') citations.push({ itemId: c['itemId'], blockId: c['blockId'] });
      claims.push({ text: str(raw['text'], 600), citations, unsupported: raw['unsupported'] === true, answerStart: int(raw['answerStart']), answerEnd: int(raw['answerEnd']) });
    }
  }
  const taint = value['guest'];
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    ...(isRecord(taint) ? { guest: { shares: strings(taint['shares']), items: strings(taint['items']) } } : {}),
    id, question: str(value['question'], SAVESPHERE_COPILOT_LIMITS.questionChars), answer: str(value['answer'], 20_000), claims,
    source: value['source'] === 'notes' ? 'notes' : 'general-knowledge', mixed: value['mixed'] === true, hasUnsupported: value['hasUnsupported'] === true,
    passageCount: int(value['passageCount']) ?? 0, itemCount: int(value['itemCount']) ?? 0, at: str(value['at'], 40),
  };
}

export function decodeMessages(text: string): StoredTurn[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const out: StoredTurn[] = [];
  for (const entry of parsed.slice(0, SAVESPHERE_COPILOT_LIMITS.maxTurns)) {
    const turn = decodeTurn(entry);
    if (turn !== null) out.push(turn);
  }
  return out;
}

const rowOf = (row: RawRow): ThreadRow => ({ id: row.id, title: row.title, providerId: row.provider_id, model: row.model, turns: Number(row.turns), createdAt: row.created_at, updatedAt: row.updated_at });

/** A title from the first question: whitespace collapsed, control characters removed, at most 80 characters (an ellipsis when cut). No model call. */
export function threadTitleOf(question: string): string {
  const flat = question.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat === '') return 'Untitled question';
  const max = SAVESPHERE_COPILOT_LIMITS.titleChars;
  if (flat.length <= max) return flat;
  let end = max - 1;
  const code = flat.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${flat.slice(0, end).trimEnd()}…`;
}

export interface ThreadStore {
  count(): number;
  list(): ThreadRow[];
  get(id: string): StoredThread | undefined;
  /** Inserts a thread with its first turn. Evicts the least recently active threads first so at most `maxThreads` remain; returns the evicted ids. */
  insert(thread: { id: string; title: string; providerId: string; model: string; turn: StoredTurn; at: string }): { evicted: string[] };
  /** Appends a turn (the caller checked the turn count and the size). Returns false when the thread is gone. */
  append(id: string, turn: StoredTurn, update: { providerId: string; model: string; at: string }): boolean;
  /** The serialized size of a thread's messages (0 when gone). */
  sizeOf(id: string): number;
  remove(id: string): boolean;
  removeAll(): number;
  /** Removes the turns `drop` picks by their guest content (a thread left without turns goes). */
  removeGuestTurns(drop: (guest: GuestTaint) => boolean): number;
}

export function createThreadStore(db: Db): ThreadStore {
  const select = 'SELECT id, title, provider_id, model, turns, messages, created_at, updated_at FROM copilot_threads';
  return {
    count: () => Number((db.prepare('SELECT COUNT(*) AS n FROM copilot_threads').get() as { n: number | bigint }).n),
    list: () => (db.prepare(`${select} ORDER BY updated_at DESC, id DESC LIMIT ?`).all(SAVESPHERE_COPILOT_LIMITS.maxThreads) as unknown as RawRow[]).map(rowOf),
    get(id) {
      const row = db.prepare(`${select} WHERE id = ?`).get(id) as RawRow | undefined;
      return row === undefined ? undefined : { ...rowOf(row), messages: decodeMessages(row.messages) };
    },
    insert(thread) {
      const evicted: string[] = [];
      const over = this.count() - (SAVESPHERE_COPILOT_LIMITS.maxThreads - 1);
      if (over > 0) {
        for (const row of db.prepare('SELECT id FROM copilot_threads ORDER BY updated_at ASC, id ASC LIMIT ?').all(over) as unknown as Array<{ id: string }>) {
          db.prepare('DELETE FROM copilot_threads WHERE id = ?').run(row.id);
          evicted.push(row.id);
        }
      }
      db.prepare('INSERT INTO copilot_threads(id, title, provider_id, model, turns, messages, created_at, updated_at) VALUES(?, ?, ?, ?, 1, ?, ?, ?)')
        .run(thread.id, thread.title, thread.providerId, thread.model, JSON.stringify([thread.turn]), thread.at, thread.at);
      return { evicted };
    },
    append(id, turn, update) {
      const row = db.prepare('SELECT messages FROM copilot_threads WHERE id = ?').get(id) as { messages: string } | undefined;
      if (row === undefined) return false;
      const messages = [...decodeMessages(row.messages), turn];
      db.prepare('UPDATE copilot_threads SET messages = ?, turns = ?, provider_id = ?, model = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(messages), messages.length, update.providerId, update.model, update.at, id);
      return true;
    },
    sizeOf(id) {
      const row = db.prepare('SELECT length(messages) AS n FROM copilot_threads WHERE id = ?').get(id) as { n: number | bigint } | undefined;
      return row === undefined ? 0 : Number(row.n);
    },
    remove: (id) => Number(db.prepare('DELETE FROM copilot_threads WHERE id = ?').run(id).changes) > 0,
    removeAll: () => Number(db.prepare('DELETE FROM copilot_threads').run().changes),
    removeGuestTurns(drop) {
      let removed = 0;
      for (const row of db.prepare('SELECT id, messages FROM copilot_threads').all() as unknown as Array<{ id: string; messages: string }>) {
        const all = decodeMessages(row.messages);
        const kept = all.filter((turn) => turn.guest === undefined || !drop(turn.guest));
        if (kept.length === all.length) continue;
        removed += all.length - kept.length;
        if (kept.length === 0) db.prepare('DELETE FROM copilot_threads WHERE id = ?').run(row.id);
        else db.prepare('UPDATE copilot_threads SET messages = ?, turns = ? WHERE id = ?').run(JSON.stringify(kept), kept.length, row.id);
      }
      return removed;
    },
  };
}
