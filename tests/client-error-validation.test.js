import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_ERROR_LIMIT_BYTES, validateClientError } from '../functions/client-error.mjs';

const valid = () => ({
  name: 'TypeError',
  messageHash: 'a'.repeat(64),
  stack: ['src/main.js:93:18', 'src/game/game.js:410:7', 'vendor/three.module.js:1:1'],
  screen: 'boot',
  version: '2.3.0',
});

test('client-error validation accepts only the bounded diagnostic allowlist', () => {
  assert.equal(CLIENT_ERROR_LIMIT_BYTES, 4096);
  assert.deepEqual(validateClientError(valid()), valid());
});

test('client-error validation rejects identity, save, credential, and unknown fields', () => {
  for (const key of ['username', 'realName', 'playerId', 'save', 'cookie', 'token', 'password', 'message', 'url']) {
    assert.throws(() => validateClientError({ ...valid(), [key]: 'sensitive' }), { code: 'invalid_client_error' });
  }
  for (const body of [null, [], 'error', 42]) {
    assert.throws(() => validateClientError(body), { code: 'invalid_client_error' });
  }
});

test('client-error validation bounds names, hashes, screens, versions, and stack frames', () => {
  for (const patch of [
    { name: '' },
    { name: 'a'.repeat(81) },
    { name: 'Type\nError' },
    { messageHash: 'not-a-hash' },
    { messageHash: 'A'.repeat(64) },
    { screen: 'admin' },
    { version: 'x'.repeat(33) },
    { stack: Array(9).fill('src/main.js:1:1') },
    { stack: 'src/main.js:1:1' },
  ]) {
    assert.throws(() => validateClientError({ ...valid(), ...patch }), { code: 'invalid_client_error' });
  }
});

test('client-error validation rejects cross-origin, query-string, and traversal stack locations', () => {
  for (const frame of [
    'https://other.example/src/main.js:1:2',
    '//other.example/src/main.js:1:2',
    'src/main.js?token=secret:1:2',
    'src/../private.js:1:2',
    'src\\main.js:1:2',
    '/etc/passwd:1:2',
    'src/main.js:0:2',
    'src/main.js:1:70000',
  ]) {
    assert.throws(() => validateClientError({ ...valid(), stack: [frame] }), { code: 'invalid_client_error' });
  }
});
