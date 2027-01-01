import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereTagsPanel } from './savesphere-tags-panel';

const TAGS = [
  { id: 't1', name: 'draft', itemCount: 2, createdAt: '2026-12-01T00:00:00.000Z' },
  { id: 't2', name: 'final', itemCount: 1, createdAt: '2026-12-01T00:00:00.000Z' },
];

describe('tag merge confirmation boundary', () => {
  it('merges nothing until "Confirm merge": managing, opening, picking a target and cancelling write nothing', async () => {
    const store = {
      tags: signal(TAGS), filters: signal({ tag: null }), tagsStatus: signal('loaded'), busyIds: signal(new Set<string>()), selectTag: vi.fn(),
      mergeTags: vi.fn(async () => null), renameTag: vi.fn(async () => null),
    };
    TestBed.configureTestingModule({ providers: [{ provide: SaveSphereStore, useValue: store }] });
    const fixture = TestBed.createComponent(SaveSphereTagsPanel);
    const root = fixture.nativeElement as HTMLElement;
    const click = async (label: string): Promise<void> => {
      const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label);
      expect(button, label).toBeDefined();
      button!.click();
      await fixture.whenStable();
    };
    const pick = async (): Promise<void> => {
      const select = root.querySelector<HTMLSelectElement>('#savesphere-tag-merge')!;
      select.value = 't2';
      select.dispatchEvent(new Event('change'));
      await fixture.whenStable();
    };
    await fixture.whenStable();

    await click('Manage tag draft');
    await click('Merge into…');
    await pick();
    expect(root.querySelector('[data-testid="savesphere-tag-merge-preview"]')?.textContent).toContain('It cannot be undone.');
    await click('Cancel');
    expect(store.mergeTags).not.toHaveBeenCalled();

    await click('Merge into…');
    await pick();
    expect(store.mergeTags).not.toHaveBeenCalled();
    await click('Confirm merge');
    expect(store.mergeTags).toHaveBeenCalledExactlyOnceWith(TAGS[0], TAGS[1]);
  });
});
