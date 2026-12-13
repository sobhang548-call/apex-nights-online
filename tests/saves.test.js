import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCareerSave } from '../functions/saves.mjs';

const save = () => ({
  v: 1, money: 8500, active: 'sp320',
  owned: { sp320: { upgrades: { engine: 1 }, cosmetics: { paint: '#2f6fa8' }, invested: 0, fuel: 100, damage: 0 } },
  completed: [], best: {}, wins: 0, races: 0, visitedGarage: false,
  timeOfDay: 18.35, position: { x: -640, z: 402, yaw: 0 },
  trapBest: {}, driftBest: {}, speedRecord: 0, parkourBest: 0, jumpBest: 0,
  createdAt: 100, updatedAt: 200,
});

test('accepts a bounded career save without settings', () => {
  assert.deepEqual(validateCareerSave(save()), save());
});

test('rejects settings and unknown top-level fields', () => {
  assert.throws(() => validateCareerSave({ ...save(), settings: {} }), /invalid_save/);
  assert.throws(() => validateCareerSave({ ...save(), admin: true }), /invalid_save/);
});

test('rejects non-finite, negative and out-of-range career values', () => {
  for (const money of [-1, Infinity, NaN, 1e15]) {
    assert.throws(() => validateCareerSave({ ...save(), money }), /invalid_save/);
  }
  assert.throws(() => validateCareerSave({ ...save(), updatedAt: 1e15 }), /invalid_save/);
  assert.throws(() => validateCareerSave({ ...save(), position: { x: 1e9, z: 0, yaw: 0 } }), /invalid_save/);
});

test('rejects unknown cars and unbounded collections', () => {
  assert.throws(() => validateCareerSave({ ...save(), active: 'admin-car' }), /invalid_save/);
  assert.throws(() => validateCareerSave({ ...save(), owned: { unknown: save().owned.sp320 } }), /invalid_save/);
  assert.throws(() => validateCareerSave({ ...save(), completed: Array(500).fill('dockside') }), /invalid_save/);
  assert.throws(() => validateCareerSave({ ...save(), best: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`race-${i}`, 1])) }), /invalid_save/);
});

test('accepts completed races from the authoritative catalog', () => {
  const career = { ...save(), completed: ['dockside', 'downtown', 'midtown', 'legend'] };
  assert.deepEqual(validateCareerSave(career), career);
});

test('rejects completed entries that are not catalog race IDs', () => {
  for (const completed of [['not-a-race'], [''], ['DOCKSIDE'], [1], [null]]) {
    assert.throws(() => validateCareerSave({ ...save(), completed }), /invalid_save/);
  }
});

test('rejects inherited upgrade names and unknown position fields', () => {
  for (const key of ['toString', 'constructor', '__proto__']) {
    assert.throws(() => validateCareerSave({ ...save(), owned: { sp320: { upgrades: { [key]: 0 } } } }), /invalid_save/);
  }
  assert.throws(() => validateCareerSave({ ...save(), position: { x: 0, z: 0, yaw: 0, admin: true } }), /invalid_save/);
});
