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
});
