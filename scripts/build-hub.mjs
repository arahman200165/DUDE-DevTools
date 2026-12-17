// Bundles the DUDE-DevTools Hub into a single CJS file (the input to the Node SEA build).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const packageVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;

/** `DUDE_VERSION_OVERRIDE` bakes a different version into the bundle (used by the service check to build an older "N-1" Hub). */
/**
 * `testBuild` also writes `fake-idp-server.cjs` beside the bundle (the fake OpenID provider, never in a release bundle) and bakes `__DUDE_HUB_TEST_BUILD__ = true` so the `DUDE_HUB_TEST_*` knobs are honoured (PD-068). The default release
 * bundle (SEA, service, Docker) bakes false and ignores them; the test bundle lives in dist/hub-test so it cannot be shipped by accident.
 */
export async function buildHub({ testBuild = false, outfile = path.join(root, 'dist', testBuild ? 'hub-test' : 'hub', 'dude-devtools-hub.cjs'), version = process.env['DUDE_VERSION_OVERRIDE'] || packageVersion } = {}) {
  await build({
    entryPoints: [path.join(root, 'apps/hub/src/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile,
    // onnxruntime-node (Milestone 1028) is a native addon that cannot go inside the bundle or the SEA: it ships as the ort-native side folder (Windows) or beside the bundle (Docker) and is loaded at run time.
    external: ['bufferutil', 'utf-8-validate', 'onnxruntime-node', 'onnxruntime-common'],
    // The tessdata_fast English model is embedded in the bundle (Milestone 985, PD-229): `apps/hub/assets/tessdata/eng.traineddata`, read only by an OCR worker child.
    loader: { '.traineddata': 'binary' },
    define: { __DUDE_VERSION__: JSON.stringify(version), __DUDE_HUB_TEST_BUILD__: JSON.stringify(testBuild) },
    logLevel: 'warning',
  });
  if (testBuild) {
    // The fake OpenID provider the platform e2e runs beside a real Hub (32-SS1, Milestone 854). Test builds only: a release bundle never carries it.
    await build({
      entryPoints: [path.join(root, 'apps/hub/src/testing/fake-idp-server.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node24',
      outfile: path.join(path.dirname(outfile), 'fake-idp-server.cjs'),
      logLevel: 'warning',
    });
  }
  return outfile;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) {
  const testBuild = process.argv.includes('--test');
  const outfile = await buildHub({ testBuild });
  console.log(`Built ${path.relative(root, outfile)} (version ${process.env['DUDE_VERSION_OVERRIDE'] || packageVersion}${testBuild ? ', TEST BUILD' : ''})`);
}
