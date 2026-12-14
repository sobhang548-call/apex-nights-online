import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

test('Skyline Tower Jump keeps the public start approach free of a blocking barrier collider', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/world/city.js'), 'utf8');

  assert.match(source, /_parkourBarrier\(x, z, half, \{ solid = true \} = \{\}\)/);
  assert.match(source, /_parkourBarrier\(tx, FOOT - 8\.5, 9, \{ solid: false \}\)/);
  assert.match(source, /const collider = solid \? \{/);
});
