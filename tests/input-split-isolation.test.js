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
