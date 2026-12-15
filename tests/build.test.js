import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

async function project() {
  const root = await mkdtemp(join(tmpdir(), "apex-build-"));
  await mkdir(join(root, "scripts"));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "vendor"));
  await mkdir(join(root, "dist"));
  await copyFile(
    new URL("../scripts/build.mjs", import.meta.url),
    join(root, "scripts", "build.mjs"),
  );
  await writeFile(join(root, "admin.html"), "<p>Admin</p>");
  await writeFile(join(root, "styles.css"), "body {}");
  await writeFile(
    join(root, "favicon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  );
  await writeFile(join(root, "src", "main.js"), "export const game = true;");
  await writeFile(join(root, "dist", "previous.txt"), "keep on failure");
  return root;
}

test("a failed publication build preserves the previous output", async () => {
  const root = await project();
  try {
    await writeFile(
      join(root, "index.html"),
      '<script src="./missing.js"></script>',
    );
    await assert.rejects(() =>
      run(process.execPath, [join(root, "scripts", "build.mjs")]),
    );
    assert.equal(
      await readFile(join(root, "dist", "previous.txt"), "utf8"),
      "keep on failure",
    );
    assert.deepEqual(
      (await readdir(root)).filter((name) => name.includes("staging")),
      [],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("dynamic JavaScript imports are checked before publication", async () => {
  const root = await project();
  try {
    await writeFile(
      join(root, "index.html"),
      '<script src="./src/main.js"></script>',
    );
    await writeFile(
      join(root, "src", "main.js"),
      "export const load = () => import('./missing.js');",
    );
    await assert.rejects(
      () => run(process.execPath, [join(root, "scripts", "build.mjs")]),
      /Missing reference/,
    );
    assert.equal(
      await readFile(join(root, "dist", "previous.txt"), "utf8"),
      "keep on failure",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("relative CSS assets are checked before publication", async () => {
  const root = await project();
  try {
    await writeFile(
      join(root, "index.html"),
      '<link rel="stylesheet" href="./styles.css">',
    );
    await writeFile(
      join(root, "styles.css"),
      'body { background-image: url("./missing.png"); }',
    );
    await assert.rejects(
      () => run(process.execPath, [join(root, "scripts", "build.mjs")]),
      /Missing reference/,
    );
    assert.equal(
      await readFile(join(root, "dist", "previous.txt"), "utf8"),
      "keep on failure",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("a successful publication build replaces output and passes its check", async () => {
  const root = await project();
  try {
    await writeFile(
      join(root, "index.html"),
      '<script src="./src/main.js"></script>',
    );
    const script = join(root, "scripts", "build.mjs");
    await run(process.execPath, [script]);
    assert.equal(
      await readFile(join(root, "dist", "index.html"), "utf8"),
      '<script src="./src/main.js"></script>',
    );
    await assert.rejects(() => readFile(join(root, "dist", "previous.txt")));
    await run(process.execPath, [script, "--check"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the public game uses Railway and optional hCaptcha without Cloudflare deployment scripts", async () => {
  const root = new URL("../", import.meta.url);
  const index = await readFile(new URL("index.html", root), "utf8");
  const auth = await readFile(new URL("src/auth-open.js", root), "utf8");
  const portal = await readFile(new URL("src/portal-api.js", root), "utf8");
  const server = await readFile(new URL("server/index.mjs", root), "utf8");
  const admin = await readFile(new URL("admin.html", root), "utf8");
  assert.match(portal, /apex-nights-online-production\.up\.railway\.app/);
  assert.match(index, /id="gateHcaptcha"/);
  assert.match(index, /https:\/\/js\.hcaptcha\.com\/1\/api\.js/);
  assert.match(auth, /hcaptchaToken/);
  assert.match(server, /HCAPTCHA_SECRET/);
  assert.match(server, /__HCAPTCHA_SITE_KEY__/);
  assert.doesNotMatch(
    index,
    /cloudflareinsights|challenges\.cloudflare\.com|turnstile/i,
  );
  assert.doesNotMatch(admin, /cloudflareinsights|turnstile/i);
});

test("the public game page provides bounded SEO metadata and favicon", async () => {
  const root = new URL("../", import.meta.url);
  const index = await readFile(new URL("index.html", root), "utf8");
  const description = index.match(
    /<meta\s+name="description"\s+content="([^"]+)"[\s\S]*?\/>/,
  )?.[1];
  const keywords = index
    .match(/<meta\s+name="keywords"\s+content="([^"]+)"[\s\S]*?\/>/)?.[1]
    ?.split(",")
    .map((keyword) => keyword.trim())
    .filter(Boolean);
  assert.ok(
    description && description.length >= 50 && description.length <= 160,
  );
  assert.ok(keywords && keywords.length >= 3 && keywords.length <= 8);
  assert.equal(new Set(keywords).size, keywords.length);
  for (const page of ["index.html", "admin.html"])
    assert.match(
      await readFile(new URL(page, root), "utf8"),
      /<link\s+rel="icon"[^>]*href="\/favicon\.svg"/,
    );
});

test("RealtimeKit remains vendored locally for the temporary voice integration", async () => {
  const root = new URL("../", import.meta.url);
  const index = await readFile(new URL("index.html", root), "utf8");
  const metadata = JSON.parse(
    await readFile(new URL("vendor/realtimekit/package.json", root), "utf8"),
  );
  assert.match(
    index,
    /<script src="\.\/vendor\/realtimekit\/browser\.js"><\/script>/,
  );
  assert.equal(metadata.name, "@cloudflare/realtimekit");
  assert.ok(
    (await readFile(new URL("vendor/realtimekit/browser.js", root)))
      .byteLength > 100000,
  );
});

test("Railway package scripts have no Wrangler or Cloudflare deployment commands", async () => {
  const pkg = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const scripts = Object.values(pkg.scripts).join(" ");
  assert.equal(pkg.scripts.start, "node server/index.mjs");
  assert.doesNotMatch(scripts, /wrangler|worker|cloudflare/i);
  assert.equal(pkg.dependencies.ws !== undefined, true);
});
