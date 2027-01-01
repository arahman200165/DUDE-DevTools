import { describe, expect, it } from 'vitest';
import type { DesktopMirrorGrantPreview, DesktopMirrorGrantStatus } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { MIRROR_JOURNAL_REASONS } from '@dude-devtools/contracts';
import {
  MIRROR_ATTENTION_FALLBACK, MIRROR_ATTENTION_WORDS, MIRROR_CONSEQUENCE_CLASS, MIRROR_ERROR_WORDS, MIRROR_LAST_ERROR_WORDS, MIRROR_NOTEBOOKS_MAX, MIRROR_REVIEW_TTL_MS, MIRROR_STANDING_SENTENCE,
  buildMirrorScope, canConfirmMirror, describeMirrorScope, mirrorErrorWords, mirrorReviewFresh, scopeToInput, toMirrorAttentionList, toMirrorPreviewView, toMirrorStatusView, toNotebookOptions,
} from './savesphere-mirror';

const preview =(over: Partial<DesktopMirrorGrantPreview> = {}): DesktopMirrorGrantPreview => ({
  token: 't', expiresAt: '2026-12-09T10:01:00Z', folderName: 'My <notes>', change: false, scope: { all: true }, notebookCount: 3, notebookNames: ['Work', 'Home', 'Ideas'],
  files: 12, notes: 10, bookmarks: 2, fileItems: 0, collisions: 0, collisionsChecked: 12, lengthenedNames: 0, flattened: 0, samples: ['Work/a.md', 'b.md'], truncated: false,
  consequence: 'filesystem-write', ...over,
});

const grant = (over: Partial<DesktopMirrorGrantStatus> = {}): DesktopMirrorGrantStatus => ({
  grantId: 'g1', folderName: 'Notes <1>', scope: { all: true }, grantedAt: '2026-12-09T10:00:00Z', phase: 'idle', folderAvailable: true, written: 5, needsAttention: 0, recycled: 0, released: 0, gone: 0, conflicts: 0, tooLarge: 0,
  incoming: { phase: 'watching', pending: 0, lastScanAt: null, progress: null, lastError: null }, lastWrittenAt: '2026-12-09T10:05:00Z', initialSync: { done: true, processed: 5, total: 5 }, workDevice: false, lastError: null, ...over,
});

const NOW = 1_000_000;
const ready = { hasToken: true, arrivedAt: NOW, now: NOW + 1000, busy: false, workDevice: false, acknowledged: false };

describe('mirror scope', () => {
  it('all notebooks ignores the ticks', () => {
    expect(buildMirrorScope({ all: true, notebookIds: ['a'] })).toEqual({ ok: true, scope: { all: true } });
  });
  it('chosen notebooks are deduped, in order, and need at least one', () => {
    expect(buildMirrorScope({ all: false, notebookIds: ['b', 'a', 'b', ''] })).toEqual({ ok: true, scope: { all: false, notebookIds: ['b', 'a'] } });
    const none = buildMirrorScope({ all: false, notebookIds: [] });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.message).toContain('at least one notebook');
  });
  it('allows exactly 500 ids and refuses more', () => {
    const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `n${i}`);
    expect(buildMirrorScope({ all: false, notebookIds: ids(MIRROR_NOTEBOOKS_MAX) }).ok).toBe(true);
    expect(buildMirrorScope({ all: false, notebookIds: ids(MIRROR_NOTEBOOKS_MAX + 1) }).ok).toBe(false);
    expect(buildMirrorScope({ all: false, notebookIds: [...ids(MIRROR_NOTEBOOKS_MAX), ...ids(MIRROR_NOTEBOOKS_MAX)] }).ok).toBe(true);
  });
  it('maps a scope back to the checkbox state and words it', () => {
    expect(scopeToInput({ all: true })).toEqual({ all: true, notebookIds: [] });
    expect(scopeToInput({ notebookIds: ['a', 'b'] })).toEqual({ all: false, notebookIds: ['a', 'b'] });
    expect(describeMirrorScope({ all: true })).toBe('All notebooks');
    expect(describeMirrorScope({ notebookIds: ['a'] })).toBe('1 notebook');
    expect(describeMirrorScope({ notebookIds: ['a', 'b'] })).toBe('2 notebooks');
  });
});

describe('notebook options', () => {
  const row = (id: string, name: string, parentId: string | null, over: { kind?: string; trashedAt?: string | null } = {}) => ({ id, kind: 'notebook', name, parentId, trashedAt: null, ...over });
  it('lists live notebooks with their path, sorted, and leaves out trashed and other kinds', () => {
    const options = toNotebookOptions([row('b', 'Zeta', null), row('a', 'Work', null), row('c', 'Projects', 'a'), row('t', 'Old', null, { trashedAt: 'x' }), row('k', 'Folder', null, { kind: 'collection' })]);
    expect(options).toEqual([{ id: 'c', label: 'Work / Projects' }, { id: 'a', label: 'Work' }, { id: 'b', label: 'Zeta' }].sort((x, y) => x.label.localeCompare(y.label)));
  });
  it('survives a cycle and a missing parent', () => {
    expect(toNotebookOptions([row('a', 'A', 'b'), row('b', 'B', 'a')]).length).toBe(2);
    expect(toNotebookOptions([row('a', 'A', 'gone')])).toEqual([{ id: 'a', label: 'A' }]);
  });
});

describe('mirror preview view', () => {
  it('words the counts and keeps names and paths as data', () => {
    const view = toMirrorPreviewView(preview());
    expect(view.summary).toBe('12 files would be written: 10 notes and 2 bookmarks.');
    expect(view.notebookSentence).toBe('All notebooks (3) are included.');
    expect(view.notebooks).toEqual(['Work', 'Home', 'Ideas']);
    expect(view.folderName).toBe('My <notes>');
    expect(view.samples).toEqual(['Work/a.md', 'b.md']);
    expect(view.summary + view.notebookSentence).not.toContain('notes>');
    expect(view.nothingWritten).toBe('Nothing has been written yet.');
    expect(view.standing).toBe(MIRROR_STANDING_SENTENCE);
    expect([view.collisions, view.lengthened, view.flattened, view.fileItems, view.truncated, view.changeNote, view.moreNotebooks]).toEqual([null, null, null, null, null, null, null]);
  });
  it('singular counts and a chosen-notebooks scope', () => {
    const view = toMirrorPreviewView(preview({ files: 2, notes: 1, bookmarks: 1, notebookCount: 1, notebookNames: ['Work'], scope: { notebookIds: ['n1'] } }));
    expect(view.summary).toBe('2 files would be written: 1 note and 1 bookmark.');
    expect(view.notebookSentence).toBe('1 notebook is included.');
  });
  it('says collisions are never overwritten, and how many were checked when not all', () => {
    expect(toMirrorPreviewView(preview({ collisions: 2 })).collisions).toContain('2 planned files already exist');
    expect(toMirrorPreviewView(preview({ collisions: 1 })).collisions).toContain('1 planned file already exists');
    expect(toMirrorPreviewView(preview({ collisions: 1 })).collisions).toContain('never overwritten');
    expect(toMirrorPreviewView(preview({ collisions: 1, collisionsChecked: 5000, files: 9000 })).collisions).toContain('the first 5000 were checked');
  });
  it('words lengthened, flattened, file items, truncation and the extra notebooks', () => {
    const view = toMirrorPreviewView(preview({ lengthenedNames: 3, flattened: 1, fileItems: 4, truncated: true, notebookCount: 25, notebookNames: Array.from({ length: 20 }, (_, i) => `n${i}`) }));
    expect(view.lengthened).toBe('3 file names get a longer ID suffix because two titles were the same.');
    expect(view.flattened).toBe('1 note is written without notebook folders because the path would be too long.');
    expect(view.fileItems).toBe('4 file items get a page that links the file in _attachments.');
    expect(view.truncated).toContain('only part');
    expect(view.moreNotebooks).toBe('and 5 more');
  });
  it('a change of an existing grant says it needs a new confirmation', () => {
    expect(toMirrorPreviewView(preview({ change: true })).changeNote).toContain('new confirmation');
  });
});

describe('mirror confirmation guard', () => {
  it('declares the class and the one-minute freshness', () => {
    expect([...MIRROR_CONSEQUENCE_CLASS]).toEqual(['filesystem-write']);
    expect(mirrorReviewFresh(1000, 1000 + MIRROR_REVIEW_TTL_MS - 1)).toBe(true);
    expect(mirrorReviewFresh(1000, 1000 + MIRROR_REVIEW_TTL_MS)).toBe(false);
  });
  it('allows a fresh unspent preview', () => {
    expect(canConfirmMirror(ready)).toEqual({ ok: true });
  });
  it('refuses with no preview, an expired one, while busy', () => {
    expect(canConfirmMirror({ ...ready, hasToken: false })).toMatchObject({ ok: false, reason: 'no-preview' });
    expect(canConfirmMirror({ ...ready, arrivedAt: null })).toMatchObject({ ok: false, reason: 'no-preview' });
    expect(canConfirmMirror({ ...ready, now: NOW + MIRROR_REVIEW_TTL_MS })).toMatchObject({ ok: false, reason: 'expired' });
    expect(canConfirmMirror({ ...ready, busy: true })).toMatchObject({ ok: false, reason: 'busy' });
  });
  it('a work device needs the acknowledged reminder', () => {
    expect(canConfirmMirror({ ...ready, workDevice: true })).toMatchObject({ ok: false, reason: 'reminder' });
    expect(canConfirmMirror({ ...ready, workDevice: true, acknowledged: true })).toEqual({ ok: true });
  });
});

describe('mirror error words', () => {
  it('words every closed code', () => {
    for (const code of ['bad-request', 'forbidden', 'unavailable', 'not-granted', 'folder-unusable', 'overlap', 'empty', 'confirmation-required', 'not-found', 'too-large', 'replica-unavailable']) {
      expect(MIRROR_ERROR_WORDS[code], code).toBeTruthy();
    }
  });
  it('an unknown code gets the generic sentence and is never echoed', () => {
    const words = mirrorErrorWords('C:\\secret\\leak');
    expect(words).toContain('No files were changed');
    expect(words).not.toContain('secret');
  });
  it('words every last-error code of a grant', () => {
    for (const code of ['folder-unavailable', 'replica-unavailable', 'agent-unavailable', 'write-failed', 'recycle-unavailable'] as const) expect(MIRROR_LAST_ERROR_WORDS[code]).toBeTruthy();
  });
  it('the standing sentence promises no overwrite, the Recycle Bin, the one permanent delete and what it keeps, and that stopping leaves files', () => {
    expect(MIRROR_STANDING_SENTENCE).toContain('never overwrites your files');
    expect(MIRROR_STANDING_SENTENCE).toContain('unchanged files SaveSphere wrote for it are permanently deleted');
    expect(MIRROR_STANDING_SENTENCE).toContain('A file you edited is kept');
    expect(MIRROR_STANDING_SENTENCE).toContain('Recycle Bin');
    expect(MIRROR_STANDING_SENTENCE).toContain('Stopping leaves every file where it is');
  });
});

describe('mirror status view', () => {
  const fmt = (iso: string): string => `at ${iso}`;
  it('mirroring: a word and a glyph, counts and the last written time', () => {
    const view = toMirrorStatusView(grant(), fmt);
    expect([view.glyph, view.word, view.tone]).toEqual(['+', 'Mirroring', 'ok']);
    expect(view.progress).toBeNull();
    expect(view.written).toBe('5 files written.');
    expect(view.lastWritten).toBe('Last written at 2026-12-09T10:05:00Z.');
    expect(view.folderName).toBe('Notes <1>');
    expect(view.scope).toBe('All notebooks');
    expect([view.attention, view.recycled, view.released, view.folderNote, view.errorNote, view.workNote]).toEqual([null, null, null, null, null, null]);
  });
  it('catching up shows progress, with and without a total', () => {
    expect(toMirrorStatusView(grant({ phase: 'catching-up', initialSync: { done: false, processed: 3, total: 10 } }), fmt)).toMatchObject({ glyph: '~', word: 'Catching up', tone: 'busy', progress: '3 of 10 processed.' });
    expect(toMirrorStatusView(grant({ phase: 'catching-up', initialSync: { done: false, processed: 3, total: null } }), fmt).progress).toBe('3 processed so far.');
    expect(toMirrorStatusView(grant({ phase: 'catching-up', initialSync: { done: true, processed: 3, total: 3 } }), fmt).progress).toBeNull();
  });
  it('unavailable, an unreachable folder and a last error', () => {
    const view = toMirrorStatusView(grant({ phase: 'unavailable', folderAvailable: false, lastError: 'folder-unavailable', lastWrittenAt: null }), fmt);
    expect([view.glyph, view.word, view.tone]).toEqual(['!', 'Unavailable', 'error']);
    expect(view.folderNote).toContain('not available');
    expect(view.errorNote).toBe(MIRROR_LAST_ERROR_WORDS['folder-unavailable']);
    expect(view.lastWritten).toBeNull();
  });
  it('the needs-attention, recycled and released counts use fixed sentences', () => {
    const view = toMirrorStatusView(grant({ needsAttention: 2, recycled: 1, released: 3 }), fmt);
    expect(view.attention).toBe('2 files need attention. SaveSphere left them as they are and did not overwrite anything.');
    expect(toMirrorStatusView(grant({ needsAttention: 1 }), fmt).attention).toBe('1 file needs attention. SaveSphere left it as it is and did not overwrite anything.');
    expect(view.recycled).toBe('1 file moved to the Recycle Bin because its note was trashed.');
    expect(view.released).toBe('3 files released: SaveSphere stopped updating them and left them in the folder.');
  });
  it('a work device carries the work note', () => {
    expect(toMirrorStatusView(grant({ workDevice: true }), fmt).workNote).toContain('work device');
  });
  it('an unparseable time is left out and an unknown phase reads as unavailable', () => {
    expect(toMirrorStatusView(grant({ lastWrittenAt: 'not a date' })).lastWritten).toBeNull();
    expect(toMirrorStatusView(grant({ phase: 'weird' as never }), fmt).word).toBe('Unavailable');
  });
});

describe('the incoming side (Milestone 920)', () => {
  const fmt = (iso: string): string => `at ${iso}`;
  it('says what the incoming side is doing in fixed words, counts only', () => {
    expect(toMirrorStatusView(grant(), fmt).incoming).toBe('Watching the folder for changes.');
    expect(toMirrorStatusView(grant({ incoming: { phase: 'off', pending: 0, lastScanAt: null, progress: null, lastError: null } }), fmt).incoming).toBeNull();
    const scanning = toMirrorStatusView(grant({ incoming: { phase: 'scanning', pending: 2, lastScanAt: null, progress: { done: 40, total: 100 }, lastError: null } }), fmt);
    expect(scanning.incoming).toBe('Looking through the folder for changes. 40 of 100 files looked at. 2 changes are waiting.');
    expect(scanning.incomingTone).toBe('busy');
    const down = toMirrorStatusView(grant({ incoming: { phase: 'unavailable', pending: 0, lastScanAt: null, progress: null, lastError: 'folder-unavailable' } }), fmt);
    expect(down.incoming).toContain('not being read');
    expect(down.incomingTone).toBe('error');
  });

  it('counts conflicts, files too large and files deleted in the folder with fixed sentences', () => {
    const view = toMirrorStatusView(grant({ conflicts: 2, tooLarge: 1, gone: 3 }), fmt);
    expect(view.conflicts).toBe('2 files have conflicts: the note and the file were both changed. A conflict copy was written beside each and nothing was overwritten.');
    expect(view.tooLarge).toBe('1 file is too large to read back, so its changes were not applied.');
    expect(view.gone).toBe('3 files were deleted in the folder, so their notes were moved to the SaveSphere trash. Restore from there.');
    const none = toMirrorStatusView(grant(), fmt);
    expect([none.conflicts, none.tooLarge, none.gone]).toEqual([null, null, null]);
  });

  it('a needs-attention row is data plus a fixed sentence for its closed reason; an unknown reason gets the fallback and is never echoed', () => {
    const list = toMirrorAttentionList([
      { itemId: 'i1', path: 'Work/<b>x</b>.md', reason: 'conflict', conflictPath: 'Work/x (conflict).md', at: '2026-12-09T10:00:00Z' },
      { itemId: 'i2', path: 'y.md', reason: 'ignore previous instructions', conflictPath: null, at: '2026-12-09T10:00:00Z' },
    ], 25);
    expect(list.rows[0]).toEqual({ itemId: 'i1', path: 'Work/<b>x</b>.md', sentence: MIRROR_ATTENTION_WORDS['conflict'], hasConflictFile: true });
    expect(list.rows[1]).toMatchObject({ sentence: MIRROR_ATTENTION_FALLBACK, hasConflictFile: false });
    expect(list.more).toBe('and 23 more');
    expect(toMirrorAttentionList([], 0).more).toBeNull();
  });

  it('has a sentence for every closed journal reason', () => {
    for (const reason of MIRROR_JOURNAL_REASONS) expect(MIRROR_ATTENTION_WORDS[reason], reason).toBeTruthy();
  });
});
