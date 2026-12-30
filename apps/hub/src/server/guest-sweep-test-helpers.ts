import { gunzipSync } from 'node:zlib';
import { TAR_BLOCK, parseTarHeader, tarPadding } from '@dude-devtools/savesphere';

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
  /** Words to search for: every marker in the library. */
  queries: readonly string[];
  /** Every attachment with its own item, and some asked for through another item. */
  attachments: readonly { itemId: string; attachmentId: string }[];
  /** Every saved version with its own item, and some asked for through another item. */
  versions: readonly { itemId: string; versionId: string }[];
  /** Every comment thread and its first comment with their own item, and some asked for through another item (Milestone 1073). */
  comments: readonly { itemId: string; threadId: string; commentId: string }[];
}

/** The files of a guest export (`.tar.gz`), by path. */
export function untarred(archive: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(archive);
  const files = new Map<string, Buffer>();
  for (let offset = 0; offset + TAR_BLOCK <= tar.length;) {
    // A plain copy: `parseTarHeader` blanks the checksum field of what `slice` gives it, and a Buffer's slice is a view.
    const header = parseTarHeader(new Uint8Array(tar.subarray(offset, offset + TAR_BLOCK)));
    if (header === null) break;
    files.set(header.path, tar.subarray(offset + TAR_BLOCK, offset + TAR_BLOCK + header.size));
    offset += TAR_BLOCK + header.size + tarPadding(header.size);
  }
  return files;
}

export interface SweepEntry {
  requests(world: SweepWorld): SweepRequest[];
  /** Ends the session, so the spec runs it last. */
  endsSession?: boolean;
  /** A WebSocket: it has no HTTP answer, and the spec sweeps what it sends with its own case. */
  socket?: boolean;
  /** Changes something when allowed (Milestone 1069): swept over a library of its own, where most requests are refused. */
  writes?: boolean;
}

const get = (path: string): SweepRequest => ({ method: 'GET', path });
const change = (method: SweepRequest['method'], path: string, body?: unknown): SweepRequest => ({ method, path, csrf: true, ...(body === undefined ? {} : { body }) });
/** A write route asked about every item (or every notebook), shared or not. */
const perItem = (method: SweepRequest['method'], suffix: string, body?: (world: SweepWorld) => unknown): SweepEntry => ({
  writes: true, requests: (w) => w.itemIds.map((id) => change(method, `/guest/items/${id}${suffix}`, body?.(w))),
});
const perNotebook = (method: SweepRequest['method'], suffix: string, body: unknown): SweepEntry => ({
  writes: true, requests: (w) => [...w.notebookIds, 'no-such-notebook'].map((id) => change(method, `/guest/notebooks/${id}${suffix}`, body)),
});

export const GUEST_ROUTE_SWEEP: Readonly<Record<string, SweepEntry>> = {
  'POST /api/v1/guest/invite/start': {
    requests: (w) => [
      { method: 'POST', path: '/guest/invite/start', body: { inviteToken: w.inviteToken }, anonymous: true },
      { method: 'POST', path: '/guest/invite/start', body: { inviteToken: 'x'.repeat(43) }, anonymous: true },
    ],
  },
  'POST /api/v1/guest/sign-in/start': { requests: () => [{ method: 'POST', path: '/guest/sign-in/start', body: {}, anonymous: true }] },
  'GET /api/v1/guest/session': { requests: () => [get('/guest/session')] },
  // The document socket (Milestone 1068): `guest-leak.spec.ts` opens every id over it and scans every frame.
  'GET /api/v1/guest/doc': { requests: () => [], socket: true },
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
  'GET /api/v1/guest/search': {
    requests: (w) => [
      get('/guest/search?q=marker'),
      get('/guest/search?q=marker&limit=1'),
      get('/guest/search?q=marker&cursor=not-a-cursor'),
      ...w.queries.map((q) => get(`/guest/search?q=${encodeURIComponent(q)}`)),
      ...[...w.shareIds, 'no-such-share'].map((id) => get(`/guest/search?q=marker&shareId=${id}`)),
    ],
  },
  'GET /api/v1/guest/items/:itemId/attachments': { requests: (w) => w.itemIds.map((id) => get(`/guest/items/${id}/attachments`)) },
  'GET /api/v1/guest/items/:itemId/attachments/:attachmentId': {
    requests: (w) => w.attachments.flatMap((a) => [get(`/guest/items/${a.itemId}/attachments/${a.attachmentId}`), get(`/guest/items/${a.itemId}/attachments/${a.attachmentId}?disposition=inline`)]),
  },
  'GET /api/v1/guest/items/:itemId/export': { requests: (w) => w.itemIds.map((id) => get(`/guest/items/${id}/export`)) },
  'GET /api/v1/guest/shares/:shareId/export': { requests: (w) => [...w.shareIds, 'no-such-share'].map((id) => get(`/guest/shares/${id}/export`)) },
  'GET /api/v1/guest/items/:itemId/history': { requests: (w) => w.itemIds.flatMap((id) => [get(`/guest/items/${id}/history`), get(`/guest/items/${id}/history?limit=1`)]) },
  'GET /api/v1/guest/items/:itemId/history/:versionId': { requests: (w) => w.versions.map((v) => get(`/guest/items/${v.itemId}/history/${v.versionId}`)) },
  // Writes (Milestone 1069).
  'POST /api/v1/guest/notebooks/:notebookId/items': perNotebook('POST', '/items', { type: 'note', title: 'swept' }),
  'POST /api/v1/guest/notebooks/:notebookId/notebooks': perNotebook('POST', '/notebooks', { name: 'swept' }),
  'PATCH /api/v1/guest/notebooks/:notebookId': perNotebook('PATCH', '', { name: 'swept' }),
  'PATCH /api/v1/guest/items/:itemId': perItem('PATCH', '', () => ({ title: 'swept' })),
  'POST /api/v1/guest/items/:itemId/trash': perItem('POST', '/trash'),
  'POST /api/v1/guest/items/:itemId/restore': perItem('POST', '/restore'),
  'GET /api/v1/guest/shares/:shareId/trash': {
    writes: true,
    requests: (w) => [...w.shareIds, 'no-such-share'].flatMap((id) => [get(`/guest/shares/${id}/trash`), get(`/guest/shares/${id}/trash?cursor=not-a-cursor`)]),
  },
  'POST /api/v1/guest/items/:itemId/move': perItem('POST', '/move', (w) => ({ fromNotebookId: w.notebookIds[0], toNotebookId: w.notebookIds[1] })),
  // A tag only an unshared item has: nothing may show that it exists.
  'POST /api/v1/guest/items/:itemId/tags': perItem('POST', '/tags', () => ({ name: 'zq-tagUnshared-marker' })),
  'POST /api/v1/guest/items/:itemId/tags/remove': perItem('POST', '/tags/remove', () => ({ name: 'zq-tagUnshared-marker' })),
  // Task work (Milestone 1070).
  'PATCH /api/v1/guest/items/:itemId/task': perItem('PATCH', '/task', () => ({ status: 'doing', due: '2027-01-02', priority: 'high' })),
  'POST /api/v1/guest/items/:itemId/task/complete': perItem('POST', '/task/complete'),
  'GET /api/v1/guest/items/:itemId/properties': { writes: true, requests: (w) => w.itemIds.map((id) => get(`/guest/items/${id}/properties`)) },
  'PATCH /api/v1/guest/items/:itemId/properties': perItem('PATCH', '/properties', () => ({ propertyId: 'builtin:person:email', value: 'swept', basedOnRevision: 0 })),
  'POST /api/v1/guest/items/:itemId/attachments/:attachmentId/annotation-layer': {
    writes: true, requests: (w) => w.attachments.map((a) => change('POST', `/guest/items/${a.itemId}/attachments/${a.attachmentId}/annotation-layer`)),
  },
  'POST /api/v1/guest/items/:itemId/attachments': {
    writes: true,
    requests: (w) => w.itemIds.flatMap((id) => [change('POST', `/guest/items/${id}/attachments`, { uploadId: w.attachments[0]!.attachmentId }), change('POST', `/guest/items/${id}/attachments`, { uploadId: 'no-such-upload' })]),
  },
  'POST /api/v1/guest/uploads': { writes: true, requests: () => [change('POST', '/guest/uploads', { size: 10, name: 'a.txt' })] },
  'GET /api/v1/guest/uploads/:id': { writes: true, requests: () => [get('/guest/uploads/no-such-upload')] },
  'PUT /api/v1/guest/uploads/:id/chunks/:index': { writes: true, requests: () => [change('PUT', '/guest/uploads/no-such-upload/chunks/0', {})] },
  'POST /api/v1/guest/uploads/:id/complete': { writes: true, requests: () => [change('POST', '/guest/uploads/no-such-upload/complete')] },
  'DELETE /api/v1/guest/uploads/:id': { writes: true, requests: () => [change('DELETE', '/guest/uploads/no-such-upload')] },
  // Comments (Milestone 1073).
  'GET /api/v1/guest/items/:itemId/comment-threads': { requests: (w) => w.itemIds.map((id) => get(`/guest/items/${id}/comment-threads`)) },
  'POST /api/v1/guest/items/:itemId/comment-threads': perItem('POST', '/comment-threads', () => ({ anchor: { kind: 'item' }, body: 'swept' })),
  'POST /api/v1/guest/items/:itemId/comment-threads/:threadId/replies': { writes: true, requests: (w) => w.comments.map((c) => change('POST', `/guest/items/${c.itemId}/comment-threads/${c.threadId}/replies`, { body: 'swept' })) },
  'POST /api/v1/guest/items/:itemId/comment-threads/:threadId/resolve': { writes: true, requests: (w) => w.comments.map((c) => change('POST', `/guest/items/${c.itemId}/comment-threads/${c.threadId}/resolve`)) },
  'POST /api/v1/guest/items/:itemId/comment-threads/:threadId/reopen': { writes: true, requests: (w) => w.comments.map((c) => change('POST', `/guest/items/${c.itemId}/comment-threads/${c.threadId}/reopen`)) },
  'PATCH /api/v1/guest/items/:itemId/comments/:commentId': { writes: true, requests: (w) => w.comments.map((c) => change('PATCH', `/guest/items/${c.itemId}/comments/${c.commentId}`, { body: 'swept' })) },
  'DELETE /api/v1/guest/items/:itemId/comments/:commentId': { writes: true, requests: (w) => w.comments.map((c) => change('DELETE', `/guest/items/${c.itemId}/comments/${c.commentId}`)) },
};

/** Every content route of one public link's visit, the refused requests included (Milestone 1062). `:linkId` is the link asked, whosever visit is presented. */
export const PUBLIC_ROUTE_SWEEP: Readonly<Record<string, (linkId: string, world: SweepWorld) => SweepRequest[]>> = {
  'GET /api/v1/public/links/:linkId/visit': (id) => [get(`/public/links/${id}/visit`)],
  'GET /api/v1/public/links/:linkId/share': (id) => [get(`/public/links/${id}/share`), get(`/public/links/${id}/share?unknown=1`)],
  'GET /api/v1/public/links/:linkId/items': (id, w) => [
    get(`/public/links/${id}/items`),
    get(`/public/links/${id}/items?limit=1`),
    get(`/public/links/${id}/items?cursor=not-a-cursor`),
    ...w.notebookIds.map((notebookId) => get(`/public/links/${id}/items?notebookId=${notebookId}`)),
  ],
  'GET /api/v1/public/links/:linkId/items/:itemId': (id, w) => w.itemIds.map((item) => get(`/public/links/${id}/items/${item}`)),
  'GET /api/v1/public/links/:linkId/items/:itemId/document': (id, w) => [
    ...w.itemIds.map((item) => get(`/public/links/${id}/items/${item}/document`)),
    ...w.layers.map((layer) => get(`/public/links/${id}/items/${layer.itemId}/document?docId=${encodeURIComponent(layer.docId)}`)),
  ],
  'GET /api/v1/public/links/:linkId/items/:itemId/attachments': (id, w) => w.itemIds.map((item) => get(`/public/links/${id}/items/${item}/attachments`)),
  'GET /api/v1/public/links/:linkId/items/:itemId/attachments/:attachmentId': (id, w) => w.attachments.flatMap((a) => {
    const path = `/public/links/${id}/items/${a.itemId}/attachments/${a.attachmentId}`;
    return [get(path), get(`${path}?disposition=inline`), get(`${path}?disposition=attachment`)];
  }),
};
