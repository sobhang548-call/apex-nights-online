import test from "node:test";
import assert from "node:assert/strict";
import { VoiceController } from "../src/voice.js";

class Emitter {
  constructor() {
    this.listeners = new Map();
  }
  on(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
    return this;
  }
  off(name, fn) {
    this.listeners.get(name)?.delete(fn);
    return this;
  }
  emit(name, payload) {
    for (const fn of [...(this.listeners.get(name) || [])]) fn(payload);
  }
  listenerCount() {
    return [...this.listeners.values()].reduce(
      (count, set) => count + set.size,
      0,
    );
  }
}

function fakeTrack() {
  return {
    id: crypto.randomUUID(),
    enabled: true,
    readyState: "live",
    stopCalls: 0,
    stop() {
      this.stopCalls += 1;
      this.readyState = "ended";
    },
  };
}

function fakeSdk() {
  const calls = [];
  class Client {
    static async init(options) {
      calls.push(["init", options]);
      const self = new Emitter();
      self.audioTrack = fakeTrack();
      self.rawAudioTrack = self.audioTrack;
      self.audioEnabled = true;
      self.enableAudio = async () => {
        self.audioEnabled = true;
        self.emit("audioUpdate", {
          audioEnabled: true,
          audioTrack: self.audioTrack,
        });
      };
      self.disableAudio = async () => {
        self.audioEnabled = false;
        self.emit("audioUpdate", {
          audioEnabled: false,
          audioTrack: self.audioTrack,
        });
      };
      const participants = new Emitter();
      participants.joined = new Map();
      const meeting = new Emitter();
      meeting.self = self;
      meeting.participants = participants;
      meeting.join = () => {
        calls.push(["join"]);
        meeting.emit("roomJoined", { reconnected: false });
      };
      meeting.leave = async () => {
        calls.push(["leave"]);
      };
      Client.meeting = meeting;
      return meeting;
    }
  }
  return { Client, calls };
}

function fakeGameAudio() {
  return {
    ducked: false,
    history: [],
    setDucked(value) {
      if (this.ducked === value) return;
      this.ducked = value;
      this.history.push(value);
    },
  };
}

function fixture({
  result = {
    ok: true,
    data: {
      authToken: "header.payload.signature",
      expiresAt: new Date(Date.now() + 900000).toISOString(),
    },
  },
  sdk = fakeSdk(),
  audio = null,
} = {}) {
  const requests = [];
  const states = [];
  const voice = new VoiceController({
    request: async (path, init) => {
      requests.push([path, init]);
      return result;
    },
    sdk: () => sdk.Client,
    getAudio: () => audio,
    now: () => 1000,
    schedule: (fn, delay) => setTimeout(fn, delay),
    cancelSchedule: (id) => clearTimeout(id),
    onChange: (state) => states.push(state),
  });
  return { voice, sdk, requests, states };
}

test("voice does not initialize the SDK or request media before an explicit join", async (t) => {
  const f = fixture();
  t.after(() => f.voice.leave());
  assert.equal(f.sdk.calls.length, 0);
  assert.equal(f.voice.status, "idle");
  assert.equal(f.voice.joined, false);
  await f.voice.join();
  assert.deepEqual(f.requests, [
    ["/api/rooms/ABC234/voice", { method: "POST" }],
  ]);
  assert.equal(f.sdk.calls[0][0], "init");
  assert.equal(f.sdk.calls[0][1].defaults.audio, true);
  assert.equal(f.sdk.calls[0][1].defaults.video, false);
  assert.equal(f.sdk.calls[0][1].authToken, "header.payload.signature");
  assert.equal(f.sdk.calls[1][0], "join");
  assert.equal(f.voice.joined, true);
  await f.voice.leave();
});

test("voice explicitly requests browser echo cancellation for microphone capture", async (t) => {
  const f = fixture();
  t.after(() => f.voice.leave());
  await f.voice.join();
  assert.deepEqual(f.sdk.calls[0][1].defaults, {
    audio: true,
    video: false,
    mediaConfiguration: {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    },
  });
  await f.voice.leave();
});

test("game audio is ducked before capture and follows the local microphone lifecycle", async (t) => {
  const audio = fakeGameAudio();
  const sdk = fakeSdk();
  const init = sdk.Client.init;
  let duckedAtInit = null;
  sdk.Client.init = async (options) => {
    duckedAtInit = audio.ducked;
    return init.call(sdk.Client, options);
  };
  const f = fixture({ sdk, audio });
  t.after(() => f.voice.leave());
  await f.voice.join();
  assert.equal(duckedAtInit, true);
  assert.equal(audio.ducked, true);

  await f.voice.setMuted(true);
  assert.equal(audio.ducked, false);
  await f.voice.setMuted(false);
  assert.equal(audio.ducked, true);
  await f.voice.setDeafened(true);
  assert.equal(audio.ducked, false);
  await f.voice.setDeafened(false);
  assert.equal(audio.ducked, true);

  await f.voice.leave();
  assert.equal(audio.ducked, false);
  assert.deepEqual(audio.history, [true, false, true, false, true, false]);
});

test("a failed voice join restores game audio after capture started", async (t) => {
  const audio = fakeGameAudio();
  const sdk = fakeSdk();
  const init = sdk.Client.init;
  sdk.Client.init = async (options) => {
    const meeting = await init.call(sdk.Client, options);
    meeting.join = async () => {
      throw new Error("private join detail");
    };
    return meeting;
  };
  const f = fixture({ sdk, audio });
  t.after(() => f.voice.leave());
  await f.voice.join();
  assert.equal(f.voice.status, "error");
  assert.equal(audio.ducked, false);
  assert.deepEqual(audio.history, [true, false]);
});

test("a stale join cannot restore game audio over a replacement voice session", async (t) => {
  const audio = fakeGameAudio();
  const sdk = fakeSdk();
  const init = sdk.Client.init;
  let releaseFirst;
  let notifyFirstInit;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const firstInit = new Promise((resolve) => {
    notifyFirstInit = resolve;
  });
  let initCount = 0;
  sdk.Client.init = async (options) => {
    const meeting = await init.call(sdk.Client, options);
    initCount += 1;
    if (initCount === 1) {
      notifyFirstInit();
      await firstGate;
    }
    return meeting;
  };
  const f = fixture({ sdk, audio });
  const staleJoin = f.voice.join();
  t.after(async () => {
    releaseFirst();
    await Promise.allSettled([staleJoin]);
    await f.voice.leave();
  });
  await firstInit;
  const staleMeeting = sdk.Client.meeting;
  await f.voice.leave();
  await f.voice.join();
  assert.equal(audio.ducked, true);

  releaseFirst();
  assert.equal(await staleJoin, false);
  assert.equal(f.voice.joined, true);
  assert.equal(audio.ducked, true);
  assert.equal(staleMeeting.self.audioTrack.stopCalls, 1);
  await f.voice.leave();
  assert.equal(audio.ducked, false);
});

test("mute, deafen, remote playback, and talking indicators follow SDK events", async () => {
  const f = fixture();
  await f.voice.join();
  const meeting = f.sdk.Client.meeting;
  const remoteTrack = fakeTrack();
  const remote = new Emitter();
  remote.audioTrack = remoteTrack;
  remote.audioEnabled = true;
  meeting.participants.joined.set("peer-2", remote);
  meeting.participants.emit("participantJoined", remote);

  await f.voice.setMuted(true);
  assert.equal(f.voice.muted, true);
  assert.equal(meeting.self.audioEnabled, false);
  await f.voice.setMuted(false);
  assert.equal(f.voice.muted, false);
  assert.equal(meeting.self.audioEnabled, true);

  await f.voice.setDeafened(true);
  assert.equal(f.voice.deafened, true);
  assert.equal(f.voice.muted, true);
  assert.equal(remoteTrack.enabled, false);
  remote.emit("audioUpdate", { audioEnabled: true, audioTrack: remoteTrack });
  assert.equal(remoteTrack.enabled, false);
  meeting.participants.emit("activeSpeaker", { peerId: "peer-2", volume: 0.8 });
  assert.equal(f.voice.talkingPeerId, "peer-2");

  await f.voice.setDeafened(false);
  assert.equal(f.voice.deafened, false);
  assert.equal(f.voice.muted, false);
  assert.equal(remoteTrack.enabled, true);
  await f.voice.leave();
});

test("a failed deafen reports failure and restores remote audio", async (t) => {
  const f = fixture();
  t.after(() => f.voice.leave());
  await f.voice.join();
  const meeting = f.sdk.Client.meeting;
  const remoteTrack = fakeTrack();
  const remote = new Emitter();
  remote.audioTrack = remoteTrack;
  remote.audioEnabled = true;
  meeting.participants.joined.set("peer-2", remote);
  meeting.participants.emit("participantJoined", remote);
  meeting.self.disableAudio = async () => {
    throw new Error("private microphone detail");
  };

  assert.equal(await f.voice.setDeafened(true), false);
  assert.equal(f.voice.deafened, false);
  assert.equal(f.voice.muted, false);
  assert.equal(remoteTrack.enabled, true);
  assert.equal(f.voice.errorText, "MICROPHONE CONTROL UNAVAILABLE");
  assert.doesNotMatch(f.voice.errorText, /private/);
  await f.voice.leave();
});

test("a failed deafen preserves an already muted microphone", async (t) => {
  const f = fixture();
  t.after(() => f.voice.leave());
  await f.voice.join();
  const meeting = f.sdk.Client.meeting;
  const remoteTrack = fakeTrack();
  const remote = new Emitter();
  remote.audioTrack = remoteTrack;
  remote.audioEnabled = true;
  meeting.participants.joined.set("peer-2", remote);
  meeting.participants.emit("participantJoined", remote);
  await f.voice.setMuted(true);
  meeting.self.disableAudio = async () => {
    throw new Error("private microphone detail");
  };

  assert.equal(await f.voice.setDeafened(true), false);
  assert.equal(f.voice.deafened, false);
  assert.equal(f.voice.muted, true);
  assert.equal(remoteTrack.enabled, true);
  await f.voice.leave();
});

test("leave stops the microphone, detaches listeners, and permits an explicit rejoin", async () => {
  const f = fixture();
  await f.voice.join();
  const first = f.sdk.Client.meeting;
  const track = first.self.audioTrack;
  await f.voice.leave();
  assert.equal(track.stopCalls, 1);
  assert.equal(first.leaveCallCount ?? null, null);
  assert.equal(f.sdk.calls.filter(([name]) => name === "leave").length, 1);
  assert.equal(first.listenerCount(), 0);
  assert.equal(first.self.listenerCount(), 0);
  assert.equal(first.participants.listenerCount(), 0);
  assert.equal(f.voice.status, "idle");

  await f.voice.join();
  assert.equal(f.sdk.calls.filter(([name]) => name === "init").length, 2);
  assert.notEqual(f.sdk.Client.meeting, first);
  await f.voice.leave();
});

test("failed joins detach the old meeting so it cannot end a replacement session", async () => {
  const sdk = fakeSdk();
  const init = sdk.Client.init;
  let fail = true;
  sdk.Client.init = async (options) => {
    const meeting = await init.call(sdk.Client, options);
    if (fail) {
      fail = false;
      meeting.join = async () => {
        throw new Error("private join detail");
      };
    }
    return meeting;
  };
  const f = fixture({ sdk });
  await f.voice.join();
  const failed = sdk.Client.meeting;
  assert.equal(f.voice.status, "error");
  assert.equal(failed.listenerCount(), 0);
  assert.equal(failed.self.listenerCount(), 0);
  assert.equal(failed.participants.listenerCount(), 0);
  assert.equal(failed.self.audioTrack.stopCalls, 1);

  await f.voice.join();
  const current = sdk.Client.meeting;
  assert.notEqual(current, failed);
  failed.self.emit("roomLeft");
  assert.equal(f.voice.joined, true);
  assert.equal(current.self.listenerCount(), 2);
  await f.voice.leave();
});

test("safe request, token, SDK, and microphone errors never expose raw details", async () => {
  for (const result of [
    { ok: false, error: "voice_unavailable" },
    { ok: true, data: { authToken: "x".repeat(20000) } },
    { ok: true, data: { authToken: "token", expiresAt: "not-a-date" } },
  ]) {
    const f = fixture({ result });
    await f.voice.join();
    assert.equal(f.voice.joined, false);
    assert.equal(f.voice.status, "error");
    assert.match(f.voice.errorText, /VOICE|MICROPHONE|TOKEN/i);
    assert.doesNotMatch(f.voice.errorText, /private|stack|undefined/i);
    assert.equal(f.sdk.calls.length, 0);
  }

  const deniedSdk = fakeSdk();
  deniedSdk.Client.init = async () => {
    const error = new Error("raw permission detail");
    error.name = "NotAllowedError";
    throw error;
  };
  const f = fixture({ sdk: deniedSdk });
  await f.voice.join();
  assert.equal(f.voice.status, "error");
  assert.match(f.voice.errorText, /MICROPHONE/i);
  assert.doesNotMatch(f.voice.errorText, /raw permission/);
});
