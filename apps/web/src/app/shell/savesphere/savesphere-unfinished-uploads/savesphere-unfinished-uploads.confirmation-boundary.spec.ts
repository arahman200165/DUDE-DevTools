import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { SaveSphereStore } from '../../../core/savesphere/savesphere.store';
import { SaveSphereUnfinishedUploads } from './savesphere-unfinished-uploads';

const session = { uploadId: 'u1', name: 'big.bin', size: 100, receivedBytes: 40 };

describe('SaveSphereUnfinishedUploads', () => {
  it('discards only after the confirm step', async () => {
    const store = { uploads: signal([]), openUploads: vi.fn(async () => [session]), discardOpenUpload: vi.fn(async () => null), resumeOpenUpload: vi.fn() };
    TestBed.configureTestingModule({ imports: [SaveSphereUnfinishedUploads], providers: [{ provide: SaveSphereStore, useValue: store }] });
    const fixture = TestBed.createComponent(SaveSphereUnfinishedUploads);
    const host = fixture.nativeElement as HTMLElement;
    const click = async (testid: string): Promise<void> => {
      host.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)!.click();
      await fixture.whenStable();
    };
    await fixture.whenStable();

    await click('savesphere-discard');
    expect(store.discardOpenUpload).not.toHaveBeenCalled();
    await click('savesphere-discard-confirm');
    expect(store.discardOpenUpload).toHaveBeenCalledWith('u1');
  });
});
