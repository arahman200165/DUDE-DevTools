import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import type { Editor } from '@tiptap/core';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { HubRequest, HubResponse } from '@dude-devtools/api-client/transport';
import { COLLAB_FRAME_SYNC, decodeFrame, encodeFrame } from '@dude-devtools/collab-doc/frames';
import { createNoteDoc } from '@dude-devtools/savesphere-doc';
import { GUEST_BYTES, GUEST_TRANSPORT } from '../guest-api';
import { GuestApp } from '../guest-app';
import { GUEST_LAUNCH } from '../guest-launch';
import { guestRoutes } from '../guest.routes';
import { GUEST_DOC_SOCKET, type GuestSocket } from './guest-doc-link';

const SESSION = { guest: { displayName: 'Sam', email: 'sam@example.com' }, csrfToken: 'csrf-1', expiresAt: '2027-01-30T00:00:00.000Z' };
const ok = (body: unknown): HubResponse => ({ status: 200, headers: {}, body });
const fail = (status: number, code: string, message: string): HubResponse => ({ status, headers: {}, body: { error: { code, message } } });

/** The Hub's side of one guest socket, over a real document. A heading last, so an editor that appended a paragraph on open would show. */
class FakeSocket implements GuestSocket {
  binaryType = '';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly controls: Record<string, unknown>[] = [];
  /** The sync messages the guest sent. */
  readonly syncs: { type: number; body: Uint8Array }[] = [];
  readonly doc = createNoteDoc();
  closed = false;
  writable = true;
  ack = true;

  constructor() {
    const heading = new Y.XmlElement('heading');
    heading.setAttribute('level', 1 as unknown as string);
    heading.setAttribute('blockId', 'block-1');
    heading.insert(0, [new Y.XmlText('Shared heading')]);
    this.doc.getXmlFragment('content').insert(0, [heading]);
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string | Uint8Array): void {
    if (typeof data === 'string') {
      const message = JSON.parse(data) as Record<string, unknown>;
      this.controls.push(message);
      if (message['type'] === 'hello') this.say({ type: 'welcome', protocolVersion: 3, sessionKind: 'guest', heartbeatIntervalMs: 60_000 });
      if (message['type'] === 'open') {
        this.say({ type: 'opened', channel: message['channel'], item: message['item'], seq: 1, writable: this.writable });
        this.sync(syncProtocol.messageYjsSyncStep1, Y.encodeStateVector(this.doc));
      }
      return;
    }
    const decoder = decoding.createDecoder(decodeFrame(data)!.payload);
    const type = decoding.readVarUint(decoder);
    const body = decoding.readVarUint8Array(decoder);
    this.syncs.push({ type, body });
    if (type === syncProtocol.messageYjsSyncStep1) return this.sync(syncProtocol.messageYjsSyncStep2, Y.encodeStateAsUpdate(this.doc, body));
    Y.applyUpdate(this.doc, body);
    if (this.ack) this.say({ type: 'ack', channel: 1, seq: this.syncs.length, duplicate: false });
  }

  close(): void {
    this.closed = true;
  }

  drop(code: number, reason = ''): void {
    this.onclose?.({ code, reason });
  }

  say(message: unknown): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) }));
  }

  private sync(type: number, body: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, type);
    encoding.writeVarUint8Array(encoder, body);
    const frame = encodeFrame(1, COLLAB_FRAME_SYNC, encoding.toUint8Array(encoder));
    queueMicrotask(() => this.onmessage?.({ data: frame }));
  }
}

const item = (over: Record<string, unknown> = {}) => ({
  id: 'note-1', type: 'note', title: 'Plan', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', capabilities: ['edit'], tags: ['travel'],
  notebooks: [{ id: 'nb-1', name: 'Trip' }], properties: [], links: [], backlinks: [], ...over,
});

async function open(path: string, answers: Record<string, HubResponse>, setup: (socket: FakeSocket) => void = () => undefined) {
  const requests: HubRequest[] = [];
  const sockets: FakeSocket[] = [];
  TestBed.configureTestingModule({
    providers: [
      provideRouter(guestRoutes, withComponentInputBinding()),
      { provide: GUEST_LAUNCH, useValue: {} },
      { provide: GUEST_BYTES, useValue: async () => new Blob(['x']) },
      { provide: GUEST_DOC_SOCKET, useValue: () => {
        const socket = new FakeSocket();
        setup(socket);
        sockets.push(socket);
        return socket;
      } },
      {
        provide: GUEST_TRANSPORT,
        useValue: {
          request: async (req: HubRequest): Promise<HubResponse> => {
            requests.push(req);
            const path = req.path.replace('/api/v1/guest', '');
            if (path === '/session') return ok(SESSION);
            return answers[`${req.method} ${path}`] ?? fail(404, 'not-found', 'Not found.');
          },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(GuestApp);
  await TestBed.inject(Router).navigateByUrl(path);
  const element = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
      await fixture.whenStable();
    }
  };
  await settle();
  const button = (label: string) => [...element.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(label))!;
  return { element, requests, sockets, settle, button, sent: (method: string) => requests.filter((r) => r.method === method) };
}

const answers = (over: Record<string, unknown> = {}): Record<string, HubResponse> => ({
  'GET /items/note-1': ok({ item: item(over) }),
  'GET /items/note-1/attachments': ok({ attachments: [] }),
});
const body = (element: HTMLElement) => element.querySelector<HTMLElement & { editor: Editor }>('[aria-label="Note body"]')!;
const state = (element: HTMLElement) => element.querySelector('[data-testid="guest-note-state"]')?.textContent?.trim();
const later = () => new Promise((resolve) => setTimeout(resolve, 200));

describe('guest note editing', () => {
  it('opens no socket for a guest who may only view', async () => {
    const page = await open('/shared/items/note-1', { ...answers({ capabilities: [] }), 'GET /items/note-1/document': fail(404, 'not-found', 'Not found.') });
    expect(page.sockets).toHaveLength(0);
    expect(page.element.querySelector('guest-note-editor, guest-item-actions')).toBeNull();
  });

  it('writes nothing on open, then sends what is typed and says when it is saved', async () => {
    const page = await open('/shared/items/note-1', answers());
    const socket = page.sockets[0]!;
    expect(body(page.element).textContent).toContain('Shared heading');
    expect(body(page.element).getAttribute('contenteditable')).toBe('true');
    await later();
    // The handshake's own step 1 and an empty step 2, and nothing else.
    expect(socket.syncs.map((s) => s.type)).toEqual([syncProtocol.messageYjsSyncStep1, syncProtocol.messageYjsSyncStep2]);
    expect(Y.decodeUpdate(socket.syncs[1]!.body).structs).toHaveLength(0);
    expect(state(page.element)).toBe('Saved');
    expect(page.requests.some((r) => r.path.endsWith('/document'))).toBe(false);

    body(page.element).editor.commands.insertContentAt(1, 'Guest ');
    await later();
    await page.settle();
    expect(socket.doc.getXmlFragment('content').toString()).toContain('Guest Shared heading');
    expect(state(page.element)).toBe('Saved');
  });

  it('turns read only while offline and keeps the unsent change for the next connection', async () => {
    const page = await open('/shared/items/note-1', answers(), (socket) => (socket.ack = false));
    body(page.element).editor.commands.insertContentAt(1, 'Unsent ');
    page.sockets[0]!.drop(1006);
    await page.settle();
    expect(state(page.element)).toContain('held in this tab');
    expect(body(page.element).getAttribute('contenteditable')).toBe('false');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    expect(localStorage.length).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await page.settle();
    expect(page.sockets[1]!.doc.getXmlFragment('content').toString()).toContain('Unsent');
  });

  it('sends nothing on a channel the Hub opens read only', async () => {
    const page = await open('/shared/items/note-1', answers(), (socket) => (socket.writable = false));
    expect(page.sockets[0]!.syncs).toHaveLength(0);
    expect(page.sockets[0]!.closed).toBe(true);
    expect(page.element.textContent).toContain('You can view this note but not change it.');
  });

  it('says why a change was refused, takes the text away and opens again on request', async () => {
    const page = await open('/shared/items/note-1', answers());
    page.sockets[0]!.say({ type: 'refused', channel: 1, reason: 'reference' });
    await page.settle();
    page.sockets[0]!.drop(4022, 'reference');
    await page.settle();
    expect(page.element.textContent).toContain('Your last change was not saved. It refers to something that is not shared with you.');
    expect(body(page.element)).toBeNull();
    page.button('Reload note').click();
    await page.settle();
    expect(page.sockets).toHaveLength(2);
    expect(body(page.element).textContent).toContain('Shared heading');
  });

  it('reads the item again when access ends', async () => {
    const given = answers();
    const page = await open('/shared/items/note-1', given);
    given['GET /items/note-1'] = fail(404, 'not-found', 'Not found.');
    page.sockets[0]!.drop(4003, 'access-ended');
    await page.settle();
    expect(page.element.textContent).toContain('This is not shared with you, or is no longer shared.');
    expect(page.element.textContent).not.toContain('Shared heading');
  });
});

describe('guest item controls', () => {
  const task = { status: 'todo', due: '2026-12-05', priority: null };

  it('shows each control only with its capability', async () => {
    const page = await open('/shared/items/note-1', answers({ type: 'task', task, capabilities: ['organize'] }));
    expect(page.button('Add tag')).toBeDefined();
    for (const label of ['Rename', 'Save task', 'Move to another notebook', 'Move to trash']) expect(page.button(label)).toBeUndefined();
    expect(page.element.querySelector('input[type="file"]')).toBeNull();
    expect(page.sockets).toHaveLength(0);
  });

  it('saves only the changed task field, and shows a limit as the Hub words it', async () => {
    const page = await open('/shared/items/note-1', {
      ...answers({ type: 'task', task, capabilities: ['tasks', 'organize'] }),
      'PATCH /items/note-1/task': ok({ task: { ...task, status: 'doing' } }),
      'POST /items/note-1/tags': fail(429, 'rate-limited', 'Too many changes. Try again later.'),
    });
    const form = page.element.querySelector<HTMLFormElement>('form[aria-label="Task"]')!;
    form.querySelector('select')!.value = 'doing';
    page.button('Save task').click();
    await page.settle();
    expect(page.sent('PATCH')[0]!.body).toEqual({ status: 'doing' });
    const field = page.element.querySelector<HTMLInputElement>('input[maxlength="64"]')!;
    field.value = 'later';
    page.button('Add tag').click();
    await page.settle();
    expect(page.element.querySelector('guest-item-actions [role="alert"]')?.textContent).toBe('Too many changes. Try again later.');
  });

  it('moves an item to the trash only after a second step', async () => {
    const page = await open('/shared/items/note-1', { ...answers({ capabilities: ['trash'] }), 'GET /items/note-1/document': fail(404, 'not-found', 'Not found.'), 'POST /items/note-1/trash': ok({ ok: true }) });
    page.button('Move to trash…').click();
    await page.settle();
    expect(page.sent('POST')).toHaveLength(0);
    [...page.element.querySelectorAll<HTMLButtonElement>('[aria-label="Confirm trash"] button')].at(-1)!.click();
    await page.settle();
    expect(page.sent('POST').map((r) => r.path)).toEqual(['/api/v1/guest/items/note-1/trash']);
    expect(TestBed.inject(Router).url).toBe('/shared');
  });

  it('offers only the option names the Hub names for a select', async () => {
    const property = { propertyId: 'p1', name: 'State', kind: 'select', value: null, options: ['Open'], revision: 0 };
    const page = await open('/shared/items/note-1', {
      ...answers({ capabilities: ['organize'] }), 'GET /items/note-1/document': fail(404, 'not-found', 'Not found.'),
      'GET /items/note-1/properties': ok({ properties: [property] }), 'PATCH /items/note-1/properties': ok({ property: { ...property, value: 'Open', revision: 1 } }),
    });
    page.button('Edit properties').click();
    await page.settle();
    const select = page.element.querySelector<HTMLSelectElement>('guest-properties select')!;
    expect([...select.options].map((o) => o.textContent?.trim())).toEqual(['None', 'Open']);
    select.value = 'Open';
    page.button('Save').click();
    await page.settle();
    expect(page.sent('PATCH')[0]!.body).toEqual({ propertyId: 'p1', value: 'Open', basedOnRevision: 0 });
    expect(page.element.textContent).toContain('State saved.');
  });
});

describe('guest share controls', () => {
  const share = (kind: string, capabilities: string[]): Record<string, HubResponse> => ({
    'GET /shares/s1': ok({ share: { shareId: 's1', kind, title: 'Trip', capabilities, expiresAt: null }, notebooks: [{ id: 'nb-1', name: 'Trip', parentId: null }] }),
    'GET /shares/s1/items': ok({ items: [], nextCursor: null }),
  });

  it('creates a task only in a task list, and opens it', async () => {
    const created = { id: 'note-1', type: 'task', title: 'Pack', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', capabilities: [] };
    const page = await open('/shared/shares/s1', { ...share('task-list', ['add']), 'POST /notebooks/nb-1/items': ok({ item: created }) });
    expect(page.button('Create notebook')).toBeUndefined();
    page.element.querySelector<HTMLInputElement>('form[aria-label="New item"] input')!.value = 'Pack';
    page.button('Create').click();
    await page.settle();
    expect(page.sent('POST')[0]!.body).toEqual({ type: 'task', title: 'Pack' });
    expect(TestBed.inject(Router).url).toBe('/shared/items/note-1?share=s1');
  });

  it('lists and restores what is in the trash', async () => {
    const gone = { id: 'note-9', type: 'note', title: 'Old', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', capabilities: ['trash'] };
    const page = await open('/shared/shares/s1', { ...share('notebook', ['trash']), 'GET /shares/s1/trash': ok({ items: [gone], nextCursor: null }), 'POST /items/note-9/restore': ok({ ok: true }) });
    page.button('Trash').click();
    await page.settle();
    page.button('Restore').click();
    await page.settle();
    expect(page.element.textContent).toContain('Old restored.');
  });

  it('has no change controls on a view-only share', async () => {
    const page = await open('/shared/shares/s1', share('notebook', []));
    expect(page.element.querySelector('guest-share-actions')).toBeNull();
  });
});
