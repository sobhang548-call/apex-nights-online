import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'apex-build-'));
  await mkdir(join(root, 'scripts'));
  await mkdir(join(root, 'src'));
  await mkdir(join(root, 'vendor'));
  await mkdir(join(root, 'dist'));
  await copyFile(new URL('../scripts/build.mjs', import.meta.url), join(root, 'scripts', 'build.mjs'));
  await writeFile(join(root, 'admin.html'), '<p>Admin</p>');
  await writeFile(join(root, 'styles.css'), 'body {}');
  await writeFile(join(root, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await writeFile(join(root, 'src', 'main.js'), 'export const game = true;');
  await writeFile(join(root, 'dist', 'previous.txt'), 'keep on failure');
  return root;
}

test('a failed publication build preserves the previous output', async () => {
  const root = await project();
  try {
    await writeFile(join(root, 'index.html'), '<script src="./missing.js"></script>');
    await assert.rejects(() => run(process.execPath, [join(root, 'scripts', 'build.mjs')]));
    assert.equal(await readFile(join(root, 'dist', 'previous.txt'), 'utf8'), 'keep on failure');
    assert.deepEqual((await readdir(root)).filter((name) => name.includes('staging')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('dynamic JavaScript imports are checked before publication', async () => {
  const root = await project();
  try {
    await writeFile(join(root, 'index.html'), '<script src="./src/main.js"></script>');
    await writeFile(join(root, 'src', 'main.js'), "export const load = () => import('./missing.js');");
    await assert.rejects(() => run(process.execPath, [join(root, 'scripts', 'build.mjs')]), /Missing reference/);
    assert.equal(await readFile(join(root, 'dist', 'previous.txt'), 'utf8'), 'keep on failure');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('relative CSS assets are checked before publication', async () => {
  const root = await project();
  try {
    await writeFile(join(root, 'index.html'), '<link rel="stylesheet" href="./styles.css">');
    await writeFile(join(root, 'styles.css'), 'body { background-image: url("./missing.png"); }');
    await assert.rejects(() => run(process.execPath, [join(root, 'scripts', 'build.mjs')]), /Missing reference/);
    assert.equal(await readFile(join(root, 'dist', 'previous.txt'), 'utf8'), 'keep on failure');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a successful publication build replaces output and passes its check', async () => {
  const root = await project();
  try {
    await writeFile(join(root, 'index.html'), '<script src="./src/main.js"></script>');
    const script = join(root, 'scripts', 'build.mjs');
    await run(process.execPath, [script]);
    assert.equal(await readFile(join(root, 'dist', 'index.html'), 'utf8'), '<script src="./src/main.js"></script>');
    await assert.rejects(() => readFile(join(root, 'dist', 'previous.txt')));
    await run(process.execPath, [script, '--check']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('only the public game page loads Web Analytics and browser error reporting', async () => {
  const root = new URL('../', import.meta.url);
  const index = await readFile(new URL('index.html', root), 'utf8');
  const admin = await readFile(new URL('admin.html', root), 'utf8');
  const auth = await readFile(new URL('src/auth.js', root), 'utf8');
  const main = await readFile(new URL('src/main.js', root), 'utf8');
  const turnstile = await readFile(new URL('src/turnstile.js', root), 'utf8');
  assert.match(index, /https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js/);
  assert.match(index, /065f387d9fc14894b1bf2e54d268a7ea/);
  assert.match(index, /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.match(index, /id="gateTurnstile"/);
  assert.match(index, /src="\.\/src\/client-error\.js"/);
  assert.match(auth, /turnstileToken/);
  assert.match(main, /import \{ reportClientError \} from '\.\/client-error\.js'/);
  assert.match(main, /reportClientError\(err, 'boot'\)/);
  assert.match(turnstile, /0x4AAAAAAGTs64w-dN_fm9fA/);
  assert.doesNotMatch(admin, /cloudflareinsights|client-error/i);
});

test('the public game page provides bounded SEO description and keywords', async () => {
  const root = new URL('../', import.meta.url);
  const index = await readFile(new URL('index.html', root), 'utf8');
  const description = index.match(/<meta name="description" content="([^"]+)"\s*\/?>/)?.[1];
  const keywords = index.match(/<meta name="keywords" content="([^"]+)"\s*\/?>/)?.[1]
    ?.split(',').map((keyword) => keyword.trim()).filter(Boolean);
  assert.ok(description, 'meta description is required');
  assert.ok(description.length >= 50 && description.length <= 160, `description length: ${description?.length}`);
  assert.ok(keywords && keywords.length >= 3 && keywords.length <= 8, 'meta keywords must contain 3 to 8 terms');
  assert.equal(new Set(keywords).size, keywords.length, 'meta keywords must be unique');
});

test('public pages provide a packaged favicon', async () => {
  const root = new URL('../', import.meta.url);
  for (const page of ['index.html', 'admin.html']) {
    const html = await readFile(new URL(page, root), 'utf8');
    assert.match(html, /<link rel="icon"[^>]*href="\/favicon\.svg"/);
  }
  const icon = await readFile(new URL('favicon.svg', root), 'utf8');
  assert.match(icon, /<svg\b/);
});

test('owner sign-in mounts a login challenge and submits its single-use token', async () => {
  const root = new URL('../', import.meta.url);
  const admin = await readFile(new URL('admin.html', root), 'utf8');
  const controller = await readFile(new URL('src/admin.js', root), 'utf8');
  assert.match(admin, /id="ownerTurnstile"/);
  assert.match(admin, /id="ownerTurnstileScript"/);
  assert.match(admin, /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.match(controller, /import \{ TurnstileGate \} from '\.\/turnstile\.js'/);
  assert.match(controller, /new TurnstileGate\(/);
  assert.match(controller, /ownerChallenge\.use\('login'\)/);
  assert.match(controller, /if \(!ownerChallenge\?\.token\)/);
  assert.match(controller, /request\('\/api\/login', \{ username, password, turnstileToken \}\)/);
  assert.match(controller, /ownerChallenge\?\.reset\(\)/);
});

test('the official RealtimeKit browser bundle is vendored locally and packaged', async () => {
  const root = new URL('../', import.meta.url);
  const index = await readFile(new URL('index.html', root), 'utf8');
  const metadata = JSON.parse(await readFile(new URL('vendor/realtimekit/package.json', root), 'utf8'));
  assert.match(index, /<script src="\.\/vendor\/realtimekit\/browser\.js"><\/script>/);
  assert.doesNotMatch(index, /https?:\/\/[^"']*realtimekit[^"']*\.js/);
  assert.equal(metadata.name, '@cloudflare/realtimekit');
  assert.equal(metadata.version, '2.1.0');
  assert.ok((await readFile(new URL('vendor/realtimekit/browser.js', root))).byteLength > 100000);

  const fixtureRoot = await project();
  try {
    await mkdir(join(fixtureRoot, 'vendor', 'realtimekit'), { recursive: true });
    await writeFile(join(fixtureRoot, 'vendor', 'realtimekit', 'browser.js'), 'var RealtimeKitClient = {};');
    await writeFile(join(fixtureRoot, 'index.html'), '<script src="./vendor/realtimekit/browser.js"></script><script src="./src/main.js"></script>');
    await run(process.execPath, [join(fixtureRoot, 'scripts', 'build.mjs')]);
    assert.equal(await readFile(join(fixtureRoot, 'dist', 'vendor', 'realtimekit', 'browser.js'), 'utf8'), 'var RealtimeKitClient = {};');
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('verification and deployment scripts share one mandatory preflight', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.verify, 'node scripts/verify.mjs');
  assert.equal(pkg.scripts.deploy, 'node scripts/verify.mjs --deploy');
});
