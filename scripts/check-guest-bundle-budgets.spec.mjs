// Usage: node --test scripts/check-guest-bundle-budgets.spec.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { GUEST_INITIAL_ERROR, GUEST_INITIAL_WARNING, evaluateGuestBuild } from './check-guest-bundle-budgets.mjs';

const stats = (mainBytes, inputs = {}, lazyInputs) => ({
  outputs: {
    'main-AAAA.js': { bytes: mainBytes, inputs, imports: [] },
    'styles-BBBB.css': { bytes: 1000, inputs: {} },
    ...(lazyInputs ? { 'chunk-CCCC.js': { bytes: 10, inputs: lazyInputs, imports: [] } } : {}),
  },
});

test('a small build passes, a large one warns and then fails', () => {
  assert.deepEqual(evaluateGuestBuild(stats(1000)).problems, []);
  assert.equal(evaluateGuestBuild(stats(GUEST_INITIAL_WARNING)).warnings.length, 1);
  assert.equal(evaluateGuestBuild(stats(GUEST_INITIAL_ERROR)).problems.length, 1);
});

test('owner modules fail anywhere; reader libraries only in the initial closure', () => {
  assert.equal(evaluateGuestBuild(stats(1000, {}, { 'apps/web/src/app/core/savesphere/savesphere.store.ts': {} })).problems.length, 1);
  assert.equal(evaluateGuestBuild(stats(1000, { 'node_modules/typebox/build/index.mjs': {} })).problems.length, 1);
  assert.deepEqual(evaluateGuestBuild(stats(1000, {}, { 'node_modules/yjs/dist/yjs.mjs': {} })).problems, []);
});
