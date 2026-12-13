import test from 'node:test';
import assert from 'node:assert/strict';
import { TurnstileGate, accountAction } from '../src/turnstile.js';

const fixture = () => {
  const calls = [];
  const widgets = new Map();
  let nextId = 0;
  const api = {
    render(container, options) {
      const id = `widget-${++nextId}`;
      calls.push(['render', container, options, id]);
      widgets.set(id, options);
      return id;
    },
    remove(id) { calls.push(['remove', id]); widgets.delete(id); },
    reset(id) { calls.push(['reset', id]); },
  };
  const tokens = [];
  const errors = [];
  const gate = new TurnstileGate({
    container: { id: 'gateTurnstile' },
    script: { id: 'turnstileScript' },
    api: () => api,
    onToken: (token) => tokens.push(token),
    onError: (error) => errors.push(error),
  });
  return { gate, api, calls, widgets, tokens, errors };
};

test('account modes map to distinct server-verified Turnstile actions', () => {
  assert.equal(accountAction('signin'), 'login');
  assert.equal(accountAction('join'), 'register');
  assert.equal(accountAction('owner'), 'claim');
  assert.throws(() => accountAction('unknown'));
});

test('Turnstile gate exposes a token only after the widget callback', async () => {
  const f = fixture();
  await f.gate.use('login');
  const options = f.widgets.get('widget-1');
  assert.equal(options.action, 'login');
  assert.equal(options.sitekey, '0x4AAAAAAGTs64w-dN_fm9fA');
  assert.equal(f.gate.token, '');
  options.callback('fresh-token');
  assert.equal(f.gate.token, 'fresh-token');
  assert.deepEqual(f.tokens, ['fresh-token']);
  f.gate.destroy();
});

test('switching account modes invalidates the old widget and its late token', async () => {
  const f = fixture();
  await f.gate.use('login');
  const oldOptions = f.widgets.get('widget-1');
  await f.gate.use('register');
  assert.ok(f.calls.some((call) => call[0] === 'remove' && call[1] === 'widget-1'));
  assert.equal(f.widgets.get('widget-2').action, 'register');
  oldOptions.callback('stale-token');
  assert.equal(f.gate.token, '');
  f.gate.destroy();
});

test('reset and expiration clear single-use tokens and reset obtains a fresh challenge', async () => {
  const f = fixture();
  await f.gate.use('login');
  const options = f.widgets.get('widget-1');
  options.callback('first-token');
  f.gate.reset();
  assert.equal(f.gate.token, '');
  assert.ok(f.calls.some((call) => call[0] === 'reset' && call[1] === 'widget-1'));
  options.callback('second-token');
  options['expired-callback']();
  assert.equal(f.gate.token, '');
  options['error-callback']();
  assert.equal(f.errors.length, 1);
  f.gate.destroy();
});

test('Turnstile gate reports script load failure without issuing a token', async () => {
  const gate = new TurnstileGate({
    container: {}, script: {}, api: () => undefined,
    addEventListener(target, type, listener) {
      if (type === 'error') queueMicrotask(() => listener(new Error('blocked')));
    },
  });
  await assert.rejects(gate.use('login'), /blocked/);
  assert.equal(gate.token, '');
});
