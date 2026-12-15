// Module responsibility: voice-room client lifecycle and microphone controls.
const TOKEN_MAX_BYTES = 16 * 1024;
const MAX_TOKEN_LIFE_MS = 16 * 60 * 1000;
const encoder = new TextEncoder();
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function safeError(error) {
  const code = typeof error === "string" ? error : "";
  if (code === "login_required") return "SIGN IN AGAIN TO USE ROOM VOICE";
  if (
    code === "voice_forbidden" ||
    code === "room_closed" ||
    code === "invalid_room"
  )
    return "YOU ARE NO LONGER IN THIS ROOM";
  if (code === "network") return "VOICE CONNECTION FAILED · TRY AGAIN";
  if (error?.name === "NotAllowedError" || error?.name === "SecurityError")
    return "MICROPHONE PERMISSION DENIED";
  if (error?.name === "NotFoundError" || error?.name === "OverconstrainedError")
    return "NO MICROPHONE AVAILABLE";
  return "ROOM VOICE UNAVAILABLE · TRY AGAIN";
}

function validTokenData(data) {
  if (
    !record(data) ||
    typeof data.authToken !== "string" ||
    typeof data.expiresAt !== "string"
  )
    return false;
  const bytes = encoder.encode(data.authToken).byteLength;
  const expiry = Date.parse(data.expiresAt);
  return (
    bytes > 0 &&
    bytes <= TOKEN_MAX_BYTES &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(data.authToken) &&
    Number.isFinite(expiry) &&
    expiry > Date.now() + 1000 &&
    expiry <= Date.now() + MAX_TOKEN_LIFE_MS
  );
}

export class VoiceController {
  constructor(options = {}) {
    this.request = options.request;
    this.sdk = options.sdk ?? (() => globalThis.RealtimeKitClient);
    this.getAudio = options.getAudio ?? (() => globalThis.game?.audio);
    this.getCode = options.getCode ?? (() => "ABC234");
    this.onChange = options.onChange ?? (() => {});
    this.schedule = options.schedule ?? ((fn, delay) => setTimeout(fn, delay));
    this.cancelSchedule = options.cancelSchedule ?? ((id) => clearTimeout(id));
    this._meeting = null;
    this._generation = 0;
    this._status = "idle";
    this._muted = false;
    this._deafened = false;
    this._mutedBeforeDeafen = false;
    this._errorText = "";
    this._talkingPeerId = null;
    this._localTalking = false;
    this._speakerTimer = null;
    this._expiryTimer = null;
    this._remoteListeners = new Map();
    this._gameAudio = null;
    this._gameAudioDucked = false;
    this._audioContext = null;
    this._audioSource = null;
    this._analyser = null;
    this._audioFrame = null;
    this._onAudioUpdate = ({ audioEnabled } = {}) => {
      if (!this._meeting) return;
      this._muted = audioEnabled !== true;
      if (this._deafened && audioEnabled)
        void this._meeting.self?.disableAudio?.();
      this._setGameAudioDucked(audioEnabled === true);
      this._emit();
    };
    this._onActiveSpeaker = ({ peerId } = {}) => {
      if (!this._meeting || typeof peerId !== "string") return;
      if (this._speakerTimer !== null) this.cancelSchedule(this._speakerTimer);
      this._talkingPeerId = peerId;
      this._speakerTimer = this.schedule(() => {
        this._speakerTimer = null;
        this._talkingPeerId = null;
        this._emit();
      }, 900);
      this._emit();
    };
    this._onParticipantJoined = (participant) =>
      this._trackParticipant(participant);
    this._onParticipantLeft = (participant) => {
      this._untrackParticipant(participant);
      if (participant?.id === this._talkingPeerId) {
        if (this._speakerTimer !== null)
          this.cancelSchedule(this._speakerTimer);
        this._speakerTimer = null;
        this._talkingPeerId = null;
        this._emit();
      }
    };
    this._onRoomLeft = () => {
      if (!this._meeting) return;
      const meeting = this._meeting;
      this._meeting = null;
      this._generation += 1;
      this._disposeMeeting(meeting);
      this._restoreGameAudio();
      this._reset("idle");
      this._emit();
    };
  }

  get status() {
    return this._status;
  }
  get joined() {
    return this._status === "joined";
  }
  get muted() {
    return this._muted;
  }
  get deafened() {
    return this._deafened;
  }
  get talkingPeerId() {
    return this._talkingPeerId;
  }
  get localTalking() {
    return this._localTalking;
  }
  get errorText() {
    return this._errorText;
  }

  _emit() {
    this.onChange(this.snapshot());
  }

  snapshot() {
    return {
      status: this._status,
      joined: this.joined,
      muted: this._muted,
      deafened: this._deafened,
      talkingPeerId: this._talkingPeerId,
      localTalking: this._localTalking,
      errorText: this._errorText,
    };
  }

  async join() {
    if (this._status === "connecting" || this.joined) return false;
    if (typeof this.request !== "function")
      return this._fail("voice_unavailable");
    const code = this.getCode();
    if (typeof code !== "string" || !/^[A-HJ-NP-Z2-9]{6}$/.test(code))
      return this._fail("invalid_room");
    const generation = ++this._generation;
    this._status = "connecting";
    this._errorText = "";
    this._emit();
    let result;
    try {
      result = await this.request(`/api/rooms/${code}/voice`, {
        method: "POST",
      });
    } catch {
      return this._fail("network", generation);
    }
    if (generation !== this._generation) return false;
    if (!result?.ok || !validTokenData(result.data))
      return this._fail(
        result?.ok ? "invalid_response" : result?.error,
        generation,
      );
    const Client = this.sdk();
    if (typeof Client?.init !== "function")
      return this._fail("voice_unavailable", generation);
    this._gameAudio = this.getAudio?.();
    this._setGameAudioDucked(true);
    let meeting;
    try {
      meeting = await Client.init({
        authToken: result.data.authToken,
        defaults: {
          audio: true,
          video: false,
          mediaConfiguration: {
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
            },
          },
        },
      });
      if (generation !== this._generation) {
        this._stopTracks(meeting);
        await meeting?.leave?.();
        return false;
      }
      this._meeting = meeting;
      this._attach(meeting);
      await meeting.join?.();
    } catch (error) {
      this._meeting = null;
      this._disposeMeeting(meeting);
      try {
        await meeting?.leave?.();
      } catch {
        /* Safe UI error owns cleanup. */
      }
      return this._fail(error, generation);
    }
    if (generation !== this._generation || this._meeting !== meeting)
      return false;
    this._status = "joined";
    this._muted = meeting.self?.audioEnabled !== true;
    this._deafened = false;
    this._mutedBeforeDeafen = false;
    this._applyRemoteAudio();
    this._syncGameAudioDuck();
    this._startLocalAnalyser(meeting.self?.audioTrack);
    this._scheduleExpiry(result.data.expiresAt);
    this._emit();
    return true;
  }

  _fail(error, generation = this._generation) {
    if (generation !== this._generation) return false;
    this._status = "error";
    this._errorText = safeError(error);
    this._restoreGameAudio();
    this._emit();
    return false;
  }

  _setGameAudioDucked(ducked) {
    if (this._gameAudioDucked === ducked) return;
    const audio = this._gameAudio;
    if (!audio || typeof audio.setDucked !== "function") return;
    try {
      audio.setDucked(ducked);
      this._gameAudioDucked = ducked;
    } catch {
      /* Audio output must not break microphone controls. */
    }
  }

  _syncGameAudioDuck() {
    this._setGameAudioDucked(this._meeting?.self?.audioEnabled === true);
  }

  _restoreGameAudio() {
    const audio = this._gameAudio;
    this._gameAudio = null;
    if (!this._gameAudioDucked) return;
    this._gameAudioDucked = false;
    try {
      audio?.setDucked?.(false);
    } catch {
      /* Already disposed. */
    }
  }

  _attach(meeting) {
    meeting.self?.on?.("audioUpdate", this._onAudioUpdate);
    meeting.self?.on?.("roomLeft", this._onRoomLeft);
    meeting.participants?.on?.("activeSpeaker", this._onActiveSpeaker);
    meeting.participants?.on?.("participantJoined", this._onParticipantJoined);
    meeting.participants?.on?.("participantLeft", this._onParticipantLeft);
    for (const participant of meeting.participants?.joined?.values?.() || [])
      this._trackParticipant(participant);
  }

  _trackParticipant(participant) {
    if (!participant || this._remoteListeners.has(participant)) return;
    const handler = () => this._applyRemoteAudio();
    participant.on?.("audioUpdate", handler);
    this._remoteListeners.set(participant, handler);
    this._applyRemoteAudio();
  }

  _untrackParticipant(participant) {
    const handler = this._remoteListeners.get(participant);
    if (!handler) return;
    participant.off?.("audioUpdate", handler);
    this._remoteListeners.delete(participant);
  }

  _applyRemoteAudio() {
    const joined = this._meeting?.participants?.joined;
    if (!joined?.values) return;
    for (const participant of joined.values()) {
      if (participant.audioTrack)
        participant.audioTrack.enabled =
          !this._deafened && participant.audioEnabled !== false;
    }
  }

  async setMuted(muted) {
    if (!this._meeting || typeof muted !== "boolean") return false;
    try {
      if (muted) await this._meeting.self?.disableAudio?.();
      else if (!this._deafened) await this._meeting.self?.enableAudio?.();
      this._muted = muted || this._deafened;
      this._syncGameAudioDuck();
      this._emit();
      return true;
    } catch {
      this._errorText = "MICROPHONE CONTROL UNAVAILABLE";
      this._emit();
      return false;
    }
  }

  async setDeafened(deafened) {
    if (
      !this._meeting ||
      typeof deafened !== "boolean" ||
      deafened === this._deafened
    )
      return false;
    if (deafened) {
      const wasMuted = this._muted;
      this._mutedBeforeDeafen = wasMuted;
      this._deafened = true;
      this._applyRemoteAudio();
      if (!(await this.setMuted(true))) {
        this._deafened = false;
        this._muted = wasMuted;
        this._applyRemoteAudio();
        this._syncGameAudioDuck();
        this._emit();
        return false;
      }
    } else {
      this._deafened = false;
      this._applyRemoteAudio();
      if (!this._mutedBeforeDeafen) await this.setMuted(false);
      else this._emit();
    }
    return true;
  }

  _scheduleExpiry(value) {
    const delay = Math.max(0, Date.parse(value) - Date.now() + 1000);
    this._expiryTimer = this.schedule(
      () => {
        this._expiryTimer = null;
        void this.leave();
        this._errorText = "VOICE SESSION EXPIRED · REJOIN MIC";
        this._emit();
      },
      Math.min(delay, 2_147_000_000),
    );
  }

  _startLocalAnalyser(track) {
    if (
      !track ||
      track.readyState === "ended" ||
      typeof globalThis.AudioContext !== "function"
    )
      return;
    try {
      const context = new globalThis.AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.4;
      const source = context.createMediaStreamSource(new MediaStream([track]));
      source.connect(analyser);
      this._audioContext = context;
      this._audioSource = source;
      this._analyser = analyser;
      void context.resume?.().catch(() => {});
      const samples = new Uint8Array(analyser.fftSize);
      const measure = () => {
        if (this._analyser !== analyser) return;
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          const centered = (sample - 128) / 128;
          sum += centered * centered;
        }
        const talking =
          !this._muted &&
          !this._deafened &&
          Math.sqrt(sum / samples.length) > 0.035;
        if (talking !== this._localTalking) {
          this._localTalking = talking;
          this._emit();
        }
        this._audioFrame = globalThis.requestAnimationFrame?.(measure);
      };
      this._audioFrame = globalThis.requestAnimationFrame?.(measure);
    } catch {
      this._stopLocalAnalyser();
    }
  }

  _stopLocalAnalyser() {
    if (this._audioFrame !== null)
      globalThis.cancelAnimationFrame?.(this._audioFrame);
    this._audioFrame = null;
    try {
      this._audioSource?.disconnect?.();
    } catch {
      /* Already disconnected. */
    }
    try {
      void this._audioContext?.close?.().catch(() => {});
    } catch {
      /* Already closed. */
    }
    this._audioSource = null;
    this._audioContext = null;
    this._analyser = null;
    this._localTalking = false;
  }

  _stopTracks(meeting) {
    const self = meeting?.self;
    const tracks = new Set([
      self?.audioTrack,
      self?.rawAudioTrack,
      self?.videoTrack,
      self?.rawVideoTrack,
    ]);
    for (const track of tracks) {
      try {
        track?.stop?.();
      } catch {
        /* The SDK may already own cleanup. */
      }
    }
    for (const tracks of Object.values(self?.screenShareTracks || {})) {
      try {
        tracks?.stop?.();
      } catch {
        /* No screenshare is requested by the audio preset. */
      }
    }
  }

  _disposeMeeting(meeting) {
    meeting?.self?.off?.("audioUpdate", this._onAudioUpdate);
    meeting?.self?.off?.("roomLeft", this._onRoomLeft);
    meeting?.participants?.off?.("activeSpeaker", this._onActiveSpeaker);
    meeting?.participants?.off?.(
      "participantJoined",
      this._onParticipantJoined,
    );
    meeting?.participants?.off?.("participantLeft", this._onParticipantLeft);
    for (const participant of this._remoteListeners.keys())
      this._untrackParticipant(participant);
    this._stopLocalAnalyser();
    this._stopTracks(meeting);
  }

  _reset(status) {
    this._status = status;
    this._muted = false;
    this._deafened = false;
    this._mutedBeforeDeafen = false;
    this._talkingPeerId = null;
    if (this._speakerTimer !== null) this.cancelSchedule(this._speakerTimer);
    if (this._expiryTimer !== null) this.cancelSchedule(this._expiryTimer);
    this._speakerTimer = null;
    this._expiryTimer = null;
  }

  async leave() {
    const meeting = this._meeting;
    this._meeting = null;
    this._generation += 1;
    this._disposeMeeting(meeting);
    this._restoreGameAudio();
    this._reset("idle");
    this._errorText = "";
    this._emit();
    if (!meeting) return false;
    try {
      await meeting.leave?.();
    } catch {
      /* Tracks are already stopped. */
    }
    return true;
  }
}


export { WebRtcVoiceController } from "./voice-webrtc.js";
