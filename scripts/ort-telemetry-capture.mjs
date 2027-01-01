// OWED-ORT-TELEMETRY (32-SS5 pass H2, PD-255 and PD-264): does the Linux onnxruntime-node of the Hub image send anything?
// CI only (ort-telemetry job in ci.yml): it needs Linux, Docker, sudo, tcpdump and nsenter.
// Usage: node scripts/ort-telemetry-capture.mjs --image dude-devtools-hub
//
// The model is fetched on the runner by the Hub's own pinned, checksummed installer (model-assets.ts), then run INSIDE the
// image by the shipped bundle's embedding worker (`--internal-worker job`, kind embed.passages):
//   1. positive control  a DNS lookup and a TCP connect from a container; the capture must see both, or the job fails
//   2. no network        the worker with --network none; it must embed
//   3. captured          the worker with a network, every packet of its network namespace captured; there must be none
//   4. lingering         the same runtime kept alive after the inference (a delayed upload would show); none either
// The capture is taken inside the network namespace (-i any), so loopback and DNS attempts are seen too. Only ICMPv6 and
// IGMP (kernel housekeeping) are ignored. Output is content free: counts and host classes, and on a failure the names looked up,
// the destinations and the runtime's own telemetry lines (the only inputs are the fixed test passages above).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const image = process.argv[process.argv.indexOf('--image') + 1];
if (!process.argv.includes('--image') || !image) throw new Error('Usage: node scripts/ort-telemetry-capture.mjs --image <hub image>');
const install = '/opt/dude-devtools-hub';
const lingerSeconds = 180;
const controlAddress = '192.0.2.1'; // TEST-NET-1: never a real host
const holder = `ort-netns-${process.pid}`;

const temp = mkdtempSync(path.join(process.env['RUNNER_TEMP'] || os.tmpdir(), 'ort-telemetry-'));
const modelDir = path.join(temp, 'model');
const workDir = path.join(temp, 'work');
mkdirSync(modelDir);
mkdirSync(workDir);

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed (${result.status}): ${(result.stderr || '').slice(-2000)}`);
  return result.stdout;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchModel() {
  const outfile = path.join(temp, 'model-assets.mjs');
  await build({ entryPoints: [path.join(root, 'apps/hub/src/savesphere/ai/embeddings/model-assets.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile, logLevel: 'warning' });
  const { createModelAssets } = await import(pathToFileURL(outfile).href);
  const status = await createModelAssets({ dir: modelDir }).install();
  if (status.state !== 'ready') throw new Error(`The pinned model did not verify (${status.state}).`);
}

// --no-healthcheck: the image's health check connects to the Hub on loopback and would show in the capture.
const dockerRun = (network, extra) => ['run', '--rm', '--no-healthcheck', '--network', network, '-v', `${modelDir}:/model:ro`, '-v', `${workDir}:/work`, '-w', '/work', ...extra];

/** Runs a container to its end; `input` is written to stdin, which stays open until a result line arrives (the worker exits when it closes). */
function container(args, { input, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`A container did not finish within ${timeoutMs} ms.`)); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; if (input !== undefined && stdout.includes('"type":"result"')) child.stdin.end(); });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    if (input === undefined) child.stdin.end();
    else child.stdin.write(input);
  });
}

/** Lines of stderr that mention the runtime's telemetry. */
const telemetryLines = (stderr) => stderr.split('\n').filter((line) => /1DS|telemetry/i.test(line));

async function embed(network, label) {
  const passages = ['A short passage about baking bread at home.', 'A second passage about configuring a reverse proxy.'];
  writeFileSync(path.join(workDir, `${label}.json`), JSON.stringify({ texts: passages }));
  const request = {
    type: 'run', id: label, kind: 'embed.passages', attempt: 1,
    payload: { inputPath: `/work/${label}.json`, outputPath: `/work/${label}.f32`, modelPath: '/model/model_quantized.onnx', tokenizerPath: '/model/tokenizer.json', ortRoot: `${install}/ort-native`, threads: 4 },
  };
  const { code, stdout, stderr } = await container(
    [...dockerRun(network, ['-i', '-e', 'DUDE_INTERNAL_WORKER=1', '-e', 'TMPDIR=/work', '--entrypoint', 'node']), image, `${install}/dude-devtools-hub.cjs`, '--internal-worker', 'job'],
    { input: `${JSON.stringify(request)}\n`, timeoutMs: 180_000 },
  );
  const line = stdout.split('\n').find((candidate) => candidate.includes('"type":"result"'));
  const data = line === undefined ? undefined : JSON.parse(line).result?.data;
  const out = path.join(workDir, `${label}.f32`);
  if (code !== 0 || data?.outcome !== 'ok' || !existsSync(out) || statSync(out).size !== data.chunks * 384 * 4 || data.chunks < passages.length) {
    throw new Error(`${label}: the embedding did not run (exit ${code}, ${data?.outcome ?? 'no result'} ${data?.code ?? ''}). ${stderr.slice(-2000)}`);
  }
  return telemetryLines(stderr);
}

// The session options of ort-session.ts, then the process stays alive.
const lingerScript = `
process.env.ORT_DISABLE_TELEMETRY = '1'; // as loadOrt does
const ort = require('node:module').createRequire('${install}/ort-native/noop.cjs')('onnxruntime-node');
(async () => {
  const session = await ort.InferenceSession.create('/model/model_quantized.onnx', { graphOptimizationLevel: 'all', executionProviders: ['cpu'], intraOpNumThreads: 4, interOpNumThreads: 1, executionMode: 'sequential' });
  const tensor = (values) => new ort.Tensor('int64', BigInt64Array.from(values), [1, values.length]);
  const feeds = { input_ids: tensor([101n, 102n]), attention_mask: tensor([1n, 1n]) };
  if (session.inputNames.includes('token_type_ids')) feeds.token_type_ids = tensor([0n, 0n]);
  await session.run(feeds);
  process.stdout.write('ran\\n');
  setTimeout(() => {}, ${lingerSeconds * 1000});
})();
`;

async function linger(network) {
  const { code, stdout, stderr } = await container([...dockerRun(network, ['--entrypoint', 'node']), image, '-e', lingerScript], { timeoutMs: (lingerSeconds + 120) * 1000 });
  if (code !== 0 || !stdout.includes('ran')) throw new Error(`lingering: the inference did not run (exit ${code}). ${stderr.slice(-2000)}`);
  return telemetryLines(stderr);
}

const controlScript = `
require('node:dns').lookup('positive-control.invalid', () => {});
const socket = require('node:net').connect({ host: '${controlAddress}', port: 443 });
socket.on('error', () => {});
setTimeout(() => process.exit(0), 5000);
`;

async function control(network) {
  const { code, stderr } = await container([...dockerRun(network, ['--entrypoint', 'node']), image, '-e', controlScript], { timeoutMs: 120_000 });
  if (code !== 0) throw new Error(`positive control: the container failed (exit ${code}). ${stderr.slice(-2000)}`);
}

const read = (file, filter) => run('sudo', ['tcpdump', '-r', file, '-n', '-q', '-t', filter]).split('\n').filter((line) => line.trim() !== '');
const allTraffic = '(ip or ip6) and not icmp6 and not igmp';

/** What a failed capture was trying to reach: the names looked up and the outbound destinations with their packet counts. */
function destinations(pcap) {
  const names = new Set(run('sudo', ['tcpdump', '-r', pcap, '-n', '-t', 'port 53']).split('\n').flatMap((line) => [...line.matchAll(/\b(?:A|AAAA|HTTPS|SRV)\? (\S+?)\.? /g)].map((match) => match[1])));
  const sent = new Map();
  for (const line of read(pcap, `(${allTraffic}) and not port 53`)) {
    const match = /(?:^|\s)Out\s+IP6?\s+\S+ > (\S+?):\s/.exec(line);
    if (match) sent.set(match[1], (sent.get(match[1]) ?? 0) + 1);
  }
  return `names looked up: ${[...names].join(', ') || 'none'}; sent to: ${[...sent].map(([to, packets]) => `${to} (${packets})`).join(', ') || 'none'}`;
}

/** Captures every packet of the holder's network namespace while `action` runs in a container that shares it. */
async function captured(label, action) {
  const pcap = path.join(temp, `${label}.pcap`);
  const pidFile = path.join(temp, `${label}.pid`);
  const netnsPid = run('docker', ['inspect', '-f', '{{.State.Pid}}', holder]).trim();
  const tcpdump = spawn('sudo', ['sh', '-c', 'echo $$ > "$1"; shift; exec "$@"', 'sh', pidFile,
    'nsenter', '-t', netnsPid, '-n', 'tcpdump', '-i', 'any', '-n', '-U', '--immediate-mode', '-Z', 'root', '-w', pcap], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  tcpdump.stderr.setEncoding('utf8');
  tcpdump.stderr.on('data', (chunk) => { log += chunk; });
  const stopped = new Promise((resolve) => tcpdump.on('close', resolve));
  for (let i = 0; i < 100 && !log.includes('listening on'); i += 1) await sleep(100);
  if (!log.includes('listening on')) throw new Error(`tcpdump did not start: ${log.slice(-1000)}`);
  let value;
  try {
    value = await action(`container:${holder}`);
    await sleep(5000);
  } finally {
    spawnSync('sudo', ['kill', '-INT', readFileSync(pidFile, 'utf8').trim()]);
    await stopped;
  }
  const dropped = Number(/(\d+) packets? dropped by kernel/.exec(log)?.[1] ?? 0);
  if (dropped !== 0) throw new Error(`${label}: the capture dropped ${dropped} packets.`);
  return { pcap, value };
}

/** Host classes of the captured packets, by destination; no address leaves this function. */
function classes(pcap) {
  const count = (filter) => read(pcap, `(${allTraffic}) and (${filter})`).length;
  const dns = count('port 53');
  const loopback = count('not port 53 and (dst net 127.0.0.0/8 or dst host ::1)');
  const local = count('not port 53 and (dst net 10.0.0.0/8 or dst net 172.16.0.0/12 or dst net 192.168.0.0/16 or dst net 169.254.0.0/16)');
  const total = read(pcap, allTraffic).length;
  return `DNS ${dns}, loopback ${loopback}, private ${local}, other ${total - dns - loopback - local}`;
}

const summary = [];
const report = (text) => { console.log(text); summary.push(text); };
let failed = false;
try {
  await fetchModel();
  chmodSync(temp, 0o755);
  chmodSync(modelDir, 0o755);
  chmodSync(workDir, 0o777); // the image runs as uid 10001
  run('docker', ['run', '-d', '--no-healthcheck', '--name', holder, '--entrypoint', 'node', image, '-e', 'setInterval(() => {}, 60000)']);
  await sleep(5000);

  const positive = await captured('control', control);
  const syn = read(positive.pcap, `dst host ${controlAddress} and tcp port 443`).length;
  const dns = read(positive.pcap, 'port 53').length;
  report(`positive control: ${dns} DNS packets, ${syn} TCP packets to the test address`);
  if (syn === 0 || dns === 0) throw new Error('The capture cannot see traffic, so an empty capture would prove nothing.');

  const offlineLines = await embed('none', 'offline');
  report(`no network (--network none): the embedding ran; telemetry lines on stderr: ${offlineLines.length}`);

  for (const [label, action] of [['worker', (network) => embed(network, 'worker')], ['lingering', linger]]) {
    const { pcap, value } = await captured(label, action);
    const packets = read(pcap, allTraffic).length;
    report(`${label} run with a network: ${packets} packets (${classes(pcap)}); telemetry lines on stderr: ${value.length}`);
    if (packets !== 0) {
      failed = true;
      report(`${label} ${destinations(pcap)}`);
      for (const line of value) report(`${label} runtime line: ${line.trim().slice(0, 300)}`);
    }
  }
  report(failed ? 'FAIL: the embedding run attempted network traffic.' : `PASS: no network traffic (lingering window ${lingerSeconds} s).`);
} catch (error) {
  failed = true;
  report(`FAIL: ${error.message}`);
} finally {
  spawnSync('docker', ['rm', '-f', holder]);
  if (process.env['GITHUB_STEP_SUMMARY']) appendFileSync(process.env['GITHUB_STEP_SUMMARY'], ['### ONNX Runtime telemetry capture (OWED-ORT-TELEMETRY)', '', ...summary.map((line) => `- ${line}`), ''].join('\n'));
}
process.exit(failed ? 1 : 0);
