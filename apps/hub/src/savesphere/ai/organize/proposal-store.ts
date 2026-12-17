import { ORGANIZE_FIELD_KINDS, parseProposal } from '@dude-devtools/savesphere';
import type { FieldKind, Proposal, ProposalFields } from '@dude-devtools/savesphere';
import type { Db } from '@dude-devtools/sqlite-store';
import type { BlobStore } from '../../../blobs/blob-store.js';
import { SaveSphereError, commit, iso } from '../../context.js';
import type { SaveSphereContext } from '../../context.js';
import { readBlobBytes } from '../../recognition/recognition-pages.js';
import { AI_ARTIFACT_BLOB_MAX_BYTES, parseAiArtifactHead } from '../pipeline/artifacts.js';

/**
 * The stored proposals (32-SS5, Milestone 1032, PD-257). A proposal is a `proposal` derived artifact (its JSON fields in the artifact file, with provenance) plus one `ai_proposals` row (migration 0035) that holds only the
 * DECISION state: open, applied or rejected, how many suggested fields are still undecided, the content hash it was made from, and the undo revision. The row carries no suggestion text and nothing here is ever in a feed,
 * an export or a replica. The row cascades with its artifact, so a newer proposal (which supersedes the older artifact) or a purged item removes it.
 *
 * A proposal is decided FIELD KIND by field kind (a notebook accepted, the tags rejected): `decided_fields` accumulates the kinds that were accepted or rejected, `suggestion_count` is what is left, and the proposal
 * stops being `open` when no suggested field is left (`applied` when any was accepted, else `rejected`).
 */
export type ProposalStatus = 'open' | 'applied' | 'rejected';
export type ProposalMode = 'suggest' | 'auto';

export interface ProposalRow {
  artifactId: string;
  itemId: string;
  status: ProposalStatus;
  suggestionCount: number;
  contentHash: string;
  createdAt: string;
  decidedAt: string | null;
  decidedFields: FieldKind[];
  mode: ProposalMode | null;
  revisionId: string | null;
}

export interface StoredProposal {
  row: ProposalRow;
  proposal: Proposal;
  /** `<name>@<version>` of the processor, the provider and the model the broker resolved. */
  processor: string;
  provider: string;
  model: string;
}

interface RawRow {
  artifact_id: string;
  item_id: string;
  status: string;
  suggestion_count: number;
  content_hash: string;
  created_at: string;
  decided_at: string | null;
  decided_fields: string;
  mode: string | null;
  revision_id: string | null;
}

const COLUMNS = 'artifact_id, item_id, status, suggestion_count, content_hash, created_at, decided_at, decided_fields, mode, revision_id';
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

/** The field kinds a proposal suggests (a kind with nothing in it is not suggested). A near-duplicate is not a field. */
export function suggestedKinds(fields: ProposalFields): FieldKind[] {
  const kinds: FieldKind[] = [];
  if (fields.title !== undefined) kinds.push('title');
  if (fields.typeId !== undefined) kinds.push('type_id');
  if ((fields.tags?.values.length ?? 0) > 0) kinds.push('tags');
  if (fields.notebook !== undefined) kinds.push('notebook');
  if ((fields.links?.length ?? 0) > 0) kinds.push('links');
  if ((fields.properties?.length ?? 0) > 0) kinds.push('properties');
  return ORGANIZE_FIELD_KINDS.filter((kind) => kinds.includes(kind));
}

/** The number of suggested fields: a title, a type and a notebook count one each, a tag, a link and a property one per entry. With `skip`, the kinds already decided are not counted. */
export function suggestionCountOf(fields: ProposalFields, skip: readonly FieldKind[] = []): number {
  let count = 0;
  if (fields.title !== undefined && !skip.includes('title')) count += 1;
  if (fields.typeId !== undefined && !skip.includes('type_id')) count += 1;
  if (!skip.includes('tags')) count += fields.tags?.values.length ?? 0;
  if (fields.notebook !== undefined && !skip.includes('notebook')) count += 1;
  if (!skip.includes('links')) count += fields.links?.length ?? 0;
  if (!skip.includes('properties')) count += fields.properties?.length ?? 0;
  return Math.min(100, count);
}

const toRow = (raw: RawRow): ProposalRow => {
  let decided: unknown = [];
  try { decided = JSON.parse(raw.decided_fields); } catch { decided = []; }
  return {
    artifactId: raw.artifact_id, itemId: raw.item_id, status: raw.status as ProposalStatus, suggestionCount: raw.suggestion_count, contentHash: raw.content_hash, createdAt: raw.created_at, decidedAt: raw.decided_at,
    decidedFields: Array.isArray(decided) ? ORGANIZE_FIELD_KINDS.filter((kind) => decided.includes(kind)) : [], mode: raw.mode as ProposalMode | null, revisionId: raw.revision_id,
  };
};

export interface ProposalStore {
  /** Registers the decision row of a freshly recorded proposal artifact. Idempotent (an existing row is left alone). */
  register(input: { artifactId: string; itemId: string; contentHash: string; fields: ProposalFields; createdAt: string }): void;
  row(artifactId: string): ProposalRow | undefined;
  /** The newest OPEN proposal of an item (an artifact that failed has no row, so it is never one). */
  latestOpen(itemId: string): ProposalRow | undefined;
  list(query: { itemId?: string; status?: ProposalStatus | 'all'; limit: number }): ProposalRow[];
  /** Reads the artifact back (the strict parser again, near-duplicates allowed). Undefined when the file is unreadable or no longer parses: a proposal is never trusted blindly. */
  load(row: ProposalRow): Promise<StoredProposal | undefined>;
  /** Records a decision: `kinds` joins the decided kinds, `remaining` is the suggestion count that is left; the status follows (open while anything is left). */
  decide(artifactId: string, decision: { kinds: readonly FieldKind[]; accepted: boolean; remaining: number; mode?: ProposalMode; revisionId?: string | null; at: number }): ProposalRow;
  /** After an undo: the undo handle is gone and a fully applied proposal reads as rejected (the owner took the change back; the undo is a rejection of what was applied). */
  markUndone(artifactId: string): void;
  /** The number of still-open suggested fields per item, for the inbox (only items with some). */
  openCounts(itemIds: readonly string[]): Map<string, number>;
  /** Every open proposal's artifact id of an item (a re-request removes them with their artifacts). */
  artifactsOf(itemId: string): string[];
}

export function createProposalStore(ctx: SaveSphereContext, deps: { blobs?: Pick<BlobStore, 'open'> }): ProposalStore {
  const { db } = ctx;
  const get = (artifactId: string): ProposalRow | undefined => {
    const raw = db.prepare(`SELECT ${COLUMNS} FROM ai_proposals WHERE artifact_id = ?`).get(artifactId) as unknown as RawRow | undefined;
    return raw === undefined ? undefined : toRow(raw);
  };

  return {
    register(input) {
      commit(ctx, () => {
        db.prepare("INSERT OR IGNORE INTO ai_proposals(artifact_id, item_id, status, suggestion_count, content_hash, created_at) VALUES(?, ?, 'open', ?, ?, ?)")
          .run(input.artifactId, input.itemId, suggestionCountOf(input.fields), input.contentHash, input.createdAt);
      });
    },
    row: get,
    latestOpen(itemId) {
      const raw = db.prepare(`SELECT ${COLUMNS} FROM ai_proposals WHERE item_id = ? AND status = 'open' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(itemId) as unknown as RawRow | undefined;
      return raw === undefined ? undefined : toRow(raw);
    },
    list(query) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (query.itemId !== undefined) { where.push('item_id = ?'); params.push(query.itemId); }
      if (query.status !== undefined && query.status !== 'all') { where.push('status = ?'); params.push(query.status); }
      const sql = `SELECT ${COLUMNS} FROM ai_proposals${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
      return (db.prepare(sql).all(...params, Math.max(1, Math.min(100, query.limit))) as unknown as RawRow[]).map(toRow);
    },
    async load(row) {
      if (deps.blobs === undefined) return undefined;
      const artifact = db.prepare("SELECT processor, processor_version, output_sha256, state FROM derived_artifacts WHERE id = ? AND kind = 'proposal'").get(row.artifactId) as
        { processor: string; processor_version: string; output_sha256: string | null; state: string } | undefined;
      if (artifact === undefined || artifact.state !== 'ok' || artifact.output_sha256 === null) return undefined;
      const bytes = await readBlobBytes(deps.blobs, artifact.output_sha256, AI_ARTIFACT_BLOB_MAX_BYTES + 8192);
      if (bytes === undefined) return undefined;
      const text = bytes.toString('utf8');
      const provenance = parseAiArtifactHead(text).provenance;
      let json: unknown;
      try { json = JSON.parse(text.replace(FRONT_MATTER, '')); } catch { return undefined; }
      const processor = `${artifact.processor}@${artifact.processor_version}`;
      const parsed = parseProposal(json, { itemId: row.itemId, contentHash: row.contentHash, processor, createdAt: provenance?.at ?? row.createdAt }, { allowNearDuplicates: true });
      if (!parsed.ok) return undefined;
      return { row, proposal: parsed.proposal, processor, provider: provenance?.provider ?? '', model: provenance?.model ?? '' };
    },
    decide(artifactId, decision) {
      return commit(ctx, () => {
        const current = get(artifactId);
        if (current === undefined) throw new SaveSphereError('not-found', 'That suggestion does not exist.');
        const decided = ORGANIZE_FIELD_KINDS.filter((kind) => current.decidedFields.includes(kind) || decision.kinds.includes(kind));
        const everApplied = current.status === 'applied' || decision.accepted || current.revisionId !== null;
        const status: ProposalStatus = decision.remaining > 0 ? 'open' : everApplied ? 'applied' : 'rejected';
        const at = iso(decision.at);
        db.prepare('UPDATE ai_proposals SET status = ?, suggestion_count = ?, decided_at = ?, decided_fields = ?, mode = COALESCE(?, mode), revision_id = ? WHERE artifact_id = ?')
          .run(status, decision.remaining, status === 'open' && decision.kinds.length === 0 ? current.decidedAt : at, JSON.stringify(decided), decision.mode ?? null, decision.revisionId === undefined ? current.revisionId : decision.revisionId, artifactId);
        return get(artifactId)!;
      });
    },
    markUndone(artifactId) {
      db.prepare("UPDATE ai_proposals SET revision_id = NULL, status = CASE WHEN status = 'applied' THEN 'rejected' ELSE status END WHERE artifact_id = ?").run(artifactId);
    },
    openCounts(itemIds) {
      const out = new Map<string, number>();
      if (itemIds.length === 0) return out;
      const rows = db.prepare(`SELECT item_id, SUM(suggestion_count) AS n FROM ai_proposals WHERE status = 'open' AND item_id IN (${itemIds.map(() => '?').join(', ')}) GROUP BY item_id`).all(...itemIds) as unknown as Array<{ item_id: string; n: number }>;
      for (const row of rows) if (row.n > 0) out.set(row.item_id, Math.min(100, Number(row.n)));
      return out;
    },
    artifactsOf(itemId) {
      return (db.prepare('SELECT artifact_id FROM ai_proposals WHERE item_id = ?').all(itemId) as unknown as Array<{ artifact_id: string }>).map((row) => row.artifact_id);
    },
  };
}

/** A Db-only reader of the open suggestion counts, for the inbox service (which has no blob store). */
export function openSuggestionCounts(db: Db, itemIds: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (itemIds.length === 0) return out;
  const rows = db.prepare(`SELECT item_id, SUM(suggestion_count) AS n FROM ai_proposals WHERE status = 'open' AND item_id IN (${itemIds.map(() => '?').join(', ')}) GROUP BY item_id`).all(...itemIds) as unknown as Array<{ item_id: string; n: number }>;
  for (const row of rows) if (row.n > 0) out.set(row.item_id, Math.min(100, Number(row.n)));
  return out;
}
