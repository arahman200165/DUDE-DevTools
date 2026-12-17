import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import type { SaveSphereRecognizeCloudResponse } from '@dude-devtools/contracts/hub';
import { HubAdminError } from '../../../core/hub/hub-admin.port';
import { HUB_ADMIN } from '../../../core/hub/hub-admin.token';
import { fakeHubAdmin, settle } from '../../hub/fake-hub-admin.spec-helper';
import { SaveSphereCloudRecognitionPanel, pagesWord } from './savesphere-cloud-recognition-panel';

const byId = (el: HTMLElement, id: string): HTMLElement | null => el.querySelector(`[data-testid="${id}"]`);

const PLAN: SaveSphereRecognizeCloudResponse = {
  dryRun: true, mode: 'vision-ocr', providerLabel: 'My Claude', pages: 3, queued: 2, alreadyDone: 0, refused: [{ code: 'page-cap', pages: 1 }], pagesThisMonth: 4, pageCap: 5, neverCloud: false, disclosure: 'Page images go to the provider.',
};

async function setup(plan: SaveSphereRecognizeCloudResponse | Error = PLAN) {
  const recognizeItemCloud = vi.fn(async (_id: string, body?: { dryRun?: boolean }) => {
    if (plan instanceof Error) throw plan;
    return { ...plan, dryRun: body?.dryRun === true, queued: body?.dryRun === true ? plan.queued : plan.queued };
  });
  const admin = Object.assign(fakeHubAdmin(), { recognizeItemCloud, setItemNeverCloud: vi.fn(async (itemId: string, value: boolean) => ({ itemId, neverCloud: value })) });
  TestBed.configureTestingModule({ providers: [{ provide: HUB_ADMIN, useValue: admin }] });
  const fixture = TestBed.createComponent(SaveSphereCloudRecognitionPanel);
  fixture.componentRef.setInput('itemId', 'item-1');
  const el = fixture.nativeElement as HTMLElement;
  await settle(fixture);
  return { fixture, el, admin, recognizeItemCloud };
}

describe('Cloud recognition panel on an item', () => {
  it('words the button with the provider, counts with a dry run on load and sends nothing', async () => {
    const { el, recognizeItemCloud } = await setup();
    expect(byId(el, 'savesphere-cloud-start')?.textContent).toContain('Recognize with cloud (sends page images to My Claude)');
    expect(recognizeItemCloud).toHaveBeenCalledTimes(1);
    expect(recognizeItemCloud).toHaveBeenCalledWith('item-1', { mode: 'vision-ocr', dryRun: true });
    expect(byId(el, 'savesphere-cloud-refused')?.textContent).toContain('1 page not sent: The monthly cloud page limit is reached.');
  });

  it('confirms with the disclosure and the page count first, and only "Send" queues the pages', async () => {
    const { el, fixture, recognizeItemCloud } = await setup();
    byId(el, 'savesphere-cloud-start')!.click();
    await settle(fixture);
    expect(byId(el, 'savesphere-cloud-disclosure')?.textContent).toContain('Page images go to the provider.');
    expect(byId(el, 'savesphere-cloud-count')?.textContent).toContain('2 pages will be sent to My Claude');
    expect(recognizeItemCloud.mock.calls.every(([, body]) => body?.dryRun === true)).toBe(true);
    byId(el, 'savesphere-cloud-send')!.click();
    await settle(fixture);
    expect(recognizeItemCloud).toHaveBeenLastCalledWith('item-1', { mode: 'vision-ocr' });
    expect(byId(el, 'savesphere-cloud-notice')?.textContent).toContain('2 pages queued');
  });

  it('Cancel on the confirmation queues nothing', async () => {
    const { el, fixture, recognizeItemCloud } = await setup();
    byId(el, 'savesphere-cloud-start')!.click();
    await settle(fixture);
    byId(el, 'savesphere-cloud-cancel')!.click();
    await settle(fixture);
    expect(byId(el, 'savesphere-cloud-confirm')).toBeNull();
    expect(recognizeItemCloud.mock.calls.some(([, body]) => body?.dryRun !== true)).toBe(false);
  });

  it('sets the never-cloud flag and disables the button for a flagged item', async () => {
    const { el, fixture, admin } = await setup({ ...PLAN, neverCloud: true, queued: 0, refused: [{ code: 'never-cloud', pages: 3 }] });
    expect((byId(el, 'savesphere-cloud-start') as HTMLButtonElement).disabled).toBe(true);
    expect((byId(el, 'savesphere-cloud-never') as HTMLInputElement).checked).toBe(true);
    (byId(el, 'savesphere-cloud-never') as HTMLInputElement).click();
    await settle(fixture);
    expect(admin.setItemNeverCloud).toHaveBeenCalledWith('item-1', false);
  });

  it('renders nothing when there is no provider, or the Hub has no cloud recognition', async () => {
    const none = await setup({ ...PLAN, queued: 0, refused: [{ code: 'no-provider', pages: 3 }], providerLabel: '' });
    expect(byId(none.el, 'savesphere-cloud-recognition')).toBeNull();
    TestBed.resetTestingModule();
    const unavailable = await setup(new HubAdminError('unavailable', 'x'));
    expect(byId(unavailable.el, 'savesphere-cloud-recognition')).toBeNull();
  });

  it('counts pages in words', () => {
    expect([pagesWord(1), pagesWord(0), pagesWord(3)]).toEqual(['1 page', '0 pages', '3 pages']);
  });
});
