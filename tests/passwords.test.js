import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, verifyPasswordAgainstDummy } from '../functions/passwords.mjs';

test('password hashing works under the Workers PBKDF2 iteration limit', async () => {
  const nativeCrypto = globalThis.crypto;
  const deriveBits = nativeCrypto.subtle.deriveBits.bind(nativeCrypto.subtle);
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
      getRandomValues: nativeCrypto.getRandomValues.bind(nativeCrypto),
      subtle: {
        importKey: nativeCrypto.subtle.importKey.bind(nativeCrypto.subtle),
        deriveBits(algorithm, key, length) {
          assert.ok(algorithm.iterations <= 100000,
            `Workers supports at most 100000 PBKDF2 iterations; requested ${algorithm.iterations}`);
          return deriveBits(algorithm, key, length);
        },
      },
    },
  });
  try {
    const record = await hashPassword('correct horse battery');
    assert.equal(await verifyPassword('correct horse battery', record), true);
    assert.equal(await verifyPassword('wrong password', record), false);
    assert.equal(await verifyPasswordAgainstDummy('correct horse battery'), false);
  } finally {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: nativeCrypto });
  }
});
