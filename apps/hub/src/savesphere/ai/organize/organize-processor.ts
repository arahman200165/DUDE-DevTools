import { randomBytes } from 'node:crypto';
import { applyPrior, isNeverSuggested, isPinned, normalizeTagName, parseProposal } from '@dude-devtools/savesphere';
import type { Proposal, ProposalFields } from '@dude-devtools/savesphere';
import { AiError, ORGANIZE_MAX_INPUT_TOKENS, ORGANIZE_PROMPT_LIMITS, ORGANIZE_PROMPT_VERSION, buildOrganizePrompt } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { readPins } from '../../item-pins.js';
import type { SaveSphereContext } from '../../context.js';
import { AiJobFailure } from '../pipeline/failures.js';
import { buildProvenance } from '../pipeline/processor-registry.js';
import type { AiProcessor } from '../pipeline/processor-registry.js';
import { artifactSourceHash } from '../pipeline/source.js';
import type { OrganizeApplyService } from './apply-service.js';
import type { NearDuplicateFinder } from './near-duplicates.js';
import type { OrganizeReader } from './organize-reader.js';
import type { PriorStore } from './prior-store.js';
import { suggestedKinds } from './proposal-store.js';
import type { ProposalStore } from './proposal-store.js';

/**
 * The real `ai.organize` processor (32-SS5, Milestone 1032, PD-257, PD-254, PD-264): one call through the AI broker (the task `organization`; never anything else) that turns an item into a stored PROPOSAL, and
 * nothing more. The proposal is data the owner reviews; the only thing that can change an item is the apply service, through the allowlist.
 *
 * The prompt is the fixed template of `buildOrganizePrompt`: the item's title and text as DELIMITED DATA under a random per-call token, the existing tags, notebooks, types and property definitions as context, and a
 * request for ONLY the JSON the strict parser accepts. The answer goes through `parseProposal`: anything but a clean proposal (not JSON, an unknown key such as `body`, a bad confidence, too large) fails the job with the
 * closed non-retryable code `invalid-response` and NO artifact is written (the pipeline records the failure so it is not retried until the version changes). There is no repair prompt: a second call would see more content.
 *
 * Then the learning prior nudges the confidences by at most 0.05 and drops the tags the owner said never to suggest; a field the owner pinned is not even suggested; near-duplicate candidates come from the vectors
 * (never from a model); the proposal is stored (a derived artifact with provenance, Hub-only) with its decision row; and, only when the owner enabled automatic apply for some field kinds, the apply service is asked to
 * apply what is eligible. The default is `suggest`: nothing changes until the owner accepts.
 *
 * Identity: the name is `organize.llm` and the version is the prompt version plus the parser version, so changing either re-makes proposals (lazily; the backfill never mass-organizes, see `targets`).
 */
export const ORGANIZE_PROCESSOR_NAME = 'organize.llm';
export const ORGANIZE_PARSER_VERSION = 'p1';
export const ORGANIZE_PROCESSOR_VERSION = `${ORGANIZE_PROMPT_VERSION}.${ORGANIZE_PARSER_VERSION}`;
/** The broker refusals that are a normal "not for this item" and not a failure: the vault, and an item the owner marked never-cloud while only a cloud provider is chosen. */
const SKIPPED_REFUSALS = new Set(['vault', 'never-cloud']);

export interface OrganizeProcessorDeps {
  ctx: SaveSphereContext;
  reader: OrganizeReader;
  store: ProposalStore;
  prior: PriorStore;
  apply: OrganizeApplyService;
  nearDuplicates: NearDuplicateFinder;
}

/**
 * Whether the work for `target` is done by this version: a proposal still OPEN for review (it has its decision row), or a recorded deterministic failure (so an invalid answer is not asked for again). A proposal the owner
 * already accepted or rejected is not "current": asking for a fresh one (`POST /items/:id/organize`) runs again and replaces it.
 */
export function isOrganizeCurrent(db: Db, target: { itemId: string; contentHash: string }): boolean {
  const row = db.prepare("SELECT id, state FROM derived_artifacts WHERE item_id = ? AND source_sha256 = ? AND processor = ? AND processor_version = ? AND kind = 'proposal'")
    .get(target.itemId, artifactSourceHash({ itemId: target.itemId, contentHash: target.contentHash }), ORGANIZE_PROCESSOR_NAME, ORGANIZE_PROCESSOR_VERSION) as { id: string; state: string } | undefined;
  if (row === undefined) return false;
  if (row.state !== 'ok') return true;
  return db.prepare("SELECT 1 AS x FROM ai_proposals WHERE artifact_id = ? AND status = 'open'").get(row.id) !== undefined;
}

/** The proposal after the prior and the owner's pins: nudged confidences, no never-suggested tag or notebook, nothing for a pinned field. */
export function shapeProposal(proposal: Proposal, prior: ReturnType<PriorStore['load']>, pins: ReturnType<typeof readPins>): Proposal {
  const nudged = applyPrior(proposal, prior);
  const fields: ProposalFields = { ...nudged.fields };
  if (fields.tags !== undefined) {
    const values = fields.tags.values.filter((tag) => !isNeverSuggested(prior, 'tag', normalizeTagName(tag.name) ?? tag.name));
    if (values.length === 0) delete fields.tags; else fields.tags = { values };
  }
  if (fields.notebook?.collectionId !== undefined && isNeverSuggested(prior, 'destination', fields.notebook.collectionId)) delete fields.notebook;
  if (isPinned(pins, 'title')) delete fields.title;
  if (isPinned(pins, 'type')) delete fields.typeId;
  if (isPinned(pins, 'tags')) delete fields.tags;
  if (isPinned(pins, 'destination')) delete fields.notebook;
  return { ...nudged, fields };
}

export function createOrganizeProcessor(deps: OrganizeProcessorDeps): AiProcessor {
  const { ctx, reader, store, prior, apply, nearDuplicates } = deps;
  return {
    kind: 'ai.organize',
    name: ORGANIZE_PROCESSOR_NAME,
    version: ORGANIZE_PROCESSOR_VERSION,
    // The backfill never organizes the existing library (each proposal is a model call, possibly a paid cloud one): organization is queued by a capture, or by the owner asking for one item.
    targets: () => [],
    isCurrent: (db, target) => isOrganizeCurrent(db, target),
    async run(job) {
      const itemId = job.target.itemId;
      const input = reader.promptInput(itemId);
      if (input === undefined) return { outcome: 'skipped', reason: 'item-unavailable' };
      if (input.item.title.trim().length === 0 && input.item.text.trim().length === 0) return { outcome: 'skipped', reason: 'no-text' };
      // A fresh random token per call: the content cannot know it, so it cannot forge the end of its own data block.
      const prompt = buildOrganizePrompt({ ...input, delimiter: randomBytes(24).toString('hex'), maxInputTokens: ORGANIZE_MAX_INPUT_TOKENS });
      let response;
      try {
        response = await job.ai.broker.chat(
          { task: 'organization', itemIds: [itemId], signal: job.signal },
          { messages: prompt.messages, maxOutputTokens: ORGANIZE_PROMPT_LIMITS.maxOutputTokens },
        );
      } catch (error) {
        if (error instanceof AiError && SKIPPED_REFUSALS.has(error.code)) return { outcome: 'skipped', reason: error.code };
        throw error;
      }
      const processor = `${job.processor.name}@${job.processor.version}`;
      const createdAt = new Date(job.now()).toISOString();
      const parsed = parseProposal(response.result.text, { itemId, contentHash: job.target.contentHash, processor, createdAt });
      if (!parsed.ok) throw new AiJobFailure('invalid-response');

      const shaped = shapeProposal(parsed.proposal, prior.load(), readPins(ctx, itemId));
      const found = await nearDuplicates.find(itemId);
      const fields: ProposalFields = { ...shaped.fields, ...(found.duplicates.length === 0 ? {} : { nearDuplicates: found.duplicates }) };
      const proposal: Proposal = { ...shaped, fields };

      const provenance = buildProvenance(job.processor, { provider: response.providerId, model: response.model }, job.now());
      const recorded = await job.artifacts.record({ target: job.target, kind: 'proposal', provenance, body: JSON.stringify(fields) });
      if (recorded.state === 'gone') return { outcome: 'skipped', reason: 'item-unavailable' };
      store.register({ artifactId: recorded.artifactId, itemId, contentHash: job.target.contentHash, fields, createdAt: provenance.at });
      // Nothing to suggest and nothing to flag: the proposal is stored (so this version does not ask again) but closed, not a "suggestion" anywhere.
      if (suggestedKinds(fields).length === 0 && (fields.nearDuplicates?.length ?? 0) === 0) store.decide(recorded.artifactId, { kinds: [], accepted: false, remaining: 0, at: job.now() });
      if (recorded.state === 'unchanged') return { outcome: 'unchanged' };

      // The owner's opt-in only: the default applies nothing. A refusal here (a stale item, a limit) leaves the proposal open for review; it never fails the job.
      try {
        if (!job.signal.aborted) await apply.autoApply(recorded.artifactId);
      } catch { /* the proposal stays open */ }
      return { outcome: 'recorded', artifactId: recorded.artifactId, summary: 'Stored an organization proposal.' };
    },
  };
}
