import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MenuNav } from "../src/ui/menuNav.js";

function normalizeMarkup(text) {
  return text.replace(/\s+/g, " ");
}

function normalizeCode(text) {
  return text.replace(/["']/g, "'").replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/,\s*([)\]])/g, "$1").replace(/,(\s*})/g, "$1");
}

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");
const readCode = (name) => read(name).then(normalizeCode);

test("main menu keeps career, local, and options but has no direct Online entry", async () => {
  const html = await read("index.html").then(normalizeMarkup);
  const main = await readCode("src/main.js");
  const menu =
    html.match(/<div id="menuScreen"[\s\S]*?<!-- ============ Settings/)?.[0] ||
    "";
  assert.doesNotMatch(menu, /id=["']btnOnline["']/);
  assert.doesNotMatch(main, /btnOnline/);
  for (const id of ["btnStart", "btnLocal", "btnSettings"]) {
    assert.match(menu, new RegExp(`id=["']${id}["']`));
  }
});

test("in-game help opens the existing guide and traffic density is not user-facing", async () => {
  const [html, main, settings] = await Promise.all([
    read("index.html").then(normalizeMarkup),
    readCode("src/main.js"),
    readCode("src/ui/settings.js"),
  ]);
  assert.match(
    html,
    /id="hudHelpButton"[^>]*aria-label="Open driving help"/,
  );
  assert.doesNotMatch(html, /trafficDensityRange|TRAFFIC DENSITY/);
  assert.match(
    main,
    /if \(game\.state === 'play' \|\| game\.state === 'split'\) game\.openPause\(\)/,
  );
  assert.match(main, /settingsUI\.selectTab\(\$\('settingsTabGuide'\)\)/);
  assert.doesNotMatch(settings, /trafficDensityRange|Traffic density updated/);
});

test("online lobby markup describes Apex Tower free roam instead of a Dockside one-lap race", async () => {
  const html = await read("index.html").then(normalizeMarkup);
  const lobby =
    html.match(
      /<div id="onlineScreen"[\s\S]*?<!-- ============ Split-screen race results/,
    )?.[0] || "";
  assert.match(lobby, /APEX TOWER/i);
  assert.match(lobby, /FREE[ -]?ROAM/i);
  assert.doesNotMatch(lobby, /DOCKSIDE|ONE LAP|1 LAP/i);
});

test("online lobby starts with a local Apex Tower ready gate before room controls", async () => {
  const html = await read("index.html").then(normalizeMarkup);
  const lobby =
    html.match(
      /<div id="onlineScreen"[\s\S]*?<!-- ============ Split-screen race results/,
    )?.[0] || "";
  assert.match(lobby, /id="onlineGate"/);
  assert.match(lobby, /id="onlineGateReady"/);
  assert.match(lobby, /READY FOR ONLINE/);
  assert.match(lobby, /id="onlineEntry" class="hidden"/);
  assert.match(lobby, /data-close="onlineScreen"/);
});

test("the public leaderboard is wired before authentication and closes through its dialog controller", async () => {
  const main = await readCode("src/main.js");
  const dialog = main.indexOf("new LeaderboardDialog(");
  const gate = main.indexOf("await gate()");
  assert.ok(dialog >= 0 && dialog < gate);
  assert.match(main, /id === 'leaderboardScreen'\) leaderboardUI\.close\(\)/);
  assert.match(
    main,
    /game\.portalRace = \(ms, raceId, position\) => reportRace\(ms, raceId, position\)/,
  );
  assert.doesNotMatch(main, /LeaderboardReporter|game\.leaderboard/);
});

test("controller navigation treats the leaderboard as the topmost screen", () => {
  const classes = (values) => ({
    values: new Set(values),
    contains(name) {
      return this.values.has(name);
    },
    add(name) {
      this.values.add(name);
    },
    remove(name) {
      this.values.delete(name);
    },
  });
  const menuButton = {
    classList: classes([]),
    disabled: false,
    getClientRects: () => [{}],
    closest: () => null,
  };
  const boardButton = {
    classList: classes([]),
    disabled: false,
    getClientRects: () => [{}],
    closest: () => null,
  };
  const screens = {
    menuScreen: {
      classList: classes([]),
      inert: false,
      querySelectorAll: () => [menuButton],
    },
    leaderboardScreen: {
      classList: classes(["hidden"]),
      inert: false,
      querySelectorAll: () => [boardButton],
    },
  };
  globalThis.document = {
    getElementById: (id) => screens[id] || null,
    querySelectorAll: () => [],
  };
  try {
    const nav = new MenuNav();
    nav.update({
      padConnected: true,
      pressed: () => false,
      padConfirm: false,
      padBack: false,
    });
    assert.equal(nav.screen, screens.menuScreen);
    screens.leaderboardScreen.classList.remove("hidden");
    nav.update({
      padConnected: true,
      pressed: () => false,
      padConfirm: false,
      padBack: false,
    });
    assert.equal(nav.screen, screens.leaderboardScreen);
    assert.equal(boardButton.classList.contains("pad-focus"), true);
  } finally {
    delete globalThis.document;
  }
});

test("leaderboard motion is disabled when reduced motion is requested", async () => {
  const css = await read("styles.css");
  const reduced =
    css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*)\}/)?.[1] ||
    "";
  assert.match(reduced, /leaderboard-modal/);
  assert.match(reduced, /animation: none/);
  assert.match(reduced, /leaderboard-entry/);
  assert.match(reduced, /leaderboard-history-entry/);
  assert.match(reduced, /transition: none/);
});

test("leaderboard markup exposes the three current boards and race selector", async () => {
  const html = await read("index.html").then(normalizeMarkup);
  const lobby =
    html.match(
      /<div id="leaderboardScreen"[\s\S]*?<!-- ============ Settings/,
    )?.[0] || "";
  assert.match(lobby, /id="leaderboardTabPlay"[^>]*data-board="play_time"/);
  assert.match(lobby, /id="leaderboardTabRace"[^>]*data-board="best_times"/);
  assert.match(lobby, /id="leaderboardTabParkour"[^>]*data-board="parkour"/);
  assert.match(lobby, /PLAY TIME/);
  assert.match(lobby, /RACE RECORDS/);
  assert.match(lobby, /TOWER PARKOUR/);
  assert.match(lobby, /id="leaderboardRaceSelect"/);
  assert.doesNotMatch(lobby, /RACE AVERAGE/);
  assert.doesNotMatch(lobby, /id="leaderboardHistoryRows"/);
  assert.doesNotMatch(
    lobby,
    /DOCKSIDE LEADERBOARD|SERVER TIMED|SERVER VERIFIED|verified Dockside/i,
  );
  assert.equal((lobby.match(/role="tab"/g) || []).length, 3);
  assert.equal(
    (html.match(/id="btn(?:Gate|Menu)Leaderboard"/g) || []).length,
    2,
  );
  assert.match(
    html,
    /id="btnGateLeaderboard"[\s\S]*?ONLINE<\/span>LEADERBOARDS/,
  );
  assert.match(
    html,
    /id="btnMenuLeaderboard"[\s\S]*?ONLINE<\/span>LEADERBOARDS/,
  );
});
