import { describe, expect, it } from 'vitest';
import { AGENT_METHODS, isAgentMethod, parseAgentEvent } from './agent-protocol.js';
import { SAVESPHERE_METHODS } from './savesphere-agent.js';
import { NOTIFY_AGENT_METHODS, NOTIFY_METHODS, NOTIFY_TOAST_TITLE, isNotifyAgentMethod, parseToastRequest } from './savesphere-notify-agent.js';

const ID = '0198f8a0-0000-7000-8000-000000000001';
const toast = { kind: 'reminder', count: 2, title: NOTIFY_TOAST_TITLE, text: '2 reminders are due', deepLink: '/savesphere/reminders' };

describe('toast request (Milestone 1040, PD-260)', () => {
  it('accepts the shapes the payload builder produces', () => {
    expect(parseToastRequest(toast)).toEqual(toast);
    expect(parseToastRequest({ ...toast, kind: 'mixed', count: 3, text: '3 things need your attention', deepLink: '/app' })).not.toBeNull();
    expect(parseToastRequest({ ...toast, count: 1, text: '1 reminder is due', deepLink: `/savesphere/${ID}` })).not.toBeNull();
    for (const [kind, text, deepLink] of [['task', '3 tasks are due today', '/savesphere/agenda'], ['cards', '1 card is due', '/savesphere/review'], ['review', '4 items to review', '/savesphere/resurfaced']] as const) {
      expect(parseToastRequest({ ...toast, kind, text, deepLink })).not.toBeNull();
    }
  });

  it('refuses anything with a free text, another title, a URL, an extra key or a bad count', () => {
    for (const bad of [
      null, 'x', [], {}, { ...toast, extra: 'Quarterly salary' }, { ...toast, title: 'Quarterly salary review' }, { ...toast, text: 'Pay Alice 5,000 today' }, { ...toast, text: '2 reminders are due: Quarterly salary' },
      { ...toast, deepLink: 'https://evil.example/' }, { ...toast, deepLink: '/savesphere/reminders?x=1' }, { ...toast, deepLink: '//evil.example/app' }, { ...toast, deepLink: '/settings' }, { ...toast, deepLink: '/savesphere/../app' },
      { ...toast, kind: 'vault' }, { ...toast, count: 0 }, { ...toast, count: 1.5 }, { ...toast, count: 40_000 }, { ...toast, count: '2' }, { kind: toast.kind, count: 2, title: toast.title, text: toast.text },
      JSON.parse('{"__proto__":{"a":1},"kind":"reminder","count":2,"title":"DUDE-DevTools","text":"2 reminders are due"}') as unknown,
    ]) expect(parseToastRequest(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('toast request: an object that throws is refused, never thrown (Milestone 1045)', () => {
  it('a throwing getter or Proxy is null', () => {
    expect(parseToastRequest({ ...toast, get text(): string { throw new Error('boom'); } })).toBeNull();
    expect(parseToastRequest(new Proxy({}, { ownKeys: () => { throw new Error('boom'); }, getPrototypeOf: () => { throw new Error('boom'); } }))).toBeNull();
  });
});

describe('toast link: fixed segments are case-sensitive (Milestone 1045)', () => {
  it('refuses /App and /savesphere/Reminders, accepts an upper-case item id', () => {
    for (const deepLink of ['/App', '/APP', '/savesphere/Reminders', '/SaveSphere/reminders', '/savesphere/AGENDA']) expect(parseToastRequest({ ...toast, deepLink }), deepLink).toBeNull();
    expect(parseToastRequest({ ...toast, count: 1, text: '1 reminder is due', deepLink: `/savesphere/${ID.toUpperCase()}` })).not.toBeNull();
  });
});

describe('push frame and methods', () => {
  it('parses a toast frame and drops a hostile one', () => {
    expect(parseAgentEvent({ type: 'event', event: 'savesphere.notify.toast', toast })).toEqual({ type: 'event', event: 'savesphere.notify.toast', toast });
    expect(parseAgentEvent({ type: 'event', event: 'savesphere.notify.toast', toast: { ...toast, text: 'Salary review at 3' } })).toBeNull();
    expect(parseAgentEvent({ type: 'event', event: 'savesphere.notify.toast' })).toBeNull();
  });

  it('notify.report is in the Agent allowlist and takes one closed event', () => {
    expect(NOTIFY_AGENT_METHODS).toEqual(['notify.report']);
    expect(isNotifyAgentMethod('notify.report')).toBe(true);
    expect(isAgentMethod('notify.report')).toBe(true);
    expect(AGENT_METHODS.filter((m) => m === 'notify.report')).toHaveLength(1);
    const parse = NOTIFY_METHODS['notify.report'].parse;
    for (const event of ['shown', 'denied', 'resume']) expect(parse({ event })).toEqual({ ok: true, params: { event } });
    for (const bad of [null, {}, { event: 'x' }, { event: 'shown', count: 1 }, { event: 'shown', supported: true }, [], 'shown', { event: ['shown'] }]) expect(parse(bad).ok).toBe(false);
  });

  it('savesphere.notify.status is a renderer method with no parameters', () => {
    const def = SAVESPHERE_METHODS['savesphere.notify.status'];
    expect(def.channel).toBe('dude:savesphere:notify:status');
    expect(def.arity).toBe(0);
    expect(def.parse({}).ok).toBe(true);
    expect(def.parse({ x: 1 }).ok).toBe(false);
    expect(isAgentMethod('savesphere.notify.status')).toBe(true);
  });
});
