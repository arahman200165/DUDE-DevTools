import { TestBed } from '@angular/core/testing';
import { PageHeaderService } from './page-header.service';

describe('PageHeaderService', () => {
  it('holds the latest registration and clears only for its owner', () => {
    const service = TestBed.inject(PageHeaderService);
    const a = {};
    const b = {};
    service.register(a, { title: 'A' });
    service.register(b, { title: 'B' });
    service.clear(a); // a was replaced before it was destroyed: must not blank b
    expect(service.header()?.title).toBe('B');
    service.clear(b);
    expect(service.header()).toBeNull();
  });
});
