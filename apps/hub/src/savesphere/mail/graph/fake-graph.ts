import { GRAPH_CONSUMER_TENANT_ID } from '@dude-devtools/contracts/hub';

/**
 * Spec-only stand-in for the Microsoft identity platform token endpoint and the Microsoft Graph REST API (32-SS3, Milestone 908): one in-memory mailbox and Teams self-chat behind an injectable `fetch`, so no spec
 * touches the network. It records EVERY request (method, host, path), which is how the specs prove the connector only ever issues `GET` to Graph, it ROTATES the refresh token on every refresh (the old one stops
 * working, as the connector must persist the new one), and it can fail on demand (a status per path prefix, an admin-consent refusal, an expired delta position, a revoked grant).
 * Never imported by production code.
 */
export const FAKE_GRAPH_ACCESS_MARKER = 'EwB-ACCESS-MARKER';
export const FAKE_GRAPH_REFRESH_TOKEN = 'M.C500_REFRESH-MARKER-0';
export const FAKE_WORK_TENANT = '11111111-2222-3333-4444-555555555555';
export const FAKE_OBJECT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
export const GRAPH_HOST = 'graph.microsoft.com';
export const LOGIN_HOST = 'login.microsoftonline.com';
export const FAKE_CHAT_ID = '19:self-notes-chat@unq.gbl.spaces';

export interface FakeGraphRequest { method: string; host: string; path: string; query: URLSearchParams; body: string | null; authorization: string | null; /** `now()` of the fake when the request arrived (Milestone 918: the throttle specs read it). */ at: number }
/** OneNote (Milestone 918): a notebook, a section group or section under it, and pages with HTML and resources. */
export interface FakeNoteContainer { id: string; name: string; modified: string; parent: string | null }
export interface FakeNotePage { id: string; section: string; title: string; created: string; modified: string; html: string; ink: string | null; gone: boolean }
export interface FakeNoteResource { id: string; bytes: Uint8Array; type: string }
export interface FakeGraphMessage {
  id: string; folderId: string; raw: Uint8Array; received: string; modified: string; categories: string[]; isDraft: boolean; ver: number; removed: boolean;
}
export interface FakeChatMessage { id: string; created: string; modified: string; content: string; contentType: 'text' | 'html'; messageType: string; deleted: boolean; attachments: Array<{ name: string; url: string }> }
interface FakeFolder { id: string; name: string; parent: string | null; wellKnown?: string }
export interface FakeFailure { status: number; headers?: Record<string, string>; body?: unknown }

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const b64url = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export class FakeGraph {
  readonly requests: FakeGraphRequest[] = [];
  email = 'owner@example.test';
  /** The tenant the id token names; the consumer tenant makes the account personal. */
  tenantId = FAKE_WORK_TENANT;
  objectId = FAKE_OBJECT_ID;
  meId = 'me-user-0001';
  readonly folders: FakeFolder[] = [
    { id: 'AAMk-inbox', name: 'Inbox', parent: null, wellKnown: 'inbox' },
    { id: 'AAMk-archive', name: 'Archive', parent: null },
    { id: 'AAMk-receipts', name: 'Receipts', parent: 'AAMk-archive' },
  ];
  readonly messages = new Map<string, FakeGraphMessage>();
  readonly chatMessages: FakeChatMessage[] = [];
  /** Every `me/sendMail` the fake accepted (Milestone 1041). */
  readonly sent: Array<{ authorization: string | null; body: string | null }> = [];
  private lastBody: string | null = null;
  readonly notebooks: FakeNoteContainer[] = [];
  readonly sectionGroups: FakeNoteContainer[] = [];
  readonly sections: FakeNoteContainer[] = [];
  readonly notePages: FakeNotePage[] = [];
  readonly noteResources = new Map<string, FakeNoteResource>();
  /** The clock the `at` of a request reads (specs inject theirs). */
  now: () => number = () => Date.now();
  /** Called for every request as it arrives (specs advance their clock or cancel a run from here). */
  onRequest: ((request: FakeGraphRequest) => void) | null = null;
  /** Access tokens issued before this count are no longer valid (401 `InvalidAuthenticationToken`): the token expired. */
  private minAccess = 0;
  /** Where the Teams self-chat is found: `48:notes`, only through the member list, or not at all. */
  chat: 'notes' | 'members' | 'none' = 'notes';
  /** Messages per page of every list (so a spec can force paging). */
  pageSize = 100;
  /** Delta tokens below this version are gone (Graph answers 410 `syncStateNotFound`). */
  minDeltaVersion = 0;
  /** Scopes the code exchange reports; `undefined` echoes the requested ones (minus `Chat.Read` when `grantChat` is false). */
  grantedScope: string | undefined = undefined;
  grantChat = true;
  returnRefreshToken = true;
  /** The token endpoint refuses the code exchange with this AADSTS code (65001 = admin consent required). */
  exchangeRefusal: { error: string; codes: number[]; description?: string } | null = null;
  /** `path prefix -> failures` consumed one per matching request (a status of 0 is a network error). Graph paths exclude `/v1.0`; the token endpoint's include the authority. */
  readonly failures = new Map<string, FakeFailure[]>();
  private readonly validRefresh = new Set<string>();
  private refreshCounter = 0;
  private accessCounter = 0;
  private versionCounter = 0;
  private idCounter = 0;
  /** Starts at the capture fixture's clock, so every tick is later than the moment a spec links. */
  clock = Date.parse('2026-10-31T00:00:00Z');
  readonly issuedAccessTokens: string[] = [];
  readonly issuedRefreshTokens: string[] = [];

  /** Strictly increasing ISO time (one second apart), so high-water marks order. */
  tick(): string { this.clock += 1000; return new Date(this.clock).toISOString().replace('.000Z', 'Z'); }
  newId(prefix = 'AAMk-msg'): string { this.idCounter += 1; return `${prefix}-${this.idCounter.toString(16).padStart(4, '0')}`; }
  get version(): number { return this.versionCounter; }

  /** A message arrives in a folder (default the Inbox). */
  addMessage(input: { raw: Uint8Array; folderId?: string; id?: string; categories?: string[]; isDraft?: boolean; received?: string }): FakeGraphMessage {
    const at = this.tick();
    const message: FakeGraphMessage = {
      id: input.id ?? this.newId(), folderId: input.folderId ?? 'AAMk-inbox', raw: input.raw, received: input.received ?? at, modified: at, categories: [...(input.categories ?? [])], isDraft: input.isDraft === true,
      ver: (this.versionCounter += 1), removed: false,
    };
    this.messages.set(message.id, message);
    return message;
  }

  /** The owner changes a message (a category, a move): its last-modified time and delta version move, its receivedDateTime does not. */
  touch(id: string, change: { addCategory?: string; folderId?: string }): void {
    const message = this.messages.get(id)!;
    if (change.addCategory !== undefined && !message.categories.includes(change.addCategory)) message.categories.push(change.addCategory);
    if (change.folderId !== undefined) message.folderId = change.folderId;
    message.modified = this.tick();
    message.ver = (this.versionCounter += 1);
  }

  remove(id: string): void {
    const message = this.messages.get(id)!;
    message.removed = true;
    message.modified = this.tick();
    message.ver = (this.versionCounter += 1);
  }

  /** Every access token issued so far expires; the connector must refresh (and rotate the refresh token) to go on. */
  expireAccess(): void { this.minAccess = this.accessCounter + 1; }

  addNotebook(name: string, id = this.newId('nb')): FakeNoteContainer {
    const c: FakeNoteContainer = { id, name, modified: this.tick(), parent: null };
    this.notebooks.push(c);
    return c;
  }

  /** A section group under a notebook or another section group. */
  addSectionGroup(parent: string, name: string, id = this.newId('sg')): FakeNoteContainer {
    const c: FakeNoteContainer = { id, name, modified: this.tick(), parent };
    this.sectionGroups.push(c);
    return c;
  }

  addSection(parent: string, name: string, id = this.newId('sec')): FakeNoteContainer {
    const c: FakeNoteContainer = { id, name, modified: this.tick(), parent };
    this.sections.push(c);
    return c;
  }

  addNotePage(section: string, input: { title?: string; html?: string; id?: string; ink?: string } = {}): FakeNotePage {
    const at = this.tick();
    const id = input.id ?? this.newId('pg');
    const title = input.title ?? 'A page';
    const page: FakeNotePage = { id, section, title, created: at, modified: at, html: input.html ?? `<html><head><title>${title}</title></head><body><p>Body of ${title}</p></body></html>`, ink: input.ink ?? null, gone: false };
    this.notePages.push(page);
    return page;
  }

  /** The owner edits a page: its last-modified time moves. */
  editNotePage(id: string, html: string): void {
    const page = this.notePages.find((p) => p.id === id)!;
    page.html = html;
    page.modified = this.tick();
  }

  addNoteResource(bytes: Uint8Array, type = 'image/png', id = this.newId('res')): FakeNoteResource {
    const r: FakeNoteResource = { id, bytes, type };
    this.noteResources.set(id, r);
    return r;
  }

  /** The URL a page's HTML carries for a resource. */
  resourceUrl(id: string): string { return `https://${GRAPH_HOST}/v1.0/users/me-user/onenote/resources/${id}/$value`; }

  addChatMessage(content: string, options: { html?: boolean; id?: string; messageType?: string; deleted?: boolean; modified?: string; attachments?: Array<{ name: string; url: string }> } = {}): FakeChatMessage {
    const at = options.modified ?? this.tick();
    const message: FakeChatMessage = {
      id: options.id ?? `${Date.parse(at)}`, created: at, modified: at, content, contentType: options.html === true ? 'html' : 'text', messageType: options.messageType ?? 'message', deleted: options.deleted === true, attachments: options.attachments ?? [],
    };
    this.chatMessages.push(message);
    return message;
  }

  editChatMessage(id: string, content: string): void {
    const message = this.chatMessages.find((m) => m.id === id)!;
    message.content = content;
    message.modified = this.tick();
  }

  /** Graph forgets every delta position issued so far (the next delta request with an old token is a 410); tokens issued from now on are valid. */
  expireDelta(): void { this.versionCounter += 1; this.minDeltaVersion = this.versionCounter; }

  /** Makes the next refresh token the only valid one, as after a rotation (used to test a revoked grant: pass nothing and every refresh fails). */
  revokeAll(): void { this.validRefresh.clear(); }

  requestsTo(host: string): FakeGraphRequest[] { return this.requests.filter((r) => r.host === host); }
  graphRequests(): FakeGraphRequest[] { return this.requestsTo(GRAPH_HOST); }

  private take(path: string): FakeFailure | undefined {
    for (const [prefix, queue] of this.failures) if (path.startsWith(prefix) && queue.length > 0) return queue.shift();
    return undefined;
  }

  private inFolder(folderId: string): string {
    return this.folders.find((f) => f.wellKnown === folderId.toLowerCase())?.id ?? folderId;
  }

  private newAccess(): string {
    this.accessCounter += 1;
    const token = `${FAKE_GRAPH_ACCESS_MARKER}-${this.accessCounter}`;
    this.issuedAccessTokens.push(token);
    return token;
  }

  private newRefresh(): string {
    const token = `${FAKE_GRAPH_REFRESH_TOKEN.slice(0, -1)}${this.refreshCounter}`;
    this.refreshCounter += 1;
    this.validRefresh.add(token);
    this.issuedRefreshTokens.push(token);
    return token;
  }

  private idToken(): string {
    return `${b64url({ alg: 'none' })}.${b64url({ tid: this.tenantId, oid: this.objectId, preferred_username: this.email })}.sig`;
  }

  private token(form: URLSearchParams): Response {
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      if (this.exchangeRefusal !== null) {
        return json(400, {
          error: this.exchangeRefusal.error, error_codes: this.exchangeRefusal.codes,
          error_description: this.exchangeRefusal.description ?? `AADSTS${this.exchangeRefusal.codes[0] ?? 0}: refused. Trace ID: 0000 Correlation ID: 1111`,
        });
      }
      if (form.get('code') !== 'code-ok' || form.get('code_verifier') === null || form.get('client_secret') !== null) return json(400, { error: 'invalid_grant', error_codes: [70000] });
      const requested = (form.get('scope') ?? '').split(' ').filter((s) => s.length > 0).filter((s) => this.grantChat || s !== 'Chat.Read');
      return json(200, {
        token_type: 'Bearer', scope: this.grantedScope ?? requested.join(' '), access_token: this.newAccess(), ...(this.returnRefreshToken ? { refresh_token: this.newRefresh() } : {}), id_token: this.idToken(), expires_in: 3599,
      });
    }
    if (grant === 'refresh_token') {
      const given = form.get('refresh_token') ?? '';
      if (!this.validRefresh.has(given)) return json(400, { error: 'invalid_grant', error_codes: [70000], error_description: 'AADSTS70000: expired or revoked.' });
      this.validRefresh.delete(given); // rotation: the old token is spent
      return json(200, { token_type: 'Bearer', scope: 'Mail.Read User.Read', access_token: this.newAccess(), refresh_token: this.newRefresh(), expires_in: 3599 });
    }
    return json(400, { error: 'unsupported_grant_type' });
  }

  private mailJson(m: FakeGraphMessage): Record<string, unknown> {
    return { id: m.id, receivedDateTime: m.received, lastModifiedDateTime: m.modified, categories: m.categories, isDraft: m.isDraft };
  }

  private page(url: URL, items: unknown[]): { value: unknown[]; link: string | null } {
    const skip = Number(url.searchParams.get('$skip') ?? '0');
    const top = Math.min(this.pageSize, Number(url.searchParams.get('$top') ?? '1000') || 1000);
    const slice = items.slice(skip, skip + top);
    if (skip + top >= items.length) return { value: slice, link: null };
    const next = new URL(url.href);
    next.searchParams.set('$skip', String(skip + top));
    return { value: slice, link: next.href };
  }

  private deltaResponse(url: URL, folderId: string): Response {
    const folder = this.inFolder(folderId);
    if (!this.folders.some((f) => f.id === folder)) return json(404, { error: { code: 'ErrorInvalidIdMalformed', message: 'folder gone' } });
    const deltaToken = url.searchParams.get('$deltatoken');
    let list: FakeGraphMessage[];
    const entries = (items: FakeGraphMessage[]): unknown[] => items.map((m) => (m.removed ? { id: m.id, '@removed': { reason: 'deleted' } } : this.mailJson(m)));
    if (deltaToken !== null) {
      const from = Number(deltaToken);
      if (!Number.isFinite(from) || from < this.minDeltaVersion) return json(410, { error: { code: 'syncStateNotFound', message: 'delta token expired' } });
      list = [...this.messages.values()].filter((m) => m.folderId === folder && m.ver > from).sort((a, b) => a.ver - b.ver);
    } else {
      const since = /receivedDateTime ge (\S+)/.exec(url.searchParams.get('$filter') ?? '')?.[1];
      list = [...this.messages.values()].filter((m) => m.folderId === folder && !m.removed && (since === undefined || m.received >= since)).sort((a, b) => (a.received < b.received ? -1 : a.received > b.received ? 1 : a.ver - b.ver));
    }
    const { value, link } = this.page(url, entries(list));
    if (link !== null) return json(200, { value, '@odata.nextLink': link });
    const finalLink = new URL(url.href);
    finalLink.searchParams.delete('$skip');
    finalLink.searchParams.delete('$filter');
    finalLink.searchParams.set('$deltatoken', String(this.versionCounter));
    return json(200, { value, '@odata.deltaLink': finalLink.href });
  }

  private onenote(segs: string[], url: URL): Response {
    const list = (items: FakeNoteContainer[]): Response => {
      const { value, link } = this.page(url, items.map((c) => ({ id: c.id, displayName: c.name, lastModifiedDateTime: c.modified })));
      return json(200, { value, ...(link === null ? {} : { '@odata.nextLink': link }) });
    };
    const [root, id, leaf] = segs;
    if (root === 'notebooks' && id === undefined) return list(this.notebooks);
    if ((root === 'notebooks' || root === 'sectionGroups') && id !== undefined) {
      const known = root === 'notebooks' ? this.notebooks.some((n) => n.id === id) : this.sectionGroups.some((g) => g.id === id);
      if (!known) return json(404, { error: { code: '20102', message: 'no such container' } });
      if (leaf === 'sectionGroups') return list(this.sectionGroups.filter((g) => g.parent === id));
      if (leaf === 'sections') return list(this.sections.filter((x) => x.parent === id));
    }
    if (root === 'sections' && id !== undefined && leaf === 'pages') {
      if (!this.sections.some((x) => x.id === id)) return json(404, { error: { code: '20102', message: 'no such section' } });
      const { value, link } = this.page(url, this.notePages.filter((p) => p.section === id && !p.gone).map((p) => ({ id: p.id, title: p.title, createdDateTime: p.created, lastModifiedDateTime: p.modified })));
      return json(200, { value, ...(link === null ? {} : { '@odata.nextLink': link }) });
    }
    if (root === 'pages' && id !== undefined && leaf === 'content') {
      const page = this.notePages.find((p) => p.id === id);
      if (page === undefined || page.gone) return json(404, { error: { code: '20102', message: 'no such page' } });
      if (url.searchParams.get('includeinkML') === 'true' && page.ink !== null) {
        const boundary = 'fake-boundary';
        const body = `--${boundary}\r\nContent-Type: text/html\r\n\r\n${page.html}\r\n--${boundary}\r\nContent-Type: application/inkml+xml\r\n\r\n${page.ink}\r\n--${boundary}--\r\n`;
        return new Response(body, { status: 200, headers: { 'content-type': `multipart/mixed; boundary=${boundary}` } });
      }
      return new Response(page.html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (root === 'resources' && id !== undefined && leaf === '$value') {
      const resource = this.noteResources.get(id);
      if (resource === undefined) return json(404, { error: { code: '20102', message: 'no such resource' } });
      return new Response(Buffer.from(resource.bytes), { status: 200, headers: { 'content-type': resource.type } });
    }
    return json(404, { error: { code: 'NotFound', message: 'the fake does not know this OneNote path' } });
  }

  private api(method: string, url: URL, authorization: string | null): Response {
    const path = url.pathname.replace(/^\/v1\.0/, '');
    const failure = this.take(path);
    if (failure !== undefined) {
      if (failure.status === 0) throw new TypeError('network down');
      return json(failure.status, failure.body ?? { error: { code: 'fail', message: 'injected' } }, failure.headers);
    }
    if (authorization === null || !authorization.startsWith(`Bearer ${FAKE_GRAPH_ACCESS_MARKER}`)) return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'bad token' } });
    if (Number(authorization.slice(`Bearer ${FAKE_GRAPH_ACCESS_MARKER}-`.length)) < this.minAccess) return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'token expired' } });
    // The email digest (Milestone 1041): the one POST the fake accepts, `me/sendMail`, recorded for the spec.
    if (method === 'POST' && path === '/me/sendMail') {
      this.sent.push({ authorization, body: this.lastBody });
      return new Response(null, { status: 202 });
    }
    if (method !== 'GET') return json(405, { error: { code: 'methodNotAllowed', message: 'the fake accepts GET only' } });
    const segs = path.split('/').filter((s) => s.length > 0).map((s) => decodeURIComponent(s));
    if (segs[0] !== 'me') return json(404, { error: { code: 'NotFound', message: 'x' } });
    if (segs.length === 1) return json(200, { id: this.meId, mail: this.email, userPrincipalName: this.email });

    const folderJson = (f: FakeFolder): Record<string, unknown> => ({
      id: f.id, displayName: f.name, parentFolderId: f.parent ?? 'AAMk-root', totalItemCount: [...this.messages.values()].filter((m) => m.folderId === f.id && !m.removed).length,
      childFolderCount: this.folders.filter((c) => c.parent === f.id).length,
    });
    if (segs[1] === 'mailFolders') {
      if (segs.length === 2) return json(200, { value: this.folders.filter((f) => f.parent === null).map(folderJson) });
      const folder = this.folders.find((f) => f.id === this.inFolder(segs[2]!));
      if (folder === undefined) return json(404, { error: { code: 'ErrorItemNotFound', message: 'no folder' } });
      if (segs.length === 3) return json(200, folderJson(folder));
      if (segs[3] === 'childFolders') return json(200, { value: this.folders.filter((f) => f.parent === folder.id).map(folderJson) });
      if (segs[3] === 'messages' && segs[4] === 'delta') return this.deltaResponse(url, folder.id);
    }
    if (segs[1] === 'messages') {
      if (segs.length === 2) {
        const filter = url.searchParams.get('$filter') ?? '';
        const from = /lastModifiedDateTime ge (\S+)/.exec(filter)?.[1];
        const category = /categories\/any\(c:c eq '((?:[^']|'')*)'\)/.exec(filter)?.[1]?.replace(/''/g, "'");
        const list = [...this.messages.values()].filter((m) => !m.removed && (from === undefined || m.modified >= from) && (category === undefined || m.categories.includes(category)))
          .sort((a, b) => (a.modified < b.modified ? -1 : a.modified > b.modified ? 1 : a.ver - b.ver));
        const { value, link } = this.page(url, list.map((m) => this.mailJson(m)));
        return json(200, { value, ...(link === null ? {} : { '@odata.nextLink': link }) });
      }
      const message = this.messages.get(segs[2]!);
      if (message === undefined || message.removed) return json(404, { error: { code: 'ErrorItemNotFound', message: 'gone' } });
      if (segs[3] === '$value') return new Response(Buffer.from(message.raw), { status: 200, headers: { 'content-type': 'message/rfc822' } });
    }
    if (segs[1] === 'onenote') return this.onenote(segs.slice(2), url);
    if (segs[1] === 'chats') {
      const selfChat = { id: FAKE_CHAT_ID, chatType: 'oneOnOne' };
      if (segs.length === 3 && segs[2] === '48:notes') return this.chat === 'notes' ? json(200, selfChat) : json(404, { error: { code: 'NotFound', message: 'no notes chat' } });
      if (segs.length === 2) {
        const others = { id: '19:other@unq.gbl.spaces', chatType: 'oneOnOne', members: [{ userId: this.meId }, { userId: 'someone-else' }] };
        const self = { ...selfChat, members: [{ userId: this.meId }] };
        return json(200, { value: this.chat === 'members' ? [others, self] : [others] });
      }
      if (segs[3] === 'messages' && segs[2] === FAKE_CHAT_ID && this.chat !== 'none') {
        const since = /lastModifiedDateTime gt (\S+)/.exec(url.searchParams.get('$filter') ?? '')?.[1];
        const list = this.chatMessages.filter((m) => since === undefined || m.modified > since).sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
        const { value, link } = this.page(url, list.map((m) => ({
          id: m.id, createdDateTime: m.created, lastModifiedDateTime: m.modified, messageType: m.messageType, deletedDateTime: m.deleted ? m.modified : null, body: { contentType: m.contentType, content: m.content },
          attachments: m.attachments.map((a) => ({ name: a.name, contentUrl: a.url })),
        })));
        return json(200, { value, ...(link === null ? {} : { '@odata.nextLink': link }) });
      }
    }
    return json(404, { error: { code: 'NotFound', message: 'the fake does not know this path' } });
  }

  readonly fetch = (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : null;
    const headers = new Headers(init?.headers);
    const request: FakeGraphRequest = { method, host: url.host, path: url.pathname, query: url.searchParams, body, authorization: headers.get('authorization'), at: this.now() };
    this.requests.push(request);
    this.lastBody = body;
    this.onRequest?.(request);
    try {
      if (url.host === LOGIN_HOST) {
        const failure = this.take(url.pathname);
        if (failure !== undefined) {
          if (failure.status === 0) return Promise.reject(new TypeError('network down'));
          return Promise.resolve(json(failure.status, failure.body ?? { error: 'temporarily_unavailable' }, failure.headers));
        }
        return Promise.resolve(this.token(new URLSearchParams(body ?? '')));
      }
      if (url.host === GRAPH_HOST) return Promise.resolve(this.api(method, url, headers.get('authorization')));
      return Promise.resolve(json(404, { error: 'unknown host' }));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new TypeError('network down'));
    }
  };
}

export const CONSUMER_TENANT = GRAPH_CONSUMER_TENANT_ID;
