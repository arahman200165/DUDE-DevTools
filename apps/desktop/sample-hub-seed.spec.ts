import { describe, expect, it, vi } from 'vitest';
import { HubApiError } from '@dude-devtools/api-client';
import type { SampleDataset, SampleRecord } from '@dude-devtools/sample-data';
import { REVISION_HISTORY_WARNING, seedSampleHub } from './sample-hub-seed';
import type { SampleHubSession } from './sample-hub';

const COUNTS = { workbench: 0, projects: 0, pipelines: 0, notes: 0, captures: 0, files: 0, ink: 0, processing: 0 };

function record(id: string, over: Partial<SampleRecord> = {}): SampleRecord {
  return {
    id, group: 'notes', kind: 'note', title: `Note ${id}`, text: '', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    linkIds: [], tags: [], collectionPath: [], pinned: false, archived: false, trashed: false, ...over,
  };
}

function dataset(notes: readonly SampleRecord[], others: Partial<Record<keyof SampleDataset['records'], readonly SampleRecord[]>> = {}): SampleDataset {
  const records = { workbench: [], projects: [], pipelines: [], notes, captures: [], files: [], ink: [], processing: [], ...others };
  return { recipe: {} as never, records, report: { requested: COUNTS, created: COUNTS, warnings: ['dataset warning'], failures: [], verification: [], mediaBytes: 0 } };
}

interface Fake { hub: SampleHubSession; calls: string[]; owner: Record<string, ReturnType<typeof vi.fn>> }

function fakeHub(history: { versions: { source: string }[] } = { versions: [{ source: 'metadata' }] }): Fake {
  const calls: string[] = [];
  const log = (name: string, result: (...args: never[]) => unknown) => vi.fn(async (...args: never[]) => { calls.push(name); return result(...args); });
  let revision = 0;
  const owner = {
    saveSphereCreateCollection: log('collection', () => ({ id: 'c1' })),
    saveSphereCreateItem: log('create', (_a: unknown, body: { id?: string }) => ({ id: body.id ?? `item-${++revision}`, revision: 1 })),
    saveSphereCapture: log('capture', (_a: unknown, body: { idempotencyKey: string; versionKey?: string }) => ({ itemId: `item-${body.versionKey ?? body.idempotencyKey}` })),
    saveSphereGetItem: log('get', (_a: unknown, id: string) => ({ id, revision: 1 })),
    saveSphereUpdateItem: log('update', (_a: unknown, id: string) => ({ status: 'applied', item: { id, revision: 2 } })),
    saveSphereCreateLink: log('link', () => ({})),
    saveSphereTrashItem: log('trash', () => ({})),
    saveSphereListHistory: log('history', () => history),
  };
  const agent = {
    call: vi.fn(async (method: string, params: { itemId?: string }) => {
      if (method === 'savesphere.syncNow') return { phase: 'idle', feedSeq: 1, headSeq: 1, counts: { items: 1000 } };
      if (method === 'savesphere.items.get') return { id: params.itemId };
      throw new Error(`unexpected ${method}`);
    }),
  };
  return { hub: { owner, agent } as unknown as SampleHubSession, calls, owner };
}

describe('seedSampleHub with a fake Hub client', () => {
  it('creates at most four records at a time and counts them all', async () => {
    const fake = fakeHub();
    let active = 0;
    let peak = 0;
    fake.owner['saveSphereCreateItem']!.mockImplementation(async (_a: unknown, body: { id?: string }) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return { id: body.id ?? 'x', revision: 1 };
    });
    const notes = Array.from({ length: 10 }, (_, index) => record(`n${index}`));
    const { report, documentTargets } = await seedSampleHub(fake.hub, dataset(notes), new AbortController().signal);
    expect(peak).toBe(4);
    expect(report.created.notes).toBe(10);
    expect(report.mode).toBe('hub');
    expect(report.failures).toEqual([]);
    expect(report.warnings).toContain('dataset warning');
    expect(documentTargets).toEqual([]);
  });

  it('aggregates identical failures into one counted line and keeps seeding the rest', async () => {
    const fake = fakeHub();
    let count = 0;
    fake.owner['saveSphereCreateItem']!.mockImplementation(async (_a: unknown, body: { id?: string }) => {
      if (++count % 3 === 0) throw new HubApiError(500, 'internal', 'boom');
      return { id: body.id ?? `i${count}`, revision: 1 };
    });
    const notes = Array.from({ length: 9 }, (_, index) => record(`n${index}`));
    const { report } = await seedSampleHub(fake.hub, dataset(notes), new AbortController().signal);
    expect(report.created.notes).toBe(6);
    expect(report.failures).toEqual(['SaveSphere notes (HTTP 500 (internal)): 3']);
  });

  it('creates links before it trashes anything and leaves a trashed ink note for the document step', async () => {
    const fake = fakeHub();
    const notes = [
      record('a', { linkIds: ['b'] }),
      record('b', { trashed: true }),
      record('ink', { kind: 'ink-note', trashed: true }),
    ];
    const { report, documentTargets } = await seedSampleHub(fake.hub, dataset(notes), new AbortController().signal);
    const firstTrash = fake.calls.indexOf('trash');
    expect(fake.calls.filter((call) => call === 'link')).toHaveLength(1);
    expect(fake.calls.filter((call) => call === 'trash')).toHaveLength(1);
    expect(fake.calls.lastIndexOf('link')).toBeLessThan(firstTrash);
    expect(documentTargets).toHaveLength(1);
    expect(documentTargets[0]).toMatchObject({ recordId: 'ink', kind: 'ink-note', trashAfterSeed: true });
    expect(documentTargets[0]!.docId).toBe(`note-body:${documentTargets[0]!.itemId}`);
    expect(report.verification).toContain('The temporary Hub stored 1 explicit SaveSphere relationships.');
  });

  it('stops with the abort reason when the session is cancelled', async () => {
    const fake = fakeHub();
    const controller = new AbortController();
    fake.owner['saveSphereCreateItem']!.mockImplementation(async () => { controller.abort(new Error('Sample generation cancelled.')); return { id: 'x', revision: 1 }; });
    await expect(seedSampleHub(fake.hub, dataset([record('a'), record('b')]), controller.signal)).rejects.toThrow('Sample generation cancelled.');
  });

  describe('note revisions', () => {
    const versioned = (id: string): SampleRecord => record(id, {
      text: 'final', revisions: [{ at: '2026-01-01T00:00:00.000Z', text: 'first' }, { at: '2026-01-02T00:00:00.000Z', text: 'final' }],
    });

    it('applies each revision as a versioned capture and warns once that history is Quick Simulation only', async () => {
      const fake = fakeHub();
      const { report } = await seedSampleHub(fake.hub, dataset([versioned('v1'), versioned('v2'), versioned('v3')]), new AbortController().signal);
      const captures = fake.owner['saveSphereCapture']!.mock.calls.map(([, body]) => body as { channel: string; versionKey?: string; text: string; idempotencyKey: string });
      expect(captures).toHaveLength(6);
      expect(captures.every((body) => body.channel === 'watch-folder' && /^[a-f0-9]{64}$/.test(body.versionKey ?? ''))).toBe(true);
      expect(captures.filter((body) => body.idempotencyKey === 'v1').map((body) => body.text)).toEqual(['first']);
      expect(report.warnings.filter((warning) => warning === REVISION_HISTORY_WARNING)).toHaveLength(1);
      expect(report.warnings.filter((warning) => /revision/i.test(warning))).toHaveLength(1);
      expect(REVISION_HISTORY_WARNING).toContain('Revision history is generated in Quick Simulation only');
    });

    it('verifies instead of warning when the Hub does report document versions', async () => {
      const fake = fakeHub({ versions: [{ source: 'metadata' }, { source: 'document' }, { source: 'document' }] });
      const { report } = await seedSampleHub(fake.hub, dataset([versioned('v1')]), new AbortController().signal);
      expect(report.warnings).not.toContain(REVISION_HISTORY_WARNING);
      expect(report.verification).toContain('The temporary Hub returned 2 saved note revisions.');
    });

    it('does not mention revisions when no seeded note has more than one', async () => {
      const fake = fakeHub();
      const { report } = await seedSampleHub(fake.hub, dataset([record('plain', { text: 'one', revisions: [{ at: '2026-01-01T00:00:00.000Z', text: 'one' }] })]), new AbortController().signal);
      expect(report.warnings).toEqual(['dataset warning']);
      expect(fake.calls).not.toContain('history');
    });
  });
});
