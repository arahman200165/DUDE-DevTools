import { permitsSampleRequest } from './sample-window-policy';

describe('sample renderer network boundary', () => {
  const hub = 'https://127.0.0.1:39872';

  it('allows its own resources and typed document, edit, and sync routes', () => {
    expect(permitsSampleRequest(`${hub}/main.js`, 'GET', hub, true)).toBe(true);
    expect(permitsSampleRequest(`${hub}/api/v1/savesphere/items/record`, 'PATCH', hub, true)).toBe(true);
    expect(permitsSampleRequest('wss://127.0.0.1:39872/api/v1/savesphere/doc', 'GET', hub, true)).toBe(true);
    expect(permitsSampleRequest(`${hub}/api/v1/web/push`, 'POST', hub, true)).toBe(true);
  });

  it('refuses external endpoints, administration, connector routes and metadata fetches', () => {
    for (const url of [
      'https://other.invalid/api/v1/web/push', 'https://127.0.0.1:39873/api/v1/web/push',
      `${hub}/api/v1/backup/restore`, `${hub}/api/v1/savesphere/bookmarks/record/refetch`,
      `${hub}/api/v1/savesphere/imports/graph`, `${hub}/api/v1/savesphere/items/%2Fsomething`,
    ]) expect(permitsSampleRequest(url, 'POST', hub, true)).toBe(false);
    expect(permitsSampleRequest(`${hub}/api/v1/savesphere/items`, 'GET', hub, false)).toBe(false);
  });
});
