/**
 * The guest leak sweep (32-SS6, Milestone 1056, PD-270, PD-273): THE ONE PLACE A GUEST ROUTE IS ADDED to the leak suite. `guest-leak.spec.ts` fails when the Hub registers a route under
 * `/api/v1/guest/` that has no entry here. An entry answers every request worth making against the seeded library, the refused ones included: every id in the library (shared or not) goes into every id
 * parameter. The spec scans every answer (status line aside: headers, body and decoded cursors) for the strings this guest must never see.
 */
export interface SweepRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Under `/api/v1`. */
  path: string;
  body?: unknown;
  /** Send the guest's CSRF value. */
  csrf?: boolean;
  /** Send no guest cookie (the anonymous sign-in starts). */
  anonymous?: boolean;
}

/** Every identifier the seeded library holds, whoever it belongs to. */
export interface SweepWorld {
  shareIds: readonly string[];
  notebookIds: readonly string[];
  /** Items of every kind, vault records included, and one id that does not exist. */
  itemIds: readonly string[];
  /** Every PDF annotation layer, with the item that owns it, and one item that does not. */
  layers: readonly { itemId: string; docId: string }[];
  /** A live, unredeemed invite token. */
  inviteToken: string;
}

export interface SweepEntry {
  requests(world: SweepWorld): SweepRequest[];
  /** Ends the session, so the spec runs it last. */
  endsSession?: boolean;
}

const get = (path: string): SweepRequest => ({ method: 'GET', path });

export const GUEST_ROUTE_SWEEP: Readonly<Record<string, SweepEntry>> = {
  'POST /api/v1/guest/invite/start': {
    requests: (w) => [
      { method: 'POST', path: '/guest/invite/start', body: { inviteToken: w.inviteToken }, anonymous: true },
      { method: 'POST', path: '/guest/invite/start', body: { inviteToken: 'x'.repeat(43) }, anonymous: true },
    ],
  },
  'POST /api/v1/guest/sign-in/start': { requests: () => [{ method: 'POST', path: '/guest/sign-in/start', body: {}, anonymous: true }] },
  'GET /api/v1/guest/session': { requests: () => [get('/guest/session')] },
  'POST /api/v1/guest/sign-out': { requests: () => [{ method: 'POST', path: '/guest/sign-out', csrf: true }], endsSession: true },
  'GET /api/v1/guest/shares': { requests: () => [get('/guest/shares'), get('/guest/shares?unknown=1')] },
  'GET /api/v1/guest/shares/:shareId': { requests: (w) => [...w.shareIds, 'no-such-share'].map((id) => get(`/guest/shares/${id}`)) },
  'GET /api/v1/guest/shares/:shareId/items': {
    // `limit=1` so the sweep walks every page of every share (the spec follows `nextCursor`).
    requests: (w) => [...w.shareIds, 'no-such-share'].flatMap((id) => [
      get(`/guest/shares/${id}/items`),
      get(`/guest/shares/${id}/items?limit=1`),
      get(`/guest/shares/${id}/items?cursor=not-a-cursor`),
      ...w.notebookIds.map((notebookId) => get(`/guest/shares/${id}/items?notebookId=${notebookId}`)),
    ]),
  },
  'GET /api/v1/guest/items/:itemId': { requests: (w) => w.itemIds.map((id) => get(`/guest/items/${id}`)) },
  'GET /api/v1/guest/items/:itemId/document': {
    requests: (w) => [
      ...w.itemIds.map((id) => get(`/guest/items/${id}/document`)),
      ...w.layers.map((layer) => get(`/guest/items/${layer.itemId}/document?docId=${encodeURIComponent(layer.docId)}`)),
    ],
  },
};
