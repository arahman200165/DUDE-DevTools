import type { Db } from '@dude-devtools/sqlite-store';
import { SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE } from '@dude-devtools/contracts/hub';
import { SaveSphereError } from '../context.js';
import type { PageRecognition } from './processors.js';
import { isVaultItem } from './vault-guard.js';

/**
 * The cloud-provider slot (32-SS4, Milestone 983 built it EMPTY; 32-SS5, Milestone 1031 fills it: PD-229, PD-135, PD-138, PD-252). The interface for a `vision/OCR` and a `handwriting` provider has every hook an adapter needs, so
 * that adapter cannot forget one: the per-item "never send to cloud" flag, the vault always excluded, a monthly page cap and the disclosure text. The one adapter is the AI broker (`ai/recognition/broker-cloud-recognition.ts`,
 * id `broker`), registered by the Hub's wiring once the AI foundation exists; without it (or while the cloud-recognition task is off, or no cloud provider has a vision or handwriting model) `available()` is false, `recognize`
 * refuses with `no-provider` and nothing leaves the Hub.
 *
 * `cloudEligible(db, itemId)` is the item-level guard and is what every caller asks first. It is ALWAYS false for a vault item (by its id and its type, `vault-guard.ts`), for an item flagged "never send to cloud"
 * (`recognition_item_flags`, migration 0027), and for an item that does not exist or is in the trash. It says nothing about the provider or the cap: those are the slot's, in the order a refusal is reported
 * (`no-provider`, `vault`, `unsupported-kind`, `never-cloud`, `page-cap`). The slot's checks come FIRST; the broker then applies its own (task enablement, vault, never-cloud, the spend cap, the disclosure record and the ledger), so
 * both caps hold and whichever refuses first wins. `spend-cap` is the broker's refusal, the sixth closed code.
 *
 * **The page counter.** A page is counted BEFORE it leaves, so a failed or aborted call can never be retried past the cap; a page the provider refuses before anything was sent (`CloudRefusedError`, or
 * `refusedBeforeSend`: the broker's pre-send refusals) is un-counted, so a refused page never uses the month's allowance.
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

/** What the slot tells a provider about the call (never content): the item the page belongs to, for the broker's guards, ledger counts and disclosure record. */
export interface CloudRecognitionContext {
  itemId: string;
}

/** A page result with who read it, so the artifact's provenance names the provider and model that did (`cloud.anthropic`, the model id). */
export interface CloudPageRecognition extends PageRecognition {
  cloud?: { provider: string; model: string };
}

/**
 * What a cloud adapter implements. `disclosure` is shown to the owner before the provider is chosen and says plainly what leaves the Hub. The AI broker is the one adapter (`ai/recognition/broker-cloud-recognition.ts`).
 */
export interface CloudRecognitionProvider {
  /** Stable adapter id, the value of the `cloudProvider` setting. */
  readonly id: string;
  /** The kinds the adapter can read now (a getter may follow the owner's AI settings). */
  readonly kinds: readonly CloudRecognitionKind[];
  readonly disclosure: string;
  /** Whether it can send a page now (its task is on, a cloud provider with a suitable model and key is chosen). Absent means always ready. */
  ready?(): boolean;
  /** The owner's label of the provider the pages would go to, or null. For the settings and the confirm dialog only. */
  label?(): string | null;
  recognize(request: CloudRecognitionRequest, signal: AbortSignal, context: CloudRecognitionContext): Promise<CloudPageRecognition>;
  /** Whether `error` means the provider refused BEFORE sending anything (so the slot gives the page back to the month's allowance). Absent: only a `CloudRefusedError` does. */
  refusedBeforeSend?(error: unknown): boolean;
}

/** The closed refusal vocabulary, in the order the slot reports them (`spend-cap` is the broker's and was added in Milestone 1031; the contract, the web labels and the specs hold the same list). */
export const CLOUD_REFUSALS = ['no-provider', 'vault', 'never-cloud', 'page-cap', 'unsupported-kind', 'spend-cap'] as const;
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
  /** Adapters registered at construction; the Hub registers the broker's later (`register`), once the AI foundation exists. */
  providers?: readonly CloudRecognitionProvider[];
}

export interface CloudSlot {
  /** Whether any adapter can send a page now. */
  available(): boolean;
  providers(): readonly CloudRecognitionProvider[];
  /** Adds an adapter (or replaces the one with the same id). The Hub calls it once, with the broker's. */
  register(provider: CloudRecognitionProvider): void;
  /** The text the settings screen shows: the fixed slot disclosure, or the usable adapter's own. */
  disclosure(): string;
  /** Pages sent in the current calendar month (UTC). */
  pagesThisMonth(): number;
  /** The owner's monthly page cap. */
  pageCap(): number;
  /** The label of the provider the pages would go to, or null when none is usable. */
  providerLabel(providerId: string): string | null;
  /**
   * The slot's own gates for one page, in the order a refusal is reported, WITHOUT counting anything or calling a provider: `null` when the page may be tried, else the closed code. `recognize` runs the same function, and the job
   * asks it before it reads or renders a single byte.
   */
  check(itemId: string, providerId: string, kind: CloudRecognitionKind): CloudRefusal | null;
  /** Sends one page to the named provider when every hook allows it; throws `CloudRefusedError` otherwise. */
  recognize(itemId: string, providerId: string, request: CloudRecognitionRequest, signal: AbortSignal): Promise<CloudPageRecognition>;
}

export function createCloudSlot(deps: CloudSlotDeps): CloudSlot {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const providers = [...(deps.providers ?? [])];
  const monthOf = (): string => new Date(now()).toISOString().slice(0, 7);
  const readyOf = (provider: CloudRecognitionProvider): boolean => { try { return provider.ready?.() ?? true; } catch { return false; } };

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

  const writeUsage = (pages: number): void => {
    db.prepare('INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(USAGE_KEY, JSON.stringify({ month: monthOf(), pages }), new Date(now()).toISOString());
  };
  const countPage = (): void => { writeUsage(usage().pages + 1); };
  const uncountPage = (): void => { writeUsage(Math.max(0, usage().pages - 1)); };

  function check(itemId: string, providerId: string, kind: CloudRecognitionKind): CloudRefusal | null {
    const provider = providers.find((p) => p.id === providerId);
    if (provider === undefined || !readyOf(provider)) return 'no-provider';
    if (isVaultItem(db, itemId)) return 'vault';
    if (!provider.kinds.includes(kind)) return 'unsupported-kind';
    if (!cloudEligible(db, itemId)) return 'never-cloud';
    if (usage().pages >= deps.pageCap()) return 'page-cap';
    return null;
  }

  return {
    available: () => providers.some(readyOf),
    providers: () => [...providers],
    register(provider) {
      const at = providers.findIndex((p) => p.id === provider.id);
      if (at >= 0) providers[at] = provider;
      else providers.push(provider);
    },
    disclosure: () => providers.find(readyOf)?.disclosure ?? SAVESPHERE_RECOGNITION_CLOUD_DISCLOSURE,
    pagesThisMonth: () => usage().pages,
    pageCap: () => deps.pageCap(),
    providerLabel: (providerId) => { try { return providers.find((p) => p.id === providerId && readyOf(p))?.label?.() ?? null; } catch { return null; } },
    check,
    async recognize(itemId, providerId, request, signal) {
      const refusal = check(itemId, providerId, request.kind);
      if (refusal !== null) throw new CloudRefusedError(refusal);
      const provider = providers.find((p) => p.id === providerId)!;
      // The page is counted before it leaves, so a failed or aborted call can never be retried past the cap.
      countPage();
      try {
        return await provider.recognize(request, signal, { itemId });
      } catch (error) {
        // A refusal before anything was sent is not a page sent: give the allowance back.
        if (error instanceof CloudRefusedError || provider.refusedBeforeSend?.(error) === true) uncountPage();
        throw error;
      }
    },
  };
}
