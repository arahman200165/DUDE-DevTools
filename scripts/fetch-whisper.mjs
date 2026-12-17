// Fetches the whisper.cpp CLI release b5907 for Windows x64 (the Hub's transcription sidecar, 32-SS5 Milestone 1030, PD-256) into
// build/vendor/dude-transcriber/. The official prebuilt CPU zip (`whisper-bin-x64.zip`, MIT) is verified against a pinned SHA-256
// (recorded from the release asset, the spike's copy has the same hash) and a changed hash fails the step instead of being accepted.
// Only the 13 files whisper-cli needs are extracted from the zip's Release/ folder: the executable, its three libraries and ALL NINE
// CPU backends (ggml picks the best one for the host CPU at run time, so a subset would run slowly or not at all on some machines).
// `hub:stage` copies the folder beside the Hub executable as `dude-transcriber/`; the glibc Docker image builds the same release from
// source (apps/hub/Dockerfile, the `whisper` stage). No environment variable is read.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

export const WHISPER_RELEASE = 'b5907';
export const WHISPER_COMMIT = '5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec';
export const WHISPER_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE}/whisper-bin-x64.zip`;
export const WHISPER_ZIP_BYTES = 9168428;
export const WHISPER_ZIP_SHA256 = 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b';
/** The folder name beside the Hub executable (and under /opt/dude-devtools-hub in the Docker image). */
export const TRANSCRIBER_DIR_NAME = 'dude-transcriber';
export const WHISPER_CLI = 'whisper-cli.exe';
export const WHISPER_CPU_BACKENDS = [
  'ggml-cpu-alderlake.dll', 'ggml-cpu-cannonlake.dll', 'ggml-cpu-cascadelake.dll', 'ggml-cpu-haswell.dll', 'ggml-cpu-icelake.dll',
  'ggml-cpu-sandybridge.dll', 'ggml-cpu-skylakex.dll', 'ggml-cpu-sse42.dll', 'ggml-cpu-x64.dll',
];
/** The 13 extracted files: the CLI, the three core libraries and all nine CPU backends. */
export const WHISPER_FILES = [WHISPER_CLI, 'whisper.dll', 'ggml.dll', 'ggml-base.dll', ...WHISPER_CPU_BACKENDS];

const root = path.resolve(import.meta.dirname, '..');
export const WHISPER_DIR = path.join(root, 'build', 'vendor', TRANSCRIBER_DIR_NAME);
/** The spike's local copy of the release zip (git-ignored); used only when it has exactly the pinned hash. */
const SPIKE_ZIP = path.join(root, 'docs', 'delivery', 'spikes', 'ss5', 'transcription', 'build', 'dl', 'whisper-bin-x64.zip');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function whisperPresent(dir = WHISPER_DIR) {
  return existsSync(path.join(dir, 'REF.txt')) && readFileSync(path.join(dir, 'REF.txt'), 'utf8').includes(WHISPER_ZIP_SHA256) && WHISPER_FILES.every((name) => existsSync(path.join(dir, name)));
}

/** Extracts exactly WHISPER_FILES from the zip's Release/ folder; a missing file fails the step. */
export function extractWhisper(zip, dir = WHISPER_DIR) {
  const wanted = new Set(WHISPER_FILES.map((name) => `Release/${name}`));
  const entries = unzipSync(new Uint8Array(zip), { filter: (file) => wanted.has(file.name) });
  const missing = WHISPER_FILES.filter((name) => entries[`Release/${name}`] === undefined);
  if (missing.length > 0) throw new Error(`whisper.cpp ${WHISPER_RELEASE} zip is missing ${missing.join(', ')}`);
  const temp = `${dir}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(temp, { recursive: true });
  for (const name of WHISPER_FILES) writeFileSync(path.join(temp, name), entries[`Release/${name}`]);
  writeFileSync(path.join(temp, 'REF.txt'), `whisper.cpp ${WHISPER_RELEASE} ${WHISPER_COMMIT}\nwhisper-bin-x64.zip sha256 ${WHISPER_ZIP_SHA256}\n`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(temp, dir);
}

export async function fetchWhisper() {
  if (whisperPresent()) {
    console.log(`whisper.cpp ${WHISPER_RELEASE} already present and verified (${WHISPER_ZIP_SHA256}).`);
    return WHISPER_DIR;
  }
  let zip;
  if (existsSync(SPIKE_ZIP) && sha256(readFileSync(SPIKE_ZIP)) === WHISPER_ZIP_SHA256) {
    zip = readFileSync(SPIKE_ZIP);
    console.log(`Using the verified local copy ${path.relative(root, SPIKE_ZIP)}`);
  } else {
    console.log(`Downloading ${WHISPER_URL}`);
    const response = await fetch(WHISPER_URL, { redirect: 'follow' });
    if (!response.ok) throw new Error(`whisper.cpp download failed: HTTP ${response.status}`);
    zip = Buffer.from(await response.arrayBuffer());
  }
  const hash = sha256(zip);
  if (hash !== WHISPER_ZIP_SHA256 || zip.length !== WHISPER_ZIP_BYTES) {
    throw new Error(`whisper.cpp zip checksum mismatch: expected ${WHISPER_ZIP_SHA256} (${WHISPER_ZIP_BYTES} bytes), got ${hash} (${zip.length} bytes). Nothing was saved.`);
  }
  extractWhisper(zip);
  console.log(`whisper.cpp ${WHISPER_RELEASE} verified (${hash}) -> ${path.relative(root, WHISPER_DIR)} (${WHISPER_FILES.length} files)`);
  return WHISPER_DIR;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) await fetchWhisper();
