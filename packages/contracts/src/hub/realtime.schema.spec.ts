import { describe, expect, it } from 'vitest';
import Value from 'typebox/value';
import { HUB_PROTOCOL_VERSION, HUB_REALTIME_DEPTH_PROTOCOL } from './protocol.js';
import { REALTIME_EVENTS, REALTIME_HEARTBEAT_MAX_MS, REALTIME_HEARTBEAT_MIN_MS, RealtimeEventData, RealtimeServerMessage, heartbeatIntervalMs, realtimeEventAllowed } from './realtime.schema.js';

describe('realtime contract', () => {
  it('declares a payload schema for every event', () => {
    expect(Object.keys(RealtimeEventData).sort()).toEqual([...REALTIME_EVENTS].sort());
  });

  it('keeps event data open on the wire so older clients tolerate added fields', () => {
    expect(Value.Check(RealtimeServerMessage, { type: 'event', event: 'changes-available', data: { revision: 4, extra: true } })).toBe(true);
    expect(Value.Check(RealtimeEventData['changes-available'], { revision: 4 })).toBe(true);
    expect(Value.Check(RealtimeEventData['device-registry-changed'], { deviceId: 'd', change: 'presence' })).toBe(true);
    expect(Value.Check(RealtimeEventData['device-registry-changed'], { deviceId: 'd', change: 'other' })).toBe(false);
  });

  it('withholds 31J events from sockets that negotiated an older protocol', () => {
    expect(HUB_PROTOCOL_VERSION).toBeGreaterThanOrEqual(HUB_REALTIME_DEPTH_PROTOCOL);
    const depth = ['web-access-changed'] as const;
    expect(realtimeEventAllowed('web-access-changed', 2, depth)).toBe(false);
    expect(realtimeEventAllowed('web-access-changed', 3, depth)).toBe(true);
    expect(realtimeEventAllowed('changes-available', 1, depth)).toBe(true);
  });

  describe('heartbeatIntervalMs (a Hub-announced period is remote input)', () => {
    it('uses a sane announced period as it is', () => {
      expect(heartbeatIntervalMs(20_000, 25_000)).toBe(20_000);
      expect(heartbeatIntervalMs(5000)).toBe(5000);
    });

    it('falls back for a missing, non-numeric, non-finite or non-positive period', () => {
      for (const bad of [undefined, null, '5000', NaN, Infinity, -Infinity, 0, -1]) expect(heartbeatIntervalMs(bad, 25_000)).toBe(25_000);
    });

    it('clamps a hostile period so a server cannot make a client flood or stall', () => {
      expect(heartbeatIntervalMs(1, 25_000)).toBe(REALTIME_HEARTBEAT_MIN_MS);
      expect(heartbeatIntervalMs(2 ** 40, 25_000)).toBe(REALTIME_HEARTBEAT_MAX_MS);
    });
  });
});
