// Usage: node --test scripts/check-guest-bundle-budgets.spec.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { GUEST_INITIAL_ERROR, GUEST_INITIAL_WARNING, GUEST_WORKER_ERROR, evaluateGuestBuild } from './check-guest-bundle-budgets.mjs';

const stats = (mainBytes, inputs = {}, lazyInputs) => ({
  outputs: {
    'main-AAAA.js': { bytes: mainBytes, inputs, imports: [] },
    'styles-BBBB.css': { bytes: 1000, inputs: {} },
    ...(lazyInputs ? { 'chunk-CCCC.js': { bytes: 10, inputs: lazyInputs, imports: [] } } : {}),
  },
});

test('a small build passes, a large one warns and then fails', () => {
  assert.deepEqual(evaluateGuestBuild(stats(1000), []).problems, []);
  assert.equal(evaluateGuestBuild(stats(GUEST_INITIAL_WARNING), []).warnings.length, 1);
  assert.equal(evaluateGuestBuild(stats(GUEST_INITIAL_ERROR), []).problems.length, 1);
});

test('owner modules fail anywhere; reader libraries only in the initial closure', () => {
  assert.equal(evaluateGuestBuild(stats(1000, {}, { 'apps/web/src/app/core/savesphere/savesphere.store.ts': {} }), []).problems.length, 1);
  assert.equal(evaluateGuestBuild(stats(1000, { 'node_modules/typebox/build/index.mjs': {} }), []).problems.length, 1);
  assert.deepEqual(evaluateGuestBuild(stats(1000, {}, { 'node_modules/yjs/dist/yjs.mjs': {} }), []).problems, []);
});

test('a lazy route counts what it adds to the initial closure and fails when a marker is gone or it is too big', () => {
  const route = [{ id: 'r', markers: ['guest/page.ts'], warning: 50, error: 100 }];
  const built = (bytes) => ({ outputs: {
    'main-AAAA.js': { bytes: 10, inputs: {}, imports: [] },
    'styles-BBBB.css': { bytes: 1, inputs: {} },
    'chunk-PAGE.js': { bytes, inputs: { 'app/guest/page.ts': {} }, imports: [{ path: 'chunk-DEP.js', kind: 'import-statement' }, { path: 'main-AAAA.js', kind: 'import-statement' }] },
    'chunk-DEP.js': { bytes: 5, inputs: {}, imports: [] },
  } });
  assert.deepEqual(evaluateGuestBuild(built(20), route).routes, [{ id: 'r', bytes: 25 }]);
  assert.equal(evaluateGuestBuild(built(60), route).warnings.length, 1);
  assert.equal(evaluateGuestBuild(built(200), route).problems.length, 1);
  assert.equal(evaluateGuestBuild(stats(1000), route).problems.length, 1);
});

test('a route fails on what it must not drag in, and the worker has its own ceiling', () => {
  const route = [{ id: 'r', markers: ['guest/page.ts'], warning: 50, error: 100, forbidden: /@tiptap/ }];
  const built = stats(1000, {}, { 'app/guest/page.ts': {}, 'node_modules/@tiptap/core/dist/index.js': {} });
  assert.equal(evaluateGuestBuild(built, route).problems.length, 1);
  const worker = { outputs: { ...stats(1000).outputs, 'worker-AAAA.js': { bytes: GUEST_WORKER_ERROR + 1, inputs: {} } } };
  assert.equal(evaluateGuestBuild(worker, []).problems.length, 1);
});
