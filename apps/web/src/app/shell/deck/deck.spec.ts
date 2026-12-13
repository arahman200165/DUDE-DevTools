import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PageHeaderService } from '../../core/page-header/page-header.service';
import { Deck } from './deck';

describe('Deck (Home)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
  });
  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });

  it('offers an Edit Home entry point into the Home layout settings', () => {
    const fixture = TestBed.createComponent(Deck);
    fixture.detectChanges();
    // The action lives in the top bar's page zone (PD-241): render the template the page registered.
    const actions = TestBed.inject(PageHeaderService).header()?.actions;
    const view = actions!.createEmbeddedView({});
    view.detectChanges();
    const link = view.rootNodes.find((node: Node) => node instanceof HTMLAnchorElement && node.textContent?.trim() === 'Edit Home') as HTMLAnchorElement | undefined;
    expect(link?.getAttribute('href')).toBe('/settings/home-layout');
    view.destroy();
  });
});
