import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('owner dashboard includes the controls required before the login gate is shown', () => {
  const html = readFileSync('admin.html', 'utf8');
  const ids = [
    'leaderboardPublishedAt', 'leaderboardNextRefreshAt', 'leaderboardRefreshAt',
    'leaderboardSave', 'leaderboardCancel',
  ];
  assert.match(html, /<div id="adminSignIn" class="admin-signin">/);
  for (const id of ids) {
    assert.match(html, new RegExp(`id="${id}"`), `admin.html is missing ${id}`);
  }

  const script = readFileSync('src/admin.js', 'utf8');
  assert.match(script, /showSignIn\(out\.message \|\| MESSAGES\[out\.code\] \|\| MESSAGES\.server\)/,
    'login failures must render a fallback message');
  assert.match(script, /catch \{\s*out = \{ ok: false, code: 'network'/,
    'unexpected login errors must be rendered instead of leaving the form stuck');
  assert.match(script, /if \(statusAttempt === authAttempt && !owner && !busy\)/,
    'late startup status must not overwrite a submitted login result');
});
