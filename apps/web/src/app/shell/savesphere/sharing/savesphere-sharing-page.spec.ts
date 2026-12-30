import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereSharingPage } from './savesphere-sharing-page';
import { SAVESPHERE_SHARING } from './sharing.token';
import { fakeShare, fakeSharing } from './testing/fake-sharing';

const guest = { guestId: 'g1', email: 'friend@example.com', displayName: 'Friend', state: 'bound' as const, createdAt: '2029-01-01T00:00:00.000Z', boundAt: null, lastSeenAt: '2029-01-02T00:00:00.000Z', revokedAt: null, liveSessions: 1, shareIds: ['s1'] };

async function page() {
  const setPaused = vi.fn(async (paused: boolean) => ({ enabled: true, paused, aiGuestDefault: 'read' as const }));
  const fake = fakeSharing({
    setPaused,
    guests: async () => ({ guests: [guest], invites: [] }),
    overview: async () => ({ targets: [{ target: { kind: 'item', id: 'i1' }, name: 'Trip plan' }], notebooks: [], guestNotebooks: [], guestTags: [{ tagId: 't1', name: 'beach' }], activity: [{ guestId: 'g1', itemId: 'i1', collectionId: null, name: 'Trip plan', at: '2029-01-02T00:00:00.000Z', actions: ['comment', 'edit'] }] }),
    sessions: async () => [{ sessionId: 'abc', createdAt: '2029-01-01T00:00:00.000Z', lastActiveAt: '2029-01-02T00:00:00.000Z', expiresAt: '2029-02-01T00:00:00.000Z', userAgent: 'Firefox', ip: null }],
  });
  fake.setShares([fakeShare({ memberGuestIds: ['g1'] })]);
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_SHARING, useValue: fake.gateway }] });
  const fixture = TestBed.createComponent(SaveSphereSharingPage);
  const el = fixture.nativeElement as HTMLElement;
  await settle(fixture);
  return { fixture, el, fake, setPaused };
}

async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }
}

const button = (root: Element, label: string): HTMLButtonElement => [...root.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!;

describe('the Sharing screen', () => {
  it('lists shares, guests and names guests added', async () => {
    const { el } = await page();
    expect(el.querySelector('[data-testid="sharing-share"]')!.textContent).toContain('Trip plan');
    expect(el.querySelector('[data-testid="sharing-share"]')!.textContent).toContain('Friend');
    expect(el.querySelector('[data-testid="sharing-guest"]')!.textContent).toContain('1 share, 1 session');
    expect(el.querySelector('[data-testid="sharing-guest-name"]')!.textContent).toContain('#beach');
    expect(el.querySelector('[data-testid="sharing-activity"]')!.textContent!.replace(/\s+/g, ' ')).toContain('Friend commented, edited Trip plan');
  });

  it('takes access away only on the second press (the confirmation boundary)', async () => {
    const { el, fixture, fake, setPaused } = await page();
    const row = (id: string) => el.querySelector(`[data-testid="${id}"]`)!;
    button(row('sharing-switch'), 'Pause all sharing').click();
    button(row('sharing-share'), 'Stop sharing').click();
    button(row('sharing-guest'), 'Remove guest').click();
    button(row('sharing-guest'), 'Sign out').click();
    await settle(fixture);
    expect(setPaused).not.toHaveBeenCalled();
    expect(fake.calls).toEqual([]);
    button(row('sharing-guest'), 'Remove guest').click();
    await settle(fixture);
    button(row('sharing-share'), 'Stop sharing').click();
    await settle(fixture);
    button(row('sharing-switch'), 'Pause all sharing').click();
    await settle(fixture);
    expect(fake.calls).toEqual([['removeGuest', 'g1'], ['revokeShare', 's1']]);
    expect(setPaused).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('shows a guest sessions and signs one out', async () => {
    const { el, fixture, fake } = await page();
    button(el.querySelector('[data-testid="sharing-guest"]')!, 'Sessions').click();
    await settle(fixture);
    const session = el.querySelector('[data-testid="sharing-session"]')!;
    expect(session.textContent).toContain('Firefox');
    button(session, 'End session').click();
    await settle(fixture);
    button(el.querySelector('[data-testid="sharing-session"]')!, 'End session').click();
    await settle(fixture);
    expect(fake.calls).toEqual([['revokeSession', 'abc']]);
  });
});
