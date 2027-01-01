import { describe, expect, it } from 'vitest';
import {
  isConcurrentOwnerCall, OWNER_BRIDGE_OPS, OWNER_FAILURE_CODES, OWNER_FAILURE_MESSAGES, OWNER_PARAMS_MAX_BYTES, ownerFailureOfRpcCode, ownerResultProblem, ownerRpcCode, parseOwnerCall,
} from './owner-bridge.js';
import { AGENT_METHODS } from './agent-protocol.js';

const ID = '0197c9a0-0000-7000-8000-000000000001';
const ID2 = '0197c9a0-0000-7000-8000-000000000002';

/** The whole allowlist. A new owner call is a new line here, on purpose: it widens what the renderer can ask the Hub with the owner's session. */
const ALLOWED = [
  'sharing.state', 'sharing.update', 'sharing.pause', 'sharing.overview', 'sharing.marks', 'sharing.treatAsMine', 'sharing.inviteMail', 'sharing.setInviteMail',
  'shares.list', 'shares.get', 'shares.create', 'shares.update', 'shares.revoke', 'shares.candidates', 'shares.addMembers', 'shares.removeMember', 'shares.addItems', 'shares.removeItem',
  'presets.list', 'presets.create', 'presets.update', 'presets.delete',
  'guests.list', 'guests.invite', 'guests.revokeInvite', 'guests.revoke', 'guests.sessions', 'guests.revokeSessions', 'guests.revokeSession',
  'views.evaluate', 'savedSearches.evaluate',
  'links.candidates', 'links.list', 'links.get', 'links.create', 'links.update', 'links.revoke', 'links.access',
  'comments.threads', 'comments.create', 'comments.reply', 'comments.setResolved', 'comments.edit', 'comments.delete',
  'export.preview', 'export.start', 'export.jobs', 'export.job', 'export.delete', 'import.preview', 'import.start', 'import.jobs', 'import.job',
  'copilot.preview', 'copilot.ask', 'copilot.threads', 'copilot.thread', 'copilot.deleteThread', 'copilot.deleteAllThreads',
  'summaries.preview', 'summaries.create', 'summaries.get', 'summaries.delete', 'related.list',
  'suggestions.get', 'suggestions.accept', 'suggestions.reject', 'suggestions.undo', 'suggestions.organize', 'suggestions.duplicates', 'pins.set', 'pins.remove',
  'tags.rename', 'tags.merge', 'collections.reorder', 'attachments.trash', 'attachments.restore',
  'types.list', 'types.create', 'types.update', 'types.delete', 'types.reorder', 'types.movePreview', 'types.move',
  'properties.list', 'properties.create', 'properties.update', 'properties.delete', 'properties.reorder', 'properties.kindChangePreview', 'properties.kindChange',
  'views.list', 'views.create', 'views.update', 'views.delete', 'views.reorder',
  'items.create', 'reminders.settings', 'reminders.updateSettings', 'reminders.reschedule',
  'cards.makePreview', 'cards.make', 'cards.resetPreview', 'cards.reset', 'cards.resetUndo', 'cards.settings', 'cards.updateSettings',
  'pdfExport.start', 'pdfExport.get',
  'audit.imageLinksUpgraded',
];

describe('the desktop owner bridge allowlist', () => {
  it('is exactly this list, and the two Agent methods are in the Agent allowlist', () => {
    expect(Object.keys(OWNER_BRIDGE_OPS)).toEqual(ALLOWED);
    expect(AGENT_METHODS).toContain('hub.owner.call');
    expect(AGENT_METHODS).toContain('hub.owner.stepUp');
    expect(AGENT_METHODS).toContain('hub.owner.exportPiece');
    expect(AGENT_METHODS).toContain('hub.owner.importUploadPiece');
  });

  it('takes a closed object for every op (no extra key gets through)', () => {
    for (const name of ALLOWED) expect(parseOwnerCall(name, { sneaky: 1 }), name).toEqual({ ok: false, code: 'invalid' });
  });

  it('accepts the good shapes and returns a plain copy without undefined members', () => {
    expect(parseOwnerCall('sharing.state', {})).toEqual({ ok: true, op: 'sharing.state', params: {} });
    expect(parseOwnerCall('shares.list', { targetId: ID, guestId: undefined })).toEqual({ ok: true, op: 'shares.list', params: { targetId: ID } });
    expect(parseOwnerCall('comments.reply', { itemId: ID, threadId: ID2, text: 'hi' })).toMatchObject({ ok: true });
    expect(parseOwnerCall('guests.invite', { body: { email: 'a@b.co', shareId: ID } })).toMatchObject({ ok: true });
  });

  it('refuses unknown ops, prototype names, non-plain data, bad ids and oversize payloads', () => {
    for (const name of ['sharing.nope', 'constructor', '__proto__', 'toString', 5, undefined]) expect(parseOwnerCall(name, {}).ok).toBe(false);
    for (const params of [null, undefined, [], 'x', new Date(), Object.create({ shareId: ID }), JSON.parse(`{"shareId":"${ID}","__proto__":{"a":1}}`), { shareId: '../x' }, { shareId: ID, extra: true }]) {
      expect(parseOwnerCall('shares.get', params)).toEqual({ ok: false, code: 'invalid' });
    }
    expect(parseOwnerCall('comments.reply', { itemId: ID, threadId: ID2, text: 'x'.repeat(10_001) })).toEqual({ ok: false, code: 'invalid' });
    expect(parseOwnerCall('comments.reply', { itemId: ID, threadId: ID2, text: 'x'.repeat(OWNER_PARAMS_MAX_BYTES) })).toEqual({ ok: false, code: 'too-large' });
  });

  it('takes the authoring calls only in their Hub shapes, and a merge only with its intent named', () => {
    expect(parseOwnerCall('tags.merge', { id: ID, body: { targetId: ID2 }, confirm: true })).toMatchObject({ ok: true });
    expect(parseOwnerCall('collections.reorder', { body: { parentId: null, orderedIds: [ID, ID2] } })).toMatchObject({ ok: true });
    for (const [name, params] of [
      ['tags.merge', { id: ID, body: { targetId: ID2 } }], ['tags.merge', { id: ID, body: { targetId: '../x' }, confirm: true }], ['tags.rename', { id: 'local:a', body: { name: 'b' } }],
      ['tags.rename', { id: ID, body: { name: '' } }], ['collections.reorder', { body: { parentId: null, orderedIds: ['../x'] } }], ['attachments.trash', { id: ID }], ['attachments.restore', { id: ID, attachmentId: ID2, purge: true }],
    ] as const) expect(parseOwnerCall(name, params), `${name} ${JSON.stringify(params)}`).toEqual({ ok: false, code: 'invalid' });
    expect(isConcurrentOwnerCall({ method: 'savesphere.attach.piece' })).toBe(true);
  });

  it('checks an answer against the op schema', () => {
    expect(ownerResultProblem('sharing.state', { enabled: true, paused: false, aiGuestDefault: 'read' })).toBeNull();
    expect(ownerResultProblem('sharing.state', { enabled: true, paused: false, aiGuestDefault: 'read', token: 'x' })).toBe('failed');
    expect(ownerResultProblem('sharing.state', null)).toBe('failed');
  });

  it('answers a refused export or import as a closed reason only', () => {
    expect(ownerResultProblem('export.start', { refused: 'export-limit' })).toBeNull();
    expect(ownerResultProblem('import.preview', { refused: 'manifest-tampered' })).toBeNull();
    expect(ownerResultProblem('export.start', { refused: 'anything else' })).toBe('failed');
    expect(ownerResultProblem('export.start', { refused: 'export-limit', detail: 'x' })).toBe('failed');
    expect(parseOwnerCall('export.preview', { body: { notebookId: ID } })).toMatchObject({ ok: true });
    expect(parseOwnerCall('export.start', { body: {} })).toEqual({ ok: false, code: 'invalid' });
  });

  it('takes the Copilot, summary and suggestion calls only in their Hub shapes, and refusals only as closed reasons', () => {
    expect(parseOwnerCall('copilot.ask', { question: 'what?', scope: { onlyItemId: ID } })).toMatchObject({ ok: true });
    expect(parseOwnerCall('suggestions.accept', { id: ID, body: {} })).toMatchObject({ ok: true });
    for (const [name, params] of [
      ['copilot.ask', { question: 'x'.repeat(2001) }], ['copilot.ask', { question: 'q', scope: { vault: true } }], ['copilot.preview', { question: 'q', allowGeneralKnowledge: true }],
      ['copilot.thread', { id: '../x' }], ['copilot.deleteAllThreads', {}], ['copilot.deleteAllThreads', { confirm: false }], ['summaries.create', { kind: 'vault', id: ID }],
      ['pins.remove', { itemId: ID, field: 'body' }], ['suggestions.accept', { id: ID, body: { path: '/x' } }], ['related.list', { id: ID, headers: {} }],
    ] as const) expect(parseOwnerCall(name, params), `${name} ${JSON.stringify(params)}`).toEqual({ ok: false, code: 'invalid' });
    expect(ownerResultProblem('copilot.ask', { refused: 'spend-cap' })).toBeNull();
    expect(ownerResultProblem('suggestions.accept', { refused: 'stale-proposal' })).toBeNull();
    expect(ownerResultProblem('copilot.ask', { refused: 'the Hub said something' })).toBe('failed');
    expect(ownerResultProblem('copilot.ask', { refused: 'spend-cap', detail: 'x' })).toBe('failed');
    expect(isConcurrentOwnerCall({ id: 1, method: 'hub.owner.call', params: { op: 'copilot.ask' } })).toBe(true);
    for (const frame of [null, { method: 'hub.owner.call', params: { op: 'shares.list' } }, { method: 'store.get', params: { op: 'copilot.ask' } }]) expect(isConcurrentOwnerCall(frame)).toBe(false);
  });

  it('takes the type, property and view calls only in their Hub shapes, an apply only with its preview token', () => {
    expect(parseOwnerCall('types.create', { body: { name: 'Book' } })).toMatchObject({ ok: true });
    expect(parseOwnerCall('properties.create', { body: { typeId: 'builtin:note', name: 'Tasks', kind: 'rollup', config: { relationPropertyId: ID, targetPropertyId: null, aggregate: 'count', reverse: true } } })).toMatchObject({ ok: true });
    expect(parseOwnerCall('types.move', { id: ID, body: { toTypeId: ID2, confirmToken: 't' } })).toMatchObject({ ok: true });
    expect(parseOwnerCall('views.create', { body: { name: 'Board', kind: 'board', query: { filters: [{ conditions: [{ field: 'tags', op: 'has-any', values: ['a'] }] }] } } })).toMatchObject({ ok: true });
    for (const [name, params] of [
      ['types.move', { id: ID, body: { toTypeId: ID2 } }], ['properties.kindChange', { id: ID, body: { kind: 'text' } }], ['types.create', { body: { name: 'Book', builtin: true } }],
      ['types.update', { id: '../x', body: { name: 'a' } }], ['types.delete', { id: ID, force: true }], ['properties.list', { typeId: ID, path: '/x' }], ['properties.create', { body: { typeId: ID, name: 'n', kind: 'script' } }],
      ['properties.update', { id: ID, body: { config: { sql: 'x' } } }], ['views.create', { body: { name: 'v', kind: 'timeline' } }], ['views.delete', { id: ID, purge: true }], ['views.reorder', { body: { orderedIds: ['../x'] } }],
    ] as const) expect(parseOwnerCall(name, params), `${name} ${JSON.stringify(params)}`).toEqual({ ok: false, code: 'invalid' });
    expect(ownerResultProblem('types.move', { refused: 'stale-plan' })).toBeNull();
    expect(ownerResultProblem('types.create', { refused: 'the Hub said something' })).toBe('failed');
    expect(ownerResultProblem('types.create', { refused: 'name-taken', detail: 'x' })).toBe('failed');
  });

  it('takes the study and reminder calls only in their Hub shapes, an apply only with its preview token', () => {
    for (const [name, params] of [
      ['items.create', { body: { type: 'person' } }], ['items.create', { body: { type: 'journal', collectionIds: [ID] } }], ['reminders.updateSettings', { body: { quietHours: null } }],
      ['cards.makePreview', { body: { noteId: ID, deckId: ID2 } }], ['cards.make', { body: { noteId: ID, deckId: ID2, confirmToken: 'abcdefghijklmnopqrstuvwxyz012345' } }], ['cards.updateSettings', { body: { newPerDay: 5 } }],
    ] as const) expect(parseOwnerCall(name, params), `${name} ${JSON.stringify(params)}`).toMatchObject({ ok: true });
    for (const [name, params] of [
      ['items.create', { body: { type: 'vault-login' } }], ['items.create', { body: { type: 'note' } }], ['items.create', { body: { type: 'person', file: {} } }], ['reminders.settings', { body: {} }],
      ['reminders.updateSettings', { body: { secret: 1 } }], ['reminders.reschedule', { body: { kind: 'all' } }], ['cards.makePreview', { body: { noteId: '../x', deckId: ID } }], ['cards.make', { body: { noteId: ID, deckId: ID2 } }],
      ['cards.reset', { body: { deckId: ID } }], ['cards.resetPreview', { body: { deckId: ID, itemId: ID2 } }], ['cards.resetUndo', { body: {} }], ['cards.settings', { path: '/x' }], ['cards.updateSettings', { body: { newPerDay: -1 } }],
    ] as const) expect(parseOwnerCall(name, params), `${name} ${JSON.stringify(params)}`).toEqual({ ok: false, code: 'invalid' });
    expect(ownerResultProblem('cards.reset', { refused: 'stale-plan' })).toBeNull();
    expect(ownerResultProblem('cards.make', { refused: 'the Hub said something' })).toBe('failed');
    expect(AGENT_METHODS).toContain('hub.owner.deckExport');
    expect(isConcurrentOwnerCall({ method: 'hub.owner.deckExport' })).toBe(true);
  });

  it('takes the annotated-copy calls only by ids and a flatten flag (Milestone 1104)', () => {
    expect(parseOwnerCall('pdfExport.start', { itemId: ID, attachmentId: ID2, flatten: false })).toMatchObject({ ok: true });
    expect(parseOwnerCall('pdfExport.get', { id: ID, attachmentId: ID2, jobId: 'job-1' })).toMatchObject({ ok: true });
    for (const [name, params] of [
      ['pdfExport.start', { itemId: ID, attachmentId: ID2 }], ['pdfExport.start', { itemId: ID, attachmentId: '../x', flatten: true }], ['pdfExport.start', { itemId: ID, attachmentId: ID2, flatten: true, path: 'C:/x' }],
      ['pdfExport.get', { id: ID, attachmentId: ID2, jobId: '../x' }], ['pdfExport.get', { id: ID, attachmentId: ID2 }],
    ] as const) expect(parseOwnerCall(name, params), `${name} ${JSON.stringify(params)}`).toEqual({ ok: false, code: 'invalid' });
  });

  it('has a fixed sentence and a round-tripping RPC code for every failure', () => {
    for (const code of OWNER_FAILURE_CODES) {
      expect(OWNER_FAILURE_MESSAGES[code].length).toBeGreaterThan(0);
      expect(ownerFailureOfRpcCode(ownerRpcCode(code))).toBe(code);
    }
    expect(ownerFailureOfRpcCode('owner-bridge-nope')).toBeNull();
    expect(ownerFailureOfRpcCode('internal')).toBeNull();
  });
});
