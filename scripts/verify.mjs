import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const args = process.argv.slice(2);
const deploy = args.includes('--deploy');

if (args.some((arg) => arg !== '--deploy')) {
  console.error('Usage: node scripts/verify.mjs [--deploy]');
  process.exit(2);
}

function step(label, command, commandArgs) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status ?? result.signal}`);
}

async function filesIn(path, suffix) {
  const files = [];
  for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) files.push(...await filesIn(child, suffix));
    else if (entry.name.endsWith(suffix)) files.push(child);
  }
  return files;
}

try {
  const tests = (await filesIn(join(root, 'tests'), '.test.js')).map((file) => file.slice(root.length + 1));
  step('Node contract tests', process.execPath, ['--test', ...tests]);
  step('Worker integration tests', process.execPath, [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'worker-tests']);
  step('Publication build', process.execPath, [join(root, 'scripts', 'build.mjs')]);
  step('Publication output check', process.execPath, [join(root, 'scripts', 'build.mjs'), '--check']);
  const sourceFiles = [];
  for (const directory of ['src', 'functions', 'worker', 'scripts']) {
    for (const suffix of ['.js', '.mjs']) sourceFiles.push(...await filesIn(join(root, directory), suffix));
  }
  for (const file of [...new Set(sourceFiles)].sort()) {
    step(`Syntax ${file.slice(root.length + 1)}`, process.execPath, ['--check', file]);
  }
  step('Wrangler deployment dry run', process.execPath, [wrangler, 'deploy', '--dry-run', '--outdir', '.publish/verify']);
  if (deploy) step('Cloudflare deployment', process.execPath, [wrangler, 'deploy']);
  console.log('\nVerification passed.');
} catch (error) {
  console.error(`\nVerification stopped: ${error.message}`);
  process.exitCode = 1;
}
