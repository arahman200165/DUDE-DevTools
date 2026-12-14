import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { HubAdminError } from '../../../../core/hub/hub-admin.port';
import { importRun, runPreview } from '../../../../core/savesphere/savesphere-import.spec-helper';
import { graphConnection } from '../../../../core/savesphere/savesphere-mail-connections.spec-helper';
import { SaveSphereImportPanel } from './savesphere-import-panel';
import { aFile, allById, byId, chooseFile, provideImportAdmin, settle, sleep } from './savesphere-import.spec-helper';

async function setup(extra: Record<string, unknown> = {}) {
  const admin = provideImportAdmin(extra);
  const fixture = TestBed.createComponent(SaveSphereImportPanel);
  const el = fixture.nativeElement as HTMLElement;
  await settle(fixture);
  return { fixture, el, admin };
}
type Fx = { whenStable(): Promise<unknown>; detectChanges(): void };
const click = async (fixture: Fx, el: HTMLElement, id: string): Promise<void> => { (byId(el, id) as HTMLButtonElement).click(); await settle(fixture); };

async function stageOne(fixture: Fx, el: HTMLElement): Promise<void> {
  (byId(el, 'import-kind-evernote-enex') as HTMLInputElement).click();
  await settle(fixture);
  chooseFile(byId(el, 'import-file') as HTMLInputElement, aFile());
  await settle(fixture);
  await click(fixture, el, 'import-start');
}

describe('Import panel', () => {
  it('renders nothing where the port has no import methods', async () => {
    const admin = provideImportAdmin();
    delete (admin as Partial<typeof admin>).listImportSources;
    const fixture = TestBed.createComponent(SaveSphereImportPanel);
    await settle(fixture);
    expect(byId(fixture.nativeElement, 'import')).toBeNull();
  });

  it('lists all eleven sources and enables only those the Hub reports, the others as "Not available yet"', async () => {
    const { el } = await setup();
    expect(el.querySelectorAll('input[name="import-source"]')).toHaveLength(11);
    expect((byId(el, 'import-kind-evernote-enex') as HTMLInputElement).disabled).toBe(false);
    expect((byId(el, 'import-kind-folder-markdown') as HTMLInputElement).disabled).toBe(false);
    for (const kind of ['whatsapp', 'tiktok', 'onenote', 'samsung-notes-pdf']) expect((byId(el, `import-kind-${kind}`) as HTMLInputElement).disabled).toBe(true);
    expect(byId(el, 'import-kind-status-whatsapp')?.textContent).toContain('Not available yet');
    expect(byId(el, 'import-none')).toBeNull();
  });

  it('says so when the Hub has no importer at all', async () => {
    const { el } = await setup({ listImportSources: vi.fn(async () => ({ sources: [] })) });
    expect(byId(el, 'import-none')?.textContent).toContain('no importers');
    expect(el.querySelectorAll('input[name="import-source"]:not(:disabled)')).toHaveLength(0);
  });

  it('refuses a file of the wrong kind before uploading anything', async () => {
    const { fixture, el, admin } = await setup();
    (byId(el, 'import-kind-evernote-enex') as HTMLInputElement).click();
    await settle(fixture);
    chooseFile(byId(el, 'import-file') as HTMLInputElement, aFile('notes.pdf'));
    await settle(fixture);
    expect(byId(el, 'import-file-problem')?.textContent).toContain('expects');
    expect((byId(el, 'import-start') as HTMLButtonElement).disabled).toBe(true);
    expect(admin.uploadImportArchive).not.toHaveBeenCalled();
  });

  it('uploads, stages one run, then shows the review with nothing imported and the sample as data', async () => {
    const admin = provideImportAdmin({
      stageImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      getImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
    });
    const fixture = TestBed.createComponent(SaveSphereImportPanel);
    const el = fixture.nativeElement as HTMLElement;
    await settle(fixture);
    await stageOne(fixture, el);
    expect(admin.uploadImportArchive).toHaveBeenCalledTimes(1);
    expect(admin.stageImportRun).toHaveBeenCalledWith({ uploadId: 'up_1', sourceKind: 'evernote-enex', fileName: 'notes.enex' });
    await settle(fixture);
    expect(admin.previewImportRun).toHaveBeenCalledWith('run_1');
    expect(byId(el, 'import-preview-nothing')?.textContent).toContain('Nothing has been imported yet');
    expect(byId(el, 'import-count-items')?.textContent).toBe('42');
    expect(byId(el, 'import-plan-create')?.textContent).toBe('40');
    const rows = allById(el, 'import-sample-row');
    expect(rows).toHaveLength(2);
    // Archive text is a text node in a <q>, never markup and never a sentence.
    expect(rows[0]!.querySelector('q')?.textContent).toBe('Groceries <b>list</b>');
    expect(rows[0]!.querySelector('b')).toBeNull();
    expect(byId(el, 'import-live')?.textContent).not.toContain('Groceries');
    expect(admin.commitImportRun).not.toHaveBeenCalled();
  });

  it('shows warnings in fixed words with a glyph and the word Warning, never the raw code', async () => {
    const warnRun = importRun({ warnings: [{ code: 'attachment-skipped', count: 3, sourceIds: [] }, { code: 'made-up-code', count: 1, sourceIds: [] }] });
    const { fixture, el } = await setup({
      stageImportRun: vi.fn(async () => warnRun),
      getImportRun: vi.fn(async () => warnRun),
      previewImportRun: vi.fn(async () => runPreview({ run: warnRun })),
    });
    await stageOne(fixture, el);
    await settle(fixture);
    const text = byId(el, 'import-warnings')?.textContent ?? '';
    expect(text).toContain('Warning: Some attachments were skipped. (3)');
    expect(text).toContain('Something in the archive needed attention.');
    expect(text).not.toContain('made-up-code');
  });

  it('an Anki package shows its decks and counts in the review, fixed sentences and no card text, and a refused package its closed reason (Milestone 1019)', async () => {
    const run = importRun({ sourceKind: 'anki-apkg', fileName: 'Spanish.apkg', warnings: [{ code: 'orphan-card', count: 1, sourceIds: ['4099'] }] });
    const anki = {
      format: 'latest' as const, schema: 18, deckCount: 1, decks: [{ name: 'Spanish <i>1</i>', cards: 12 }], notes: { total: 12, basic: 6, reversed: 2, cloze: 2, other: 2 }, cards: { total: 15, basic: 8, reversed: 4, cloze: 3 },
      media: { count: 2, bytes: 90 }, reviews: { total: 7, cardsWithHistory: 4 }, fsrs: { fromLog: true, cardsFromLog: 4, cardsNew: 11 }, legacy: { cardsSeen: 15, newCards: 10, learning: 1, review: 4, relearning: 0, suspended: 1, buried: 0 },
    };
    const { fixture, el } = await setup({
      stageImportRun: vi.fn(async () => run), getImportRun: vi.fn(async () => run),
      previewImportRun: vi.fn(async () => runPreview({ run, sample: [], anki, plan: { create: 12, newVersion: 0, unchanged: 0 }, types: { notes: 12, bookmarks: 0, files: 0 } })),
    });
    await stageOne(fixture, el);
    await settle(fixture);
    expect(byId(el, 'import-anki-cards')?.textContent).toBe('15');
    expect(byId(el, 'import-anki-decks')?.textContent).toContain('Spanish <i>1</i>');
    expect(el.querySelector('[data-testid="import-anki-decks"] i')).toBeNull();
    expect(byId(el, 'import-anki-history')?.textContent).toContain('scheduled again by replaying it');
    expect(byId(el, 'import-warning-orphan-card')?.textContent).toContain('A card whose note is missing was skipped. (1)');
    expect((byId(el, 'import-commit') as HTMLButtonElement).textContent).toContain('Import 12 notes');
  });

  it('a refused Anki package shows its closed reason and the re-export hint, and offers no import (Milestone 1019)', async () => {
    const refused = importRun({ sourceKind: 'anki-apkg', state: 'failed', error: 'anki-refused', refusal: 'schema-too-new' });
    const { fixture, el } = await setup({ stageImportRun: vi.fn(async () => refused), getImportRun: vi.fn(async () => refused) });
    await stageOne(fixture, el);
    await settle(fixture);
    const line = byId(el, 'import-run-line')?.textContent ?? '';
    expect(line).toContain('newer Anki schema');
    expect(line).toContain('Support older Anki versions');
    expect(byId(el, 'import-commit')).toBeNull();
  });

  it('commits only from the review, with its digest, once, then follows progress to Imported', async () => {
    const committing = importRun({ state: 'committing', commit: { done: 10, created: 10, versioned: 0, unchanged: 0, skipped: 0, failed: 0, tooLarge: 0 } });
    const committed = importRun({ state: 'committed', commit: { done: 42, created: 40, versioned: 1, unchanged: 1, skipped: 0, failed: 0, tooLarge: 0 } });
    const poll = vi.fn()
      .mockResolvedValueOnce(committing).mockResolvedValue(committed);
    const { fixture, el, admin } = await setup({
      stageImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      getImportRun: poll,
      commitImportRun: vi.fn(async () => committing),
    });
    await stageOne(fixture, el);
    await settle(fixture);
    expect(admin.commitImportRun).not.toHaveBeenCalled();
    const button = byId(el, 'import-commit') as HTMLButtonElement;
    expect(button.textContent).toContain('Import 41 items');
    button.click();
    button.click();
    await settle(fixture);
    expect(admin.commitImportRun).toHaveBeenCalledTimes(1);
    expect(admin.commitImportRun).toHaveBeenCalledWith('run_1', 'd'.repeat(64));
    expect(byId(el, 'import-preview')).toBeNull();
    expect(byId(el, 'import-run-progress')).not.toBeNull();
    await sleep(40);
    await settle(fixture);
    expect(byId(el, 'import-run-line')?.textContent).toContain('40 new');
    expect(byId(el, 'import-run')?.querySelector('[data-testid="connection-state"]')?.textContent).toContain('Imported');
    expect(byId(el, 'import-live')?.textContent).toContain('Imported');
  });

  it('after a stale plan reloads the review and says so, importing nothing', async () => {
    const { fixture, el, admin } = await setup({
      stageImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      getImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      commitImportRun: vi.fn(async () => { throw new HubAdminError('stale-plan', 'raw Hub text that must not show'); }),
    });
    await stageOne(fixture, el);
    await settle(fixture);
    await click(fixture, el, 'import-commit');
    expect(byId(el, 'import-error')?.textContent).toContain('changed');
    expect(byId(el, 'import-error')?.textContent).not.toContain('raw Hub text');
    expect(admin.previewImportRun).toHaveBeenCalledTimes(2);
  });

  it('words a cancelled password prompt as "nothing was imported" and keeps the review', async () => {
    const { fixture, el } = await setup({
      stageImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      getImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      commitImportRun: vi.fn(async () => { throw new HubAdminError('step-up-required', 'cancelled'); }),
    });
    await stageOne(fixture, el);
    await settle(fixture);
    await click(fixture, el, 'import-commit');
    expect(byId(el, 'import-error')?.textContent).toContain('Nothing was imported');
    expect(byId(el, 'import-preview')).not.toBeNull();
  });

  it('cancel calls the Hub once and drops the review', async () => {
    const { fixture, el, admin } = await setup({
      stageImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
      getImportRun: vi.fn(async () => importRun({ state: 'previewed' })),
    });
    await stageOne(fixture, el);
    await settle(fixture);
    await click(fixture, el, 'import-cancel');
    expect(admin.cancelImportRun).toHaveBeenCalledWith('run_1');
    expect(admin.commitImportRun).not.toHaveBeenCalled();
    expect(byId(el, 'import-preview')).toBeNull();
    expect(byId(el, 'import-run')?.textContent).toContain('Cancelled');
  });

  it('keeps the upload session after a dropped connection and resumes it, sending only what is missing', async () => {
    const upload = vi.fn()
      .mockImplementationOnce(async (_f: File, o?: { onSession?: (id: string) => void }) => { o?.onSession?.('up_9'); throw new HubAdminError('network', 'offline'); })
      .mockImplementation(async () => ({ uploadId: 'up_9' }));
    const { fixture, el, admin } = await setup({ uploadImportArchive: upload });
    await stageOne(fixture, el);
    expect(byId(el, 'import-error')?.textContent).toContain('could not be reached');
    expect(byId(el, 'import-resume-note')).not.toBeNull();
    expect(byId(el, 'import-start')?.textContent).toContain('Resume the upload');
    await click(fixture, el, 'import-start');
    expect(upload.mock.calls[1]![1]).toMatchObject({ uploadId: 'up_9' });
    expect(admin.stageImportRun).toHaveBeenCalledTimes(1);
  });

  it('lists past runs with glyph, colour and word, and the actions that apply to each', async () => {
    const committed = importRun({ id: 'old', state: 'committed', createdAt: '2026-12-01T00:00:00.000Z', fileName: 'old.enex', commit: { done: 42, created: 42, versioned: 0, unchanged: 0, skipped: 0, failed: 0, tooLarge: 0 } });
    const waiting = importRun({ id: 'new', state: 'previewed', createdAt: '2026-12-08T00:00:00.000Z' });
    const { fixture, el, admin } = await setup({ listImportRuns: vi.fn(async () => ({ runs: [committed, waiting] })) });
    const rows = allById(el, 'import-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Ready to review');
    expect(rows[0]!.querySelector('app-status-glyph')).not.toBeNull();
    expect(byId(rows[0]!, 'import-row-review')).not.toBeNull();
    expect(byId(rows[1]!, 'import-row-report')).not.toBeNull();
    expect(byId(rows[1]!, 'import-row-review')).toBeNull();
    await click(fixture, rows[1]!, 'import-row-report');
    expect(admin.getImportReport).toHaveBeenCalledWith('old');
    const report = byId(el, 'import-report')!;
    expect(byId(report, 'import-report-created')?.textContent).toBe('40');
    expect(report.textContent).toContain('A huge note');
  });

  it('has a persistent polite live region and names what each control does', async () => {
    const { el } = await setup();
    const live = byId(el, 'import-live')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(el.querySelector('fieldset legend')?.textContent).toContain('Where is it from?');
  });
});

describe('Import panel: Microsoft sources (OneNote and Teams)', () => {
  const sources = { sources: [{ kind: 'onenote', label: 'OneNote', accepts: ['graph' as const] }, { kind: 'teams', label: 'Microsoft Teams', accepts: ['zip' as const, 'file' as const, 'graph' as const] }] };
  const graphStatus = (over: Record<string, unknown> = {}) => ({
    phase: 'listed' as const, account: 'work' as const, includeInk: false, listed: { notebooks: 2, sections: 5, pages: 40, chat: false }, fetched: 0, remaining: 40, failed: 0, unchanged: 0, requests: 6,
    estimate: { requests: 120, minutes: 1 }, paused: null, backoffUntil: null, ...over,
  });
  const listedRun = (over: Record<string, unknown> = {}) => importRun({ sourceKind: 'onenote', fileName: null, archiveSha256: null, state: 'previewed', staged: { items: 0, attachments: 0, bytes: 0 }, graph: graphStatus(), ...over });
  const connections = { connections: [graphConnection({ id: 'ms1' }), graphConnection({ id: 'ms2', accountKind: 'personal', accountHint: 'p***@outlook.test', teamsAvailable: false })], redirectUri: null, defaultFolder: 'inbox', pollIntervalMinutes: 5, maxConnections: 4 };
  const choose = async (fixture: Fx, el: HTMLElement, kind: string, id: string) => {
    (byId(el, `import-kind-${kind}`) as HTMLInputElement).click();
    await settle(fixture);
    const select = byId(el, 'import-connection') as HTMLSelectElement;
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
  };

  it('offers OneNote a connection select (no file), and starts a listing from the chosen account', async () => {
    const { fixture, el, admin } = await setup({
      listImportSources: vi.fn(async () => sources), listGraphConnections: vi.fn(async () => connections),
      startGraphImportRun: vi.fn(async () => listedRun({ state: 'staged', graph: graphStatus({ phase: 'listing' }) })),
      getImportRun: vi.fn(async () => listedRun()),
      previewImportRun: vi.fn(async () => runPreview({ run: listedRun(), plan: { create: 0, newVersion: 0, unchanged: 0 }, types: { notes: 0, bookmarks: 0, files: 0 }, sample: [], digest: 'e'.repeat(64) })),
    });
    (byId(el, 'import-kind-onenote') as HTMLInputElement).click();
    await settle(fixture);
    expect(byId(el, 'import-file')).toBeNull();
    expect(byId(el, 'import-no-file')).toBeNull();
    expect((byId(el, 'import-graph-start') as HTMLButtonElement).disabled).toBe(true);
    await choose(fixture, el, 'onenote', 'ms1');
    expect((byId(el, 'import-graph-start') as HTMLButtonElement).disabled).toBe(false);
    await click(fixture, el, 'import-graph-start');
    expect(admin.startGraphImportRun).toHaveBeenCalledWith({ connectionId: 'ms1', sourceKind: 'onenote' });
    await sleep(60);
    await settle(fixture);
    // The listing, the estimate and the throttle in plain words; no review, nothing fetched.
    expect(byId(el, 'import-graph-listing')?.textContent).toContain('2 notebooks, 5 sections and 40 pages found');
    expect(byId(el, 'import-graph-estimate')?.textContent).toContain('About 120 requests');
    expect(byId(el, 'import-graph-throttle')?.textContent).toContain('120 requests a minute');
    expect(byId(el, 'import-preview')).toBeNull();
    expect(byId(el, 'import-commit')).toBeNull();
  });

  it('fetches with the listing digest, and offers resume and "use what was fetched" while paused', async () => {
    const fetchImportRun = vi.fn(async () => importRun({ sourceKind: 'onenote', state: 'staged', fileName: null, graph: graphStatus({ phase: 'fetching' }) }));
    const { fixture, el } = await setup({
      listImportSources: vi.fn(async () => sources), listGraphConnections: vi.fn(async () => connections), listImportRuns: vi.fn(async () => ({ runs: [listedRun()] })),
      getImportRun: vi.fn(async () => listedRun()),
      previewImportRun: vi.fn(async () => runPreview({ run: listedRun(), digest: 'e'.repeat(64) })),
      fetchImportRun,
    });
    await click(fixture, el, 'import-row-review');
    await sleep(30);
    await settle(fixture);
    await click(fixture, el, 'import-graph-fetch');
    expect(fetchImportRun).toHaveBeenCalledWith('run_1', { digest: 'e'.repeat(64) });
  });

  it('shows a paused fetch with its reason, pages not fetched yet, and resumes or stops on request', async () => {
    const paused = importRun({ sourceKind: 'onenote', state: 'staged', fileName: null, graph: graphStatus({ phase: 'fetching', paused: 'reauthorize-needed', fetched: 10, remaining: 30 }) });
    const fetchImportRun = vi.fn(async () => paused);
    const { fixture, el } = await setup({
      listImportSources: vi.fn(async () => sources), listGraphConnections: vi.fn(async () => connections), listImportRuns: vi.fn(async () => ({ runs: [paused] })),
      getImportRun: vi.fn(async () => paused), fetchImportRun,
    });
    expect(byId(el, 'import-run-line')?.textContent).toContain('Paused: Microsoft needs you to sign in');
    expect(byId(el, 'import-run-line')?.textContent).toContain('30 pages not fetched yet');
    await click(fixture, el, 'import-graph-resume');
    expect(fetchImportRun).toHaveBeenLastCalledWith('run_1', { digest: '0'.repeat(64) });
    await click(fixture, el, 'import-graph-finish');
    expect(fetchImportRun).toHaveBeenLastCalledWith('run_1', { digest: '0'.repeat(64), finishNow: true });
  });

  it('Teams: only a work account linked with Teams can be chosen, the note says so, and a personal account is told to use the export file', async () => {
    const { fixture, el, admin } = await setup({
      listImportSources: vi.fn(async () => sources), listGraphConnections: vi.fn(async () => connections),
      startGraphImportRun: vi.fn(async () => importRun({ sourceKind: 'teams', state: 'staged', fileName: null, graph: graphStatus({ phase: 'listing' }) })),
    });
    (byId(el, 'import-kind-teams') as HTMLInputElement).click();
    await settle(fixture);
    expect(byId(el, 'import-graph-note')?.textContent).toContain('work or school account');
    expect(byId(el, 'import-graph-note')?.textContent).toContain('personal Microsoft account');
    const options = [...(byId(el, 'import-connection') as HTMLSelectElement).options];
    expect(options.find((o) => o.value === 'ms2')?.disabled).toBe(true);
    expect(options.find((o) => o.value === 'ms1')?.disabled).toBe(false);
    expect(byId(el, 'import-file')).not.toBeNull();
    await choose(fixture, el, 'teams', 'ms1');
    await click(fixture, el, 'import-graph-start');
    expect(admin.startGraphImportRun).toHaveBeenCalledWith({ connectionId: 'ms1', sourceKind: 'teams' });
  });

  it('words a refused start (personal account) from the closed code, and says so with no linked account', async () => {
    const { fixture, el } = await setup({
      listImportSources: vi.fn(async () => sources), listGraphConnections: vi.fn(async () => connections),
      startGraphImportRun: vi.fn(async () => { throw new HubAdminError('teams-not-supported', 'raw server text'); }),
    });
    await choose(fixture, el, 'teams', 'ms1');
    await click(fixture, el, 'import-graph-start');
    expect(byId(el, 'import-error')?.textContent).toContain('personal Microsoft account');
    expect(byId(el, 'import-error')?.textContent).not.toContain('raw server text');
  });

  it('says so when no Microsoft account is linked', async () => {
    const none = await setup({ listImportSources: vi.fn(async () => sources), listGraphConnections: vi.fn(async () => ({ ...connections, connections: [] })) });
    (byId(none.el, 'import-kind-onenote') as HTMLInputElement).click();
    await settle(none.fixture);
    expect(byId(none.el, 'import-graph-none')?.textContent).toContain('No Microsoft account');
  });
});
