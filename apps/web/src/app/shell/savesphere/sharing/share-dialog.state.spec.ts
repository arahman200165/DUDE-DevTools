import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { BAD_PASSWORD, PublicLinksState } from './public-links.state';
import { SAVE_FIRST, ShareDialogState } from './share-dialog.state';
import type { ShareSubject } from './share-model';
import { fakeShare, fakeSharing } from './testing/fake-sharing';

const subject: ShareSubject = { name: 'Plan', options: [{ label: 'This item', target: { kind: 'item', id: 'i1' } }] };

describe('ShareDialogState', () => {
  it('starts a new share as Viewer with the Hub AI default and lists linked items', async () => {
    const state = new ShareDialogState(fakeSharing().gateway, subject);
    await state.load();
    expect(state.draft().capabilities).toEqual(['download', 'search', 'aiText']);
    expect(state.draft().aiPolicy).toBe('read');
    expect(state.includeRows().map((r) => r.itemId)).toEqual(['i2']);
  });

  it('keeps an included item that is no longer linked so it can be unticked', async () => {
    const fake = fakeSharing();
    fake.setShares([fakeShare({ includedItemIds: ['gone'] })]);
    const state = new ShareDialogState(fake.gateway, subject);
    await state.load();
    expect(state.includeRows().map((r) => r.title)).toEqual(['Linked', 'Elsewhere']);
  });

  it('makes the share before the first invite and shows the link once', async () => {
    const fake = fakeSharing();
    const state = new ShareDialogState(fake.gateway, subject);
    await state.load();
    state.toggleIncluded('i2', true);
    expect(await state.invite(' a@example.com ', '')).toBe(true);
    expect(fake.calls.map((c) => c[0])).toEqual(['createShare', 'invite']);
    expect(fake.calls[0]![1]).toMatchObject({ includedItemIds: ['i2'], expiresAt: null });
    expect(fake.calls[1]![1]).toEqual({ email: 'a@example.com', shareId: 's1' });
    expect(state.inviteLink()?.link).toContain('#invite=');
    expect(state.inviteLink()?.delivery).toContain('Copy the link');
    state.select(null);
    expect(state.inviteLink()).toBeNull();
  });

  it('records and withdraws the consent to email invites', async () => {
    const fake = fakeSharing();
    const state = new ShareDialogState(fake.gateway, subject);
    await state.load();
    await state.setInviteMail('g1');
    expect(state.inviteMail()?.accountId).toBe('g1');
    await state.setInviteMail(null);
    expect(fake.calls).toEqual([['setInviteMail', 'g1'], ['setInviteMail', null]]);
  });

  it('does not invite into a share with unsaved changes', async () => {
    const fake = fakeSharing();
    fake.setShares([fakeShare()]);
    const state = new ShareDialogState(fake.gateway, subject);
    await state.load();
    state.toggleCapability('comment', true);
    expect(await state.invite('a@example.com', '')).toBe(false);
    expect(state.message()?.text).toBe(SAVE_FIRST);
    expect(fake.calls).toEqual([]);
  });

  it('updates at the revision read, and says when the share changed elsewhere', async () => {
    const fake = fakeSharing({ updateShare: async () => Promise.reject(new SaveSphereError('conflict', 'changed', 'stale-revision')) });
    fake.setShares([fakeShare()]);
    const state = new ShareDialogState(fake.gateway, subject);
    await state.load();
    state.toggleCapability('comment', true);
    await state.save();
    expect(state.message()).toEqual({ kind: 'error', text: 'changed' });
    expect(state.dirty()).toBe(false);
  });

  it('ends a share', async () => {
    const fake = fakeSharing();
    fake.setShares([fakeShare()]);
    const state = new ShareDialogState(fake.gateway, subject);
    await state.load();
    await state.stopSharing();
    expect(fake.calls).toEqual([['revokeShare', 's1']]);
    expect(state.share()).toBeNull();
  });
});

describe('PublicLinksState', () => {
  it('strips photo metadata by default, expires in 30 days and joins the address', async () => {
    const fake = fakeSharing();
    const state = new PublicLinksState(fake.gateway, subject.options[0]!.target, 'https://hub.example');
    await state.load();
    await state.create();
    expect(fake.calls[0]![1]).toEqual({ target: { kind: 'item', id: 'i1' }, includedItemIds: [], expiresInDays: 30, viewLimit: null, stripMetadata: true, hideDownloads: false });
    expect(state.created()).toBe('https://hub.example/s/#secret');
  });

  it('refuses a short password without a request', async () => {
    const fake = fakeSharing();
    const state = new PublicLinksState(fake.gateway, subject.options[0]!.target, '');
    state.patch({ password: 'short' });
    await state.create();
    expect(state.message()?.text).toBe(BAD_PASSWORD);
    expect(fake.calls).toEqual([]);
  });
});
