// Module responsibility: online room lobby controls and readiness flow.
import { CAR_BY_ID, RACE_BY_ID } from "./data.js";
import { getParkourCourse } from "./game/parkour.js";
import { OnlineTransport } from "./online.js";
import { WebRtcVoiceController } from "./voice.js";

const $ = (id) => document.getElementById(id);
const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
const ERROR_TEXT = {
  login_required: "SIGN IN AGAIN TO RACE ONLINE",
  invalid_room: "ROOM NOT FOUND · CHECK THE SIX-CHARACTER CODE",
  room_full: "THIS ROOM IS FULL",
  race_started: "THIS RACE HAS ALREADY STARTED",
  room_busy: "LEAVE YOUR CURRENT ROOM FIRST",
  network: "CONNECTION LOST · RETRYING",
  server: "ROOM SERVICE IS UNAVAILABLE · TRY AGAIN",
  service_unavailable: "ROOM SERVICE IS UNAVAILABLE · TRY AGAIN",
  room_unavailable: "ROOM SERVICE IS UNAVAILABLE · TRY AGAIN",
  socket_error: "CONNECTION LOST · RETRYING",
  protocol_error: "ROOM CONNECTION REJECTED · REJOIN TO CONTINUE",
  not_host: "ONLY PLAYER 1 CAN START A RACE OR RETURN THE FIELD",
  race_not_cleared: "ONLY CAREER-CLEARED RACES CAN BE PLAYED ONLINE",
  race_locked: "FINISH THIS RACE IN CAREER MODE BEFORE PLAYING IT ONLINE",
  race_in_progress: "A RACE START IS ALREADY IN PROGRESS",
  save_unavailable: "CAREER SYNC IS UNAVAILABLE · TRY THE RACE AGAIN",
  room_not_ready: "EVERY DRIVER MUST BE READY",
  parkour_unsupported: "EVERY DRIVER NEEDS THE PARKOUR UPDATE",
  parkour_active: "A PARKOUR CHALLENGE IS ALREADY RUNNING",
  parkour_not_active: "IT IS NOT YOUR PARKOUR TURN",
  invalid_checkpoint: "PARKOUR CHECKPOINT REJECTED",
  invalid_course: "PARKOUR COURSE NOT FOUND",
  not_parkour_results: "PARKOUR RESULTS ARE NOT READY",
};

export class OnlineLobby {
  constructor(game, options = {}) {
    this.game = game;
    this.TransportClass = options.TransportClass ?? OnlineTransport;
    this.VoiceClass = options.VoiceClass ?? WebRtcVoiceController;
    this.screen = $("onlineScreen");
    this.gate = $("onlineGate");
    this.entry = $("onlineEntry");
    this.roomPanel = $("onlineRoom");
    this.codeInput = $("onlineCode");
    this.codeValue = $("onlineCodeValue");
    this.status = $("onlineStatus");
    this.roster = $("onlineRoster");
    this.carSelect = $("onlineCar");
    this.readyBtn = $("onlineReady");
    this.startBtn = $("onlineStart");
    this.returnBtn = $("onlineReturn");
    this.voiceDock = $("voiceDock");
    this.voiceJoinBtn = $("onlineVoiceJoin");
    this.voiceMuteBtn = $("onlineVoiceMute");
    this.voiceDeafenBtn = $("onlineVoiceDeafen");
    this.voiceState = $("onlineVoiceState");
    this.active = false;
    this._opened = false;
    this._returnFocus = null;
    this._gateOpen = false;
    this._statusOverride = false;
    this._generation = 0;
    this._roomStatus = null;
    this._lastRoamSequence = null;
    this.parkourEvent = null;
    this.parkourRanking = null;
    this._parkourResyncPending = false;
    this.selectedCar = game.save?.active || "sp320";
    this.transport = null;
    this.unsubscribe = null;
    this.voice = new this.VoiceClass({
      request: (path, init) =>
        this.transport?._request(path, init) ??
        Promise.resolve({ ok: false, error: "room_unavailable" }),
      getCode: () => this.room?.code ?? this.transport?.code ?? "",
      getPlayerId: () => this.playerId,
      getPlayers: () => this.room?.players ?? [],
      signal: (to, signal) => this.transport?.sendVoiceSignal(to, signal),
      onChange: (state) => this._renderVoice(state),
    });
    this._wire();
    this._renderVoice();
  }

  get room() {
    return this.transport?.room ?? null;
  }
  get playerId() {
    return this.transport?.playerId ?? this.game.driver?.id ?? null;
  }
  get player() {
    return (
      this.room?.players?.find((player) => player.id === this.playerId) ?? null
    );
  }
  get canStart() {
    return (
      this.room?.status === "lobby" &&
      this.room.hostId === this.playerId &&
      this.player?.number === 1 &&
      this.room.players.length > 0 &&
      this.room.players.every((player) => !player.connected || player.ready)
    );
  }
  get canReturn() {
    return (
      (this.room?.status === "results" ||
        this.parkourEvent?.phase === "results") &&
      this.room?.hostId === this.playerId &&
      this.player?.number === 1
    );
  }

  _wire() {
    this.screen?.addEventListener("keydown", (event) => this._trapFocus(event));
    $("onlineGateReady")?.addEventListener("click", () =>
      this.readyForOnline(),
    );
    $("onlineCreate")?.addEventListener("click", () => this.create());
    $("onlineJoin")?.addEventListener("click", () =>
      this.join(this.codeInput?.value),
    );
    this.codeInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") this.join(this.codeInput.value);
    });
    this.codeInput?.addEventListener("input", () => {
      this.codeInput.value = this.codeInput.value
        .toUpperCase()
        .replace(/[^A-HJ-NP-Z2-9]/g, "")
        .slice(0, 6);
    });
    this.readyBtn?.addEventListener("click", () =>
      this.setReady(!this.player?.ready),
    );
    this.startBtn?.addEventListener("click", () => this.begin());
    this.returnBtn?.addEventListener("click", () => this.returnToRoam());
    this.carSelect?.addEventListener("change", () =>
      this.setCar(this.carSelect.value),
    );
    this.voiceJoinBtn?.addEventListener("click", () => {
      void this._toggleVoice();
    });
    this.voiceMuteBtn?.addEventListener("click", () => {
      void this.voice.setMuted(!this.voice.muted);
    });
    this.voiceDeafenBtn?.addEventListener("click", () => {
      void this.voice.setDeafened(!this.voice.deafened);
    });
  }

  _ensureTransport() {
    if (this.transport) this.close();
    const generation = ++this._generation;
    this.active = true;
    this._roomStatus = null;
    this._lastRoamSequence = null;
    this.parkourEvent = null;
    this.parkourRanking = null;
    this._parkourResyncPending = false;
    this.transport = new this.TransportClass();
    this.unsubscribe = this.transport.subscribe((event) =>
      this._receive(event),
    );
    return { transport: this.transport, generation };
  }

  _isCurrent(transport, generation) {
    return (
      this.active &&
      this.transport === transport &&
      this._generation === generation
    );
  }

  async _flush(generation) {
    let confirmed;
    try {
      confirmed = await this.game.flushOnlineSave?.();
    } catch {
      if (this._isCurrent(this.transport, generation)) this._failed("network");
      return false;
    }
    if (confirmed !== true) {
      if (this._isCurrent(this.transport, generation))
        this._failed("save_unavailable");
      return false;
    }
    return this._isCurrent(this.transport, generation);
  }

  async create() {
    if (this._gateOpen) return { ok: false, error: "not_ready" };
    const { transport, generation } = this._ensureTransport();
    if (!(await this._flush(generation)))
      return { ok: false, error: "disposed" };
    const result = await transport.create();
    if (!this._isCurrent(transport, generation))
      return { ok: false, error: "disposed" };
    if (!result.ok) return this._failed(result.error);
    this._show();
    this.render();
    return result;
  }

  async join(input) {
    if (this._gateOpen) return { ok: false, error: "not_ready" };
    const code = typeof input === "string" ? input.trim().toUpperCase() : "";
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
      this._notice("invalid_room");
      return { ok: false, error: "invalid_room" };
    }
    const { transport, generation } = this._ensureTransport();
    if (!(await this._flush(generation)))
      return { ok: false, error: "disposed" };
    const result = await transport.join(code);
    if (!this._isCurrent(transport, generation))
      return { ok: false, error: "disposed" };
    if (!result.ok) return this._failed(result.error);
    this._show();
    this.render();
    return result;
  }

  _failed(error) {
    this._notice(error);
    this._endSession(false);
    return { ok: false, error };
  }

  _receive(event) {
    if (!this.active) return;
    if (event.type === "voice") {
      this.voice.handleSignal?.(event.from, event.signal);
      return;
    }
    if (event.type === "status" && event.status === "error" && event.terminal) {
      this._failed(event.error || "protocol_error");
      return;
    }
    if (event.room)
      this.game.raceManager?.onlineSession?.applyResults(event.room.players);
    if (event.room) this.voice.syncPeers?.(event.room.players);
    if (event.type === "finish") {
      this.game.raceManager?.onlineSession?.applyResults([
        { id: event.playerId, result: event.result },
      ]);
    }
    const previousStatus = this._roomStatus;
    if (event.room) this._roomStatus = event.room.status;
    if (event.room) this.render();
    if (event.type === "status" && event.status === "open")
      this._message("CONNECTED · SHARE THE ROOM CODE");
    if (event.type === "status" && event.status === "reconnecting") {
      void this._leaveVoice();
      this._message(`RECONNECTING · ATTEMPT ${event.attempt}`);
    }
    if (event.type === "error") this._notice(event.error);

    if (event.type === "parkour") {
      if (event.event) {
        const resume = this._parkourResyncPending;
        this._parkourResyncPending = false;
        this.parkourEvent = event.event;
        this.parkourRanking = event.ranking || null;
        this._hide();
        if (
          this.game.startOnlineParkour(event.event, {
            transport: this.transport,
            room: this.room,
            resume,
            ranking: this.parkourRanking,
          }) === false
        )
          this._endSession(true);
      } else {
        const wasActive = !!this.parkourEvent;
        this.parkourEvent = null;
        this.parkourRanking = null;
        this._parkourResyncPending = false;
        this._lastRoamSequence = null;
        this.game.endOnlineParkour?.({ restoreRoam: true });
        if (!wasActive && this.game.startOnlineRoam({ resume: true }) === false)
          this._endSession(true);
      }
      return;
    }
    if (
      event.type === "welcome" &&
      event.room?.status === "roam" &&
      this.parkourEvent
    ) {
      this._parkourResyncPending = true;
      this.game.onlineParkour?.syncRoom?.(event.room);
      return;
    }

    if (event.room?.status === "closed") {
      this._endSession(false);
      return;
    }
    if (event.type === "start") {
      this.parkourEvent = null;
      this.parkourRanking = null;
      this._inRoam = false;
      this._lastRoamSequence = null;
      this.game.audio?.ui();
      this._hide();
      if (this.game.startOnlineRace() === false) this._endSession(true);
      return;
    }
    if (
      event.room?.status === "results" &&
      ["welcome", "room"].includes(event.type)
    ) {
      this._inRoam = false;
      this.game.showOnlineResults(event.room.players);
      return;
    }
    if (event.room?.status === "roam") {
      if (this.parkourEvent) {
        this.game.onlineParkour?.syncRoom?.(event.room);
        return;
      }
      const duplicate = this._lastRoamSequence === event.room.sequence;
      if (!duplicate) {
        const local = event.room.players.find(
          (player) => player.id === this.playerId,
        );
        const restoreRoamPose = !!local?.roamPose;
        const returning =
          previousStatus === "results" ||
          previousStatus === "racing" ||
          this._inRoam ||
          restoreRoamPose;
        const shouldStart =
          previousStatus !== "roam" ||
          !this._inRoam ||
          event.type === "welcome";
        if (shouldStart) {
          if (returning) {
            this.game.hud?.hideResults();
            this.game.state = "play";
          }
          this._hide();
          if (
            this.game.startOnlineRoam({
              resume:
                this._inRoam ||
                previousStatus === "results" ||
                previousStatus === "racing" ||
                restoreRoamPose,
            }) === false
          ) {
            this._endSession(true);
            return;
          }
        } else {
          this.game.onlineRoam?.syncRoom?.(event.room);
        }
      }
      this._inRoam = true;
      this._lastRoamSequence = event.room.sequence;
      return;
    }
    if (
      event.room?.status === "racing" &&
      (event.type === "welcome" ||
        (event.type === "room" && previousStatus !== "racing"))
    ) {
      this._hide();
      const started =
        event.type === "welcome"
          ? this.game.startOnlineRace({ resume: true })
          : this.game.startOnlineRace();
      if (started === false) this._endSession(true);
    }
    if (event.type === "results") {
      this._inRoam = false;
      this.game.showOnlineResults(event.rows);
    }
    if (event.room?.status === "lobby") this._defaultMessage();
  }

  _message(text) {
    this._statusOverride = true;
    if (this.status) this.status.textContent = text;
  }

  _defaultMessage() {
    this._statusOverride = false;
    if (this.status)
      this.status.textContent =
        "APEX TOWER · SHARED FREE ROAM · NO CAREER REWARDS";
  }

  _notice(error) {
    this._message(ERROR_TEXT[error] || "ROOM ERROR · TRY AGAIN");
  }

  async _toggleVoice() {
    if (
      !this.room ||
      this.transport?.status === "reconnecting" ||
      this.voice.status === "connecting"
    )
      return;
    if (this.voice.joined) await this.voice.leave();
    else await this.voice.join();
    this._renderVoice();
  }

  async _leaveVoice() {
    if (this.voice.status === "idle" && !this.voice.joined) {
      this._renderVoice();
      return;
    }
    await this.voice.leave();
    this._renderVoice();
  }

  _renderVoice(state = this.voice.snapshot?.() ?? this.voice) {
    const visible = this.active && !!this.room;
    const status =
      typeof state.status === "string" ? state.status : this.voice.status;
    const joined = state.joined ?? this.voice.joined ?? false;
    const muted = state.muted ?? this.voice.muted ?? false;
    const deafened = state.deafened ?? this.voice.deafened ?? false;
    const talking = state.localTalking || state.talkingPeerId;
    const reconnecting = this.transport?.status === "reconnecting";
    this.voiceDock?.classList.toggle("hidden", !visible);
    if (this.voiceJoinBtn) {
      this.voiceJoinBtn.disabled =
        !visible || reconnecting || status === "connecting";
      this.voiceJoinBtn.textContent = joined
        ? "LEAVE MIC"
        : reconnecting
          ? "RECONNECTING…"
          : status === "connecting"
            ? "CONNECTING…"
            : status === "error"
              ? "RETRY MIC"
              : "JOIN MIC";
      this.voiceJoinBtn.classList.toggle("on", joined);
      this.voiceJoinBtn.setAttribute?.("aria-pressed", String(joined));
    }
    if (this.voiceMuteBtn) {
      this.voiceMuteBtn.disabled = !joined;
      this.voiceMuteBtn.textContent = muted ? "UNMUTE" : "MUTE";
      this.voiceMuteBtn.classList.toggle("on", muted);
      this.voiceMuteBtn.setAttribute?.("aria-pressed", String(muted));
    }
    if (this.voiceDeafenBtn) {
      this.voiceDeafenBtn.disabled = !joined;
      this.voiceDeafenBtn.textContent = deafened ? "UNDEAFEN" : "DEAFEN";
      this.voiceDeafenBtn.classList.toggle("on", deafened);
      this.voiceDeafenBtn.setAttribute?.("aria-pressed", String(deafened));
    }
    if (this.voiceState) {
      this.voiceState.textContent =
        state.errorText ||
        (joined
          ? `${talking ? "VOICE ACTIVE" : "MIC LIVE"}${muted ? " · MUTED" : ""}${deafened ? " · DEAFENED" : ""}`
          : status === "connecting"
            ? "REQUESTING MICROPHONE…"
            : reconnecting
              ? "ROOM RECONNECTING · MIC OFF"
              : "MIC OFF · OPT-IN ONLY");
    }
    this.voiceDock?.classList.toggle(
      "talking",
      !!talking && joined && !deafened,
    );
  }

  _deny(error) {
    this.game.audio?.deny();
    this.game.toast?.(
      "ONLINE RACE DENIED",
      ERROR_TEXT[error] || "REQUEST DENIED",
    );
    this._notice(error);
  }

  _show() {
    if (!this._opened) this._returnFocus = document.activeElement;
    this._opened = true;
    this.screen?.classList.remove("hidden");
    this._renderPanel();
    this._focusFirst();
  }

  _hide() {
    const wasOpened = this._opened;
    this._opened = false;
    this.screen?.classList.add("hidden");
    if (wasOpened) {
      const target = this._returnFocus;
      this._returnFocus = null;
      target?.focus?.();
    }
  }

  _focusable() {
    return [
      ...(this.screen?.querySelectorAll?.(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) || []),
    ].filter((element) => !element.closest?.(".hidden"));
  }

  _focusFirst() {
    const target = this._gateOpen
      ? $("onlineGateReady")
      : this.room
        ? this.readyBtn
        : $("onlineCreate");
    if (target && !target.disabled && !target.closest?.(".hidden"))
      target.focus?.();
  }

  _trapFocus(event) {
    if (event.key !== "Tab") return;
    const items = this._focusable();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (
      event.shiftKey &&
      (active === first || !this.screen?.contains?.(active))
    ) {
      event.preventDefault();
      last.focus?.();
    } else if (
      !event.shiftKey &&
      (active === last || !this.screen?.contains?.(active))
    ) {
      event.preventDefault();
      first.focus?.();
    }
  }

  showRoom() {
    this.show();
  }

  openGate() {
    if (this.active) return false;
    this._gateOpen = true;
    this._show();
    return true;
  }

  readyForOnline() {
    if (!this._gateOpen || !this._opened) return false;
    this.game.lockTowerEntry?.();
    this._gateOpen = false;
    this._renderPanel();
    this._focusFirst();
    this._defaultMessage();
    return true;
  }

  show() {
    this._show();
    this.render();
  }

  setReady(ready) {
    if (
      !this.player ||
      this.room?.status !== "lobby" ||
      typeof ready !== "boolean"
    )
      return false;
    return this.transport.setReady(ready);
  }

  setCar(carId) {
    if (!this.player || this.room?.status !== "lobby" || !CAR_BY_ID[carId])
      return false;
    if (
      !Object.prototype.hasOwnProperty.call(this.game.save?.owned || {}, carId)
    )
      return false;
    this.selectedCar = carId;
    return this.transport.setCar(carId);
  }

  async begin() {
    if (!this.canStart) return false;
    const generation = this._generation;
    if (!(await this._flush(generation)) || !this.canStart) return false;
    return this.transport.begin();
  }

  async requestRace(raceId) {
    if (
      this.room?.status !== "roam" ||
      this.room.hostId !== this.playerId ||
      this.player?.number !== 1
    ) {
      this._deny("not_host");
      return false;
    }
    const race = RACE_BY_ID[raceId];
    if (
      !race ||
      (race.requires && !this.game.save?.completed?.includes(race.requires))
    ) {
      this._deny("race_not_cleared");
      return false;
    }
    const generation = this._generation;
    if (!(await this._flush(generation)) || this.room?.status !== "roam")
      return false;
    return this.transport.race(raceId);
  }

  requestParkour(courseId) {
    if (this.room?.status !== "roam" || this.parkourEvent || !this.player)
      return false;
    if (!getParkourCourse(courseId)) {
      this._deny("invalid_course");
      return false;
    }
    this.game.audio?.ui();
    return this.transport.parkour(courseId) === true;
  }

  async returnToRoam() {
    if (!this.canReturn) return false;
    const generation = this._generation;
    if (!(await this._flush(generation)) || !this.canReturn) return false;
    return this.parkourEvent?.phase === "results"
      ? this.transport.parkourReturnToRoam()
      : this.transport.returnToRoam();
  }

  leave() {
    if (!this.active && !this._opened) return;
    this._endSession(true);
  }

  _endSession(sendLeave) {
    const wasActive = this.active || this._opened;
    if (sendLeave) this.transport?.leave();
    this.close();
    if (wasActive) this.game.cancelOnlineLobby();
  }

  close() {
    this._generation += 1;
    void this._leaveVoice();
    this.active = false;
    this._gateOpen = false;
    this._inRoam = false;
    this._roomStatus = null;
    this._lastRoamSequence = null;
    this.parkourEvent = null;
    this.parkourRanking = null;
    this._parkourResyncPending = false;
    this._hide();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.transport?.dispose();
    this.transport = null;
    this._renderVoice();
  }

  _renderPanel() {
    const joined = !!this.room;
    if (this.gate) this.gate.classList.toggle("hidden", !this._gateOpen);
    if (this.entry)
      this.entry.classList.toggle("hidden", this._gateOpen || joined);
    if (this.roomPanel) this.roomPanel.classList.toggle("hidden", !joined);
    if (this._gateOpen && this.status)
      this.status.textContent = "LOCAL CHECK-IN · NO CONNECTION ACTIVE";
  }

  _ownedCars() {
    return Object.keys(this.game.save?.owned || {}).filter(
      (id) => CAR_BY_ID[id],
    );
  }

  render() {
    if (!this.active) {
      this._renderVoice();
      return;
    }
    this._renderPanel();
    const room = this.room;
    if (!room) return;
    if (this.codeValue) this.codeValue.textContent = room.code;
    const own = this.player;
    if (own) this.selectedCar = own.carId;
    if (this.carSelect) {
      const owned = this._ownedCars();
      this.carSelect.innerHTML = owned
        .map((id) => {
          const def = CAR_BY_ID[id];
          return `<option value="${id}"${id === this.selectedCar ? " selected" : ""}>${escapeHtml(`${def.brand} ${def.name}`)}</option>`;
        })
        .join("");
      this.carSelect.disabled = room.status !== "lobby";
    }
    if (this.roster) {
      const rows = [];
      for (let number = 1; number <= 4; number++) {
        const player = room.players.find((item) => item.number === number);
        if (!player) {
          rows.push(
            `<div class="lobby-slot empty"><span class="ls-name">PLAYER ${number} · OPEN</span><span class="ls-wait">WAITING FOR A DRIVER</span></div>`,
          );
          continue;
        }
        const def = CAR_BY_ID[player.carId] || CAR_BY_ID.sp320;
        const tags = [
          player.number === 1 ? "P1 · HOST" : `P${player.number}`,
          player.ready ? "READY" : "",
          !player.connected ? "RECONNECTING" : "",
        ]
          .filter(Boolean)
          .join(" · ");
        rows.push(`<div class="lobby-slot filled${player.ready ? " ready" : ""}${player.number === 1 ? " host" : ""}">
          <div class="ls-head"><span class="ls-dot"></span><span class="ls-name">${escapeHtml(player.username)}</span><span class="ls-device">${escapeHtml(tags)}</span></div>
          <div class="ls-car">${escapeHtml(`${def.brand} ${def.name}`)}</div>
        </div>`);
      }
      this.roster.innerHTML = rows.join("");
    }
    if (this.readyBtn) {
      this.readyBtn.disabled = !own || room.status !== "lobby";
      this.readyBtn.classList.toggle("on", !!own?.ready);
      this.readyBtn.textContent = own?.ready
        ? "READY · WAITING FOR THE FIELD"
        : "READY UP";
    }
    if (this.startBtn) {
      this.startBtn.disabled = !this.canStart;
      this.startBtn.textContent = this.canStart
        ? "ENTER FREE ROAM ›"
        : "WAITING FOR ALL DRIVERS";
    }
    if (this.returnBtn) {
      this.returnBtn.classList.toggle("hidden", room.status !== "results");
      this.returnBtn.disabled = !this.canReturn;
      this.returnBtn.textContent = this.canReturn
        ? "RETURN TO FREE ROAM ›"
        : "WAITING FOR PLAYER 1";
    }
    if (!this._statusOverride) this._defaultMessage();
    this._renderVoice();
  }
}
