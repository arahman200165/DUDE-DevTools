/** Only these owner APIs are reachable from a linked sample renderer. Administration, external imports and link/archive fetches stay outside the partition. */
const API_RULES: Readonly<Record<string, readonly RegExp[]>> = {
  GET: [
    /^\/api\/v1\/(?:hello|auth\/session|jobs|queue)$/,
    /^\/api\/v1\/web\/(?:snapshot|changes|access|realtime)$/,
    /^\/api\/v1\/(?:realtime|savesphere\/doc)$/,
    /^\/api\/v1\/(?:blob|blobs|uploads)\/[A-Za-z0-9_-]+$/,
    /^\/api\/v1\/savesphere\/(?:items(?:\/[A-Za-z0-9_-]+(?:\/(?:attachments|links|backlinks|history(?:\/compare)?|doc(?:\/updates)?))?)?|inbox(?:\/count)?|needs-review|feed|search|tags|collections(?:\/tree|\/[^/]+\/items)?|trash|recognition)$/,
    /^\/api\/v1\/savesphere\/(?:blobs\/[^/]+|items\/[^/]+\/attachments\/[^/]+(?:\/export-annotated\/[^/]+)?)$/,
  ],
  HEAD: [/^\/api\/v1\/savesphere\/blobs\/[a-f0-9]{64}$/],
  POST: [
    /^\/api\/v1\/web\/(?:attach|push)$/,
    /^\/api\/v1\/uploads(?:\/[A-Za-z0-9_-]+\/complete)?$/,
    /^\/api\/v1\/savesphere\/(?:captures|items|links|collections(?:\/reorder|\/[^/]+\/(?:trash|restore))?|tags\/[^/]+\/merge)$/,
    /^\/api\/v1\/savesphere\/items\/[^/]+\/(?:restore|trash|resolve-review|tags|attachments|doc\/updates|history\/[^/]+\/restore|attachments\/[^/]+\/(?:annotation-layer|export-annotated|trash|restore))$/,
    /^\/api\/v1\/savesphere\/inbox\/(?:triage|snooze|items\/[^/]+\/triage)$/,
  ],
  PUT: [/^\/api\/v1\/web\/state$/, /^\/api\/v1\/uploads\/[^/]+\/chunks\/\d+$/, /^\/api\/v1\/savesphere\/collections\/[^/]+\/items\/[^/]+$/],
  PATCH: [/^\/api\/v1\/savesphere\/(?:items|collections|tags|links)\/[^/]+$/],
  DELETE: [/^\/api\/v1\/savesphere\/(?:items\/[^/]+\/tags\/[^/]+|links\/[^/]+|collections\/[^/]+\/items\/[^/]+)$/, /^\/api\/v1\/uploads\/[^/]+$/],
};

export function permitsSampleRequest(rawUrl: string, method: string, baseUrl: string, linkedHub: boolean): boolean {
  try {
    const url = new URL(rawUrl);
    const base = new URL(baseUrl);
    if (url.protocol === 'blob:' || url.protocol === 'data:') return method === 'GET';
    if (url.username || url.password || url.host !== base.host) return false;
    if (url.protocol !== base.protocol && !(linkedHub && url.protocol === 'wss:' && base.protocol === 'https:')) return false;
    // The API has no encoded structural segments. Reject malformed/encoded paths before matching.
    const path = decodeURIComponent(url.pathname);
    if (path.includes('\\') || /%2f|%5c|%00/i.test(url.pathname)) return false;
    if (path.startsWith('/api/') || url.protocol === 'wss:') return linkedHub && (API_RULES[method]?.some(rule => rule.test(path)) ?? false);
    return method === 'GET' || method === 'HEAD';
  } catch {
    return false;
  }
}
