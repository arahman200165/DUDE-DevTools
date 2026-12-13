import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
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
});

describe('sectionLabel', () => {
  it('names the first path segment, ignoring query and fragment', () => {
    expect(sectionLabel('/app')).toBe('Deck');
    expect(sectionLabel('/')).toBe('Deck');
    expect(sectionLabel('/settings/sync?x=1#y')).toBe('Settings');
    expect(sectionLabel('/quick-run')).toBe('Quick run');
  });
});
