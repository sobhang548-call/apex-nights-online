// Online transport: validates room HTTP/WebSocket traffic, sequences packets,
// reconnects safely, and buffers remote poses for the game integration layer.
import {
  ROOM_CODE_PATTERN,
  SequenceGate,
  StateBuffer,
  decodeServerMessage,
  encodeClientPacket,
  isRoomSnapshot,
} from "./online-protocol.js";

const MAX_HTTP_RESPONSE_BYTES = 32 * 1024;
const MAX_CLOCK_OFFSET_MS = 24 * 60 * 60 * 1000;
const CONNECTING = 0;
const OPEN = 1;
const RETRYABLE_ERRORS = new Set([
  "network",
  "server",
  "service_unavailable",
  "room_unavailable",
  "socket_error",
]);
const encoder = new TextEncoder();
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

async function readBoundedJson(response) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > MAX_HTTP_RESPONSE_BYTES)
    throw new Error("Response too large");
  let text;
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_HTTP_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error("Response too large");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder().decode(bytes);
  } else {
    text = await response.text();
    if (
      text.length > MAX_HTTP_RESPONSE_BYTES ||
      encoder.encode(text).length > MAX_HTTP_RESPONSE_BYTES
    ) {
      throw new Error("Response too large");
    }
  }
  const data = JSON.parse(text);
  if (!record(data)) throw new Error("Invalid response");
  return data;
}

// A transport only: it owns room HTTP/WebSocket traffic, validated packets and
// remote pose buffers. Rendering, race rules, rewards and career saves belong to
// the later UI/Game integration, not this module.
export class OnlineTransport {
  constructor(options = {}) {
    const origin = new URL(
      options.origin ?? globalThis.location?.origin ?? "http://localhost",
    );
    if (!["http:", "https:"].includes(origin.protocol))
      throw new TypeError("Online transport requires an HTTP origin");
    this.origin = origin.origin;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
    this.schedule = options.schedule ?? ((fn, delay) => setTimeout(fn, delay));
    this.cancelSchedule = options.cancelSchedule ?? ((id) => clearTimeout(id));
    this.now = options.now ?? Date.now;
    this.bufferOptions = {
      delayMs: options.delayMs ?? 100,
      maxSamples: options.maxSamples ?? 120,
    };
    this.code = null;
    this.room = null;
    this.playerId = null;
    this.status = "idle";
    this.listeners = new Set();
    this.gate = new SequenceGate();
    this.buffers = new Map();
    this.disposed = false;
    this.reconnectAttempt = 0;
    this._socket = null;
    this._connectionPromise = null;
    this._reconnectTimer = null;
    this._generation = 0;
    this._intentionalClose = false;
    this._clockOffset = 0;
    this._clockProbeSentAt = null;
    this._startProbeSentAt = null;
    this._parkourActive = false;
  }

  get connected() {
    return this._socket?.readyState === OPEN;
  }

  subscribe(listener) {
    if (typeof listener !== "function")
      throw new TypeError("Subscription listener must be a function");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emit(event) {
    for (const listener of [...this.listeners]) listener(event);
  }

  _setStatus(status, extra = {}) {
    this.status = status;
    this._emit({ type: "status", status, ...extra });
  }

  _calibrateClock(serverNow, sentAt, receivedAt) {
    if (![serverNow, sentAt, receivedAt].every(Number.isFinite)) return;
    const rtt = receivedAt - sentAt;
    if (rtt < 0) return;
    const midpoint = sentAt + rtt / 2;
    const offset = serverNow - midpoint;
    this._clockOffset = Math.max(
      -MAX_CLOCK_OFFSET_MS,
      Math.min(MAX_CLOCK_OFFSET_MS, offset),
    );
  }

  async _request(path, init = {}) {
    let response;
    try {
      response = await Reflect.apply(this.fetchImpl, globalThis, [
        `${this.origin}${path}`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: { accept: "application/json" },
          ...init,
        },
      ]);
    } catch {
      return { ok: false, error: "network" };
    }
    let data;
    try {
      data = await readBoundedJson(response);
    } catch {
      return { ok: false, error: "invalid_response" };
    }
    if (!response.ok) {
      const raw =
        typeof data.error === "string"
          ? data.error
          : typeof data.code === "string"
            ? data.code
            : "";
      return {
        ok: false,
        error: /^[a-z][a-z0-9_]{0,63}$/.test(raw) ? raw : "server",
      };
    }
    return { ok: true, data };
  }

  _run(operation) {
    if (this.disposed) return Promise.resolve({ ok: false, error: "disposed" });
    if (this._connectionPromise) return this._connectionPromise;
    if (
      this._socket &&
      (this._socket.readyState === CONNECTING ||
        this._socket.readyState === OPEN)
    ) {
      return Promise.resolve({
        ok: true,
        code: this.code,
        ...(this.room ? { room: this.room } : {}),
      });
    }
    let pending;
    pending = Promise.resolve()
      .then(operation)
      .finally(() => {
        if (this._connectionPromise === pending) this._connectionPromise = null;
      });
    this._connectionPromise = pending;
    return pending;
  }

  async create() {
    if (this.disposed) return { ok: false, error: "disposed" };
    return this._run(async () => {
      const created = await this._request("/api/rooms", { method: "POST" });
      if (this.disposed) return { ok: false, error: "disposed" };
      if (!created.ok) return this._fail(created.error);
      if (
        typeof created.data?.code !== "string" ||
        !ROOM_CODE_PATTERN.test(created.data.code)
      ) {
        return this._fail("invalid_response");
      }
      return this._connect(created.data.code, false);
    });
  }

  async join(inputCode) {
    const code =
      typeof inputCode === "string" ? inputCode.trim().toUpperCase() : "";
    if (!ROOM_CODE_PATTERN.test(code))
      return { ok: false, error: "invalid_room" };
    if (this.disposed) return { ok: false, error: "disposed" };
    if (
      this.code &&
      this.code !== code &&
      (this._socket || this._connectionPromise)
    ) {
      return { ok: false, error: "room_busy" };
    }
    return this._run(() => this._connect(code, true));
  }

  _fail(error) {
    this._clockProbeSentAt = null;
    this._startProbeSentAt = null;
    this._setStatus("closed");
    this._emit({ type: "error", error });
    if (RETRYABLE_ERRORS.has(error) && this.reconnectAttempt > 0)
      this._scheduleReconnect();
    return { ok: false, error };
  }

  async _connect(code, needsSnapshot) {
    if (this.disposed) return { ok: false, error: "disposed" };
    if (
      this._socket &&
      (this._socket.readyState === CONNECTING ||
        this._socket.readyState === OPEN)
    ) {
      return { ok: true, code, ...(this.room ? { room: this.room } : {}) };
    }
    this._cancelReconnect();
    this.code = code;
    this._intentionalClose = false;
    const generation = ++this._generation;
    this._setStatus("connecting");
    if (needsSnapshot) {
      const snapshot = await this._request(`/api/rooms/${code}`);
      if (this.disposed) return { ok: false, error: "disposed" };
      if (generation !== this._generation)
        return { ok: false, error: "superseded" };
      if (!snapshot.ok) return this._fail(snapshot.error);
      if (
        !isRoomSnapshot(snapshot.data?.room) ||
        snapshot.data.room.code !== code
      ) {
        return this._fail("invalid_response");
      }
      this.room = snapshot.data.room;
    }
    if (typeof this.WebSocketImpl !== "function")
      return this._fail("invalid_response");
    const protocol = this.origin.startsWith("https:") ? "wss:" : "ws:";
    const host = new URL(this.origin).host;
    let socket;
    this._clockProbeSentAt = this.now();
    try {
      // The browser attaches the same-origin session cookie to this handshake.
      // No identity header, query parameter or second constructor argument is used.
      socket = new this.WebSocketImpl(
        `${protocol}//${host}/api/rooms/${code}/live`,
      );
    } catch {
      return this._fail("network");
    }
    if (this.disposed || generation !== this._generation) {
      this._detach(socket);
      try {
        socket.close();
      } catch {
        /* The socket may already be closed. */
      }
      return { ok: false, error: this.disposed ? "disposed" : "superseded" };
    }
    this._socket = socket;
    socket.onopen = () => {
      if (!this._isCurrent(socket, generation)) return;
      this.reconnectAttempt = 0;
      this._setStatus("open");
      this._send("capabilities", { features: ["parkour"] });
    };
    socket.onmessage = (event) => this._receive(socket, generation, event);
    socket.onerror = () => {
      if (!this._isCurrent(socket, generation)) return;
      this._closeSocket(socket);
      this._emit({ type: "error", error: "socket_error" });
      this._scheduleReconnect();
    };
    socket.onclose = (event) => {
      if (!this._isCurrent(socket, generation)) return;
      this._detach(socket);
      this._socket = null;
      this._clockProbeSentAt = null;
      this._startProbeSentAt = null;
      if (this._intentionalClose || event.code === 1000) {
        this.reconnectAttempt = 0;
        this._setStatus("closed", { code: event.code, reason: event.reason });
        return;
      }
      if (event.code === 1008) {
        this._cancelReconnect();
        this.reconnectAttempt = 0;
        this._setStatus("error", {
          code: event.code,
          reason: event.reason,
          terminal: true,
        });
        this._emit({
          type: "error",
          error: "protocol_error",
          code: event.code,
          reason: event.reason,
        });
        return;
      }
      this._emit({
        type: "error",
        error: "socket_error",
        code: event.code,
        reason: event.reason,
      });
      this._scheduleReconnect();
    };
    return { ok: true, code, ...(needsSnapshot ? { room: this.room } : {}) };
  }

  _isCurrent(socket, generation) {
    return (
      !this.disposed &&
      this._socket === socket &&
      this._generation === generation
    );
  }

  _detach(socket) {
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
  }

  _closeSocket(socket, code, reason) {
    this._detach(socket);
    if (this._socket === socket) {
      this._socket = null;
      this._clockProbeSentAt = null;
      this._startProbeSentAt = null;
    }
    if (!socket || ![CONNECTING, OPEN].includes(socket.readyState)) return;
    try {
      if (code === undefined) socket.close();
      else socket.close(code, reason);
    } catch {
      // A close event or a failed upgrade owns the final state transition.
    }
  }

  _receive(socket, generation, event) {
    if (!this._isCurrent(socket, generation)) return;
    const packet = decodeServerMessage(event.data);
    const unknownPlayer =
      packet?.type === "state" &&
      !this.room?.players?.some((player) => player.id === packet.playerId);
    if (
      !packet ||
      unknownPlayer ||
      (packet.room && packet.room.code !== this.code)
    ) {
      this._intentionalClose = true;
      this._closeSocket(socket, 1008, "invalid_message");
      this._setStatus("closed");
      this._emit({ type: "error", error: "protocol_error" });
      return;
    }
    if (packet.type === "voice") {
      this._emit(packet);
      return;
    }
    if (!this.gate.accept(packet)) return;
    const receivedAt = this.now();
    const previousStatus = this.room?.status;
    if (packet.room) this.room = packet.room;
    if (packet.type === "welcome") {
      this.playerId = packet.playerId;
      this._parkourActive = false;
    }
    if (packet.type === "start" || packet.type === "welcome") {
      const sentAt =
        packet.type === "welcome"
          ? this._clockProbeSentAt
          : this._startProbeSentAt;
      this._calibrateClock(packet.serverNow, sentAt ?? receivedAt, receivedAt);
      if (packet.type === "welcome") this._clockProbeSentAt = null;
      else this._startProbeSentAt = null;
    }
    if (packet.type === "parkour") {
      if (!packet.event || !this._parkourActive) this.buffers.clear();
      this._parkourActive = !!packet.event;
    }
    if (
      packet.type === "start" ||
      packet.type === "welcome" ||
      (packet.type === "room" &&
        (packet.room.status === "lobby" || packet.room.status === "roam") &&
        previousStatus !== packet.room.status)
    )
      this.buffers.clear();
    if (packet.type === "state") {
      let buffer = this.buffers.get(packet.playerId);
      if (!buffer) {
        buffer = new StateBuffer(this.bufferOptions);
        this.buffers.set(packet.playerId, buffer);
      }
      buffer.add({
        at: packet.at,
        x: packet.x,
        y: packet.y,
        z: packet.z,
        yaw: packet.yaw,
        speed: packet.speed,
        ...(Number.isInteger(packet.lap) && Number.isInteger(packet.gateIdx)
          ? { lap: packet.lap, gateIdx: packet.gateIdx }
          : {}),
      });
    }
    if (packet.type === "playerLeft") this.buffers.delete(packet.playerId);
    this._emit(packet);
  }

  _scheduleReconnect() {
    if (
      this.disposed ||
      this._reconnectTimer !== null ||
      this.connected ||
      !this.code
    )
      return;
    const attempt = ++this.reconnectAttempt;
    const delay = Math.min(500 * 2 ** Math.min(attempt - 1, 4), 8000);
    this._setStatus("reconnecting", { attempt });
    this._reconnectTimer = this.schedule(() => {
      this._reconnectTimer = null;
      if (this.disposed || this.connected || !this.code) return;
      return this._run(() => this._connect(this.code, true));
    }, delay);
  }

  _cancelReconnect() {
    if (this._reconnectTimer === null) return;
    this.cancelSchedule(this._reconnectTimer);
    this._reconnectTimer = null;
  }

  _send(type, fields) {
    if (this.disposed || !this.connected) return false;
    const message = encodeClientPacket(type, fields);
    if (message === null) return false;
    try {
      this._socket.send(message);
      return true;
    } catch {
      this._closeSocket(this._socket);
      this._emit({ type: "error", error: "socket_error" });
      this._scheduleReconnect();
      return false;
    }
  }

  sendVoiceSignal(to, signal) {
    return this._send("voiceSignal", { to, signal });
  }

  setReady(ready) {
    return this._send("ready", { ready });
  }

  setCar(carId) {
    return this._send("car", { carId });
  }

  begin() {
    return this._send("begin", {});
  }

  race(raceId) {
    const sentAt = this.now();
    const sent = this._send("race", { raceId });
    if (sent) this._startProbeSentAt = sentAt;
    return sent;
  }

  sendState(state) {
    return this._send("state", state);
  }

  finish(result) {
    return this._send("finish", result);
  }

  returnToRoam() {
    return this._send("return", {});
  }

  parkour(courseId) {
    return this._send("parkour", { courseId });
  }

  parkourCheckpoint(index) {
    return this._send("parkourCheckpoint", { index });
  }

  parkourForfeit() {
    return this._send("parkourForfeit", {});
  }

  parkourReturnToRoam() {
    return this._send("parkourReturn", {});
  }

  leave() {
    return this._send("leave", {});
  }

  serverNow() {
    return this.now() + this._clockOffset;
  }

  sample(playerId, now = this.serverNow(), withTimestamp = false) {
    return this.buffers.get(playerId)?.sample(now, withTimestamp) ?? null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._generation += 1;
    this._cancelReconnect();
    this._closeSocket(this._socket, 1000, "disposed");
    this.buffers.clear();
    this.reconnectAttempt = 0;
    this._setStatus("disposed");
    this.listeners.clear();
  }
}
