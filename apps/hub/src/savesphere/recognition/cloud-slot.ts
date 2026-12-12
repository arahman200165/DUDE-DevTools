import type { Db } from '@dude-devtools/sqlite-store';
import { SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../context.js';
import type { PageRecognition } from './processors.js';
import { isVaultItem } from './vault-guard.js';

/**
 * The cloud-provider slot, built EMPTY (32-SS4, Milestone 983; PD-229, PD-135, PD-138). The interface for a `vision/OCR` and a `handwriting` provider exists, with every hook a future adapter needs, so that adapter
 * cannot forget one: the per-item "never send to cloud" flag, the vault always excluded, a monthly page cap and the disclosure text. **No adapter is registered or built in 32-SS4** (the first one arrives with the
 * 32-SS5 AI-provider work), so `CloudSlot.available()` is false, `recognize` always refuses with `no-provider`, and nothing leaves the Hub.
 *
 * `cloudEligible(db, itemId)` is the item-level guard and is what every caller asks first. It is ALWAYS false for a vault item (by its id and its type, `vault-guard.ts`), for an item flagged "never send to cloud"
 * (`recognition_item_flags`, migration 0027), and for an item that does not exist or is in the trash. It says nothing about the provider or the cap: those are the slot's, in the order a refusal is reported
 * (`no-provider`, `vault`, `never-cloud`, `page-cap`).
 */

export const CLOUD_RECOGNITION_KINDS = ['vision-ocr', 'handwriting'] as const;
export type CloudRecognitionKind = (typeof CLOUD_RECOGNITION_KINDS)[number];

export interface CloudRecognitionRequest {
  kind: CloudRecognitionKind;
  bytes: Uint8Array;
  mediaType: string;
  language: string;
  /** 1-based for a PDF page, 0 for a single image. */
  page: number;
}

/**
 * What a cloud adapter implements. `disclosure` is shown to the owner before the provider is chosen and says plainly what leaves the Hub. Nothing implements this in 32-SS4.
 */
export interface CloudRecognitionProvider {
  /** Stable adapter id, the value of the `cloudProvider` setting. */
  readonly id: string;
  readonly kinds: readonly CloudRecognitionKind[];
  readonly disclosure: string;
  recognize(request: CloudRecognitionRequest, signal: AbortSignal): Promise<PageRecognition>;
}

export const CLOUD_REFUSALS = ['no-provider', 'vault', 'never-cloud', 'page-cap', 'unsupported-kind'] as const;
export type CloudRefusal = (typeof CLOUD_REFUSALS)[number];

/** A refused cloud request: a closed code, never the content. */
export class CloudRefusedError extends Error {
  override readonly name = 'CloudRefusedError';
  constructor(readonly code: CloudRefusal) {
    super(`Cloud recognition refused: ${code}.`);
  }
}

const itemExists = (db: Db, itemId: string): boolean => {
  const row = db.prepare('SELECT trashed_at FROM items WHERE id = ?').get(itemId) as { trashed_at: string | null } | undefined;
  return row !== undefined && row.trashed_at === null;
};

/** Whether the owner marked this item "never send to cloud". A vault item reads as flagged (it is never eligible). */
export function neverCloud(db: Db, itemId: string): boolean {
  if (isVaultItem(db, itemId)) return true;
  const row = db.prepare('SELECT never_cloud FROM recognition_item_flags WHERE item_id = ?').get(itemId) as { never_cloud: number } | undefined;
  return row !== undefined && Number(row.never_cloud) === 1;
}

/** The item-level guard: false for a vault item, a flagged item, a missing or trashed item. Total: it never throws for a bad id. */
export function cloudEligible(db: Db, itemId: string): boolean {
  try {
    if (typeof itemId !== 'string' || itemId.length === 0) return false;
    if (isVaultItem(db, itemId)) return false;
    if (!itemExists(db, itemId)) return false;
    return !neverCloud(db, itemId);
  } catch {
    return false;
  }
}

/** Marks or clears "never send to cloud" for one item. A vault item cannot be flagged (it is excluded structurally and has no `items` row) and an unknown item is not found. */
export function setNeverCloud(db: Db, itemId: string, value: boolean, nowIso: string): void {
  if (isVaultItem(db, itemId)) throw new SaveSphereError('vault-type', 'A vault item is never sent to a cloud service, so it has no such setting.');
  if (db.prepare('SELECT 1 AS x FROM items WHERE id = ?').get(itemId) === undefined) throw new SaveSphereError('not-found', 'The item does not exist.');
  db.prepare(
    'INSERT INTO recognition_item_flags(item_id, never_cloud, updated_at) VALUES(?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET never_cloud = excluded.never_cloud, updated_at = excluded.updated_at',
  ).run(itemId, value ? 1 : 0, nowIso);
}

const USAGE_KEY = 'recognition-cloud-usage';

export interface CloudSlotDeps {
  db: Db;
  /** The owner's monthly page cap (`cloudMonthlyPageCap`); read on every request so a change applies at once. */
  pageCap(): number;
  now?: () => number;
  /** Adapters. Empty in 32-SS4; a spec may pass a fake to prove the hooks. */
  providers?: readonly CloudRecognitionProvider[];
}

export interface CloudSlot {
  /** Whether any adapter is registered. False in 32-SS4. */
  available(): boolean;
  providers(): readonly CloudRecognitionProvider[];
  /** The text the settings screen shows: the fixed slot disclosure, or, once an adapter exists, its own. */
  disclosure(): string;
  /** Pages sent in the current calendar month (UTC). */
  pagesThisMonth(): number;
  /** Sends one page to the named provider when every hook allows it; throws `CloudRefusedError` otherwise. */
  recognize(itemId: string, providerId: string, request: CloudRecognitionRequest, signal: AbortSignal): Promise<PageRecognition>;
}

export function createCloudSlot(deps: CloudSlotDeps): CloudSlot {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const providers = [...(deps.providers ?? [])];
  const monthOf = (): string => new Date(now()).toISOString().slice(0, 7);

  function usage(): { month: string; pages: number } {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(USAGE_KEY) as { value: string } | undefined;
    if (row !== undefined) {
      try {
        const parsed = JSON.parse(row.value) as { month?: unknown; pages?: unknown };
        if (parsed.month === monthOf() && typeof parsed.pages === 'number' && Number.isInteger(parsed.pages) && parsed.pages >= 0) return { month: parsed.month, pages: parsed.pages };
      } catch { /* an unreadable counter starts the month again */ }
    }
    return { month: monthOf(), pages: 0 };
  }

  const countPage = (): void => {
    const current = usage();
    db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(USAGE_KEY, JSON.stringify({ month: current.month, pages: current.pages + 1 }), new Date(now()).toISOString());
  };

  return {
    available: () => providers.length > 0,
    providers: () => [...providers],
    disclosure: () => (providers.length === 0 ? SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE : providers.map((p) => p.disclosure).join(' ')),
    pagesThisMonth: () => usage().pages,
    async recognize(itemId, providerId, request, signal) {
      const provider = providers.find((p) => p.id === providerId);
      if (provider === undefined) throw new CloudRefusedError('no-provider');
      if (isVaultItem(db, itemId)) throw new CloudRefusedError('vault');
      if (!provider.kinds.includes(request.kind)) throw new CloudRefusedError('unsupported-kind');
      if (!cloudEligible(db, itemId)) throw new CloudRefusedError('never-cloud');
      if (usage().pages >= deps.pageCap()) throw new CloudRefusedError('page-cap');
      // The page is counted before it leaves, so a failed or aborted call can never be retried past the cap.
      countPage();
      return provider.recognize(request, signal);
    },
  };
}
