import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereLinksPanel } from './savesphere-links-panel';

const LINK = { id: 'l1', kind: 'related', source: 'manual', fromItemId: 'a', fromBlockId: null, toItemId: 'b', toBlockId: null, targetText: null, label: null, createdAt: '2026-12-01T00:00:00.000Z' };

describe('link removal confirmation boundary', () => {
  it('removes nothing until "Remove link": Remove only asks, and "Keep it" writes nothing', async () => {
    const store = {
      links: signal({ status: 'loaded', data: [LINK], error: null }), backlinks: signal({ status: 'loaded', data: [], error: null }), linkTitles: signal(new Map([['b', 'Beta']])),
      busyIds: signal(new Set<string>()), detailEditable: signal(true), removeLink: vi.fn(async () => null),
    };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: SaveSphereStore, useValue: store }] });
    const fixture = TestBed.createComponent(SaveSphereLinksPanel);
    const root = fixture.nativeElement as HTMLElement;
    const click = async (label: string): Promise<void> => {
      const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
      expect(button, label).toBeDefined();
      button!.click();
      await fixture.whenStable();
    };
    await fixture.whenStable();

    await click('Remove');
    expect(root.querySelector('[data-testid="savesphere-link-remove-confirm"]')).not.toBeNull();
    await click('Keep it');
    expect(store.removeLink).not.toHaveBeenCalled();

    await click('Remove');
    expect(store.removeLink).not.toHaveBeenCalled();
    await click('Remove link');
    expect(store.removeLink).toHaveBeenCalledExactlyOnceWith(LINK);
  });
});
