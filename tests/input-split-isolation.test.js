import test from "node:test";
import assert from "node:assert/strict";
import { Input } from "../src/input.js";

function gamepad(index, { throttle = false, reset = false } = {}) {
  const buttons = Array.from({ length: 18 }, () => ({
    pressed: false,
    value: 0,
  }));
  buttons[7] = { pressed: throttle, value: throttle ? 1 : 0 };
  buttons[8] = { pressed: reset, value: reset ? 1 : 0 };
  return {
    index,
    id: `Pad ${index}`,
    connected: true,
    buttons,
    axes: [0, 0, 0, 0],
  };
}

test("an unclaimed gamepad cannot drive or reset P1 while split pads are claimed", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {} },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      getGamepads: () => [
        gamepad(0, { throttle: true }),
        gamepad(1, { throttle: true, reset: true }),
      ],
    },
  });
  try {
    const input = new Input({ addEventListener() {} });
    input.claimPad(0, 1);
    input.pollGamepad();

    assert.equal(input.padSlots.length, 2);
    assert.equal(
      input.padSlots[0].throttle,
      1,
      "the claimed pad remains available to its assigned driver",
    );
    assert.equal(
      input.throttle,
      0,
      "the unclaimed pad must not become P1 primary input",
    );
    assert.equal(
      input.pressed("KeyR"),
      false,
      "the unclaimed pad must not reset P1",
    );
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
    if (oldNavigator)
      Object.defineProperty(globalThis, "navigator", oldNavigator);
    else delete globalThis.navigator;
  }
});

test("Xbox and DualSense standard layouts provide driving controls", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener() {} } });
  const make = (id) => {
    const buttons = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
    buttons[0] = { pressed: true, value: 1 };
    buttons[7] = { pressed: true, value: 1 };
    return { index: 0, id, mapping: "standard", connected: true, buttons, axes: [-0.7, 0, 0, 0] };
  };
  try {
    for (const [id, family] of [["Xbox Wireless Controller", "Xbox"], ["DualSense Wireless Controller", "PlayStation"]]) {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads: () => [make(id)] } });
      const input = new Input({ addEventListener() {} });
      input.pollGamepad();
      assert.equal(input.padConnected, true);
      assert.match(input.padName, new RegExp(family));
      assert.equal(input.throttle, 1);
      assert.equal(input.steer, 0.6428571428571428);
    }
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
  }
});

test("the most recently connected pad becomes primary over an earlier virtual pad", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {} },
  });
  const virtual = gamepad(0, { throttle: false });
  virtual.id = "Steam Virtual Gamepad";
  const xbox = gamepad(1, { throttle: true });
  xbox.id = "Xbox Wireless Controller";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { getGamepads: () => [virtual, xbox] },
  });
  try {
    const input = new Input({ addEventListener() {} });
    input.preferredPadIndex = 1;
    input.pollGamepad();
    assert.equal(input.padName, "Xbox · Xbox Wireless Controller");
    assert.equal(input.throttle, 1);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
    if (oldNavigator)
      Object.defineProperty(globalThis, "navigator", oldNavigator);
    else delete globalThis.navigator;
  }
});

test("non-standard controller trigger axes still provide throttle", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener() {} } });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads: () => [{ index: 0, id: "DualSense USB", mapping: "", connected: true, buttons: [], axes: [0, 0, 0.85, -0.65] }] } });
  try {
    const input = new Input({ addEventListener() {} });
    input.pollGamepad();
    assert.equal(input.throttle, 0.85);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else delete globalThis.navigator;
  }
});

test("standard Xbox Bluetooth trigger axes provide throttle and brake", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {} },
  });
  const buttons = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      getGamepads: () => [
        {
          index: 0,
          id: "Xbox Wireless Controller",
          mapping: "standard",
          connected: true,
          buttons,
          // Common Xbox Bluetooth HID layout: LT/RT are axes 2/3.
          axes: [0, 0, 0.82, 0.64],
        },
      ],
    },
  });
  try {
    const input = new Input({ addEventListener() {} });
    input.pollGamepad();
    assert.equal(input.throttle, 0.82);
    assert.equal(input.brake, 0.64);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator);
    else delete globalThis.navigator;
  }
});

test("standard DualSense Bluetooth trigger axes provide throttle and brake", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {} },
  });
  const buttons = Array.from({ length: 18 }, () => ({ pressed: false, value: 0 }));
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      getGamepads: () => [
        {
          index: 0,
          id: "DualSense Wireless Controller",
          mapping: "standard",
          connected: true,
          buttons,
          // Common DualSense Bluetooth HID layout: L2/R2 are axes 4/5.
          axes: [0, 0, 0, 0, 0.78, 0.58],
        },
      ],
    },
  });
  try {
    const input = new Input({ addEventListener() {} });
    input.pollGamepad();
    assert.match(input.padName, /PlayStation/);
    assert.equal(input.throttle, 0.78);
    assert.equal(input.brake, 0.58);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator);
    else delete globalThis.navigator;
  }
});

test("a disconnected split pad does not strand the next Bluetooth primary pad", () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener() {} },
  });
  let pads = [gamepad(0, { throttle: true })];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { getGamepads: () => pads },
  });
  try {
    const input = new Input({ addEventListener() {} });
    input.claimPad(0, 1);
    input.pollGamepad();
    assert.equal(input.throttle, 0);
    pads = [gamepad(1, { throttle: true })];
    input.pollGamepad();
    assert.equal(input.throttle, 1);
  } finally {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator);
    else delete globalThis.navigator;
  }
});
