import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MenuNav } from "../src/ui/menuNav.js";
import { SplitLobby } from "../src/ui/splitLobby.js";

const classes = (values = []) => ({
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
  toggle(name, force) {
    if (force === undefined ? !this.values.has(name) : force)
      this.values.add(name);
    else this.values.delete(name);
  },
});

function element(extra = {}) {
  return {
    classList: classes(["hidden"]),
    disabled: false,
    inert: false,
    clicks: 0,
    getClientRects: () => [{}],
    closest: () => null,
    hasAttribute: () => false,
    click() {
      this.clicks++;
    },
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    ...extra,
  };
}

test("the split lobby exposes both portable parkour courses in a clear section", async () => {
  const html = await readFile(
    new URL("../index.html", import.meta.url),
    "utf8",
  );
  const lobby =
    html.match(
      /<div id="multiScreen"[\s\S]*?<!-- ============ Split-screen race results/,
    )?.[0] || "";
  assert.match(lobby, /id="splitParkourOpen"/);
  assert.match(lobby, /id="splitParkour"/);
  assert.match(lobby, /data-parkour-course="stunt"/);
  assert.match(lobby, /data-parkour-course="jump"/);
  assert.match(lobby, /SEQUENTIAL PARKOUR/i);
  assert.match(lobby, /APEX PARKOUR TOWER/);
  assert.match(lobby, /SKYLINE TOWER JUMP/);
  assert.match(lobby, /data-close="splitParkour"/);
});

test("free-roam tower interactions start local sequential parkour for the split roster", async () => {
  const source = await readFile(
    new URL("../src/game/game.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /!onlineRoam[\s\S]*this\.multi\?\.active/);
  assert.match(source, /this\.multi\.players\.length >= 2/);
  assert.match(source, /Start local parkour/);
  assert.match(source, /this\.startSplitParkour\(course\.id\)/);
});

test("controller MenuNav treats the parkour picker as a screen and activates course buttons", () => {
  const first = element();
  const second = element();
  const close = element();
  const picker = element({
    querySelectorAll: () => [first, second, close],
    querySelector: () => close,
  });
  picker.classList.remove("hidden");
  const screens = { splitParkour: picker };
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
    assert.equal(nav.screen, picker);
    nav.update({
      padConnected: true,
      pressed: (code) => code === "ArrowDown",
      padConfirm: true,
      padBack: false,
    });
    assert.equal(second.clicks, 1);
    assert.equal(first.clicks, 0);
  } finally {
    delete globalThis.document;
  }
});

test("lobby Start or P opens the parkour picker without consuming join or ready controls", () => {
  const screen = element();
  const picker = element();
  const close = element();
  const lobby = Object.create(SplitLobby.prototype);
  Object.assign(lobby, {
    game: {
      input: { pressed: (code) => code === "KeyP", padSlots: [] },
      audio: { ui() {} },
    },
    screen,
    parkourScreen: picker,
    parkourOpen_: false,
    open_: true,
    roster: [],
  });
  lobby.openParkour();
  assert.equal(lobby.parkourOpen_, true);
  assert.equal(picker.classList.contains("hidden"), false);
  lobby.closeParkour();
  assert.equal(lobby.parkourOpen_, false);
  assert.equal(picker.classList.contains("hidden"), true);
  lobby.update();
  assert.equal(lobby.parkourOpen_, true, "keyboard P opens the picker");

  lobby.closeParkour();
  lobby.game.input.pressed = () => false;
  lobby.game.input.padSlots = [{ start: true }];
  lobby.update();
  assert.equal(lobby.parkourOpen_, true, "gamepad Start opens the picker");
  assert.equal(close.clicks, 0);
});

test("Escape closes only the parkour picker and preserves the local roster", () => {
  const picker = element();
  const roster = [{ name: "P1" }, { name: "P2" }];
  const lobby = Object.create(SplitLobby.prototype);
  Object.assign(lobby, {
    open_: true,
    parkourOpen_: true,
    parkourScreen: picker,
    roster,
  });

  assert.equal(typeof lobby.handleEscape, "function");
  assert.equal(lobby.handleEscape(), true);
  assert.equal(lobby.parkourOpen_, false);
  assert.equal(picker.classList.contains("hidden"), true);
  assert.equal(lobby.roster, roster);
  assert.equal(lobby.handleEscape(), false);
});

test("any joined local driver can choose a course without a career-ready or reward gate", () => {
  const lobby = Object.create(SplitLobby.prototype);
  const starts = [];
  Object.assign(lobby, {
    game: {
      multi: { players: [{}, {}] },
      startSplitParkour: (id) => starts.push(id),
    },
    roster: [
      { name: "P1", ready: false },
      { name: "P2", ready: false },
    ],
    open_: true,
    parkourOpen_: true,
    closeParkour() {
      this.parkourOpen_ = false;
    },
    close() {},
  });

  assert.equal(lobby.startParkour("stunt"), true);
  assert.equal(lobby.startParkour("jump"), true);
  assert.deepEqual(starts, ["stunt", "jump"]);
});
