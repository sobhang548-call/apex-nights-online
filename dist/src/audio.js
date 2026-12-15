// Fully synthesized audio — engine, tyres, wind and UI. No assets needed.
// One AudioContext, one weather bed, and up to four engine "voices": split-screen
// drivers each get their own so nobody rides in silence.
const MAX_VOICES = 4;
const VOICE_DUCK_GAIN = 0.2;

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.volume = 0.7;
    this._ducked = false;
    this._suspended = false;
    this.categories = { music: 0.65, engine: 0.8, effects: 0.85, weather: 0.7 };
    this.noiseBuffer = null;
    this.nodes = null;
    this.voices = [];
    this.weatherNodes = null;
    this.menuAudio = null;
    this.menuSource = null;
  }

  init() {
    if (this.ready) {
      this.ctx?.resume?.();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this._outputGain();
    this.master.connect(ctx.destination);
    this.buses = {};
    for (const name of ["music", "engine", "effects", "weather"]) {
      const bus = ctx.createGain();
      bus.gain.value = this.categories[name];
      bus.connect(this.master);
      this.buses[name] = bus;
    }

    // Route the supplied start-menu track through the music bus so the existing
    // volume, mute, voice-ducking, and tower/garage suspension controls continue
    // to apply. Test doubles and older browsers retain the procedural fallback.
    try {
      if (
        typeof Audio === "function" &&
        typeof ctx.createMediaElementSource === "function"
      ) {
        this.menuAudio = new Audio("/assets/apex-nights-background.mp3");
        this.menuAudio.loop = true;
        this.menuAudio.preload = "auto";
        this.menuSource = ctx.createMediaElementSource(this.menuAudio);
        this.menuSource.connect(this.buses.music);
      }
    } catch {
      this.menuAudio = null;
      this.menuSource = null;
    }

    this.noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    this.weatherNodes = this._buildWeather();
    this.voices = [this._buildVoice()];
    this.nodes = this.voices[0];
    this.ready = true;
    this.ctx.resume?.();
  }

  _loopNoise() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    return src;
  }

  _buildVoice() {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 1;
    out.connect(this.buses.engine);

    const engineGain = ctx.createGain();
    engineGain.gain.value = 0;
    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = "lowpass";
    engineFilter.frequency.value = 700;
    engineFilter.Q.value = 1.1;
    engineFilter.connect(engineGain);
    engineGain.connect(out);

    const oscA = ctx.createOscillator();
    oscA.type = "sawtooth";
    oscA.frequency.value = 60;
    const oscB = ctx.createOscillator();
    oscB.type = "square";
    oscB.frequency.value = 30;
    oscB.detune.value = 4;
    const oscSub = ctx.createOscillator();
    oscSub.type = "sine";
    oscSub.frequency.value = 24;
    const gA = ctx.createGain();
    gA.gain.value = 0.5;
    const gB = ctx.createGain();
    gB.gain.value = 0.22;
    const gS = ctx.createGain();
    gS.gain.value = 0.5;
    oscA.connect(gA);
    oscB.connect(gB);
    oscSub.connect(gS);
    gA.connect(engineFilter);
    gB.connect(engineFilter);
    gS.connect(engineFilter);

    // Intake / turbo whoosh
    const intake = this._loopNoise();
    const intakeFilter = ctx.createBiquadFilter();
    intakeFilter.type = "bandpass";
    intakeFilter.frequency.value = 850;
    intakeFilter.Q.value = 0.7;
    const intakeGain = ctx.createGain();
    intakeGain.gain.value = 0;
    intake.connect(intakeFilter);
    intakeFilter.connect(intakeGain);
    intakeGain.connect(out);

    // Tyre squeal
    const tyre = this._loopNoise();
    const tyreFilter = ctx.createBiquadFilter();
    tyreFilter.type = "bandpass";
    tyreFilter.frequency.value = 1850;
    tyreFilter.Q.value = 7;
    const tyreGain = ctx.createGain();
    tyreGain.gain.value = 0;
    tyre.connect(tyreFilter);
    tyreFilter.connect(tyreGain);
    tyreGain.connect(out);

    // Wind
    const wind = this._loopNoise();
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "lowpass";
    windFilter.frequency.value = 520;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    wind.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(out);

    // Nitrous
    const nos = this._loopNoise();
    const nosFilter = ctx.createBiquadFilter();
    nosFilter.type = "highpass";
    nosFilter.frequency.value = 2600;
    const nosGain = ctx.createGain();
    nosGain.gain.value = 0;
    nos.connect(nosFilter);
    nosFilter.connect(nosGain);
    nosGain.connect(out);

    oscA.start();
    oscB.start();
    oscSub.start();
    intake.start();
    tyre.start();
    wind.start();
    nos.start();

    return {
      oscA,
      oscB,
      oscSub,
      engineFilter,
      engineGain,
      gS,
      intakeFilter,
      intakeGain,
      tyreFilter,
      tyreGain,
      windFilter,
      windGain,
      nosGain,
      out,
    };
  }

  _buildWeather() {
    const ctx = this.ctx;
    // Weather is the world, not a car: one hiss bed for the whole session.
    const weather = this._loopNoise();
    const weatherFilter = ctx.createBiquadFilter();
    weatherFilter.type = "bandpass";
    weatherFilter.frequency.value = 1500;
    weatherFilter.Q.value = 0.45;
    const weatherGain = ctx.createGain();
    weatherGain.gain.value = 0;
    weather.connect(weatherFilter);
    weatherFilter.connect(weatherGain);
    weatherGain.connect(this.buses.weather);
    weather.start();
    return { weatherFilter, weatherGain, weather };
  }

  // Split cars share the mix: the more drivers, the quieter each engine.
  _applyMix() {
    if (!this.ready) return;
    const level = 1 / Math.pow(this.voices.length, 0.8);
    const t = this.ctx.currentTime;
    for (const v of this.voices) v.out.gain.setTargetAtTime(level, t, 0.15);
  }

  ensureVoices(count) {
    if (!this.ready) return;
    const want = Math.max(1, Math.min(MAX_VOICES, count | 0));
    while (this.voices.length < want) this.voices.push(this._buildVoice());
    this._applyMix();
  }

  // Drop back to `count` voices, fading the spares out so no engine keeps
  // droning after its car leaves the session.
  releaseVoices(count = 1) {
    if (!this.ready) return;
    const keep = Math.max(1, Math.min(MAX_VOICES, count | 0));
    const t = this.ctx.currentTime;
    while (this.voices.length > keep) {
      const v = this.voices.pop();
      for (const g of [
        v.engineGain,
        v.intakeGain,
        v.tyreGain,
        v.windGain,
        v.nosGain,
      ]) {
        g.gain.cancelScheduledValues(t);
        g.gain.setTargetAtTime(0, t, 0.08);
      }
      v.out.gain.setTargetAtTime(0.0001, t, 0.2);
      const dying = v;
      setTimeout(() => {
        try {
          dying.oscA.stop();
          dying.oscB.stop();
          dying.oscSub.stop();
          dying.intakeGain.disconnect();
          dying.tyreGain.disconnect();
          dying.windGain.disconnect();
          dying.nosGain.disconnect();
          dying.engineGain.disconnect();
          dying.out.disconnect();
        } catch {
          /* already torn down */
        }
      }, 900);
    }
    this.nodes = this.voices[0];
    this._applyMix();
  }

  // Handle for one driver's engine: the vehicle keeps calling plain
  // audio.shift()/crash() and gets its own voice.
  forVoice(index) {
    const self = this;
    const i = index | 0;
    return {
      update: (dt, state) => self.update(dt, state, i),
      setWeather: (type, intensity, active) =>
        self.setWeather(type, intensity, active),
      shift: () => self.shift(i),
      deny: () => self.deny(i),
      pop: () => self.pop(i),
      crash: (v) => self.crash(v, i),
      boostStart: () => self.boostStart(i),
      ui: () => self.ui(),
      hover: () => self.hover(),
    };
  }

  _bus(voice) {
    const v = this.voices[voice];
    return v ? v.out : this.master;
  }

  _outputGain() {
    return (
      this.volume *
      (this._ducked ? VOICE_DUCK_GAIN : 1) *
      (this._suspended ? 0 : 1)
    );
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(
        this._outputGain(),
        this.ctx.currentTime,
        0.05,
      );
    }
  }

  setCategory(name, value) {
    if (!Object.hasOwn(this.categories, name)) return;
    this.categories[name] = Math.max(0, Math.min(1, value));
    if (this.buses?.[name] && this.ctx) {
      this.buses[name].gain.setTargetAtTime(
        this.categories[name],
        this.ctx.currentTime,
        0.05,
      );
    }
  }

  applySettings(settings = {}) {
    if (Number.isFinite(settings.volume)) this.setVolume(settings.volume / 100);
    for (const name of ["music", "engine", "effects", "weather"]) {
      if (Number.isFinite(settings[name]))
        this.setCategory(name, settings[name] / 100);
    }
  }

  setSuspended(suspended) {
    const next = suspended === true;
    if (next === this._suspended) return;
    this._suspended = next;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(
        this._outputGain(),
        this.ctx.currentTime,
        0.03,
      );
    }
  }

  // Keep synthesized game output out of the live microphone without changing
  // the player's volume setting or the SDK's independent remote-voice tracks.
  setDucked(ducked) {
    const next = ducked === true;
    if (next === this._ducked) return;
    this._ducked = next;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(
        this._outputGain(),
        this.ctx.currentTime,
        0.05,
      );
    }
  }

  update(dt, state, voiceIndex = 0) {
    if (!this.ready) return;
    if (!this.voices[voiceIndex]) this.ensureVoices(voiceIndex + 1);
    const n = this.voices[voiceIndex];
    if (!n) return;
    const t = this.ctx.currentTime;
    const {
      rpm = 900,
      throttle = 0,
      speed = 0,
      slip = 0,
      boosting = false,
      gear = 1,
      active = true,
    } = state;
    const rev = Math.min(1, rpm / 7600);
    const f = 42 + rev * 158 + (gear - 1) * 2;
    n.oscA.frequency.setTargetAtTime(f, t, 0.03);
    n.oscB.frequency.setTargetAtTime(f * 0.5, t, 0.03);
    n.oscSub.frequency.setTargetAtTime(f * 0.25, t, 0.03);
    n.engineFilter.frequency.setTargetAtTime(
      280 + rev * 1500 + throttle * 900,
      t,
      0.04,
    );
    const load = active ? 0.3 + throttle * 0.7 : 0.18;
    n.engineGain.gain.setTargetAtTime(
      0.115 * load * (0.4 + rev * 0.6),
      t,
      0.06,
    );
    n.intakeGain.gain.setTargetAtTime(
      0.02 + throttle * 0.055 * (0.3 + rev),
      t,
      0.08,
    );
    n.intakeFilter.frequency.setTargetAtTime(700 + rev * 1600, t, 0.08);

    const sq = Math.min(1, slip);
    n.tyreGain.gain.setTargetAtTime(active ? sq * 0.115 : 0, t, 0.05);
    n.tyreFilter.frequency.setTargetAtTime(1500 + sq * 900, t, 0.1);

    const windAmt = Math.min(1, speed / 90);
    n.windGain.gain.setTargetAtTime(
      active ? Math.pow(windAmt, 2) * 0.13 : 0,
      t,
      0.1,
    );
    n.windFilter.frequency.setTargetAtTime(380 + windAmt * 900, t, 0.1);

    n.nosGain.gain.setTargetAtTime(boosting ? 0.06 : 0, t, 0.08);
  }

  setWeather(type, intensity, active = true) {
    if (!this.ready || !this.weatherNodes) return;
    const n = this.weatherNodes;
    const rain = active && type === "rain" ? intensity : 0;
    const snow = active && type === "snow" ? intensity : 0;
    const wet = rain > snow;
    const gain = Math.round((rain * 0.1 + snow * 0.03) * 2000) / 2000;
    const freq = wet ? 1500 : 480;
    const q = wet ? 0.45 : 0.25;
    // The weather layer calls this every frame, but intensity moves over
    // minutes. Re-issuing the same ramp restarts it from where it already is,
    // so only a moved target is worth scheduling.
    if (gain === this._wGain && freq === this._wFreq && q === this._wQ) return;
    this._wGain = gain;
    this._wFreq = freq;
    this._wQ = q;
    const t = this.ctx.currentTime;
    n.weatherGain.gain.setTargetAtTime(gain, t, 0.8);
    n.weatherFilter.frequency.setTargetAtTime(freq, t, 0.8);
    n.weatherFilter.Q.setTargetAtTime(q, t, 0.8);
  }

  // ── menu music: uploaded start-menu track, with procedural fallback ──
  startMenuMusic() {
    if (this.menuAudio) {
      this.menuAudio.play().catch(() => {});
      return;
    }
    if (!this.ready || this.menuNodes) return;
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.connect(this.master);
    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.value = 2400;
    tone.Q.value = 0.5;
    tone.connect(out);

    this.menuNodes = { out, tone, nextBar: ctx.currentTime + 0.2, bar: 0 };
    out.gain.setTargetAtTime(0.55, ctx.currentTime + 0.05, 1.2);

    if (this._menuTimer) clearInterval(this._menuTimer);
    this._menuTimer = setInterval(() => this._scheduleMenu(), 220);
    this._scheduleMenu();
  }

  stopMenuMusic() {
    if (this.menuAudio) {
      this.menuAudio.pause();
      try {
        this.menuAudio.currentTime = 0;
      } catch {
        /* media not ready */
      }
      return;
    }
    if (!this.menuNodes) return;
    const ctx = this.ctx;
    const m = this.menuNodes;
    if (this._menuTimer) {
      clearInterval(this._menuTimer);
      this._menuTimer = 0;
    }
    this.menuNodes = null;
    if (!ctx) return;
    m.out.gain.cancelScheduledValues(ctx.currentTime);
    m.out.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.3);
    setTimeout(() => {
      try {
        m.out.disconnect();
        m.tone.disconnect();
      } catch {
        /* disposed */
      }
    }, 1200);
  }

  _scheduleMenu() {
    const m = this.menuNodes;
    if (!m || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (m.nextBar < now - 1.5) m.nextBar = now + 0.1;
    while (m.nextBar < now + 1.4) {
      this._menuBar(m.nextBar, m.bar++);
      m.nextBar += 2.6;
    }
  }

  _menuBar(t0, index) {
    const chords = [
      [220.0, 261.63, 329.63, 110.0], // Am
      [174.61, 220.0, 261.63, 87.31], // F
      [261.63, 329.63, 392.0, 130.81], // C
      [196.0, 246.94, 293.66, 98.0], // G
    ];
    const chord = chords[index % chords.length];
    const bar = 2.6;
    const m = this.menuNodes;
    if (!m) return;
    const ctx = this.ctx;

    // pad voices
    for (let i = 0; i < 3; i++) {
      for (const detune of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.value = chord[i];
        osc.detune.value = detune;
        const g = ctx.createGain();
        const peak = 0.017;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + 0.9);
        g.gain.setValueAtTime(peak, t0 + bar - 0.6);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + bar);
        osc.connect(g);
        g.connect(m.tone);
        osc.start(t0);
        osc.stop(t0 + bar + 0.05);
      }
    }
    // bass pulse
    const bass = ctx.createOscillator();
    bass.type = "sine";
    bass.frequency.value = chord[3];
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.0001, t0);
    bg.gain.linearRampToValueAtTime(0.055, t0 + 0.06);
    bg.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.1);
    bass.connect(bg);
    bg.connect(m.tone);
    bass.start(t0);
    bass.stop(t0 + 1.15);

    // arpeggio
    const pattern = [0, 1, 2, 1, 0, 2, 1, 2];
    const step = bar / pattern.length;
    for (let i = 0; i < pattern.length; i++) {
      const f = chord[pattern[i]] * 2;
      const at = t0 + i * step;
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.02, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      osc.connect(g);
      g.connect(m.tone);
      osc.start(at);
      osc.stop(at + 0.5);
    }

    // airy top note every other bar
    if (index % 2 === 0) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = chord[1] * 4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0 + bar * 0.55);
      g.gain.linearRampToValueAtTime(0.012, t0 + bar * 0.62);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + bar * 0.98);
      osc.connect(g);
      g.connect(m.tone);
      osc.start(t0 + bar * 0.5);
      osc.stop(t0 + bar);
    }
  }

  _now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  _tone(freq, dur, type = "sine", gain = 0.08, when = 0, slide = 0, voice = 0) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t0 = this._now() + when;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide)
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, freq + slide),
        t0 + dur,
      );
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(this._bus(voice));
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  _noiseBurst(dur, freq, q, gain, type = "bandpass", when = 0, voice = 0) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t0 = this._now() + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this._bus(voice));
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  ui() {
    this._tone(620, 0.05, "square", 0.025);
  }
  hover() {
    this._tone(400, 0.03, "sine", 0.012);
  }
  shift(voice = 0) {
    this._noiseBurst(0.08, 3200, 1.2, 0.035, "bandpass", 0, voice);
    this._tone(120, 0.06, "square", 0.02, 0, 0, voice);
  }
  pop(voice = 0) {
    this._noiseBurst(0.06, 900, 0.8, 0.07, "bandpass", 0, voice);
    this._tone(90, 0.1, "sawtooth", 0.05, 0, -40, voice);
  }
  crash(intensity = 1, voice = 0) {
    const v = Math.min(1.4, intensity);
    this._noiseBurst(0.28, 480, 0.6, 0.22 * v, "lowpass", 0, voice);
    this._noiseBurst(0.1, 2600, 0.8, 0.1 * v, "highpass", 0, voice);
    this._tone(58, 0.3, "sine", 0.18 * v, 0, -24, voice);
  }
  cash() {
    this._tone(880, 0.09, "triangle", 0.05, 0.0);
    this._tone(1174, 0.09, "triangle", 0.05, 0.07);
    this._tone(1568, 0.16, "triangle", 0.045, 0.14);
  }
  buy() {
    this._tone(523, 0.08, "triangle", 0.05, 0);
    this._tone(784, 0.14, "triangle", 0.05, 0.08);
  }
  unlock() {
    [523, 659, 784, 1046].forEach((f, i) =>
      this._tone(f, 0.22, "triangle", 0.05, i * 0.11),
    );
  }
  countdown(final = false) {
    this._tone(final ? 1320 : 660, final ? 0.5 : 0.14, "square", 0.06);
    if (final) this._noiseBurst(0.5, 1600, 0.6, 0.06, "bandpass");
  }
  boostStart(voice = 0) {
    this._noiseBurst(0.55, 3800, 0.8, 0.1, "highpass", 0, voice);
    this._tone(180, 0.4, "sawtooth", 0.03, 0, 120, voice);
  }
  finish() {
    [784, 988, 1175, 1568].forEach((f, i) =>
      this._tone(f, 0.4, "triangle", 0.055, i * 0.13),
    );
  }
  deny(voice = 0) {
    this._tone(160, 0.16, "sawtooth", 0.04, 0, 0, voice);
  }
  traitUnlock() {
    this._tone(660, 0.1, "sine", 0.03);
    this._tone(990, 0.2, "sine", 0.03, 0.1);
  }
}
