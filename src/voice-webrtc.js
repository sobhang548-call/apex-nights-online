// Self-hosted room voice: media stays peer-to-peer; the room socket carries signaling only.
export class WebRtcVoiceController {
  constructor(options = {}) {
    this.signal = options.signal || (() => false);
    this.getPlayerId = options.getPlayerId || (() => null);
    this.getPlayers = options.getPlayers || (() => []);
    this.onChange = options.onChange || (() => {});
    this.status = "idle";
    this.joined = false;
    this.muted = false;
    this.deafened = false;
    this.localTalking = false;
    this.talkingPeerId = null;
    this.errorText = "";
    this.stream = null;
    this.peers = new Map();
    this.audio = new Map();
  }

  snapshot() {
    return {
      status: this.status,
      joined: this.joined,
      muted: this.muted,
      deafened: this.deafened,
      localTalking: this.localTalking,
      talkingPeerId: this.talkingPeerId,
      errorText: this.errorText,
    };
  }
  _emit() { this.onChange(this.snapshot()); }

  async join() {
    if (this.joined || this.status === "connecting") return this.joined;
    this.status = "connecting"; this.errorText = ""; this._emit();
    try {
      if (!globalThis.navigator?.mediaDevices?.getUserMedia)
        throw new Error("microphone_unavailable");
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      this.joined = true; this.status = "connected";
      this.syncPeers(this.getPlayers()); this._emit();
      return true;
    } catch (error) {
      this.status = "error";
      this.errorText = error?.name === "NotAllowedError" ? "MICROPHONE PERMISSION DENIED" : "MICROPHONE UNAVAILABLE";
      this._emit(); return false;
    }
  }

  syncPeers(players = []) {
    if (!this.joined) return;
    const self = this.getPlayerId();
    const ids = new Set(players.map((p) => p.id).filter((id) => id && id !== self));
    for (const id of ids) {
      if (!this.peers.has(id)) {
        const pc = this._createPeer(id);
        if (String(self) < String(id)) void this._offer(id, pc);
      }
    }
    for (const id of this.peers.keys()) if (!ids.has(id)) this._removePeer(id);
  }

  _createPeer(id) {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:global.stun.twilio.com:3478" }],
    });
    const entry = { pc, pending: [] };
    this.peers.set(id, entry);
    for (const track of this.stream?.getTracks?.() || []) pc.addTrack(track, this.stream);
    pc.onicecandidate = (event) => {
      if (event.candidate) this.signal(id, { type: "ice", candidate: event.candidate.toJSON?.() || event.candidate });
    };
    pc.ontrack = (event) => this._attachAudio(id, event.streams[0]);
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) this._removePeer(id);
    };
    return pc;
  }
  async _offer(id, pc) {
    try {
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      this.signal(id, { type: "offer", sdp: pc.localDescription.sdp });
    } catch { this._removePeer(id); }
  }
  async handleSignal(from, signal) {
    if (!this.joined || !from || !signal) return;
    let entry = this.peers.get(from);
    if (!entry) entry = { pc: this._createPeer(from), pending: [] };
    const pc = entry.pc;
    try {
      if (signal.type === "offer") {
        await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
        const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
        this.signal(from, { type: "answer", sdp: pc.localDescription.sdp });
      } else if (signal.type === "answer") {
        await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      } else if (signal.type === "ice" && signal.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate);
        else entry.pending.push(signal.candidate);
      }
      if (pc.remoteDescription && entry.pending.length) {
        for (const candidate of entry.pending.splice(0)) await pc.addIceCandidate(candidate);
      }
    } catch { /* A peer can disappear while ICE is negotiating. */ }
  }
  _attachAudio(id, stream) {
    let audio = this.audio.get(id);
    if (!audio) {
      audio = document.createElement("audio"); audio.autoplay = true; audio.playsInline = true;
      audio.dataset.voicePeer = id; audio.hidden = true; document.body.append(audio); this.audio.set(id, audio);
    }
    audio.srcObject = stream; audio.muted = this.deafened;
    void audio.play?.().catch(() => {});
  }
  setMuted(value) { this.muted = !!value; for (const track of this.stream?.getAudioTracks?.() || []) track.enabled = !this.muted; this._emit(); return true; }
  setDeafened(value) { this.deafened = !!value; for (const audio of this.audio.values()) audio.muted = this.deafened; this._emit(); return true; }
  set muted(value) { this._muted = !!value; }
  get muted() { return this._muted; }
  set deafened(value) { this._deafened = !!value; }
  get deafened() { return this._deafened; }
  _removePeer(id) { const entry = this.peers.get(id); if (!entry) return; try { entry.pc.close(); } catch {} this.peers.delete(id); const audio = this.audio.get(id); audio?.remove(); this.audio.delete(id); }
  async leave() {
    for (const id of [...this.peers.keys()]) this._removePeer(id);
    for (const track of this.stream?.getTracks?.() || []) track.stop(); this.stream = null;
    this.joined = false; this.status = "idle"; this.muted = false; this.deafened = false; this._emit(); return true;
  }
  dispose() { return this.leave(); }
}
