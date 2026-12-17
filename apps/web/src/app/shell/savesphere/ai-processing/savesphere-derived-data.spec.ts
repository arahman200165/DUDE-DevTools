import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereDerivedData } from './savesphere-derived-data';

const ARTIFACT = { id: 'a1', kind: 'embedding', state: 'ok', processor: 'embed', version: '1', provider: 'local', model: 'm', at: '2026-12-17T10:00:00Z', error: null, blockId: null } as const;

async function setup(getItemDerived: () => Promise<{ artifacts: unknown[] }>) {
  const admin = Object.assign(fakeHubAdmin(), { getItemDerived: vi.fn(getItemDerived) });
  TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereDerivedData);
  fixture.componentRef.setInput('itemId', 'item-1');
  await settle(fixture);
  return { el: fixture.nativeElement as HTMLElement, admin };
}

describe('SaveSphereDerivedData', () => {
  it('lists the artifacts with provenance and a failed one with its plain reason', async () => {
    const { el, admin } = await setup(async () => ({ artifacts: [ARTIFACT, { ...ARTIFACT, id: 'a2', kind: 'summary', state: 'failed', error: 'timeout' }] }));
    expect(admin.getItemDerived).toHaveBeenCalledExactlyOnceWith('item-1');
    expect(el.querySelector('h2')?.textContent).toContain('Derived data');
    const rows = el.querySelectorAll('[data-testid="savesphere-derived-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('embed@1');
    expect(rows[0]!.textContent).toContain('local / m');
    expect(rows[1]!.textContent).toContain('failed: The provider took too long to answer.');
  });

  it('renders nothing, not even the heading, for an empty list or a failed call', async () => {
    expect((await setup(async () => ({ artifacts: [] }))).el.innerHTML.replace(/<!--.*?-->/g, '').trim()).toBe('');
    TestBed.resetTestingModule();
    expect((await setup(async () => { throw new Error('nope'); })).el.querySelector('h2')).toBeNull();
  });
});
