import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveSphereError } from '../../../core/savesphere/savesphere.port';
import { SAVESPHERE_RESURFACE_PORT } from './resurface.token';
import { SaveSphereResurfaceStore } from './resurface.store';
import { createUnavailableResurface } from './resurface.adapter';
import { createDesktopResurface } from './desktop-resurface.adapter';
import { SaveSphereResurfacedPanel } from './savesphere-resurfaced-panel';
import { SaveSphereResurfacedPage } from './savesphere-resurfaced-page';
import { TASKS_ENVIRONMENT } from '../tasks/tasks.token';
import { ID_A, ID_B, SETTINGS, createFakeResurfacePort, response } from './testing/resurface-fixtures';

const flush = async (fixture: { detectChanges(): void; whenStable(): Promise<void> }): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await fixture.whenStable();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  }
};
const q = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);
const NOW = new Date(2026, 11, 17, 12, 0, 0);

function setup(port: ReturnType<typeof createFakeResurfacePort> | ReturnType<typeof createUnavailableResurface>) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SAVESPHERE_RESURFACE_PORT, useValue: port }, { provide: TASKS_ENVIRONMENT, useValue: { now: () => NOW, timeZone: 'UTC' } }] });
}

describe('the Resurfaced Home panel', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('groups the items by rule with the reason, a title as data, and a Review list link', async () => {
    const port = createFakeResurfacePort();
    setup(port);
    const fixture = TestBed.createComponent(SaveSphereResurfacedPanel);
    await flush(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(port.list).toHaveBeenCalledWith('home');
    expect(q(el, 'savesphere-resurface-group-reminders')?.textContent).toContain('Pay rent');
    expect(q(el, 'savesphere-resurface-group-stale')?.textContent).toContain('Not changed in 60 days');
    expect(q(el, 'savesphere-resurfaced-review-link')?.getAttribute('href')).toBe('/savesphere/resurfaced');
    expect(q(el, `savesphere-resurface-row-${ID_A}`)?.querySelector('a')?.getAttribute('href')).toBe(`/savesphere/${ID_A}`);
  });

  it('dismiss takes the row out at once, writes it and offers Undo, which writes the undo and reads again', async () => {
    const port = createFakeResurfacePort();
    setup(port);
    const fixture = TestBed.createComponent(SaveSphereResurfacedPanel);
    await flush(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const row = q(el, `savesphere-resurface-row-${ID_B}`)!;
    ([...row.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Dismiss') as HTMLElement).click();
    await flush(fixture);
    expect(port.act).toHaveBeenCalledWith(ID_B, 'dismiss', undefined);
    expect(q(el, `savesphere-resurface-notice`)?.textContent).toContain('Dismissed');
    (q(el, 'savesphere-resurface-undo') as HTMLElement).click();
    await flush(fixture);
    expect(port.undo).toHaveBeenCalledWith(ID_B);
    expect(q(el, 'savesphere-resurface-notice')?.textContent).toContain('Brought back');
  });

  it('snoozes for a day with an instant a day away, and refuses a custom date in the past without calling the port', async () => {
    const port = createFakeResurfacePort();
    setup(port);
    const store = TestBed.inject(SaveSphereResurfaceStore);
    expect(await store.act(ID_A, 'snooze', { snooze: 'day' })).toBe(true);
    expect(port.act).toHaveBeenCalledWith(ID_A, 'snooze', new Date(NOW.getTime() + 86_400_000).toISOString());
    port.act.mockClear();
    expect(await store.act(ID_A, 'snooze', { snooze: 'custom', customDate: '2026-12-01' })).toBe(false);
    expect(port.act).not.toHaveBeenCalled();
    expect(store.notice()?.kind).toBe('error');
  });

  it('a refused write leaves the list as it was and says so', async () => {
    const port = createFakeResurfacePort({ act: vi.fn(async () => { throw new SaveSphereError('rejected', 'Refused.'); }) });
    setup(port);
    const store = TestBed.inject(SaveSphereResurfaceStore);
    await store.load('home');
    expect(await store.act(ID_A, 'never')).toBe(false);
    expect(store.homeView().groups.flatMap((g) => g.rows)).toHaveLength(3);
    expect(store.notice()).toMatchObject({ kind: 'error' });
  });

  it('shows the engine reason and a settings link when empty, and the unavailable sentence where the port is unavailable', async () => {
    setup(createFakeResurfacePort({ list: vi.fn(async () => response([], { emptyReasons: ['all-dismissed'] })) }));
    let fixture = TestBed.createComponent(SaveSphereResurfacedPanel);
    await flush(fixture);
    expect(q(fixture.nativeElement, 'savesphere-resurfaced-panel-message')?.textContent).toContain('dismissed or snoozed');
    expect(q(fixture.nativeElement, 'savesphere-resurfaced-settings-link')?.getAttribute('href')).toBe('/savesphere/resurfaced#settings');
    setup(createUnavailableResurface());
    fixture = TestBed.createComponent(SaveSphereResurfacedPanel);
    await flush(fixture);
    expect(q(fixture.nativeElement, 'savesphere-resurfaced-panel-message')?.textContent).toContain('Hub serves');
  });
});

describe('the Review list page', () => {
  it('reads the review mode, shows "N more" past the row limit with Show all, and saves only changed settings', async () => {
    const many = Array.from({ length: 52 }, (_, i) => ({ itemId: `0198f8a0-0000-7000-8000-${String(i).padStart(12, '0')}`, title: `T${i}`, type: 'note', rule: 'stale' as const, reason: 'Not changed in 40 days', rank: i + 1 }));
    const port = createFakeResurfacePort({ list: vi.fn(async (mode: 'home' | 'review') => response(many, { mode })) });
    setup(port);
    const fixture = TestBed.createComponent(SaveSphereResurfacedPage);
    await flush(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(port.list).toHaveBeenCalledWith('review');
    expect(q(el, 'savesphere-resurface-more')?.textContent).toContain('2 more');
    (q(el, 'savesphere-resurface-more')!.querySelector('button') as HTMLElement).click();
    await flush(fixture);
    expect(q(el, 'savesphere-resurface-more')).toBeNull();
    const days = el.querySelector('#settings input[type="number"][max="3650"]') as HTMLInputElement;
    days.value = '90';
    days.dispatchEvent(new Event('input'));
    await flush(fixture);
    (q(el, 'savesphere-resurface-save') as HTMLElement).click();
    await flush(fixture);
    expect(port.updateSettings).toHaveBeenCalledWith({ staleDays: 90 });
    expect(SETTINGS.staleDays).toBe(30);
  });
});

describe('the desktop adapter', () => {
  const host = (bridge: object) => ({ available: true, bridge: () => bridge as never });
  const item = (id: string, days: number, type = 'note') => ({ id, type, title: `Note ${id.slice(-1)}`, archived: false, trashedAt: null, createdAt: new Date(NOW.getTime() - days * 86_400_000).toISOString(), updatedAt: new Date(NOW.getTime() - days * 86_400_000).toISOString() });
  const stored = new Map<string, object>();
  const bridge = () => ({
    listItems: vi.fn(async () => ({ ok: true, result: [item(ID_A, 60), item(ID_B, 2)].map((i) => (stored.has(i.id) ? { ...i, resurface: stored.get(i.id) } : i)) })),
    setResurface: vi.fn(async (p: { itemId: string; action: string }) => {
      if (p.action === 'undo') stored.delete(p.itemId); else stored.set(p.itemId, { dismissedAt: NOW.toISOString() });
      return { ok: true, result: { itemId: p.itemId, changed: true, resurface: stored.get(p.itemId) ?? {} } };
    }),
    dueReminders: vi.fn(async () => ({ ok: true, result: { reminders: [], now: NOW.toISOString() } })),
    cardQueue: vi.fn(async () => ({ ok: true, result: { queue: [], counts: {}, limits: {}, now: NOW.toISOString(), deckId: null } })),
  });

  it('computes the stale rule with the portable engine, keeps choices on the replica, and refuses settings changes with the Hub sentence', async () => {
    const port = createDesktopResurface(host(bridge()), () => 'UTC', () => NOW);
    const list = await port.list('home');
    expect(list.candidates.map((c) => [c.itemId, c.rule])).toEqual([[ID_A, 'stale']]);
    expect(list.rerank).toBe('off');
    await port.act(ID_A, 'dismiss');
    expect((await port.list('home')).candidates).toEqual([]);
    await port.undo(ID_A);
    expect((await port.list('home')).candidates).toHaveLength(1);
    await expect(port.updateSettings({ staleDays: 60 })).rejects.toBeInstanceOf(SaveSphereError);
    expect(await port.settings()).toEqual(SETTINGS);
  });
});
