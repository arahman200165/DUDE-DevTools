import { NOT_CONFIRMED, NEEDS_GOOGLE, mapSharingError } from './sharing-errors';
import { createHubWebSharing } from './sharing.adapter';

const apiError = (status: number, code: string, reason?: string) => Object.assign(new Error('hub says'), { name: 'HubApiError', status, code, reason });

function harness(client: Record<string, unknown>, passwords: Array<string | null> = []) {
  const asked: Array<string | undefined> = [];
  const gateway = createHubWebSharing({
    loadApiClient: async () => ({ createHubClient: () => client }) as never,
    requestStepUp: async (message) => (asked.push(message), passwords.shift() ?? null),
  });
  return { gateway, asked };
}

describe('hub web sharing', () => {
  const invite = { email: 'a@example.com', shareId: 's1' };

  it('asks for the password on step-up-required, then retries once', async () => {
    let tries = 0;
    const { gateway, asked } = harness({
      saveSphereInviteGuest: async () => (tries++ === 0 ? Promise.reject(apiError(403, 'step-up-required')) : { link: 'x' }),
      stepUp: async () => ({ csrfToken: undefined }),
    }, ['pw']);
    await expect(gateway.invite(invite)).resolves.toEqual({ link: 'x' });
    expect(asked).toHaveLength(1);
    expect(tries).toBe(2);
  });

  it('asks on every change that can give more access, and repeats it', async () => {
    const methods = ['saveSphereUpdateSharingSettings', 'saveSphereSetSharingPaused', 'saveSphereCreateShare', 'saveSphereUpdateShare', 'saveSphereAddShareMembers', 'saveSphereTreatAsMine'];
    const calls = new Map<string, number>();
    const client = Object.fromEntries(methods.map((name) => [name, async () => {
      calls.set(name, (calls.get(name) ?? 0) + 1);
      return calls.get(name) === 1 ? Promise.reject(apiError(403, 'step-up-required')) : { state: {} };
    }]));
    const { gateway, asked } = harness({ ...client, stepUp: async () => ({ csrfToken: undefined }) }, methods.map(() => 'pw'));
    await gateway.setEnabled(true);
    await gateway.setPaused(false);
    await gateway.createShare({ target: { kind: 'item', id: 'i' }, capabilities: [] });
    await gateway.updateShare('s1', { basedOnRevision: 1 });
    await gateway.addMember('s1', 'g1');
    await gateway.treatAsMine({ kind: 'item', itemId: 'i' });
    expect(asked).toHaveLength(methods.length);
    expect([...calls.values()]).toEqual(methods.map(() => 2));
  });

  it('creates nothing when the prompt is cancelled', async () => {
    const { gateway } = harness({ saveSphereCreatePublicLink: async () => Promise.reject(apiError(403, 'step-up-required')) }, [null]);
    await expect(gateway.createLink({ target: { kind: 'item', id: 'i' } })).rejects.toMatchObject({ message: NOT_CONFIRMED });
  });

  it('words a missing Google sign-in as a setup step, not an outage', () => {
    expect(mapSharingError(apiError(503, 'oidc-unavailable')).message).toBe(NEEDS_GOOGLE);
  });

  it('counts only what a share can reach', async () => {
    const row = (type: string, trashedAt: string | null = null) => ({ item: { type, title: type, trashedAt } });
    const pages = [
      { rows: [row('note'), row('journal'), row('flashcard')], nextCursor: 'c', truncated: false },
      { rows: [row('note'), row('note', '2029-01-01')], nextCursor: null, truncated: false },
    ];
    const { gateway } = harness({ saveSphereEvaluateSavedSearch: async () => pages.shift() });
    await expect(gateway.preview({ kind: 'saved-search', id: 'q' })).resolves.toEqual({ count: 2, more: false, titles: ['note', 'note'] });
    await expect(gateway.preview({ kind: 'item', id: 'i' })).resolves.toBeNull();
  });
});
