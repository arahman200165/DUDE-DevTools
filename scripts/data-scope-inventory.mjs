// Source-backed inventory only. It never changes retention or authorizes synchronization.
// Classification order: setting definition, manifest override, entity codec, policy rule, device doc,
// agent table. Anything left over keeps a regex heuristic but is a review flag that --check fails on
// unless it is listed (with a justification) in REVIEWED_HEURISTICS.
import ts from 'typescript';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { files } from './phase31a-inventory.mjs';
const path = 'docs/architecture/data-scope-inventory.json';
const norm = f => f.replaceAll('\\', '/');

// Heuristic sites that were reviewed by hand. Key: `<source>::<namespace>::<key>` or `<source>::*` (whole file).
const REVIEWED_HEURISTICS = {
  'apps/web/src/app/core/sample-data/sample-launch.ts::*': 'Sample Data Generator (PD-240): the opener notes one non-sensitive `dude:sample:cleanup` marker so a later normal start knows to sweep abandoned sample journals; it holds no user content, is device-local, never synced and never read as a preference.',
  'apps/web/src/app/core/sample-data/sample-storage.ts::*': 'Sample Data Generator (PD-240): the journal object store inside the session-scoped `dude:sample:<id>:journal` IndexedDB holds only synthetic data; it is deleted on discard or after the 24-hour lease sweep, never synced and never reachable from ordinary storage.',
  'apps/web/src/app/core/sample-data/sample-workbench.ts::*': 'Sample Data Generator (PD-240): seeds synthetic workbench entities into the session-isolated Storage facade (journal-backed, not the browser\'s localStorage); discarded with the session and never synced.',
  'apps/web/src/app/core/sample-data/sample-real-workbench.ts::*': 'Sample Data Generator (PD-240): marks the temporary Real Hub session\'s isolated workbench store as seeded; the store lives in the throwaway desktop profile and is removed with the session, never synced to the owner\'s Hub.',
  'apps/web/src/app/core/savesphere/simulation/simulation-state.ts::*': 'Sample Data Generator (PD-240): the simulated SaveSphere edit journal is written to the session-isolated Storage facade only (synthetic data, discarded with the session, never synced, no Hub).',
  'apps/web/src/app/shell/savesphere/canvas/savesphere-canvas-view.ts::*': 'CanvasStore.add writes one image element into the open canvas Y.Doc (Milestone 992, kept through Milestone 993): the document is the item\'s own synced SaveSphere document through the doc session, not browser or device state.',
  'apps/hub/src/server/routes/ingest.ts::*': 'The owner-only ingest extension-origin allowlist is saved through the extension-origin store into the Hub settings table (Milestone 895, PD-189): exact origins only, a Hub-side security setting, never synced, backed up as part of the Hub database or reported.',
  'apps/hub/src/savesphere/recognition/tesseract-session.ts::*': 'The Tesseract core\'s in-memory (emscripten) file system inside an OCR worker child process (Milestone 985, PD-229): the model and the one image being read are written into WebAssembly memory, never to disk, and vanish when the child exits after at most 10 pages; not app state.',
  'apps/hub/src/savesphere/recognition/recognition-fixture.ts::*': 'Recognition spec fixture (Milestone 973): InkStore.add writes pen strokes into an in-memory Y.Doc built for a spec; not app state.',
  'apps/hub/src/blobs/blob-fixture.ts::*': 'Test fixture writing bytes to a throwaway BlobStore under a temp directory; not app state.',
  'apps/desktop/watch-capture/capture-test-kit.ts::*': 'Capture spec kit: Map.set into an in-memory fake journal and file system; not app state.',
  'apps/desktop/savesphere-editor/editor-fs.ts::*': 'External-editor session folders (Milestone 921, PD-196): a temporary Markdown copy and its marker under <OS temp>/DUDE/savesphere-editor-sessions, removed when the session ends and swept after 24 hours; DUDE-DevTools-owned, local-only, never synced, backed up or reported, not durable app state.',
  'apps/hub/src/backup/backup-fixture.ts::*': 'Backup spec fixture writing bytes to a throwaway BlobStore under a temp directory; not app state.',
  'apps/hub/src/backup/master-key.ts::*': 'Stores the backup v2 master key in the Hub secret store (purpose backup.masterKey, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, backed up or reported (Milestone 847).',
  'apps/hub/src/savesphere/vault/machine-key.ts::*': 'Stores the SaveSphere vault machine key in the Hub secret store (purpose savesphere.vaultMachineKey, DPAPI LocalMachine or a 0600 file on Linux); it seals the vault primary wrap, is machine-bound, never synced, backed up or reported (Milestone 882, PD-175).',
  'apps/hub/src/savesphere/import/import-service.ts::*': 'Verified re-import of a DUDE-DevTools export package (Milestone 886, PD-179): the originals are streamed to the Hub blob store and recorded unreferenced, then the single savesphere.db transaction references them; an orphan from a failed run is removed by the blob garbage collector. The blob store is the Hub library itself and the import_jobs rows are scrubbed in the backup snapshot.',
  'apps/hub/src/backup/restore.ts::*': 'The offline restore streams the backed-up blobs into a staged BlobStore under data/.restore-tmp before the swap; the bytes are the restored blob store itself, not new app state (Milestone 847).',
  'apps/hub/src/backup/destinations/drive/drive-credentials.ts::*': 'Stores the Google Drive backup destination client secret and refresh token in the Hub secret store (purpose backup.drive.refreshToken, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, backed up or reported (Milestone 856).',
  'apps/hub/src/backup/destinations/onedrive/onedrive-credentials.ts::*': 'Stores the OneDrive backup destination client secret and refresh token in the Hub secret store (purpose backup.onedrive.refreshToken, DPAPI LocalMachine or a 0600 file on Linux), including the refresh token Microsoft rotates on every refresh; machine-bound, never synced, backed up or reported (Milestone 857).',
  'apps/hub/src/admin/backup-methods.ts::*': 'The shared add-destination flow stores a destination kind\'s credentials through that kind\'s secret-store adapter (S3, Google Drive and OneDrive) and removes them again when the add fails; machine-bound, never synced, backed up or reported (Milestones 856 and 857).',
  'apps/hub/src/backup/destinations/s3/s3-credentials.ts::*': 'Stores the S3-compatible backup destination credentials in the Hub secret store (purpose backup.s3.credentials, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, backed up or reported (Milestone 848).',
  'apps/hub/src/tunnel/tunnel-runtime.ts::*': 'Stores the owner-pasted Cloudflare tunnel connector token in the Hub secret store (DPAPI LocalMachine, per-purpose entropy); machine-bound, never synced, backed up or reported.',
  'apps/hub/src/secrets/mail-microsoft-store.ts::*': 'Stores the Microsoft Graph connector refresh tokens (one JSON map keyed by connection id; Microsoft rotates them, so the map is rewritten on a refresh) in the Hub secret store (purpose savesphere.mail.microsoft, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, backed up or reported, so a restore shows needsReentry and the connector asks to link the account again (Milestone 908, PD-192).',
  'apps/hub/src/secrets/ai-provider-keys.ts::*': 'Stores the AI provider API keys (one JSON map keyed by provider id) in the Hub secret store (purpose savesphere.ai.providerKeys, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, never in a backup, write-only from the owner and read only by a provider adapter\'s KeyReader (Milestone 1025, PD-252).',
  'apps/hub/src/savesphere/ai/recognition/cloud-recognition-fixture.ts::*': 'Spec harness (Milestone 1031): an in-memory Map stands in for the machine-bound key store so a spec can prove a fake provider key is used and never kept in the ledger, the disclosure log or the audit trail; not app state.',
  'apps/hub/src/server/savesphere-structure-test-helpers.ts::*': 'Spec harness: an in-memory Map stands in for the machine-bound key store so a spec can prove a key was stored and never echoed; not app state.',
  'apps/hub/src/savesphere/ai/index.ts::*': 'Hands an AI provider API key to the machine-bound Hub secret store through the structural AiKeySecrets port (purpose savesphere.ai.providerKeys, see secrets/ai-provider-keys.ts); the key is never stored here, synced or returned (Milestone 1025, PD-252).',
  'apps/hub/src/secrets/mail-imap-store.ts::*': 'Stores the IMAP connector app passwords (one JSON map keyed by connection id) in the Hub secret store (purpose savesphere.mail.imap, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, backed up or reported, so a restore shows needsReentry and the connector asks for the password again (Milestone 909, PD-192).',
  'apps/hub/src/secrets/mail-google-store.ts::*': 'Stores the Gmail connector refresh tokens (one JSON map keyed by connection id) in the Hub secret store (purpose savesphere.mail.google, DPAPI LocalMachine or a 0600 file on Linux); machine-bound, never synced, backed up or reported, so a restore shows needsReentry and the connector asks to link the account again (Milestone 907, PD-192).',
  'apps/hub/src/secrets/oidc-source.ts::*': 'Stores the owner-entered Google OAuth client secret in the Hub secret store (purpose oidc.clientSecret, DPAPI LocalMachine or a 0600 file on Linux), written only by the elevated oidc.configure admin method; machine-bound, never synced, backed up or reported (Milestone 853).',
  'apps/hub/src/provisioning/components/blob-store.ts::*': 'Provisioning probe round-trips random bytes through a scratch BlobStore it deletes afterwards; not app state.',
  'apps/web/src/app/core/collab/collab-text-session.ts::*': 'Angular signal writes holding the in-memory collaboration session (Phase 31J); the edited entity persists only through its own store.',
  'apps/web/src/app/shell/savesphere/editor/savesphere-editor.ts::*': 'Angular signal writes holding the in-memory editor and Hub document session (Milestone 871); the web client has no local copy of a note, which lives only on the Hub.',
  'apps/web/src/app/core/workspace/scratchpad-collab.ts::*': 'Angular signal writes holding the in-memory collaboration session (Phase 31J); the scratchpad itself persists only through ScratchpadService.',
  'apps/mobile/src/state/durable-backend.ts::*': 'Android local Recents under mobile.local with policy session / scope local-only; never journaled, queued or synced.',
  'apps/mobile/src/share/use-incoming-share.ts::*': 'Share-to-DUDE content held in the in-memory ShareStore and ToolInputStore prefill; never persisted or synced, wiped with tool inputs.',
  'apps/mobile/src/tools-host/use-tool-input.ts::*': 'In-memory tool input (ToolInputStore); never persisted or synced, wiped after 5 minutes in background.',
  'apps/desktop/crash-detection.ts::*': 'Crash-state marker file (clean-exit flag); device-local, non-sensitive.',
  'apps/desktop/fs-job-convert.ts::*': 'Tool output staged into a user-chosen destination, not app state.',
  'apps/desktop/fs-job-hash.ts::*': 'Snapshot body/header files; headers mirrored to snapshot_headers, bodies stay on disk, local-only.',
  'apps/desktop/fs-job-search.ts::*': 'Tool output staged into a user-chosen destination, not app state.',
  'apps/desktop/fs-job-split.ts::*': 'Tool output staged into a user-chosen destination, not app state.',
  'apps/desktop/fs-mutation.ts::*': 'Staged user-file mutation under the destructive-action contract; not app state.',
  'apps/desktop/fs-snapshots.ts::*': 'Filesystem snapshot bodies/headers on disk; local-only, bodies never leave the device.',
  'apps/desktop/fs-watch-service.ts::*': 'Atomic temp-file write of watch timeline/content; local-only.',
  'apps/desktop/mutation-core.ts::*': 'Mutation journal entry temp file; local-only undo data.',
  'apps/desktop/powershell-workbench.ts::*': 'Versioned command-catalog cache and legacy history file; local-only.',
  'apps/desktop/sys-mutation.ts::*': 'System-mutation backup content; local-only undo data.',
  'apps/desktop/sys-snapshots.ts::*': 'System snapshot files; local-only, unredacted system values.',
  'apps/web/src/app/core/appearance/appearance-prepaint-mirror.ts::*': 'Prepaint mirror of the appearance entity so the first frame matches the theme; derived copy, not an owner.',
  'apps/web/src/app/core/appearance/appearance.service.ts::*': 'Signal .set on the appearance state; persisted via the settings:appearance setting definition.',
  'apps/web/src/app/core/backup/dude-bundle.service.ts::*': 'User-initiated bundle import writing per-tool keys through the persistence backend; scope resolved per key on read.',
  'apps/web/src/app/core/device/device-identity.service.ts::*': 'Web installation id record: random opaque id, device identity on the web host.',
  'apps/web/src/app/core/hub-web/hub-web-authority.ts::*': 'Hub web authority record (Hub instance id + highest epoch seen, PD-071): declared local-only in SETTING_DEFINITIONS (__device__:hubAuthority), never synced; sign-out wipes it with the origin.',
  'apps/web/src/app/core/history/history-db.ts::*': 'Local History IndexedDB adapter (web); local-only payloads.',
  'apps/web/src/app/core/history/history-repository.ts::*': 'Local History repository (web IndexedDB / desktop SQLite); local-only payloads.',
  'apps/web/src/app/core/native-recents/native-recents.service.ts::*': 'Signal .set on the native-recents state; entity-codec classified at the signal declaration (device).',
  'apps/web/src/app/core/offline/cache-inspector.service.ts::*': 'Signal .set of storage estimate; no persistence.',
  'apps/web/src/app/core/persistence/device-store/renderer-legacy-import.ts::*': 'One-time legacy renderer key import marker; local migration bookkeeping.',
  'apps/web/src/app/core/persistence/entities/entity-legacy-import.ts::*': 'One-time entity legacy import marker; local migration bookkeeping.',
  'apps/web/src/app/core/persistence/persistence.service.ts::*': 'Generic backend writes behind PersistenceService; scope resolved per key by resolveKvScope.',
  'apps/web/src/app/core/persistence/secrets.service.ts::*': 'Secrets bridge call; values go to the Device Store secret table by reference, never exported.',
  'apps/web/src/app/core/persistence/storage-backend.ts::*': 'Generic storage backend dispatch; scope resolved per key by resolveKvScope.',
  'apps/web/src/app/core/persistence/window-storage-backend.ts::*': 'Raw window storage backend adapter; scope resolved per key by resolveKvScope.',
  'apps/web/src/app/core/platform/network-run-repository.ts::*': 'Network run history repository (web IndexedDB / desktop SQLite); local-only.',
  'apps/web/src/app/core/savesphere/savesphere-cache-idb.ts::*': 'Thin IndexedDB adapter of the opt-in SaveSphere read cache (Milestone 875, PD-172, the SaveSphere amendment of PD-053): list rows, collections and tags only, never a document, attachment or vault item; the opt-in is the local-only __device__:saveSphereReadCache setting, off by default, and the database is wiped at sign-out, device reset, a 401 and when the setting is turned off.',
  'apps/web/src/app/core/savesphere/savesphere-capture-queue-store.ts::*': 'The Hub web capture queue (Milestone 900, PD-184, PD-187, the SaveSphere amendment of PD-053): its own IndexedDB dude-devtools:v1:savesphere-capture, every payload and file sealed with a per-browser non-extractable AES-GCM key kept in the same database; entries tagged with a hash of the owner id; local-only, never synced, exported or backed up; wiped by sign-out discard, Clear all data, a different owner signing in and after 30 days. The Hub worker hub-share-target.js writes the same shape.',
  'apps/web/src/app/core/savesphere/savesphere-capture-queue.service.ts::*': 'Drives the sealed Hub web capture queue (Milestone 900): signal writes of its view and store calls into dude-devtools:v1:savesphere-capture; local-only.',
  'apps/web/src/app/core/savesphere/savesphere-read-cache.ts::*': 'Logic of the opt-in SaveSphere read cache over its backend interface (Milestone 875, PD-172): allowlisted note and file list rows, 14-day time to live, 500-row cap, vault types refused at write; local-only, never synced, exported or backed up.',
  'apps/web/src/app/core/storage/indexed-db.ts::*': 'Raw IndexedDB opener used by local-only history stores.',
  'apps/web/src/app/core/storage/legacy-indexeddb-import.ts::*': 'Read-only raw IndexedDB reader for the one-time legacy import.',
  'apps/web/src/app/core/text-file-input/imported-file-flags.ts::*': 'sessionStorage one-shot notice flags for imported files; session-only, non-sensitive.',
  'apps/web/src/app/core/workspace/scratchpad.service.ts::*': 'Signal .set on scratchpad state; entity-codec classified at the signal declaration (workspace).',
  'apps/web/src/app/core/workspace/workspace-storage-bridge.ts::*': 'Workspace override write via resolveBackend; scope resolved per key by resolveKvScope.',
  'apps/web/src/app/shell/onboarding/onboarding.ts::*': 'Writes the AI API key through the secrets bridge (secret ref, device); no plaintext storage.',
  'apps/web/src/app/shell/settings/sections/ai-provider-settings.ts::*': 'Writes the AI API key through the secrets bridge (secret ref, device); no plaintext storage.',
};

// ---- declarations -------------------------------------------------------------------------
// Normalize line endings so `operation` snippets are identical on a CRLF (Windows autocrlf) and an LF checkout.
const parse = f => ts.createSourceFile(f, readFileSync(f, 'utf8').replaceAll('\r\n', '\n'), ts.ScriptTarget.Latest, true);
const str = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : undefined;
const prop = (o, name) => o.properties.find(p => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name);

const settingDefinitions = new Map();
{
  const sf = parse('packages/persistence/src/settings/core-setting-definitions.ts');
  (function v(n) {
    if (ts.isObjectLiteralExpression(n) && prop(n, 'namespace') && prop(n, 'name') && prop(n, 'scope')) {
      const g = k => str(prop(n, k)?.initializer);
      settingDefinitions.set(`${g('namespace')}::${g('name')}`, { scope: g('scope'), sensitivity: g('sensitivity') ?? 'sensitive' });
    }
    ts.forEachChild(n, v);
  })(sf);
}
const manifestScopes = new Map();
for (const f of files('packages/tool-registry/src/tools').filter(f => f.endsWith('.manifest.ts'))) {
  const sf = parse(f);
  (function v(n) {
    if (ts.isObjectLiteralExpression(n)) {
      const id = str(prop(n, 'id')?.initializer), ss = prop(n, 'settingScopes')?.initializer;
      if (id && ss && ts.isObjectLiteralExpression(ss)) for (const p of ss.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isObjectLiteralExpression(p.initializer)) continue;
        const scope = str(prop(p.initializer, 'scope')?.initializer), key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : undefined;
        if (scope && key) manifestScopes.set(`${id}::${key}`, { scope, file: norm(f) });
      }
    }
    ts.forEachChild(n, v);
  })(sf);
}
const codecs = new Map(); // identifier -> {entityType, scope}
for (const f of files('packages/persistence/src/codecs').filter(f => f.endsWith('.codec.ts'))) {
  const sf = parse(f);
  (function v(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      (function find(m) {
        if (ts.isObjectLiteralExpression(m) && prop(m, 'entityType') && prop(m, 'scope') && !codecs.has(n.name.text))
          codecs.set(n.name.text, { entityType: str(prop(m, 'entityType').initializer), scope: str(prop(m, 'scope').initializer) });
        ts.forEachChild(m, find);
      })(n.initializer);
    }
    ts.forEachChild(n, v);
  })(sf);
}
const policyScope = policy => policy === 'local' ? 'environment' : policy === 'secure-local' ? 'device' : 'local-only';

// ---- heuristics (review flags only) -------------------------------------------------------
function heuristic({ namespace, key, policy, file, receiver }) {
  const local = namespace && /__(usage|recents|history|scratch|recovery|native)/.test(namespace);
  const workbench = namespace && /__(projects|pipelines|workspace|templates)/.test(namespace);
  const secret = /secret|credential|password|privateKey|apiKey|llmKey/i.test(key ?? '') || /secrets|secure-local/.test(file) || /secrets/.test(receiver);
  const input = policy === 'none' || policy === 'session' || /input|source|payload|body|token|headers|content|notes|customCss|script/i.test(key ?? '');
  const device = /rootPath|terminal|executable|socket|windowBounds|directory|folder|repositoryRoot/i.test(key ?? '');
  const safePreference = /^(mode|indent|algorithm|unit|flags|format|theme|appearance|density|accent|palette|font|wrap|sort|encoding|delimiter|precision|language|tabSize)$/i.test(key ?? '');
  const favorites = namespace === '__favorites__';
  const scope = secret || input || local ? 'local-only' : device ? 'device' : favorites || safePreference ? 'environment' : workbench ? 'workspace' : 'local-only';
  return { scope, secret, safePreference, favorites };
}

// ---- site discovery -----------------------------------------------------------------------
const entries = [], reviewFlags = [];
const storageMethods = new Set(['setItem', 'writeFile', 'writeFileSync', 'put', 'add', 'set', 'open', 'openDatabase']);
const importedSettings = Object.fromEntries([...readFileSync('packages/tool-engine/src/core/persistence/app-settings.ts', 'utf8').matchAll(/export const (\w+) = '([^']+)'/g)].map(m => [m[1], m[2]]));
const scanFiles = [...files('apps/web/src/app'), ...files('apps/desktop'), ...files('apps/device-agent'), ...(existsSync('apps/hub/src') ? files('apps/hub') : []), ...files('apps/mobile/src')]
  .filter(f => /\.tsx?$/.test(f) && !/\.spec\.tsx?$/.test(f) && !/[\\/](testing|node_modules|dist)[\\/]/.test(f) && !f.endsWith('.d.ts'));
for (const file of scanFiles) {
  const source = norm(file), sf = parse(file);
  const constants = new Map();
  (function c(n) { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && str(n.initializer) !== undefined) constants.set(n.name.text, str(n.initializer)); ts.forEachChild(n, c); })(sf);
  const resolve = a => a && (str(a) ?? (ts.isIdentifier(a) ? constants.get(a.text) ?? importedSettings[a.text] : undefined));
  const base = n => ({ source, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, operation: n.getText(sf) });
  const entryConsent = scope => scope === 'environment' || scope === 'workspace' ? 'per category after enrollment and first-sync confirmation (see entity inventory)' : 'not granted';
  const push = (n, e) => entries.push({ ...base(n), ...e, syncConsent: entryConsent(e.scope) });
  const flag = (n, { namespace, key, policy, receiver, common }) => {
    const h = heuristic({ namespace, key, policy, file, receiver });
    push(n, { ...common, scope: h.scope, sensitivity: h.secret ? 'secret' : h.safePreference || h.favorites ? 'non-sensitive' : 'sensitive', classificationBasis: 'regex-heuristic (review flag)' });
    const reviewKey = [`${source}::${namespace ?? ''}::${key ?? ''}`, `${source}::*`].find(k => k in REVIEWED_HEURISTICS);
    reviewFlags.push({ source, line: base(n).line, namespace: namespace ?? null, key: key ?? null, heuristicScope: h.scope, reviewed: reviewKey ? REVIEWED_HEURISTICS[reviewKey] : null });
  };
  const referencedCodec = call => { let found; (function w(m) { if (!found && ts.isIdentifier(m) && codecs.has(m.text)) found = m.text; ts.forEachChild(m, w); })(call); return found; };
  (function visit(n) {
    if (ts.isCallExpression(n)) {
      const args = n.arguments;
      if (ts.isIdentifier(n.expression) && (n.expression.text === 'loadDoc' || n.expression.text === 'saveDoc')) {
        const name = resolve(args[0]) ?? null;
        push(n, { namespace: null, key: name, storage: 'Device Store device_docs', storageLocation: `device_docs row ${name ?? '<dynamic name>'}`, retention: 'until changed/reset', scope: 'device', sensitivity: 'sensitive', classificationBasis: 'device-doc' });
      } else if (ts.isPropertyAccessExpression(n.expression)) {
        const method = n.expression.name.text, receiver = n.expression.expression.getText(sf);
        const sArg = i => resolve(args[i]);
        const policy = sArg(2);
        const signal = method === 'signal' && ['none', 'session', 'local', 'user-choice', 'secure-local'].includes(policy);
        const codecId = (method === 'collection' || signal) ? referencedCodec(n) : undefined;
        if (method === 'collection' && codecId && args[1] && ts.isObjectLiteralExpression(args[1]) || method === 'collection' && codecId && args[0] && ts.isObjectLiteralExpression(args[0])) {
          const codec = codecs.get(codecId), cfg = [...args].find(a => ts.isObjectLiteralExpression(a) && prop(a, 'namespace')), ns = resolve(prop(cfg, 'namespace')?.initializer), key = resolve(prop(cfg, 'key')?.initializer);
          push(n, { namespace: ns ?? null, key: key ?? null, storage: 'EntityStore', storageLocation: `Device Store records entity_type=${codec.entityType} (legacy mirror ${ns}:${key})`, retention: 'until removed/reset', scope: codec.scope, sensitivity: codec.scope === 'local-only' ? 'sensitive' : 'non-sensitive', entityType: codec.entityType, classificationBasis: 'entity-codec' });
        } else if (signal && codecId && !settingDefinitions.has(`${sArg(0)}::${sArg(1)}`) && !manifestScopes.has(`${sArg(0)}::${sArg(1)}`)) {
          const codec = codecs.get(codecId), ns = sArg(0), key = sArg(1);
          push(n, { namespace: ns ?? null, key: key ?? null, storage: 'PersistenceService', storageLocation: `Device Store records entity_type=${codec.entityType} (legacy mirror ${ns}:${key})`, retention: policy, scope: codec.scope, sensitivity: codec.scope === 'local-only' ? 'sensitive' : 'non-sensitive', entityType: codec.entityType, classificationBasis: 'entity-codec' });
        } else if (signal) {
          const ns = sArg(0), key = sArg(1);
          const loc = policy === 'none' ? 'memory only' : `${policy === 'session' ? 'sessionStorage' : policy === 'user-choice' ? 'sessionStorage; Device Store/localStorage only after existing retention consent' : 'Device Store kv (browser localStorage mirror)'}: dude-devtools:v1:${ns ?? '<dynamic namespace>'}:${key ?? '<dynamic key>'}`;
          const common = { namespace: ns ?? null, key: key ?? null, storage: 'PersistenceService', storageLocation: loc, retention: policy };
          const def = settingDefinitions.get(`${ns}::${key}`), man = manifestScopes.get(`${ns}::${key}`);
          if (def) push(n, { ...common, scope: def.scope, sensitivity: def.sensitivity, classificationBasis: 'setting-definition' });
          else if (man) push(n, { ...common, scope: man.scope, sensitivity: 'sensitive', manifest: man.file, classificationBasis: 'manifest-override' });
          else push(n, { ...common, scope: policyScope(policy), sensitivity: policy === 'local' ? 'non-sensitive' : 'sensitive', classificationBasis: 'policy-rule' });
        } else if (storageMethods.has(method) && /Storage|indexedDB|\bfs\b|\bfsp\b|store|journal|database|\bdb\b|secrets|\.local$|\.session$|Backend/i.test(receiver) && (method !== 'open' || /indexedDB/.test(receiver))) {
          flag(n, { namespace: undefined, key: sArg(0), policy: undefined, receiver, common: { namespace: null, key: sArg(0) ?? null, storage: receiver, storageLocation: n.getText(sf), retention: 'owned by the referenced backend; no policy change' } });
        }
      }
    }
    ts.forEachChild(n, visit);
  })(sf);
}
// Device-agent tables (the SQLite schema is the declaration).
const agentTables = {
  meta: ['device', 'identity, device/environment ids and import flags'],
  schema_migrations: ['device', 'migration bookkeeping'],
  kv: ['per-row', 'per-tool key/value; scope per row via resolveKvScope (setting definition, manifest override, policy rule)'],
  records: ['per-row', 'entities; scope per row from the entity codec'],
  outbox: ['device', 'durable local outbox of pending operations; sent only for sync categories with per-category consent after enrollment (Phase 31D); nothing while standalone'],
  history_entries: ['local-only', 'Local History payloads'],
  network_runs: ['local-only', 'network run results and targets'],
  mutation_journal: ['local-only', 'filesystem and system mutation journals'],
  snapshot_headers: ['local-only', 'snapshot metadata'],
  powershell_history: ['local-only', 'PowerShell execution history'],
  device_docs: ['device', 'desktop documents (preferences, window bounds, hotkeys, etc.)'],
  capture_queue: ['local-only', 'SaveSphere capture queue (PD-184): captured text and metadata waiting for the Hub; never synced, never in diagnostics, not encrypted (only secret_values is)'],
  capture_queue_files: ['local-only', 'staged files of queued SaveSphere captures (paths, names, sizes, hashes); the bytes live on disk beside the store'],
  watch_journal: ['local-only', 'watched-folder journal (PD-194): paths, sizes, mtimes and content hashes of files seen, for the catch-up scan'],
  mirror_journal: ['local-only', 'Markdown mirror journal (PD-195): relative paths, text hashes and front matter of mirrored notes, never file text; never synced, never in diagnostics or a backup'],
  mirror_cursor: ['local-only', 'Markdown mirror initial-sync cursor per granted folder (an item id and a flag); never synced'],
  secret_refs: ['device', 'secret references (no values)'],
  secret_values: ['device', 'encrypted secret values; secret sensitivity, never exported'],
  hub_enrollment: ['device', 'device-private Hub enrollment: pins, ids and the DPAPI-wrapped Ed25519 device key; secret sensitivity, never exported or synced, cleared on clone detection and Reset this device'],
  kv_sync: ['device', 'per-key Hub revision and last Hub value (merge base) for synced kv keys; sync bookkeeping, never synced itself'],
  sync_state: ['device', 'single-row sync cursor, floor, pause flag, per-category enablement and first-sync progress; never synced'],
  sync_conflicts: ['device', 'unresolved merge conflicts holding local and remote versions of synced entities until the user resolves them; never synced'],
};
// Hub tables (apps/hub/src/db/migrations): none classified yet; an unknown table throws like device-agent.
const hubTables = {
  meta: ['local-only', 'Hub-private instance bookkeeping (hub_instance_id, schema versions)'],
  schema_migrations: ['local-only', 'migration bookkeeping'],
  environment: ['environment', 'canonical environment identity minted by the Hub'],
  owner: ['environment', 'canonical owner profile (identity, no credentials)'],
  owner_credentials: ['local-only', 'Hub-private Argon2id password verifier; never leaves the Hub'],
  recovery_codes: ['local-only', 'Hub-private recovery code hashes'],
  sessions: ['local-only', 'Hub-private session hashes, IPs and user agents'],
  devices: ['environment', 'canonical device registry'],
  device_keys: ['environment', 'canonical device public keys (no private material)'],
  device_sync_state: ['environment', 'per-device sync cursor and last self-reported queue counts (no content), used for lag and health display'],
  device_tokens: ['local-only', 'Hub-private device token hashes'],
  challenges: ['local-only', 'Hub-private short-lived challenge nonces'],
  pairing_codes: ['local-only', 'Hub-private pairing code hashes'],
  setup_state: ['local-only', 'Hub-private first-run setup token hash'],
  throttle: ['local-only', 'Hub-private authentication throttling counters'],
  ip_blocks: ['local-only', 'Hub-private temporary address blocks after repeated failures'],
  audit_events: ['local-only', 'Hub-private audit trail; never carries credentials or payloads'],
  tls_pins: ['local-only', 'Hub-private TLS certificate pin lifecycle'],
  tls_pin_acks: ['local-only', 'Hub-private per-device TLS pin acknowledgements'],
  tls_proxy_pins: ['local-only', 'Hub-private reverse-proxy leaf pin set (active and next)'],
  tls_proxy_pin_acks: ['local-only', 'Hub-private per-device reverse-proxy pin acknowledgements'],
  web_access: ['environment', 'per-category Hub web access toggles (no content)'],
  records: ['environment', 'canonical synchronized records with revision and tombstone'],
  change_feed: ['environment', 'canonical per-environment change feed'],
  applied_ops: ['environment', 'canonical idempotency ledger for applied operations'],
  notifications: ['local-only', 'Hub-private owner notifications (short titles and bodies, no record content or credentials); removed from backups and on restore'],
  linked_identities: ['local-only', 'the linked Google accounts of the owner by provider subject (the address is display text); removed from backups and on restore, so a restored Hub is signed into by password or recovery code and links Google again'],
  standby_grants: ['local-only', 'which paired desktops the owner let pull the encrypted backup repositories (a warm standby: device id, the enrollment it was granted to, the grant time; no credential); removed from backups and on restore, so a restored Hub never opens its repository to a device the owner has not granted again'],
  vault_tokens: ['local-only', 'the Android vault bearers (SHA-256 of a short-lived vault-scoped token, the device it was minted for, its scope and its issue, expiry and revoke times; no password and no token); removed from backups and on restore, so a token never survives a restore (PD-177)'],
  phone_owner_credentials: ['local-only', 'the Android owner sign-ins (SHA-256 of the 30-day device-bound secret, the paired phone and its issue, expiry, last-use and revoke times; no password and no secret); removed from backups and on restore, so a sign-in never survives a restore (PD-283)'],
  phone_owner_tokens: ['local-only', 'the 15-minute phone owner tokens (SHA-256 only, the sign-in it came from, issue and expiry and password-confirmation times); removed from backups and on restore (PD-283)'],
  guests: ['local-only', 'the people the owner invited to shares (invited address, display name, the Google subject bound at redemption, times; no credential); kept in backups, never synced (32-SS6, PD-269, PD-282)', 'sensitive'],
  guest_invites: ['local-only', 'one-time invite links (SHA-256 of the token only, the invited address, the share, expiry and use); removed from backups and on restore', 'sensitive'],
  guest_sessions: ['local-only', 'guest cookie sessions (SHA-256 of the token and CSRF value, rolling expiry, IP and user agent); removed from backups and on restore', 'sensitive'],
  public_link_included_items: ['local-only', 'the linked items the owner ticked for a public link (link and item ids); kept in backups, never synced or exported (32-SS6, PD-273)', 'sensitive'],
  public_links: ['local-only', 'public links the owner made (the target, the SHA-256 of the token, an Argon2id password hash, expiry, view limit and count, options); no token or password is stored; kept in backups, never synced or exported (32-SS6, PD-277, PD-282)', 'sensitive'],
  public_link_days: ['local-only', 'visits and wrong passwords per public link per day (counts only, nothing about a visitor); kept in backups (32-SS6, PD-281)'],
  public_visits: ['local-only', 'live public-link visit cookies (SHA-256 of the token, a hash of the address group, expiry); removed from backups and on restore (32-SS6, PD-282)', 'sensitive'],
  oidc_flows: ['local-only', 'transient in-flight Google sign-in attempts (hashed state and nonce, the PKCE verifier until the flow is consumed, minutes of lifetime); removed from backups and on restore'],
  oidc_flows_new: ['local-only', 'scratch table of the migration 16 rebuild of oidc_flows (the invite and guest purposes, PD-269); renamed to oidc_flows inside the same migration'],
  collab_docs: ['environment', 'compacted Yjs state of each collaborative document (scratchpad, user-script body, Markdown document); content, included in backups and transfers'],
  collab_updates: ['environment', 'short tail of Yjs updates applied since the last compaction of a collaborative document; content, included in backups'],
  collab_snapshots: ['environment', 'collaborative document history snapshots (plain record payloads, 30-day retention); content, included in backups'],
  collab_bases: ['environment', 'materialized record payloads keyed by revision, the three-way merge base for non-Yjs writes; content, included in backups'],
};
// Hub-canonical rows cached on both devices, with optimistic writes sent only through the SaveSphere outbox.
const replicaTrackBTables = {
  task_completions: ['device', 'Replica of the task completion log, including pending completions and undos (PD-247).', 'sensitive'],
  reminders: ['device', 'Replica of derived and custom reminders and their local state (PD-248).', 'sensitive'],
  card_state: ['device', 'Replica of FSRS scheduling state derived from the card review log (PD-250).', 'sensitive'],
  card_reviews: ['device', 'Replica of the append-only card review log, including pending reviews and compensating undos (PD-250).', 'sensitive'],
  property_pending: ['device', 'Prior item property values retained to reconcile or roll back pending structure operations (PD-244).', 'sensitive'],
};
// Comments, share marks and offline linked titles (32-SS6, Milestone 1080): Hub-canonical copies with optimistic rows, written back only through the SaveSphere outbox.
const replicaCommentTables = {
  comment_threads: ['device', 'Replica of comment threads on the owner\'s items, with anchor and quote, including unsent local changes (PD-276).', 'sensitive'],
  comments: ['device', 'Replica of the comments of those threads, by the owner and guests, including unsent local changes (PD-276).', 'sensitive'],
  marks: ['device', 'Replica of the Hub share marks: what is shared or guest-written, with the guest\'s display name (PD-279, PD-280).', 'sensitive'],
  removed_links: ['device', 'A link removed offline, kept until the Hub answers so a refusal can restore it.', 'sensitive'],
  link_text: ['device', 'Offline linked-title search text: the target titles of wikilinks by source block.', 'sensitive'],
};
const replicaTables = {
  meta: ['device', 'replica schema bookkeeping'],
  schema_migrations: ['device', 'migration bookkeeping of savesphere-replica.db'],
  replica_state: ['device', 'SaveSphere replica enable and confirmation flags, budget and feed cursor (device-scoped, PD-174)'],
  items: ['device', 'replica of Hub notes and files metadata (vault types excluded by a CHECK, PD-176); Hub-canonical, written back only as metadata operations through the outbox'],
  items_v2: ['device', 'scratch table of the version 2 rebuild of items (bookmark type and inbox fields, PD-182/PD-183); renamed to items inside the same migration'],
  items_v3: ['device', 'scratch table of the version 3 rebuild of items (canvas type, PD-218); renamed to items inside the same migration'],
  docs_v3: ['device', 'scratch table of the version 3 rebuild of docs (document kinds and doc_id, PD-218); renamed to docs inside the same migration'],
  doc_updates_v3: ['device', 'scratch table of the version 3 rebuild of doc_updates (doc_id, PD-218); renamed inside the same migration'],
  doc_pending_v3: ['device', 'scratch table of the version 3 rebuild of doc_pending (doc_id, PD-218); renamed inside the same migration'],
  items_v5: ['device', 'scratch table of the version 5 rebuild of items (the task, journal, flashcard, person and event types and type_id, PD-243); renamed to items inside the same migration'],
  bookmarks: ['device', 'replica of the URL fields of bookmark items (PD-182); Hub-canonical, never edited locally'],
  collections: ['device', 'replica of Hub notebooks and collections'],
  item_collections: ['device', 'replica of item membership'],
  tags: ['device', 'replica of Hub tags'],
  item_tags: ['device', 'replica of item tags'],
  links: ['device', 'replica of Hub links plus wikilinks derived locally by the writer'],
  attachments: ['device', 'replica of attachment records (bytes are files in the replica blob directory)'],
  blobs: ['device', 'attachment blob cache metadata for budget and least-recently-used eviction'],
  docs: ['device', 'per-document snapshot, Hub sequence and derived-data flags (opaque Yjs bytes, never decoded by the Agent)'],
  doc_updates: ['device', 'opaque Hub-numbered Yjs update log of replicated documents'],
  doc_pending: ['device', 'local document updates the Hub has not numbered yet (document half of the outbox)'],
  outbox_ops: ['device', 'metadata operations awaiting or recording their Hub outcome; sent only with the savesphere category consent after enrollment, enable and confirmation'],
  passages: ['device', 'searchable text of replicated notes, supplied by the writer of each update'],
  // 32-SS5 structure (Milestone 1006, PD-243 to PD-246): replicas of the Hub structure entities (Hub-canonical; the Agent writes them back only as metadata operations through the outbox).
  item_types: ['device', 'replica of the Hub item types, the seeded built-ins and the owner-defined types (PD-243)'],
  property_defs: ['device', 'replica of the Hub property definitions (PD-244)'],
  item_properties: ['device', 'replica of the stored property values with their merge3 base (PD-244); computed values are never stored'],
  views: ['device', 'replica of the Hub saved view definitions (PD-246)'],
  saved_searches: ['device', 'replica of the Hub saved searches and smart-collection queries (PD-246)'],
  ...replicaTrackBTables,
  ...replicaCommentTables,
};
const mobileTables = {
  metadata: ['device', 'Installation identity and opaque enrollment/pending receipt; no tokens, pairing codes, signing seeds or proof bodies.', 'sensitive'],
  contexts: ['device', 'Standalone/environment/archive separation, bound authority, approved categories, cursor and local revision.', 'sensitive'],
  records: ['per-row', 'Favorites/settings codecs; only environment-scoped approved records can sync after category consent.', 'sensitive'],
  kv: ['per-row', 'Shared key scopes and sensitivity rules; secret-valued settings refused.', 'sensitive'],
  outbox: ['device', 'Atomic coalesced operations and durable uncertain deliveries; no eviction at the shared row ceiling.', 'sensitive'],
  snapshots: ['device', 'Staged filtered preview/reconciliation identity, revisions and consent guards.', 'sensitive'],
  snapshot_records: ['device', 'Approved-category records staged before atomic reconciliation.', 'sensitive'],
  recovery_copies: ['local-only', 'Credential-free recovery records and pending operations retained before destructive changes.', 'sensitive'],
  // SaveSphere replica (Milestone 880, migration 2, PD-169/PD-174): device-scoped Hub cache plus unsent local edits; never exported or synced as workbench state, sent only with the savesphere category consent after enrollment, enable and confirmation.
  replica_state: ['device', 'SaveSphere replica enable and confirmation flags, budget and feed cursor (device-scoped, PD-174).', 'sensitive'],
  items: ['device', 'Replica of Hub notes and files metadata (vault types excluded by a CHECK, PD-176); Hub-canonical, written back only as metadata operations through outbox_ops.', 'sensitive'],
  collections: ['device', 'Replica of Hub notebooks and collections.', 'sensitive'],
  item_collections: ['device', 'Replica of item membership.', 'sensitive'],
  tags: ['device', 'Replica of Hub tags.', 'sensitive'],
  item_tags: ['device', 'Replica of item tags.', 'sensitive'],
  links: ['device', 'Replica of Hub links plus wikilinks derived locally by the editor host.', 'sensitive'],
  attachments: ['device', 'Replica of attachment records (the bytes are files in the app-private replica directory).', 'sensitive'],
  blobs: ['device', 'Attachment blob cache metadata for budget and least-recently-used eviction.', 'sensitive'],
  docs: ['device', 'Per-document snapshot, Hub sequence and derived-data flags (opaque Yjs bytes, never decoded by native code).', 'sensitive'],
  doc_updates: ['device', 'Opaque Hub-numbered Yjs update log of replicated documents.', 'sensitive'],
  doc_pending: ['device', 'Local document updates the Hub has not numbered yet (document half of the outbox).', 'sensitive'],
  outbox_ops: ['device', 'SaveSphere metadata operations awaiting or recording their Hub outcome; a separate table from the workbench outbox, so its row ceiling never counts them.', 'sensitive'],
  passages: ['device', 'Searchable text of replicated notes, supplied by the writer of each update.', 'sensitive'],
  bookmarks: ['device', 'Replica of Hub bookmark rows (URL, site name, description, fetch and archive state; PD-182).', 'sensitive'],
  items_new: ['device', 'Scratch table of the migration 3 and 4 rebuilds of items (bookmark type and inbox fields; canvas type, PD-218); renamed to items inside the same migration.', 'sensitive'],
  docs_new: ['device', 'Scratch table of the migration 4 rebuild of docs (document kinds and doc_id, PD-218); renamed to docs inside the same migration.', 'sensitive'],
  doc_updates_new: ['device', 'Scratch table of the migration 4 rebuild of doc_updates (document kinds and doc_id, PD-218); renamed to doc_updates inside the same migration.', 'sensitive'],
  doc_pending_new: ['device', 'Scratch table of the migration 4 rebuild of doc_pending (document kinds and doc_id, PD-218); renamed to doc_pending inside the same migration.', 'sensitive'],
  // 32-SS5 structure (Milestone 1006, PD-243 to PD-246): replicas of the Hub structure entities (Hub-canonical; written back only as metadata operations through outbox_ops).
  item_types: ['device', 'Replica of the Hub item types, the seeded built-ins and the owner-defined types (PD-243).', 'sensitive'],
  property_defs: ['device', 'Replica of the Hub property definitions (PD-244).', 'sensitive'],
  item_properties: ['device', 'Replica of the stored property values with their merge3 base (PD-244); computed values are never stored.', 'sensitive'],
  views: ['device', 'Replica of the Hub saved view definitions (PD-246).', 'sensitive'],
  saved_searches: ['device', 'Replica of the Hub saved searches and smart-collection queries (PD-246).', 'sensitive'],
  ...replicaTrackBTables,
  ...replicaCommentTables,
};
const migrationSources = [
  { dir: 'apps/device-agent/src/store/migrations', tables: agentTables, label: 'device-agent', basis: 'agent-table', storage: 'Device Store (node:sqlite)', location: name => `userData/device-store/dude-devtools-device.db table ${name}` },
  { dir: 'apps/device-agent/src/savesphere', filenames: ['replica-migrations.ts'], tables: replicaTables, label: 'device-agent replica', basis: 'agent-table', storage: 'SaveSphere replica (node:sqlite)', location: name => `Agent replica directory savesphere-replica.db table ${name}` },
  { dir: 'apps/hub/src/db/migrations', tables: hubTables, label: 'hub', basis: 'hub-table', storage: 'Hub database (node:sqlite)', location: name => `data/dude-devtools.db table ${name}` },
  { dir: 'apps/mobile/src/storage', filenames: ['migrations.ts'], tables: mobileTables, label: 'mobile', basis: 'mobile-table', storage: 'Android private SQLite (expo-sqlite)', location: name => `app-private files/SQLite/dude-devtools-mobile.db table ${name}` },
];
for (const src of migrationSources) {
  if (!existsSync(src.dir)) continue;
  for (const fileName of (src.filenames ?? readdirSync(src.dir).filter(n => /^\d{4}-.*\.ts$/.test(n))).sort()) {
    const f = src.dir + '/' + fileName, text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/CREATE TABLE (\w+)/g)) {
      const t = src.tables[m[1]]; if (!t) throw Error(`Unclassified ${src.label} table ${m[1]}`);
      entries.push({ source: f, line: text.slice(0, m.index).split('\n').length, operation: `CREATE TABLE ${m[1]}`, namespace: null, key: m[1], storage: src.storage, storageLocation: src.location(m[1]), retention: 'existing per-table policy', scope: t[0], sensitivity: t[2] ?? (m[1] === 'secret_values' || m[1] === 'hub_enrollment' ? 'secret' : t[0] === 'local-only' ? 'sensitive' : 'non-sensitive'), note: t[1], classificationBasis: src.basis, syncConsent: 'not granted' });
    }
  }
}
entries.sort((a, b) => a.source.localeCompare(b.source) || a.operation.localeCompare(b.operation) || a.line - b.line);
reviewFlags.sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line);

const entityFile = 'docs/architecture/data-scope-entities.json';
const entities = JSON.parse(readFileSync(entityFile, 'utf8'));
for (const entity of entities) {
  if (!existsSync(entity.source)) throw Error('Missing scope evidence ' + entity.source);
  for (const scope of Object.values(entity.fieldScopes ?? { record: entity.scope })) if (!['environment', 'workspace', 'device', 'local-only'].includes(scope)) throw Error('Invalid entity scope ' + entity.id);
}
const basisCounts = {};
for (const e of entries) basisCounts[e.classificationBasis] = (basisCounts[e.classificationBasis] ?? 0) + 1;
const output = JSON.stringify({
  schemaVersion: 3,
  purpose: 'Checked Phase 31B declarations; classification follows setting definitions, manifest overrides, entity codecs, the policy rule, device docs and agent tables. Regex heuristics are review flags only and must be listed in REVIEWED_HEURISTICS. Scope alone grants no synchronization consent: consent is per category after enrollment and first-sync confirmation.',
  entityInventory: entityFile,
  identityAndSchemaGaps: [
    'Stable entity ids, device id, environment id and schema versions now exist on Device Store records and outbox operations (31B)',
    'Hub revisions, replay and conflict semantics exist for enrolled desktops since Phase 31D (per-entity policies in SYNC_POLICIES)',
    'The first-sync preview (what would leave the device) exists since Phase 31D; consent is per category',
    'Mixed records need field-level redaction before any future sync opt-in',
    'Retention consent is independent of synchronization consent; sync consent is per category and only environment or workspace scoped data can be consented (Phase 31D)',
  ],
  classificationCounts: basisCounts,
  reviewFlags,
  entries,
}, null, 2) + '\n';
const unreviewed = reviewFlags.filter(f => !f.reviewed);
if (process.argv.includes('--check')) {
  if (unreviewed.length) throw Error('Undeclared storage sites need a declaration or a REVIEWED_HEURISTICS entry:\n' + unreviewed.map(f => `  ${f.source}:${f.line} ${f.namespace ?? ''}:${f.key ?? ''}`).join('\n'));
  if (readFileSync(path, 'utf8') !== output) throw Error('Data scope inventory is stale: run node scripts/data-scope-inventory.mjs');
} else writeFileSync(path, output);
console.log(`${entries.length} storage declarations/sites classified (${JSON.stringify(basisCounts)}); ${reviewFlags.length} review flags, ${unreviewed.length} unreviewed; consent is per sync category (Phase 31D); device and local-only data are never sent.`);
