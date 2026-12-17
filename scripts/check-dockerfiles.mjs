// Asserts every workspace package.json is COPYed in each Dockerfile that runs `npm ci`,
// so adding a workspace can never silently break the container builds again.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dockerfiles = ['apps/hub/Dockerfile', 'apps/collab-relay/Dockerfile'];

const manifests = [];
for (const family of ['apps', 'packages']) {
  for (const entry of readdirSync(path.join(root, family), { withFileTypes: true })) {
    const manifest = `${family}/${entry.name}/package.json`;
    if (entry.isDirectory() && existsSync(path.join(root, manifest))) manifests.push(manifest);
  }
}

const problems = [];
for (const file of dockerfiles) {
  const text = readFileSync(path.join(root, file), 'utf8').replace(/\\r?\n/g, ' ');
  const copied = new Set();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*COPY\s+(?:--\S+\s+)*(.+)$/i.exec(line);
    if (match) for (const token of match[1].trim().split(/\s+/).slice(0, -1)) copied.add(token.replace(/^\.\//, ''));
  }
  for (const manifest of manifests) {
    if (!copied.has(manifest)) problems.push(`${file}: missing "COPY ${manifest} ./${manifest}" before npm ci`);
  }
  for (const manifest of ['package.json', 'package-lock.json']) {
    if (!copied.has(manifest)) problems.push(`${file}: missing COPY of ${manifest}`);
  }
}

// The Hub image is glibc (Milestone 1028, PD-263): the pinned sqlite-vec `vec0.so` and onnxruntime-node load only on a glibc base, so no stage may be Alpine, and the image must stage the library whose SHA-256
// the Hub itself pins (apps/hub/src/db/sqlite-vec.ts) and verify it before copying it.
{
  const hubDockerfile = readFileSync(path.join(root, 'apps/hub/Dockerfile'), 'utf8').replace(/\\\r?\n/g, ' ');
  const bases = [...hubDockerfile.matchAll(/^\s*FROM\s+(\S+)/gim)].map((m) => m[1]);
  for (const base of bases) if (!/^node:24-slim$/.test(base) && !/^node:24-bookworm-slim$/.test(base)) problems.push(`apps/hub/Dockerfile: base image "${base}" must be the glibc node:24-slim (Debian 12), not Alpine`);
  if (/\b(apk|adduser -D|addgroup -g)\b/.test(hubDockerfile.replace(/^\s*#.*$/gm, ''))) problems.push('apps/hub/Dockerfile: an Alpine command (apk, adduser -D, addgroup -g) is left in a glibc image');
  const pin = /SQLITE_VEC_LINUX_X64_SO_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(readFileSync(path.join(root, 'apps/hub/src/db/sqlite-vec.ts'), 'utf8'))?.[1];
  if (pin === undefined) problems.push('apps/hub/src/db/sqlite-vec.ts: SQLITE_VEC_LINUX_X64_SO_SHA256 not found');
  else if (!hubDockerfile.includes(`${pin}  package/vec0.so`) || !/sha256sum -c/.test(hubDockerfile) || !/sqlite-vec-linux-x64@0\.1\.9/.test(hubDockerfile) || !/cp \/opt\/sqlite-vec\/package\/vec0\.so \/out\/vec0\.so/.test(hubDockerfile)) {
    problems.push('apps/hub/Dockerfile: it must npm-pack sqlite-vec-linux-x64@0.1.9, verify vec0.so with sha256sum -c against the Hub\'s pin and copy it to /out/vec0.so');
  }
  // The onnxruntime-node side folder (Milestone 1028): linux/x64 binding and libonnxruntime.so.1 copied to /out/ort-native (which the runtime stage's `COPY --from=build /out/` carries beside the bundle).
  if (!/bin\/napi-v6\/linux\/x64/.test(hubDockerfile) || !/\/out\/ort-native\/node_modules/.test(hubDockerfile) || !/libonnxruntime\.so\.1/.test(hubDockerfile)) {
    problems.push('apps/hub/Dockerfile: it must copy onnxruntime-node\'s bin/napi-v6/linux/x64 (onnxruntime_binding.node, libonnxruntime.so.1) into /out/ort-native/node_modules');
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Dockerfiles copy all ${manifests.length} workspace manifests (${dockerfiles.join(', ')}).`);
