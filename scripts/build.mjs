// Module responsibility: deterministic source-to-dist publication build.
import {
  cp,
  readdir,
  readFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "dist");
const checkOnly = process.argv.includes("--check");
const inputs = [
  "index.html",
  "admin.html",
  "styles.css",
  "favicon.svg",
  "robots.txt",
  "sitemap.xml",
  "assets",
  "src",
  "vendor",
];
const expected = new Set();

async function collect(path) {
  const info = await stat(path);
  if (info.isDirectory()) {
    for (const name of (await readdir(path)).sort())
      await collect(join(path, name));
  } else {
    expected.add(relative(root, path).split(sep).join("/"));
  }
}

async function validateReferences(path) {
  const text = await readFile(path, "utf8");
  const refs = path.endsWith(".js")
    ? [
        ...text.matchAll(
          /(?:from\s*|import\s*(?:\(\s*)?)['"](\.\.?\/[^'"]+)['"]/g,
        ),
      ].map((match) => match[1])
    : path.endsWith(".html")
      ? [...text.matchAll(/(?:src|href)=["'](\.\.?\/[^"'#]+)["']/g)].map(
          (match) => match[1],
        )
      : path.endsWith(".css")
        ? [...text.matchAll(/url\(\s*['"]?(\.\.?\/[^'")]+)['"]?\s*\)/g)].map(
            (match) => match[1],
          )
        : [];
  for (const ref of refs) {
    const target = resolve(dirname(path), ref.split(/[?#]/)[0]);
    try {
      await stat(target);
    } catch {
      throw new Error(`Missing reference ${ref} in ${relative(root, path)}`);
    }
  }
}

for (const input of inputs) {
  try {
    await collect(join(root, input));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

let staging = null;
let backup = null;
let verificationRoot = output;
let movedPrevious = false;

try {
  if (!checkOnly) {
    staging = await mkdtemp(join(root, ".dist-staging-"));
    verificationRoot = staging;
    for (const input of inputs) {
      try {
        await mkdir(dirname(join(staging, input)), { recursive: true });
        await cp(join(root, input), join(staging, input), { recursive: true });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }

  const mismatches = [];
  for (const path of expected) {
    const source = await readFile(join(root, path));
    let published;
    try {
      published = await readFile(join(verificationRoot, path));
    } catch {
      published = null;
    }
    if (!published || !source.equals(published)) mismatches.push(path);
    if (published) await validateReferences(join(verificationRoot, path));
  }
  async function extras(path) {
    let entries;
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await extras(child);
      else if (
        !expected.has(relative(verificationRoot, child).split(sep).join("/"))
      ) {
        mismatches.push(`unexpected:${relative(verificationRoot, child)}`);
      }
    }
  }
  await extras(verificationRoot);
  if (mismatches.length) {
    console.error(mismatches.join("\n"));
    process.exitCode = 1;
  } else if (!checkOnly) {
    backup = `${staging}-previous`;
    try {
      await rename(output, backup);
      movedPrevious = true;
    } catch (error) {
      if (error.code === "ENOENT") {
        // There is no previous publication to preserve.
      } else if (error.code === "EXDEV") {
        // Some hosts mount the checked-in output on a different filesystem
        // from the temporary directory, so fall back to copy/remove.
        await cp(output, backup, { recursive: true });
        await rm(output, { recursive: true, force: true });
        movedPrevious = true;
      } else {
        throw error;
      }
    }
    try {
      await rename(staging, output);
      staging = null;
    } catch (error) {
      if (movedPrevious) {
        try {
          await rename(backup, output);
        } catch (restoreError) {
          if (restoreError.code !== "EXDEV") throw restoreError;
          await cp(backup, output, { recursive: true });
          await rm(backup, { recursive: true, force: true });
        }
        movedPrevious = false;
      }
      throw error;
    }
    if (movedPrevious) await rm(backup, { recursive: true, force: true });
    console.log(`Publication output verified: ${expected.size} files.`);
  } else {
    console.log(`Publication output verified: ${expected.size} files.`);
  }
} finally {
  if (staging) await rm(staging, { recursive: true, force: true });
}

export { validateReferences };
