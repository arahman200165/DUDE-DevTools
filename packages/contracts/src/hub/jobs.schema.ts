import Type, { type Static } from 'typebox';

/** Owner read of the Hub's background jobs (PD-112). Credential: owner cookie or bearer session. */
export const HUB_JOBS_PATH = '/api/v1/jobs';

/**
 * The closed list of Hub background jobs, in display order. Collaboration maintenance jobs join it with their milestones
 * (`collab-history-prune`: the daily removal of history snapshots past retention, PD-105; `collab-maintenance`: the six-hourly
 * pruning of merge bases below the sync floor and compaction of stored update tails, PD-105). The 32-SS1 durable queue adds
 * `queue-runner` (lease recovery, retention and the scheduled enqueues, reported only when something happened), `blobs-verify`
 * (the scheduled re-hash batch) `blobs-staging-sweep` (the removal of abandoned `.part` files) and `uploads-expire` (the removal of expired resumable-upload sessions, their chunk files and the blob references they held); they are registered only on a
 * Hub whose `savesphere.db` exists and otherwise show as never run with no timer. `restore-drill` (Milestone 850, PD-150) is the hourly check that restores each
 * destination's newest verified backup into a scratch directory when its monthly drill is due. `power-policy` (Milestone 851, PD-142) is the hourly re-check of the Hub machine's AC sleep and hibernate timeouts, which raises an owner notification when a policy that was in place has regressed. `savesphere-history-thin` (32-SS2, Milestone 873, PD-165) is the daily thinning of note version history (idle snapshots and metadata revisions past the owner's tiers); it is registered only on a Hub whose `savesphere.db` exists. `savesphere-trash-mark` (32-SS2, Milestone 874, PD-167) is the daily marking of trashed items past 30 days as purge-eligible; it only marks and deletes nothing (the owner's previewed purge deletes), and it is registered only on a Hub whose `savesphere.db` exists. `savesphere-import-staging-sweep` (32-SS3, Milestone 912, PD-199) is the hourly cleanup of the import framework: it drops the staged items and staged blob references of finished or abandoned runs, expires runs the owner never committed, releases the archive of a run that imported nothing and re-queues a parse or commit whose job was lost; it deletes no library content and is registered only on a Hub whose `savesphere.db` exists. `savesphere-recognition-sweep` (32-SS4, Milestone 973, PD-224, PD-235) is the five-minute scan of updated documents for ink containers whose handwriting record is missing or stale and untouched for 10 minutes: it queues bounded, deduplicated `ink.recognize` jobs (never for the vault) and does nothing while no recognition engine is available; it is registered only on a Hub whose `savesphere.db` exists.
 */
export const HUB_JOB_IDS = ['leaf-renewal', 'acme-renewal', 'backup-schedule', 'restore-drill', 'power-policy', 'sync-compaction', 'address-watch', 'audit-prune', 'collab-history-prune', 'collab-maintenance', 'queue-runner', 'blobs-verify', 'blobs-staging-sweep', 'uploads-expire', 'savesphere-history-thin', 'savesphere-trash-mark', 'savesphere-import-staging-sweep', 'savesphere-recognition-sweep', 'savesphere-recognition-backfill', 'tunnel'] as const;
export type HubJobId = (typeof HUB_JOB_IDS)[number];

export const HUB_JOB_OUTCOMES = ['success', 'skipped', 'failed'] as const;
export type HubJobOutcome = (typeof HUB_JOB_OUTCOMES)[number];

/** Longest `lastSummary`: a short human sentence, never a secret, path or error stack. */
export const HUB_JOB_SUMMARY_MAX = 200;

/** The outcomes of a real attempt: a `skipped` check is never one. */
export const HUB_JOB_ATTEMPT_OUTCOMES = ['success', 'failed'] as const;
export type HubJobAttemptOutcome = (typeof HUB_JOB_ATTEMPT_OUTCOMES)[number];

const InstantString = Type.String({ minLength: 1, maxLength: 40 });

/** An ISO-8601 instant (UTC). */
const Instant = Type.Union([InstantString, Type.Null()]);

/** One job's state. Read-only: there is no way to start, stop or queue a job through the API. */
export const HubJobStatus = Type.Object({
  id: Type.Unsafe<HubJobId>({ type: 'string', enum: [...HUB_JOB_IDS] }),
  /** The timer period (for the backup schedule, its check period); 0 when the job has no timer in this process. */
  intervalMs: Type.Integer({ minimum: 0 }),
  running: Type.Boolean(),
  lastStartedAt: Instant,
  lastFinishedAt: Instant,
  lastOutcome: Type.Union([Type.Unsafe<HubJobOutcome>({ type: 'string', enum: [...HUB_JOB_OUTCOMES] }), Type.Null()]),
  lastSummary: Type.Union([Type.String({ maxLength: HUB_JOB_SUMMARY_MAX }), Type.Null()]),
  nextDueAt: Instant,
  /**
   * The most recent run whose outcome was not `skipped` (for a timer that reports checks, like the backup schedule, the last real
   * attempt); null when there has been none. Optional so a client still reads a Hub from before this field.
   */
  lastAttempt: Type.Optional(Type.Union([
    Type.Object({
      finishedAt: InstantString,
      outcome: Type.Unsafe<HubJobAttemptOutcome>({ type: 'string', enum: [...HUB_JOB_ATTEMPT_OUTCOMES] }),
      summary: Type.String({ maxLength: HUB_JOB_SUMMARY_MAX }),
    }),
    Type.Null(),
  ])),
});
export type HubJobStatus = Static<typeof HubJobStatus>;

export const HubJobsResponse = Type.Object({ jobs: Type.Array(HubJobStatus) });
export type HubJobsResponse = Static<typeof HubJobsResponse>;
