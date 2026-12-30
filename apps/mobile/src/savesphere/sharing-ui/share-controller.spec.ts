import { HubApiError } from '@dude-devtools/api-client';
import { describe, expect, it, vi } from 'vitest';
import { PHONE_OWNER_MESSAGES, PhoneOwnerError, type PhoneOwnerController } from '../owner/phone-owner';
import { createShareController } from './share-controller';
import { BAD_DATE, BAD_EMAIL, BAD_PASSWORD, BAD_VIEW_LIMIT, SAVE_FIRST, shareOptions } from './share-model';
import { SHARING_MESSAGES, describeSharingError } from './sharing-errors';
import type { SharingPort } from './sharing-port';
import { createSharingController } from './sharing-controller';

const share = (over: Record<string, unknown> = {}) => ({
  id: 's1', target: { kind: 'item', id: 'i1' }, capabilities: ['comment'], aiPolicy: 'read', expiresAt: null, includedItemIds: [], memberGuestIds: [], revision: 1,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', revokedAt: null, ...over,
});
const link = { id: 'l1', target: { kind: 'item', id: 'i1' }, state: 'live' };
const stepUp = (): HubApiError => new HubApiError(403, 'step-up-required', 'hub text that is never shown');

function fakePort(over: Partial<Record<keyof SharingPort, unknown>> = {}): SharingPort {
  const port = {
    state: vi.fn(async () => ({ enabled: true, paused: false, aiGuestDefault: 'excluded' })),
    shares: vi.fn(async () => []),
    presets: vi.fn(async () => []),
    guests: vi.fn(async () => ({ guests: [], invites: [] })),
    inviteMail: vi.fn(async () => ({ accountId: null, accounts: [] })),
    candidates: vi.fn(async () => ({ items: [], unresolved: [], truncated: false })),
    linkCandidates: vi.fn(async () => ({ items: [], unresolved: [], truncated: false })),
    preview: vi.fn(async () => null),
    itemTitle: vi.fn(async () => 'Title'),
    createShare: vi.fn(async (body: Record<string, unknown>) => share(body)),
    updateShare: vi.fn(async (_id: string, body: Record<string, unknown>) => share({ ...body, revision: 2 })),
    links: vi.fn(async () => [link]),
    invite: vi.fn(async () => ({ invite: { email: 'a@b.c' }, link: 'https://hub/invite#one', email: { status: 'not-configured' } })),
    createLink: vi.fn(async () => ({ path: '/s/#tok', url: null, link })),
    revokeLink: vi.fn(async () => undefined),
    allShares: vi.fn(async () => [share()]),
    allLinks: vi.fn(async () => [link]),
    overview: vi.fn(async () => ({ targets: [], notebooks: [], guestNotebooks: [], guestTags: [], activity: [] })),
    setPaused: vi.fn(async () => undefined),
    revokeSessions: vi.fn(async () => undefined),
    ...over,
  };
  return port as unknown as SharingPort;
}

function fakeOwner(stepUpOk = true): Pick<PhoneOwnerController, 'stepUp' | 'view' | 'origin'> & { stepUp: ReturnType<typeof vi.fn> } {
  return {
    stepUp: vi.fn(async () => stepUpOk),
    view: () => ({ state: 'signed-in', biometrics: true, busy: false, credentialExpiresAt: null, steppedUpUntil: null, message: stepUpOk ? null : PHONE_OWNER_MESSAGES.password }),
    origin: () => 'https://hub.example.net/',
  };
}

const options = shareOptions('item', 'i1');

describe('the Share screen state', () => {
  it('starts a new share from the Hub default AI policy and creates it with the draft', async () => {
    const port = fakePort();
    const controller = createShareController(port, fakeOwner(), options);
    await controller.load();
    expect(controller.state().status).toBe('ready');
    expect(controller.state().draft.aiPolicy).toBe('excluded');
    controller.toggleCapability('edit', true);
    await controller.save();
    expect(port.createShare).toHaveBeenCalledWith(expect.objectContaining({ target: { kind: 'item', id: 'i1' }, expiresAt: null, aiPolicy: 'excluded' }));
    expect(controller.state().notice?.text).toBe('Share saved.');
  });

  it('refuses a past date and a bad address without calling the Hub, and asks to save before inviting', async () => {
    const port = fakePort({ shares: vi.fn(async () => [share()]) });
    const controller = createShareController(port, fakeOwner(), options);
    await controller.load();
    controller.patch({ expiry: 'date', date: '2000-01-01' });
    await controller.save();
    expect(controller.state().notice?.text).toBe(BAD_DATE);
    await controller.invite('nobody', '');
    expect(controller.state().notice?.text).toBe(BAD_EMAIL);
    await controller.invite('a@b.c', '');
    expect(controller.state().notice?.text).toBe(SAVE_FIRST);
    expect(port.updateShare).not.toHaveBeenCalled();
    expect(port.invite).not.toHaveBeenCalled();
  });

  it('asks for the password on a step-up refusal and then finishes the same invite; the password is never in the state', async () => {
    const invite = vi.fn().mockRejectedValueOnce(stepUp()).mockResolvedValue({ invite: { email: 'a@b.c' }, link: 'https://hub/invite#one', email: { status: 'sent' } });
    const owner = fakeOwner();
    const controller = createShareController(fakePort({ shares: vi.fn(async () => [share()]), invite }), owner, options);
    await controller.load();
    await controller.invite('a@b.c', '');
    expect(controller.state().passwordAsked).toBe(true);
    expect(controller.state().notice?.text).toBe(SHARING_MESSAGES.stepUp);
    await controller.confirmPassword('correct horse');
    expect(owner.stepUp).toHaveBeenCalledWith('correct horse');
    expect(controller.state().inviteLink?.link).toBe('https://hub/invite#one');
    expect(controller.state().passwordAsked).toBe(false);
    expect(JSON.stringify(controller.state())).not.toContain('correct horse');
  });

  it('asks before a share is made or widened, then sends what was filled in', async () => {
    const createShare = vi.fn().mockRejectedValueOnce(stepUp()).mockImplementation(async (body: Record<string, unknown>) => share(body));
    const updateShare = vi.fn().mockRejectedValueOnce(stepUp()).mockImplementation(async (_id: string, body: Record<string, unknown>) => share({ ...body, revision: 2 }));
    const addMember = vi.fn().mockRejectedValueOnce(stepUp()).mockResolvedValue(undefined);
    const shares: Array<ReturnType<typeof share>> = [];
    const controller = createShareController(fakePort({ shares: vi.fn(async () => shares), createShare, updateShare, addMember }), fakeOwner(), options);
    await controller.load();

    controller.toggleCapability('edit', true);
    const filled = controller.state().draft;
    await controller.save();
    expect(controller.state().passwordAsked).toBe(true);
    expect(controller.state().draft).toEqual(filled);
    await controller.confirmPassword('correct horse');
    expect(createShare).toHaveBeenLastCalledWith(expect.objectContaining({ capabilities: filled.capabilities }));
    expect(controller.state().notice?.text).toBe('Share saved.');

    controller.toggleCapability('move', true);
    await controller.save();
    expect(controller.state().passwordAsked).toBe(true);
    await controller.confirmPassword('correct horse');
    expect(updateShare).toHaveBeenCalledTimes(2);

    await controller.addGuest('g1');
    expect(controller.state().passwordAsked).toBe(true);
    await controller.confirmPassword('correct horse');
    expect(addMember).toHaveBeenCalledTimes(2);
  });

  it('keeps the prompt after a wrong password and forgets the action when cancelled', async () => {
    const createLink = vi.fn().mockRejectedValue(stepUp());
    const controller = createShareController(fakePort({ createLink }), fakeOwner(false), options);
    await controller.load();
    await controller.createLink();
    await controller.confirmPassword('nope');
    expect(controller.state().passwordAsked).toBe(true);
    expect(controller.state().notice?.text).toBe(PHONE_OWNER_MESSAGES.password);
    controller.cancelPassword();
    await controller.confirmPassword('nope');
    expect(createLink).toHaveBeenCalledTimes(1);
  });

  it('completes a path-only public link with the paired Hub address, with the form defaults', async () => {
    const port = fakePort();
    const controller = createShareController(port, fakeOwner(), options);
    await controller.load();
    await controller.loadLinks();
    controller.patchForm({ password: 'short' });
    await controller.createLink();
    expect(controller.state().notice?.text).toBe(BAD_PASSWORD);
    controller.patchForm({ password: '', viewLimit: '0' });
    await controller.createLink();
    expect(controller.state().notice?.text).toBe(BAD_VIEW_LIMIT);
    controller.patchForm({ viewLimit: '' });
    await controller.createLink();
    expect(port.createLink).toHaveBeenCalledWith({ target: { kind: 'item', id: 'i1' }, includedItemIds: [], expiresInDays: 30, viewLimit: null, stripMetadata: true, hideDownloads: false });
    expect(controller.state().created).toBe('https://hub.example.net/s/#tok');
    await controller.revokeLink('l1');
    expect(controller.state().created).toBeNull();
  });

  it('shows a signed-out phone the fixed sentence and offers the password', async () => {
    const controller = createShareController(fakePort({ state: vi.fn(async () => { throw new PhoneOwnerError(PHONE_OWNER_MESSAGES.again); }) }), fakeOwner(), options);
    await controller.load();
    expect(controller.state().status).toBe('error');
    expect(controller.state().passwordAsked).toBe(true);
    expect(controller.state().notice?.text).toBe(PHONE_OWNER_MESSAGES.again);
  });
});

describe('the Sharing screen state', () => {
  it('reads back after a change and keeps what was on screen when a change fails', async () => {
    const setPaused = vi.fn().mockRejectedValueOnce(new Error('socket')).mockResolvedValue(undefined);
    const port = fakePort({ setPaused });
    const controller = createSharingController(port, fakeOwner());
    await controller.load();
    await controller.setPaused(true);
    expect(controller.state().notice).toEqual({ kind: 'error', text: SHARING_MESSAGES.offline });
    expect(controller.state().status).toBe('ready');
    await controller.setPaused(true);
    expect(port.allShares).toHaveBeenCalledTimes(2);
    expect(controller.state().notice?.text).toContain('paused');
    expect(controller.guestLabel('gone')).toBe('Someone removed');
  });
});

describe('sharing refusals', () => {
  it('are fixed sentences and never the Hub text', () => {
    for (const status of [400, 403, 404, 409, 429, 500]) expect(describeSharingError(new HubApiError(status, 'x', 'SECRET')).message).not.toContain('SECRET');
    expect(describeSharingError(new HubApiError(409, 'conflict', 'SECRET', 'stale-revision'))).toMatchObject({ stale: true, message: SHARING_MESSAGES.stale });
    expect(describeSharingError(new HubApiError(503, 'oidc-unavailable', 'SECRET')).message).toBe(SHARING_MESSAGES.google);
    expect(describeSharingError(new PhoneOwnerError(PHONE_OWNER_MESSAGES.notConnected)).passwordNeeded).toBe(false);
    expect(describeSharingError(new TypeError('SECRET')).message).toBe(SHARING_MESSAGES.offline);
  });
});
