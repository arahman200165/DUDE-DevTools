// End-to-end check of the Windows service lifecycle (Phase 31C acceptance): install an "N-1" Hub, bootstrap it,
// restart, update to the staged build, toggle LAN mode, run doctor, uninstall, reinstall, and clean up.
//
// Needs an elevated Windows session and `npm run hub:stage`. Elsewhere it prints "skipped" and exits 0
// unless --require is given (CI passes --require so a skipped run fails).
import { execFileSync, spawnSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const required = process.argv.includes('--require');

const elevated = () => process.platform === 'win32' && spawnSync('fltmc', [], { windowsHide: true }).status === 0;
if (process.platform !== 'win32' || !elevated()) {
  if (!required) {
    console.log('skipped: requires elevated Windows');
    process.exit(0);
  }
  console.error('--require was given but this is not an elevated Windows session.');
  process.exit(1);
}

const stage = path.join(root, 'dist', 'hub-stage');
if (!['dude-devtools-hub.exe', 'DudeDevToolsHub.exe', 'cloudflared.exe', 'vec0.dll', 'dude-recognizer.exe'].every((name) => existsSync(path.join(stage, name)))) {
  console.error('dist/hub-stage is missing or incomplete (dude-devtools-hub.exe, DudeDevToolsHub.exe, cloudflared.exe, vec0.dll, dude-recognizer.exe). Run "npm run hub:stage" first.');
  process.exit(1);
}

const OLD_VERSION = process.env['DUDE_CI_OLD_VERSION'] || '0.0.0-ci-old';
const PASSWORD = 'ci-check-password-1234';
const steps = [];
const step = (name) => { steps.push(name); console.log(`\n== ${name}`); };
function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function run(exe, args, { expect = 0, label } = {}) {
  const result = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 180_000 });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (text) console.log(text.length > 1500 ? `${text.slice(0, 1500)}...` : text);
  if (expect !== null && result.status !== expect) throw new Error(`${label ?? `${path.basename(exe)} ${args.join(' ')}`} exited ${result.status} (expected ${expect})`);
  return result;
}
const json = (result) => JSON.parse(result.stdout);

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on('error', reject);
});

const spki = (certificate) => createHash('sha256').update(new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' })).digest('base64url');

function pinnedRequest(dataDir, port, method, requestPath, body) {
  const pem = readFileSync(path.join(dataDir, 'config', 'tls', 'cert.pem'), 'utf8');
  const pin = spki(pem);
  const rootFile = path.join(dataDir, 'config', 'tls', 'ca', 'ca-cert.pem'); // new Hubs issue their leaf from a local CA
  const trust = existsSync(rootFile) ? [pem, readFileSync(rootFile, 'utf8')] : pem;
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port, path: requestPath, method, ca: trust, servername: 'localhost',
      headers: body ? { 'content-type': 'application/json', origin: `https://localhost:${port}`, host: `localhost:${port}` } : {},
      checkServerIdentity: (_host, cert) => (spki(cert.raw) === pin ? undefined : new Error('pin mismatch')),
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const hello = async (dataDir, port) => JSON.parse((await pinnedRequest(dataDir, port, 'GET', '/api/v1/hello')).body);

const serviceExists = () => spawnSync('sc.exe', ['query', 'DudeDevToolsHub'], { windowsHide: true }).status !== 1060;
const ruleExists = () => spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=DUDE-DevTools Hub (LAN)'], { windowsHide: true }).status === 0;
const processes = () => execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).toLowerCase();

const programData = process.env['ProgramData'] || 'C:\\ProgramData';
const base = path.join(programData, `DUDE-DevTools-CI-${process.pid}`);
const installDir = path.join(base, 'Program Files', 'DUDE-DevTools Hub');
const dataDir = path.join(base, 'Data', 'Hub');
const oldStage = path.join(root, 'dist', 'hub-ci-old-stage');
let port;

async function main() {
  port = await freePort();
  const cli = path.join(stage, 'dude-devtools-hub.exe');
  const common = ['--install-dir', installDir, '--data-dir', dataDir];
  const currentVersion = run(cli, ['version']).stdout.trim();

  step(`build N-1 Hub (${OLD_VERSION})`);
  const { buildHub } = await import('./build-hub.mjs');
  const { buildHubSea } = await import('./build-hub-sea.mjs');
  const oldBuild = path.join(root, 'dist', 'hub-ci-old');
  mkdirSync(oldBuild, { recursive: true });
  await buildHub({ outfile: path.join(oldBuild, 'dude-devtools-hub.cjs'), version: OLD_VERSION });
  buildHubSea({ outDir: oldBuild });
  rmSync(oldStage, { recursive: true, force: true });
  mkdirSync(oldStage, { recursive: true });
  cpSync(path.join(oldBuild, 'dude-devtools-hub.exe'), path.join(oldStage, 'dude-devtools-hub.exe'));
  cpSync(path.join(stage, 'DudeDevToolsHub.exe'), path.join(oldStage, 'DudeDevToolsHub.exe'));
  if (existsSync(path.join(stage, 'service'))) cpSync(path.join(stage, 'service'), path.join(oldStage, 'service'), { recursive: true });
  const oldCli = path.join(oldStage, 'dude-devtools-hub.exe');
  assert(run(oldCli, ['version']).stdout.trim() === OLD_VERSION, 'the N-1 build reports the overridden version');

  step('install N-1 as a service');
  const installed = json(run(oldCli, ['service', 'install', ...common, '--port', String(port)]));
  assert(installed.installed === true && /^[A-Za-z0-9_-]{43}$/.test(installed.spkiSha256), 'install prints installed + spkiSha256');
  assert(installed.hubVersion === OLD_VERSION, 'the installed Hub is the N-1 build');
  assert(!JSON.stringify(installed).includes('token'), 'install output carries no token');

  step('bootstrap through setup-token and POST /bootstrap');
  const tokenInfo = json(run(cli, ['setup-token', '--data-dir', dataDir]));
  const boot = await pinnedRequest(dataDir, port, 'POST', '/api/v1/bootstrap', { setupToken: tokenInfo.token, ownerDisplayName: 'CI', environmentName: 'CI Environment', password: PASSWORD });
  assert(boot.status === 201, `bootstrap returned ${boot.status}: ${boot.body.slice(0, 200)}`);
  const environmentId = JSON.parse(boot.body).environmentId;
  const afterBoot = await hello(dataDir, port);
  assert(afterBoot.bootstrapped === true && afterBoot.environmentId === environmentId, 'hello shows bootstrapped with the environment');

  step('service runs without Electron');
  assert(spawnSync('sc.exe', ['query', 'DudeDevToolsHub'], { encoding: 'utf8', windowsHide: true }).stdout.includes('RUNNING'), 'service state is RUNNING');
  const listing = processes();
  assert(!listing.includes('"electron.exe"') && !listing.includes('"dude-devtools.exe"'), 'no electron.exe or DUDE-DevTools.exe is running');

  step('restart preserves the bootstrap');
  run(cli, ['service', 'restart', ...common]);
  const afterRestart = await hello(dataDir, port);
  assert(afterRestart.bootstrapped === true && afterRestart.environmentId === environmentId, 'bootstrapped and environment survive a restart');

  step('update to the staged build');
  const before = json(run(cli, ['status', '--data-dir', dataDir]));
  const update = json(run(cli, ['service', 'update', '--source', stage, ...common]));
  assert(update.updated === true && update.oldHubVersion === OLD_VERSION && update.newHubVersion === currentVersion, `hubVersion changed ${OLD_VERSION} -> ${currentVersion}`);
  const sha256File = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  assert(existsSync(path.join(installDir, 'cloudflared.exe')) && sha256File(path.join(installDir, 'cloudflared.exe')) === sha256File(path.join(stage, 'cloudflared.exe')), 'the update installed the staged cloudflared.exe beside dude-devtools-hub.exe');
  assert(existsSync(path.join(installDir, 'vec0.dll')) && sha256File(path.join(installDir, 'vec0.dll')) === sha256File(path.join(stage, 'vec0.dll')), 'the update installed the staged vec0.dll (sqlite-vec) beside dude-devtools-hub.exe');
  assert(existsSync(path.join(installDir, 'dude-recognizer.exe')) && sha256File(path.join(installDir, 'dude-recognizer.exe')) === sha256File(path.join(stage, 'dude-recognizer.exe')), 'the update installed the staged dude-recognizer.exe (the ink-recognizer helper) beside dude-devtools-hub.exe');
  assert(['whisper-cli.exe', 'ggml-cpu-x64.dll', 'ggml-base.dll', 'whisper.dll'].every((name) => existsSync(path.join(installDir, 'dude-transcriber', name)) && sha256File(path.join(installDir, 'dude-transcriber', name)) === sha256File(path.join(stage, 'dude-transcriber', name))), 'the update installed the staged dude-transcriber/ side folder (whisper-cli.exe and its DLLs) beside dude-devtools-hub.exe');
  const afterUpdate = await hello(dataDir, port);
  assert(afterUpdate.hubVersion === currentVersion && afterUpdate.bootstrapped === true && afterUpdate.environmentId === environmentId, 'no data loss across the update');
  const after = json(run(cli, ['status', '--data-dir', dataDir]));
  const preMigration = path.join(dataDir, 'data', 'pre-migration');
  const copies = existsSync(preMigration) ? readdirSync(preMigration).filter((f) => f.endsWith('.db')) : [];
  const schemaChanged = before.schemaVersion !== after.schemaVersion;
  assert(schemaChanged ? copies.length > 0 : copies.length === 0, `pre-migration copy exists only when the schema changed (changed=${schemaChanged}, copies=${copies.length})`);

  step('provision SaveSphere storage: the content store, FTS5, a worker re-spawned from the executable and vec0.dll beside it');
  // 32-SS1 (Milestone 854): the installed single-executable Hub creates its content store, and every platform component that needs the staged payload
  // reports on it: `workers` runs the re-spawn mode of dude-devtools-hub.exe, `vector` loads the pinned vec0.dll from beside the executable, `tunnel` finds cloudflared.exe.
  const provisioned = run(cli, ['provision', '--json', ...common], { expect: null, label: 'dude-devtools-hub provision' });
  const provisionReport = json(provisioned);
  const components = (provisionReport.report ?? provisionReport).components;
  const componentState = (id) => components.find((c) => c.id === id)?.state;
  for (const id of ['content-store', 'blob-store', 'fts', 'workers']) assert(componentState(id) === 'ready', `${id} is ${componentState(id)} after provisioning the installed Hub, expected ready`);
  assert(componentState('vector') === 'ready', `vector search is ${componentState('vector')}; vec0.dll beside the installed dude-devtools-hub.exe must load`);
  assert(['ready', 'not-configured'].includes(componentState('tunnel')), `the tunnel component is ${componentState('tunnel')} (cloudflared.exe is staged and no tunnel is configured)`);

  step('the packaged executable scans vectors in its worker thread');
  const vectorWorker = json(run(cli, ['self-test'])).checks.find((c) => c.name === 'vector-worker');
  assert(vectorWorker?.ok === true && vectorWorker.state === 'available', `the vector scan worker did not work in the packaged Hub: ${vectorWorker?.detail ?? 'check missing'}`);

  step('LAN mode on and off');
  run(cli, ['network', 'lan', 'on', ...common]);
  assert(ruleExists(), 'the firewall rule exists after "network lan on"');
  assert((await hello(dataDir, port)).bootstrapped === true, 'the Hub answers after the restart');
  assert(json(run(cli, ['status', '--data-dir', dataDir])).bind === 'lan', 'the Hub is bound to the LAN');
  run(cli, ['network', 'lan', 'off', ...common]);
  assert(!ruleExists(), 'the firewall rule is gone after "network lan off"');
  assert(json(run(cli, ['status', '--data-dir', dataDir])).bind === 'loopback', 'the Hub is back on loopback');

  step('doctor');
  // The checklist comes first; the machine-readable report follows the "--- details ---" marker.
  const doctorOutput = run(cli, ['doctor', ...common]).stdout;
  const marker = '--- details ---';
  assert(doctorOutput.includes(marker), 'doctor prints a details section');
  const doctor = JSON.parse(doctorOutput.slice(doctorOutput.indexOf(marker) + marker.length));
  assert(doctor.hubVersion === currentVersion && doctor.admin && Array.isArray(doctor.logTail), 'doctor reports the version, admin status and log tail');
  assert(!JSON.stringify(doctor).includes(PASSWORD) && !JSON.stringify(doctor).includes(tokenInfo.token), 'doctor output has no secrets');

  step('uninstall keeps the data; reinstall comes back bootstrapped');
  const removed = json(run(cli, ['service', 'uninstall', ...common]));
  assert(removed.uninstalled === true && removed.dataKept === true, 'uninstall reports the data kept');
  assert(!serviceExists(), 'the service is gone');
  assert(existsSync(path.join(dataDir, 'data', 'dude-devtools.db')), 'the database is still there');
  json(run(cli, ['service', 'install', ...common, '--port', String(port)]));
  const reinstalled = await hello(dataDir, port);
  assert(reinstalled.bootstrapped === true && reinstalled.environmentId === environmentId, 'reinstall is bootstrapped with the same environmentId');

  console.log(`\nOK: ${steps.length} steps passed.`);
}

let failure;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(`\nFAILED at step "${steps.at(-1) ?? 'setup'}": ${error.message}`);
}

// The cleanup below deletes the logs, so print what the service and its wrapper wrote while they still exist.
function dumpLogs() {
  const folders = [path.join(dataDir, 'logs'), path.join(dataDir, 'logs', 'service'), installDir];
  for (const folder of folders) {
    let names = [];
    try { names = readdirSync(folder).filter((name) => /\.(log|err|out|wrapper)(\.\w+)?$/i.test(name)); } catch { /* folder missing */ }
    for (const name of names) {
      let text = '';
      try { text = readFileSync(path.join(folder, name), 'utf8'); } catch { /* unreadable */ }
      console.log(`
--- ${path.join(folder, name)} (last 6000 characters)
${text.slice(-6000)}`);
    }
  }
  const state = spawnSync('sc.exe', ['query', 'DudeDevToolsHub'], { encoding: 'utf8', windowsHide: true });
  console.log(`
--- sc query DudeDevToolsHub
${state.stdout ?? ''}${state.stderr ?? ''}`);
}
if (failure) dumpLogs();

// Clean up even on failure; the data directory is removed by this script, never by "purge".
try { if (serviceExists()) spawnSync(path.join(stage, 'dude-devtools-hub.exe'), ['service', 'uninstall', '--install-dir', installDir, '--data-dir', dataDir], { windowsHide: true, timeout: 120_000 }); } catch { /* best effort */ }
try { if (ruleExists()) spawnSync('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=DUDE-DevTools Hub (LAN)'], { windowsHide: true }); } catch { /* best effort */ }
rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
rmSync(oldStage, { recursive: true, force: true });
rmSync(path.join(root, 'dist', 'hub-ci-old'), { recursive: true, force: true });
process.exit(failure ? 1 : 0);
