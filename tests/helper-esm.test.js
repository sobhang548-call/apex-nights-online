import test from 'node:test';
import assert from 'node:assert/strict';
import { HELPER_TIMEOUT_MS } from '../worker/helper.mjs';

test('worker helper exports a usable timeout to native ESM consumers', () => {
  assert.ok(Number.isSafeInteger(HELPER_TIMEOUT_MS));
  assert.ok(HELPER_TIMEOUT_MS > 0);
});
