import { afterEach, describe, expect, it, vi } from 'vitest';
import { HUB_JOB_IDS } from '@dude-devtools/contracts/hub';
import { JOB_KINDS } from '../../queue/job-kinds.js';
import { createDefaultJobHandlers } from '../../queue/handlers.js';
import { PRODUCTION_WORKER_JOB_HANDLERS } from '../../workers/worker-job-handlers.js';
import { IMPORT_PARSE_WORKER_KIND } from './import-parse-worker.js';
import { createImporterRegistry } from './importer-registry.js';
import { PRODUCTION_IMPORTERS, defaultImporterRegistry } from './importers.js';
import type { ImporterPlugin } from './importer-types.js';
import { IMPORT_SWEEP_INITIAL_DELAY_MS, IMPORT_SWEEP_INTERVAL_MS, importSweepSummary, startImportSweep } from './import-sweep-job.js';
import { testSourceImporter } from './import-run-fixture.js';

/**
 * The seams of the import framework (32-SS3, Milestone 912): the importer registry's rules, the queue kinds and handlers, the worker kind and the timer job. The pipeline is specced in
 * `import-run-service.spec.ts`, the archive layer in `import-archive.spec.ts`.
 */
const plugin = (over: Partial<ImporterPlugin> = {}): ImporterPlugin => ({ kind: 'some-source', label: 'Some source', accepts: ['zip'], parse: async () => undefined, ...over });

describe('the importer registry', () => {
  it('registers importers in order and finds them by kind', () => {
    const registry = createImporterRegistry([plugin({ kind: 'one-source' }), plugin({ kind: 'two-source' })]);
    expect(registry.list().map((p) => p.kind)).toEqual(['one-source', 'two-source']);
    expect(registry.get('two-source')?.label).toBe('Some source');
    expect(registry.get('three-source')).toBeUndefined();
  });

  it.each([
    ['an upper-case kind', plugin({ kind: 'Evernote' })],
    ['a kind with a space', plugin({ kind: 'ever note' })],
    ['a one-character kind', plugin({ kind: 'e' })],
    ['an over-long kind', plugin({ kind: 'k'.repeat(41) })],
    ['an empty label', plugin({ label: '' })],
    ['an over-long label', plugin({ label: 'l'.repeat(61) })],
    ['no accepted input', plugin({ accepts: [] })],
  ])('refuses %s', (_name, bad) => {
    expect(() => createImporterRegistry([bad])).toThrow();
  });

  it('refuses a kind registered twice', () => {
    expect(() => createImporterRegistry([plugin(), plugin()])).toThrow('once');
  });

  it('ships the Milestone 914 to 918 importers and the synthetic one is not among them', () => {
    expect(PRODUCTION_IMPORTERS.map((p) => p.kind).slice(0, 7)).toEqual(['evernote-enex', 'browser-bookmarks', 'folder-markdown', 'mbox-eml', 'whatsapp', 'instagram', 'tiktok']);
    expect(PRODUCTION_IMPORTERS.slice(-2).map((p) => [p.kind, p.uploadable])).toEqual([['onenote', false], ['teams', undefined]]);
    expect(defaultImporterRegistry.list()).toHaveLength(PRODUCTION_IMPORTERS.length + 1); // plus the Anki package importer (Milestone 1019)
    expect(defaultImporterRegistry.get('anki-apkg')).toMatchObject({ engine: 'anki', accepts: ['zip'] });
    expect(PRODUCTION_IMPORTERS).not.toContain(testSourceImporter);
  });
});

describe('queue kinds, handlers and the worker kind', () => {
  it('adds import.parse, import.commit and import.graph-fetch to the closed kind list, each with a handler', () => {
    for (const kind of ['import.parse', 'import.commit', 'import.graph-fetch']) expect(JOB_KINDS).toContain(kind);
    const handlers = createDefaultJobHandlers({ db: {} as never, blobs: {} as never });
    for (const kind of ['import.parse', 'import.commit', 'import.graph-fetch']) expect(handlers[kind]?.isolation).toBe('inline');
    // The parse and the commit are Hub work (database, blob store); the untrusted archive is read in the worker.
    expect(handlers['import.parse']).toMatchObject({ maxAttempts: 3 });
    expect(handlers['import.commit']).toMatchObject({ maxAttempts: 3 });
    // The Graph fetch is paced Hub work: bounded slices that queue themselves (Milestone 918).
    expect(handlers['import.graph-fetch']).toMatchObject({ maxAttempts: 3 });
  });

  it('does nothing, and says so, until the service is bound (the graph fetch included)', async () => {
    const handlers = createDefaultJobHandlers({ db: {} as never, blobs: {} as never });
    const context = { job: { id: 'j', kind: 'x', payload: { runId: 'r' }, attempt: 1 }, signal: new AbortController().signal, progress: () => undefined };
    for (const kind of ['import.parse', 'import.commit', 'import.graph-fetch']) {
      const handler = handlers[kind]!;
      if (handler.isolation !== 'inline') throw new Error('expected inline');
      expect((await handler.run(context)).summary).toMatch(/not set up/);
    }
  });

  it('hands the job payload and attempt to the bound service', async () => {
    const calls: unknown[][] = [];
    const handlers = createDefaultJobHandlers({
      db: {} as never, blobs: {} as never,
      importRuns: () => ({ runParse: async (...a) => { calls.push(['parse', ...a]); return { summary: 'p' }; }, runCommit: async (...a) => { calls.push(['commit', ...a]); return { summary: 'c' }; }, runGraphFetch: async (...a) => { calls.push(['graph', ...a]); return { summary: 'g' }; } }),
    });
    const signal = new AbortController().signal;
    const run = async (kind: string) => { const h = handlers[kind]!; if (h.isolation !== 'inline') throw new Error('inline'); return h.run({ job: { id: 'j', kind, payload: { runId: 'r1' }, attempt: 2 }, signal, progress: () => undefined }); };
    expect((await run('import.parse')).summary).toBe('p');
    expect((await run('import.commit')).summary).toBe('c');
    expect((await run('import.graph-fetch')).summary).toBe('g');
    expect(calls).toEqual([['parse', { runId: 'r1' }, 2, signal], ['commit', { runId: 'r1' }, 2, signal], ['graph', { runId: 'r1' }, 2, signal]]);
  });

  it('registers the parse worker in the production worker handler map, and it is not a queue kind', () => {
    expect(typeof PRODUCTION_WORKER_JOB_HANDLERS[IMPORT_PARSE_WORKER_KIND]).toBe('function');
    expect(JOB_KINDS as readonly string[]).not.toContain(IMPORT_PARSE_WORKER_KIND);
  });
});

describe('the staging sweep timer job', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('is a Hub job id, runs after its initial delay and then hourly, and survives a failing run', async () => {
    expect(HUB_JOB_IDS).toContain('savesphere-import-staging-sweep');
    vi.useFakeTimers();
    let runs = 0;
    const errors: unknown[] = [];
    const stop = startImportSweep({ sweep: async () => { runs += 1; if (runs === 2) throw new Error('boom'); return { failed: 0, dropped: 0, removedDirs: 0 }; } }, { onError: (e) => errors.push(e) });
    await vi.advanceTimersByTimeAsync(IMPORT_SWEEP_INITIAL_DELAY_MS - 1);
    expect(runs).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(IMPORT_SWEEP_INTERVAL_MS);
    expect(runs).toBe(2);
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(IMPORT_SWEEP_INTERVAL_MS);
    expect(runs).toBe(3);
    stop();
    await vi.advanceTimersByTimeAsync(IMPORT_SWEEP_INTERVAL_MS * 2);
    expect(runs).toBe(3);
  });

  it('summarises in one short sentence', () => {
    expect(importSweepSummary({ failed: 0, dropped: 0, removedDirs: 0 })).toBe('No import staging to clean up.');
    expect(importSweepSummary({ failed: 1, dropped: 2, removedDirs: 0 })).toBe('Expired 1 import that stopped moving, dropped the staging of 2 finished imports.');
  });
});
