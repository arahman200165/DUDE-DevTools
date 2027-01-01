import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OWNER_BRIDGE_OPS, VAULT_OP_PARSERS } from '@dude-devtools/contracts';
import { EXPORT_FORMAT_VERSION, VAULT_ITEM_TYPES } from '@dude-devtools/savesphere';
import { contradictsByNegation } from '@dude-devtools/savesphere-ai';
import type { Db } from '@dude-devtools/sqlite-store';
import { hubPaths } from '../config/data-dir.js';
import { openHubDb } from '../db/open-hub-db.js';
import { openSaveSphereDb } from '../savesphere-db/open.js';
import { PHONE_OWNER_ROUTES } from '../security/phone-route-allowlist.js';
import { RELATED_QUERY_VECTORS } from './summaries/related-service.js';

/**
 * The 32-SS6 as-built constraint audit for the WHOLE phase (Milestone 1116; PD-294, PD-295), in the style of `savesphere-ss5-asbuilt-audit.spec.ts`. It READS `docs/delivery/PHASE32SS6_PLAN.md` and
 * `PHASE32SS6_ACCEPTANCE.md`:
 *
 *  - every bullet of PD-295 "As-built constraints this phase must resolve", every gap of PD-291 and every requirement of PD-294 "SS6 BUILT needs all of" is claimed by EXACTLY ONE entry here (a bullet added
 *    without an entry fails; an entry whose bullet is gone fails), and each entry asserts the resolution in code and cites the suite that proves the behavior (the cited file must exist);
 *  - every wrap-up milestone of the milestone map has its "as built" entry;
 *  - every `OWED-*` id of the plan is carried by this phase's acceptance document (or by the earlier phase that raised it), and every owed script has a heading and a results row;
 *  - what Half 2 opened to other clients stays closed where it must: the phone allowlist, the desktop owner bridge and the desktop vault ops.
 *
 * Behavior across the guest, public and vault surfaces is proven by `exit/guest-vault-exit-ss6.spec.ts`; the client matrix by `tests/savesphere-offline-matrix.spec.ts`.
 */
const ROOT = path.resolve(__dirname, '../../../..');
const file = (p: string): string => path.join(ROOT, p);
const read = (p: string): string => readFileSync(file(p), 'utf8').replace(/\r\n/g, '\n');
const exists = (...paths: string[]): void => { for (const p of paths) expect(existsSync(file(p)), p).toBe(true); };

const PLAN = read('docs/delivery/PHASE32SS6_PLAN.md');
const ACCEPTANCE = read('docs/delivery/PHASE32SS6_ACCEPTANCE.md');

/** The text from `heading` to the next heading of any level. */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n${heading}`);
  expect(start, `section ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + 1);
  const next = rest.slice(heading.length).search(/\n##+ /);
  return next < 0 ? rest : rest.slice(0, heading.length + next);
}
const bullets = (text: string): string[] => text.split('\n').filter((line) => /^\s*- /.test(line)).map((line) => line.trim().slice(2));

function schema(): { content: Db; hub: Db; close: () => void } {
  const root = hubPaths(mkdtempSync(path.join(os.tmpdir(), 'ss-audit-6-')));
  const content = openSaveSphereDb(root);
  const hub = openHubDb({ dbFile: root.dbFile, preMigrationDir: root.preMigrationDir });
  if (content.status !== 'ready' || hub.status !== 'ready') throw new Error('expected ready');
  return { content: content.store.db, hub: hub.hub.db, close: () => { content.store.close(); hub.hub.close(); } };
}
const columns = (db: Db, table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((c) => c.name);
const withSchema = (work: (s: ReturnType<typeof schema>) => void): (() => void) => () => {
  const s = schema();
  try { work(s); } finally { s.close(); }
};

interface Claim { readonly bullet: string; readonly check: () => void }
const claimsEach = (found: readonly string[], claims: readonly Claim[]): void => {
  for (const line of found) expect(claims.filter((c) => line.includes(c.bullet)), line).toHaveLength(1);
  for (const claim of claims) expect(found.filter((line) => line.includes(claim.bullet)), `entry "${claim.bullet}"`).toHaveLength(1);
};

// ---- PD-295 ---------------------------------------------------------------------------------------------------------------------------------------------------

const PD295: readonly Claim[] = [
  {
    // Guests are their own tables in the Hub database; content tables still have no principal.
    bullet: 'One owner and no principal column',
    check: withSchema((s) => {
      expect(columns(s.hub, 'guests').length).toBeGreaterThan(0);
      expect(columns(s.hub, 'guest_sessions')).toContain('guest_id');
      for (const table of ['items', 'collections']) expect(columns(s.content, table).filter((c) => /^(owner|principal|user)_id$/.test(c)), table).toEqual([]);
      exists('apps/hub/src/savesphere/sharing/grant-resolver.ts', 'apps/hub/src/server/guest-leak.spec.ts', 'apps/hub/src/server/guest-isolation.spec.ts');
    }),
  },
  {
    bullet: 'Non-owner Google accounts are refused',
    check: () => {
      expect(read('apps/hub/src/db/migrations/0016-guest-flows.ts')).toContain("CHECK (purpose IN ('signin', 'link', 'invite', 'guest'))");
      exists('apps/hub/src/db/migrations/0016-guest-flows.spec.ts', 'apps/hub/src/server/guest.spec.ts');
    },
  },
  {
    // A second credential family on its own socket; presence is Hub-computed, awareness stays refused.
    bullet: 'The document socket is owner-only',
    check: () => { exists('apps/hub/src/savesphere/docs/guest-doc-socket.spec.ts', 'apps/hub/src/savesphere/docs/item-presence-sockets.spec.ts', 'apps/hub/src/savesphere/docs/doc-socket.spec.ts'); expect(read('apps/hub/src/savesphere/docs/doc-socket.spec.ts')).toMatch(/awareness/i); },
  },
  {
    bullet: 'Wikilinks cache titles inside Yjs state',
    check: withSchema((s) => {
      expect(columns(s.content, 'guest_typed_links').length).toBeGreaterThan(0);
      exists('apps/hub/src/savesphere/sharing/link-pinning.ts', 'apps/hub/src/savesphere/sharing/guest-document.spec.ts');
    }),
  },
  {
    bullet: 'Blobs are found by hash',
    check: () => {
      const routes = read('apps/hub/src/server/guest-sweep-test-helpers.ts');
      expect(routes).toContain("'GET /api/v1/guest/items/:itemId/attachments/:attachmentId'");
      expect(routes).not.toMatch(/\/guest\/[^'\n]*:sha\b/);
    },
  },
  {
    bullet: 'The Hub web guard knows only the owner session',
    check: () => {
      const angular = JSON.parse(read('angular.json')) as { projects: { dude: { architect: Record<string, unknown> } } };
      expect(JSON.stringify(angular.projects.dude.architect['guest'])).toContain('apps/web/src/main.guest.ts');
      expect(read('package.json')).toContain('scripts/add-guest-app.mjs');
      exists('apps/web/src/main.guest.ts', 'scripts/check-guest-bundle-budgets.mjs');
    },
  },
  {
    bullet: 'History rows carry no author',
    check: withSchema((s) => { for (const table of ['doc_updates', 'doc_snapshots', 'item_revisions']) expect(columns(s.content, table), table).toContain('guest_id'); }),
  },
  {
    bullet: 'as-built audit asserts there is no guest or link table',
    check: () => {
      // SS5's audit now reads the schema as SS5 shipped it.
      expect(read('apps/hub/src/savesphere/savesphere-ss5-asbuilt-audit.spec.ts')).toContain('SS5_SAVESPHERE_VERSION');
    },
  },
  {
    // Visits are counted per link and day in their own table, never one audit row each.
    bullet: 'The audit log is capped',
    check: withSchema((s) => {
      expect(columns(s.content, 'public_link_days')).toEqual(expect.arrayContaining(['link_id', 'day']));
      exists('apps/hub/src/savesphere/sharing/link-visits.spec.ts');
    }),
  },
  {
    bullet: 'Send consent is scoped to the digest',
    check: () => {
      expect(read('apps/hub/src/savesphere/sharing/invite-mail.ts')).toMatch(/consent/);
      expect(read('apps/hub/src/server/routes/savesphere-sharing.ts')).toContain("the owner's own consent, on top of the provider's send grant");
    },
  },
  {
    bullet: 'Android has no owner credential',
    check: withSchema((s) => {
      expect(columns(s.hub, 'phone_owner_credentials').length).toBeGreaterThan(0);
      expect(PHONE_OWNER_ROUTES.length).toBeGreaterThan(20);
      exists('apps/hub/src/server/phone-owner.spec.ts', 'apps/hub/src/server/route-gating.spec.ts');
    }),
  },
  {
    bullet: 'Export casts every item type',
    check: () => {
      expect(EXPORT_FORMAT_VERSION).toBe(2);
      exists('apps/hub/src/savesphere/import/full-library-round-trip.spec.ts', 'apps/hub/src/savesphere/import/scoped-and-guest-round-trip.spec.ts');
    },
  },
  {
    bullet: 'proposes awareness reuse',
    check: () => { expect(section(read('docs/savesphere/SAVESPHERE_ARCHITECTURE.md'), '## Sharing')).not.toMatch(/reuses? (Yjs )?awareness/i); expect(read('docs/savesphere/SAVESPHERE_ARCHITECTURE.md')).toContain('Yjs awareness stays a protocol error'); },
  },
  {
    // The union applies: nothing excluded anywhere was built.
    bullet: 'list different exclusions',
    check: () => {
      const out = section(PLAN, '## Out of scope');
      for (const excluded of ['Multi-tenant', 'guest-to-guest invitations', 'second admin', 'Public links that write']) expect(out).toContain(excluded);
    },
  },
];

// ---- PD-291 ---------------------------------------------------------------------------------------------------------------------------------------------------

const PD291: readonly Claim[] = [
  { bullet: 'DNS-pinned and answers 401 before 400', check: () => exists('apps/hub/src/net/safe-fetch/pinning-proxy.ts', 'apps/hub/src/security/auth-order.ts') },
  { bullet: 'Summaries answer 404 for both', check: () => expect(read('apps/hub/src/savesphere/exit/vault-leak-exit.spec.ts')).toContain("for (const path of ['/summaries', '/summaries/preview'])") },
  { bullet: 'audit route records notification', check: () => expect(read('apps/hub/src/savesphere/exit/vault-leak-exit.spec.ts')).toContain('POST /notifications/events') },
  {
    // The 1.5 s bound itself is held by the manual performance spec (`npm run test:perf`), which needs the real sqlite-vec library and a 50,000-item corpus.
    bullet: 'p95 of 1.5 s or less',
    check: () => {
      expect(RELATED_QUERY_VECTORS).toBe(3);
      expect(read('apps/hub/src/savesphere/exit/search-budgets.perf.spec.ts')).toContain('const RELATED_BUDGET_MS = 1_500;');
    },
  },
  {
    bullet: 'negation handling and embedding similarity',
    check: () => {
      expect(contradictsByNegation('The invoice was paid.', 'The invoice was not paid.')).toBe(true);
      expect(contradictsByNegation('The invoice was paid.', 'The invoice was paid.')).toBe(false);
      expect(read('apps/hub/src/savesphere/copilot/copilot-service.ts')).toContain('citationSimilarity');
    },
  },
];

// ---- PD-294 ---------------------------------------------------------------------------------------------------------------------------------------------------

const PD294: readonly Claim[] = [
  { bullet: 'a green automated gate', check: () => expect(ACCEPTANCE).toMatch(/^## Automated exit gate evidence$/m) },
  {
    bullet: 'guest isolation',
    check: () => exists('apps/hub/src/server/guest-leak.spec.ts', 'apps/hub/src/server/guest-isolation.spec.ts', 'apps/hub/src/savesphere/exit/guest-vault-exit-ss6.spec.ts', 'apps/hub/src/savesphere/sharing/guest-ai-exit.spec.ts'),
  },
  { bullet: 'link expiry and revocation', check: () => { exists('e2e/hub/80-sharing.spec.ts'); expect(read('apps/hub/src/server/guest-leak.spec.ts')).toContain('ends with sharing paused, the link revoked or the target trashed'); } },
  { bullet: 'audit coverage', check: () => exists('apps/hub/src/server/route-gating.spec.ts') },
  {
    // The owner's pass: it cannot be waived, and the status of both documents has to agree with its results row.
    bullet: 'OWED-SHARE-OUTSIDE',
    check: () => {
      expect(ACCEPTANCE).toContain('Yes, cannot be waived');
      const row = ACCEPTANCE.split('\n').find((line) => line.startsWith('| **Milestone 1085 sharing gate passed**'));
      expect(row, 'the gate results row').toBeDefined();
      if (row!.includes('NOT PASSED')) {
        expect(PLAN.split('\n')[2]).toMatch(/gate is NOT passed/);
        expect(ACCEPTANCE.split('\n')[2]).toMatch(/gate is NOT passed|NOT passed/);
        expect(ACCEPTANCE).not.toMatch(/SaveSphere is declared released/);
      }
    },
  },
];

describe('the plan constraints are each claimed by exactly one entry', () => {
  it('reads the three lists (a parser that read nothing would pass everything)', () => {
    expect(bullets(section(PLAN, '### PD-295'))).toHaveLength(14);
    expect(bullets(section(PLAN, '### PD-291'))).toHaveLength(6);
    expect(bullets(section(PLAN, '### PD-294')).length).toBeGreaterThanOrEqual(6);
  });

  it('claims every PD-295 constraint once', () => claimsEach(bullets(section(PLAN, '### PD-295')), PD295));

  it('claims every PD-291 gap once, the reverse rollup added to it included', () => {
    const found = bullets(section(PLAN, '### PD-291'));
    claimsEach(found.filter((line) => !line.startsWith('*Added')), PD291);
    expect(found.filter((line) => line.startsWith('*Added'))).toEqual([expect.stringContaining('the items that link here')]);
  });

  it('claims every PD-294 requirement of BUILT once', () => {
    const built = section(PLAN, '### PD-294');
    const requirements = built.split('\n').filter((line) => line.startsWith('  - ')).map((line) => line.slice(4));
    claimsEach(requirements, PD294);
  });
});

describe('every PD-295 constraint is resolved in code', () => {
  for (const claim of PD295) it(claim.bullet, claim.check, 60_000);
});
describe('every PD-291 gap is closed in code', () => {
  for (const claim of PD291) it(claim.bullet, claim.check);
  it('the reverse rollup of PD-291 exists and is proven, private to a guest included', () => {
    expect(read('apps/hub/src/savesphere/structure/reverse-rollups.spec.ts')).toContain('is private to a guest when any linking item is not shared');
  });
});
describe('every PD-294 requirement has its proof', () => {
  for (const claim of PD294) it(claim.bullet, claim.check);
});

// ---- the wrap-up half, as built -------------------------------------------------------------------------------------------------------------------------------

describe('the wrap-up half as built', () => {
  it('has an as-built entry for every milestone of the map from 1086 to this one', () => {
    const map = section(PLAN, '### Half 2, wrap-up').concat(PLAN.slice(PLAN.indexOf('**Track E'), PLAN.indexOf('## Planned structure')));
    const numbers = [...new Set([...map.matchAll(/^- (1\d{3})(?: ⟂)?:/gm)].map((m) => Number(m[1])))];
    expect(numbers.length).toBeGreaterThanOrEqual(30);
    for (const n of numbers.filter((value) => value <= 1116)) expect(PLAN, `Milestone ${n}`).toMatch(new RegExp(`^### Milestone ${n}\\b`, 'm'));
  });

  it('keeps the vault out of guest, public and replica reach by type, and its files in their own tables', withSchema((s) => {
    expect([...VAULT_ITEM_TYPES]).toEqual(['secure-note', 'credential', 'id-record']);
    for (const table of ['vault_files', 'vault_file_chunks']) expect(columns(s.content, table).length, table).toBeGreaterThan(0);
    expect(columns(s.content, 'vault_files')).not.toEqual(expect.arrayContaining(['name', 'blob_sha256']));
  }));

  it('opens to the phone no vault, export, import, purge, trash, backup, device, replica or upload route', () => {
    expect(PHONE_OWNER_ROUTES.filter((route) => /\/(vault|export|import|imports|purge|trash|backup|devices|replica|uploads|captures|ai)(\/|$)/.test(route))).toEqual([]);
  });

  it('gives the desktop owner bridge no vault or purge op, and the desktop vault no move', () => {
    const ops = Object.keys(OWNER_BRIDGE_OPS);
    expect(ops.length).toBeGreaterThan(50);
    expect(ops.filter((op) => /vault|purge|^sessions|^devices|backup/i.test(op.split('.')[0]!))).toEqual([]);
    expect(Object.keys(VAULT_OP_PARSERS).filter((op) => /move/i.test(op))).toEqual([]);
  });
});

// ---- the OWED ids and the acceptance document -----------------------------------------------------------------------------------------------------------------

const ID_PATTERN = /OWED-[A-Z0-9]+(?:-[A-Z0-9]+)*/g;
const idsIn = (text: string): string[] => [...new Set(text.match(ID_PATTERN) ?? [])];
const CLASS_LABELS = new Set(['OWED-LIVE-PASS']);

describe('the acceptance document carries what is owed', () => {
  const earlier = new Set(readdirSync(file('docs/delivery')).filter((n) => /^PHASE32SS[1-5]_(ACCEPTANCE|PLAN)\.md$/.test(n)).flatMap((n) => idsIn(read(`docs/delivery/${n}`))));

  it('carries every OWED id of the SS6 plan, or the earlier phase that raised it does', () => {
    const inPlan = idsIn(PLAN).filter((id) => !CLASS_LABELS.has(id));
    expect(inPlan).toContain('OWED-SHARE-OUTSIDE');
    for (const id of inPlan) expect(idsIn(ACCEPTANCE).includes(id) || earlier.has(id), id).toBe(true);
  });

  it('gives every owed script a guided heading, and every owed script a results row', () => {
    const table = section(ACCEPTANCE, '## OWED items').split('\n').filter((l) => /^\| [A-Z]\d \|/.test(l)).map((l) => l.split('|')[1]!.trim());
    expect(table).toHaveLength(13);
    const headings = ACCEPTANCE.split('\n').filter((l) => /^### /.test(l));
    for (const script of table) {
      const covered = headings.some((h) => h.startsWith(`### ${script}.`) || (/^### G1 to G4\./.test(h) && /^G[1-4]$/.test(script)));
      expect(covered, `${script} has a script`).toBe(true);
    }
    const results = section(ACCEPTANCE, '## Results');
    for (const row of ['O1 ', 'E1 ', 'E2 ', 'A1 to A4', 'D1 ', 'G1 to G4', 'B1 ']) expect(results, row).toContain(`| ${row.trimEnd()}`);
  });

  it('places every phase\'s open passes in a session', () => {
    const where = section(ACCEPTANCE, '### Where every open id is');
    for (const phase of ['32-SS6', '32-SS1', '32-SS2', '32-SS3', '32-SS4', '32-SS5', '32-DX']) expect(where, phase).toMatch(new RegExp(`^\\| ${phase} \\|`, 'm'));
    for (let session = 0; session <= 8; session += 1) expect(ACCEPTANCE, `session ${session}`).toMatch(new RegExp(`^### Session ${session}:`, 'm'));
  });
});
