import test from "node:test";
import assert from "node:assert/strict";
import { GameAudio } from "../src/audio.js";

function param(value = 0) {
  return {
    value,
    setTargetAtTime(next) {
      this.value = next;
    },
  };
}

function node(extra = {}) {
  return { connect() {}, disconnect() {}, ...extra };
}

class FakeAudioContext {
  constructor() {
    this.currentTime = 0;
    this.destination = {};
  }
  createGain() {
    return node({ gain: param(1) });
  }
  createBuffer(channels, length) {
    return { getChannelData: () => new Float32Array(length) };
  }
  createBufferSource() {
    return node({ start() {}, stop() {} });
  }
  createBiquadFilter() {
    return node({ frequency: param(), Q: param() });
  }
  createOscillator() {
    return node({ frequency: param(), detune: param(), start() {}, stop() {} });
  }
  resume() {
    return Promise.resolve();
  }
}

function useFakeAudioContext(t) {
  const previous = globalThis.window;
  globalThis.window = { AudioContext: FakeAudioContext };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
}

test("game audio ducking scales output without changing the user volume", (t) => {
  useFakeAudioContext(t);
  const audio = new GameAudio();
  audio.init();

  audio.setDucked?.(true);
  assert.ok(
    Math.abs(audio.master.gain.value - 0.14) < 1e-9,
    "default 0.7 volume should duck to 0.14 output",
  );
  assert.equal(audio.volume, 0.7);

  audio.setVolume(0.4);
  assert.ok(
    Math.abs(audio.master.gain.value - 0.08) < 1e-9,
    "volume changes should preserve the duck ratio",
  );
  assert.equal(audio.volume, 0.4);

  audio.setDucked?.(false);
  assert.ok(
    Math.abs(audio.master.gain.value - 0.4) < 1e-9,
    "leaving voice should restore the configured volume",
  );
  assert.equal(audio.volume, 0.4);
});

test("game audio initialized after ducking starts does not briefly play at full volume", (t) => {
  useFakeAudioContext(t);
  const audio = new GameAudio();

  audio.setDucked?.(true);
  audio.init();
  assert.ok(
    Math.abs(audio.master.gain.value - 0.14) < 1e-9,
    "initial master gain should include the active duck",
  );
  assert.equal(audio.volume, 0.7);
});

test("tower and garage suspension is independent from voice ducking and preserves settings", (t) => {
  useFakeAudioContext(t);
  const audio = new GameAudio();
  audio.init();
  audio.setVolume(0.4);
  audio.setDucked(true);

  audio.setSuspended(true);
  audio.setSuspended(true);
  assert.equal(audio.master.gain.value, 0);
  assert.equal(audio.volume, 0.4);
  assert.equal(audio._ducked, true);

  audio.setDucked(false);
  assert.equal(audio.master.gain.value, 0);
  audio.setSuspended(false);
  assert.ok(Math.abs(audio.master.gain.value - 0.4) < 1e-9);
});

test("suspension requested before audio initialization remains silent", (t) => {
  useFakeAudioContext(t);
  const audio = new GameAudio();
  audio.setSuspended(true);
  audio.init();
  assert.equal(audio.master.gain.value, 0);
});

test("audio category levels change only their own bus", (t) => {
  useFakeAudioContext(t);
  const audio = new GameAudio();
  audio.init();
  audio.setCategory("music", 0.25);
  audio.setCategory("engine", 0.5);
  assert.equal(audio.buses.music.gain.value, 0.25);
  assert.equal(audio.buses.engine.gain.value, 0.5);
  assert.equal(audio.buses.effects.gain.value, 0.85);
  audio.setCategory("music", 4);
  assert.equal(audio.buses.music.gain.value, 1);
});
