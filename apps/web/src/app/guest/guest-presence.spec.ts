import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GuestSocket } from './edit/guest-doc-link';
import { GUEST_PRESENCE_SOCKET, GuestPresence } from './guest-presence';

class FakeSocket implements GuestSocket {
  binaryType = '';
  onopen: GuestSocket['onopen'] = null;
  onmessage: GuestSocket['onmessage'] = null;
  onclose: GuestSocket['onclose'] = null;
  onerror: GuestSocket['onerror'] = null;
  readonly sent: unknown[] = [];
  closed = false;
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.closed = true; }
  say(message: unknown): void { this.onmessage?.({ data: JSON.stringify(message) }); }
}

describe('guest "who is here"', () => {
  afterEach(() => vi.useRealTimers());

  const make = () => {
    const sockets: FakeSocket[] = [];
    TestBed.configureTestingModule({ providers: [{ provide: GUEST_PRESENCE_SOCKET, useValue: () => { const s = new FakeSocket(); sockets.push(s); return s; } }] });
    const fixture = TestBed.createComponent(GuestPresence);
    fixture.componentRef.setInput('itemId', 'i1');
    fixture.detectChanges();
    const text = (): string => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector('[role="status"]')!.textContent!.trim();
    };
    return { fixture, sockets, text };
  };

  it('watches the open item, shows the names it is told, and closes with the page', () => {
    const { fixture, sockets, text } = make();
    const socket = sockets[0]!;
    socket.onopen?.();
    socket.say({ type: 'welcome', heartbeatIntervalMs: 25_000 });
    expect(socket.sent).toEqual([expect.objectContaining({ type: 'hello' }), { type: 'watch', item: 'i1' }]);
    expect(text()).toBe('');
    socket.say({ type: 'presence', item: 'i1', people: [{ kind: 'owner', name: 'Sam' }, { kind: 'guest', name: 'Ana' }] });
    expect(text()).toBe('Also here: Sam (owner), Ana (guest)');
    fixture.componentRef.setInput('itemId', 'i2');
    fixture.detectChanges();
    expect(socket.closed).toBe(true);
    expect(sockets).toHaveLength(2);
    expect(text()).toBe('');
    fixture.destroy();
    expect(sockets[1]!.closed).toBe(true);
  });

  it('empties on a dropped link and retries, but not once access has ended', () => {
    vi.useFakeTimers();
    const { sockets, text } = make();
    sockets[0]!.say({ type: 'welcome', heartbeatIntervalMs: 25_000 });
    sockets[0]!.say({ type: 'presence', item: 'i1', people: [{ kind: 'guest', name: 'Ana' }] });
    sockets[0]!.onclose?.({ code: 4003, reason: 'access-changed' });
    expect(text()).toBe('');
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    sockets[1]!.onclose?.({ code: 4003, reason: 'access-ended' });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
  });
});
