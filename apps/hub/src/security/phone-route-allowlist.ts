/**
 * Every owner route the Android owner token (`dpt_`) may reach (PD-283 as amended: sharing, comments, Copilot, summaries, related items). Deny by default: a route added to the Hub is refused
 * until it is named here, which is a security decision. `route-gating.spec.ts` proves it both ways (every entry is registered and accepts the token; every other route refuses it).
 * Paths are Fastify route patterns as registered. HEAD counts as GET.
 */
const saveSphere = (route: string): string => route.replace(' ', ' /api/v1/savesphere');

export const PHONE_OWNER_ROUTES: readonly string[] = [
  // The phone's own password entry.
  'POST /api/v1/auth/owner/phone/step-up',
  // Sharing and guests (creating an invite or a public link also needs a password entry in the last 5 minutes, PD-279).
  ...['GET /sharing', 'PATCH /sharing', 'POST /sharing/pause', 'GET /sharing/overview', 'POST /sharing/marks', 'POST /sharing/treat-as-mine', 'GET /sharing/invite-mail', 'PUT /sharing/invite-mail',
    'GET /shares', 'POST /shares', 'POST /shares/candidates', 'GET /shares/:shareId', 'PATCH /shares/:shareId', 'POST /shares/:shareId/revoke', 'POST /shares/:shareId/members', 'DELETE /shares/:shareId/members/:guestId',
    'POST /shares/:shareId/items', 'DELETE /shares/:shareId/items/:itemId', 'GET /presets', 'POST /presets', 'PATCH /presets/:presetId', 'DELETE /presets/:presetId',
    'GET /guests', 'POST /guests/invites', 'POST /guests/invites/:inviteId/revoke', 'POST /guests/:guestId/revoke', 'GET /guests/:guestId/sessions', 'POST /guests/:guestId/sessions/revoke', 'DELETE /guests/:guestId/sessions/:sessionId',
    'GET /public-links', 'POST /public-links', 'POST /public-links/candidates', 'GET /public-links/:linkId', 'PATCH /public-links/:linkId', 'POST /public-links/:linkId/revoke', 'GET /public-links/:linkId/access',
  ].map(saveSphere),
  // Comments.
  ...['GET /items/:itemId/comment-threads', 'POST /items/:itemId/comment-threads', 'POST /items/:itemId/comment-threads/:threadId/replies', 'POST /items/:itemId/comment-threads/:threadId/resolve',
    'POST /items/:itemId/comment-threads/:threadId/reopen', 'PATCH /items/:itemId/comments/:commentId', 'DELETE /items/:itemId/comments/:commentId',
  ].map(saveSphere),
  // Copilot, summaries and related items.
  ...['POST /copilot/ask', 'POST /copilot/preview', 'GET /copilot/threads', 'DELETE /copilot/threads', 'GET /copilot/threads/:id', 'DELETE /copilot/threads/:id',
    'GET /summaries', 'POST /summaries', 'POST /summaries/preview', 'DELETE /summaries/:id', 'GET /items/:id/related',
  ].map(saveSphere),
];

export function isPhoneOwnerRoute(method: string | undefined, url: string | undefined): boolean {
  if (method === undefined || url === undefined) return false;
  return PHONE_OWNER_ROUTES.includes(`${method === 'HEAD' ? 'GET' : method} ${url}`);
}
