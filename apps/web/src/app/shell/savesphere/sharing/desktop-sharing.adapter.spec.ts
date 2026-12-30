import { describe, expect, it, vi } from 'vitest';
import type { DesktopOwnerBridge, DesktopSaveSphereBridge } from '@dude-devtools/contracts/shared/models/platform-bridge.model';
import { createDesktopComments } from '../comments/desktop-comments.adapter';
import { DESKTOP_SIGN_IN, createDesktopSharing, type DesktopSharingOptions } from './desktop-sharing.adapter';
import { createReplicaShareMarks } from './share-marks.source';

const ok = (result: unknown) => ({ ok: true as const, result });
const no = (code: string) => ({ ok: false as const, error: { code, message: 'Hub text' } });

function setup(answers: Array<ReturnType<typeof ok> | ReturnType<typeof no>>, options: Partial<DesktopSharingOptions> = {}) {
  const call = vi.fn(async () => answers.shift() ?? no('failed'));
  const stepUp = vi.fn(async (password: string) => (password === 'right' ? ok({ ok: true, until: 'x' }) : no('wrong-password')));
  const requestStepUp = vi.fn(async () => 'right' as string | null);
  const changed = vi.fn();
  const gateway = createDesktopSharing({
    owner: () => ({ call, stepUp }) as unknown as DesktopOwnerBridge,
    localItem: async () => null,
    hubUrl: async () => 'https://hub.example:8443/',
    requestStepUp,
    changed,
    ...options,
  });
  return { gateway, call, stepUp, requestStepUp, changed };
}

describe('desktop sharing over the owner bridge', () => {
  it('says signed out, offline and a stale share in fixed sentences', async () => {
    const { gateway, changed } = setup([no('signed-out'), no('offline'), no('revision-conflict')]);
    await expect(gateway.state()).rejects.toMatchObject({ kind: 'unauthorized', message: DESKTOP_SIGN_IN });
    await expect(gateway.state()).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(gateway.updateShare('s1', { basedOnRevision: 1 })).rejects.toMatchObject({ reason: 'stale-revision' });
    expect(changed).not.toHaveBeenCalled();
  });

  it('asks for the password again after a wrong one, then repeats the call', async () => {
    const { gateway, call, requestStepUp, changed } = setup([no('step-up-required'), ok({ link: 'https://x/#t' })]);
    requestStepUp.mockResolvedValueOnce('wrong');
    await expect(gateway.invite({ email: 'a@b.co', shareId: 's1' })).resolves.toMatchObject({ link: 'https://x/#t' });
    expect(requestStepUp).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('asks on every change that can give more access, and repeats it', async () => {
    const writes = 6;
    const { gateway, call, requestStepUp } = setup(Array.from({ length: writes }, () => [no('step-up-required'), ok({ state: {} })]).flat());
    await gateway.setEnabled(true);
    await gateway.setPaused(false);
    await gateway.createShare({ target: { kind: 'item', id: 'n1' }, capabilities: [] });
    await gateway.updateShare('s1', { basedOnRevision: 1 });
    await gateway.addMember('s1', 'g1');
    await gateway.treatAsMine({ kind: 'item', itemId: 'n1' });
    expect(requestStepUp).toHaveBeenCalledTimes(writes);
    expect(call).toHaveBeenCalledTimes(writes * 2);
  });

  it('creates nothing when the prompt is cancelled', async () => {
    const { gateway, call, requestStepUp } = setup([no('step-up-required')]);
    requestStepUp.mockResolvedValue(null);
    await expect(gateway.createLink({ target: { kind: 'item', id: 'n1' } })).rejects.toMatchObject({ reason: 'step-up-required' });
    expect(call).toHaveBeenCalledOnce();
  });

  it('completes a public link with the Hub address when the Hub has no public one', async () => {
    const { gateway } = setup([ok({ path: '/s/#t', url: null }), ok({ path: '/s/#t', url: 'https://public.example/s/#t' })]);
    expect((await gateway.createLink({ target: { kind: 'item', id: 'n1' } })).url).toBe('https://hub.example:8443/s/#t');
    expect((await gateway.createLink({ target: { kind: 'item', id: 'n1' } })).url).toBe('https://public.example/s/#t');
  });
});

describe('desktop share marks and comments from the local copy', () => {
  const mark = (kind: string, id: string, patch: object = {}) => ({ kind, id, people: true, link: false, via: ['notebook'], tasksOnly: false, guestCreated: false, guestWritten: false, ...patch });

  it('builds the overview and item marks from the replica marks', async () => {
    const marks: Record<string, unknown[]> = {
      collection: [mark('collection', 'c1'), mark('collection', 'c2', { people: false, guestCreated: true })],
      view: [mark('view', 'v1')],
      'saved-search': [],
      item: [mark('item', 'n1'), mark('item', 'n2', { people: false })],
    };
    const source = createReplicaShareMarks(() => ({ listShareMarks: async ({ kind }: { kind: string }) => ok({ marks: marks[kind] }) }) as unknown as DesktopSaveSphereBridge);
    const overview = await source.overview();
    expect(overview.notebooks).toEqual([{ notebookId: 'c1', people: true, link: false, tasksOnly: false }]);
    expect(overview.guestNotebooks).toEqual([{ notebookId: 'c2', name: '' }]);
    expect(overview.targets).toEqual([{ target: { kind: 'view', id: 'v1' }, name: '' }]);
    expect((await source.marks(['n1', 'n2'])).items.map((m) => m.itemId)).toEqual(['n1']);
  });

  it('returns the written thread, and fixed sentences for a refusal', async () => {
    const bridge = {
      createComment: async () => ok({ thread: { id: 't1' } }),
      replyToComment: async () => no('limit'),
      deleteComment: async () => ok({ thread: null }),
    } as unknown as DesktopSaveSphereBridge;
    const comments = createDesktopComments(() => bridge);
    await expect(comments.create('n1', { kind: 'item' }, 'Hi')).resolves.toEqual({ id: 't1' });
    await expect(comments.reply('n1', 't1', 'Hi')).rejects.toMatchObject({ message: 'This item has as many comments as it can hold.' });
    await expect(comments.remove('n1', 'c1')).resolves.toBeNull();
    await expect(comments.list('n1')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
