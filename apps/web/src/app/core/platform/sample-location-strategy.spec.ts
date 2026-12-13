import { PlatformLocation } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SampleLocationStrategy } from './sample-location-strategy';

describe('SampleLocationStrategy', () => {
  const original = location.pathname + location.search + location.hash;
  let strategy: SampleLocationStrategy;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [SampleLocationStrategy, { provide: PlatformLocation, useValue: {} }],
    });
    strategy = TestBed.inject(SampleLocationStrategy);
  });

  afterEach(() => history.replaceState(null, '', original));

  it('keeps the path and the sample session query in front of the hash route', () => {
    history.replaceState(null, '', '/app?dude-sample=3f2b8c1e-0000-4000-8000-000000000000');
    expect(strategy.prepareExternalUrl('/tools/base64')).toBe('/app?dude-sample=3f2b8c1e-0000-4000-8000-000000000000#/tools/base64');
  });

  it('works without a query and keeps router query strings inside the hash', () => {
    history.replaceState(null, '', '/app');
    expect(strategy.prepareExternalUrl('/tools/x?tab=1')).toBe('/app#/tools/x?tab=1');
  });

  it('does not carry the previous hash into the prepared URL', () => {
    history.replaceState(null, '', '/app?dude-sample=abc#/old/route');
    expect(strategy.prepareExternalUrl('/new')).toBe('/app?dude-sample=abc#/new');
  });
});
