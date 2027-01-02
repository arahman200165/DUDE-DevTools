import { Component, TemplateRef, effect, inject, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { PageHeaderService } from '../../core/page-header/page-header.service';
import { setGuestTools } from '../../core/platform/guest-tools-flag';
import { TopBar, sectionLabel } from './top-bar';

describe('TopBar', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideServiceWorker('ngsw-worker.js', { enabled: false })] });
  });

  it('reserves a status cluster that renders no sync or notification control where the host has none', async () => {
    const fixture = TestBed.createComponent(TopBar);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="top-bar"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="top-bar-status"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="sync-indicator"]')).toBeNull();
    expect(el.querySelector('[data-testid="notifications-bell"]')).toBeNull();
  });

  it('links a guest, and only a guest, back to what was shared', async () => {
    const link = async () => {
      const fixture = TestBed.createComponent(TopBar);
      await fixture.whenStable();
      return (fixture.nativeElement as HTMLElement).querySelector('[data-testid="top-bar-guest-shared"]');
    };
    expect(await link()).toBeNull();
    setGuestTools(true);
    try {
      expect((await link())?.getAttribute('href')).toBe('/shared');
      const fixture = TestBed.createComponent(TopBar);
      await fixture.whenStable();
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="top-bar-guest-sign-in"]')?.getAttribute('href')).toBe('/hub/sign-in');
    } finally {
      setGuestTools(false);
    }
  });
});

@Component({
  imports: [TopBar],
  template: `<ng-template #chips><span data-testid="demo-chip">verified</span></ng-template><app-top-bar />`,
})
class Host {
  private readonly chips = viewChild.required<TemplateRef<unknown>>('chips');
  private readonly header = inject(PageHeaderService);
  constructor() {
    effect(() => this.header.register(this, { title: 'Demo', chips: this.chips() }));
  }
}

describe('TopBar tool badges', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideServiceWorker('ngsw-worker.js', { enabled: false })] });
  });

  it('keeps a narrow zone\'s badges behind one button that opens on click and closes on Escape', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const trigger = el.querySelector<HTMLButtonElement>('[data-testid="top-bar-chips-trigger"]')!;
    expect(trigger).not.toBeNull();
    expect(el.querySelector('[data-testid="top-bar-chips-popover"]')).toBeNull();

    trigger.click();
    await fixture.whenStable();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelector('[data-testid="top-bar-chips-popover"] [data-testid="demo-chip"]')?.textContent).toBe('verified');

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(el.querySelector('[data-testid="top-bar-chips-popover"]')).toBeNull();
  });
});

describe('sectionLabel', () => {
  it('names the first path segment, ignoring query and fragment', () => {
    expect(sectionLabel('/app')).toBe('Deck');
    expect(sectionLabel('/')).toBe('Deck');
    expect(sectionLabel('/settings/sync?x=1#y')).toBe('Settings');
    expect(sectionLabel('/quick-run')).toBe('Quick run');
  });
});
