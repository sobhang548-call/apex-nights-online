// HUD and map presentation: translates game state into DOM, SVG, and canvas UI;
// it does not decide gameplay rules or mutate career data.
import {
  formatMoney,
  formatTime,
  formatClock,
  formatDistance,
  phaseFor,
  clamp,
  ordinal,
} from "../util.js";
import {
  ROAD_LINES,
  ROAD_WIDTH,
  RING,
  RACES,
  RACE_BY_ID,
  GARAGE,
  DEALER,
  LANDMARKS,
  CAR_BY_ID,
  COAST_BRIDGES,
  SPEED_TRAPS,
  DRIFT_ZONES,
  AVENUES,
  GREEN_CELLS,
} from "../data.js";

const $ = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";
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

export class Hud {
  constructor() {
    this.root = $("hud");
    this.money = $("moneyValue");
    this.clockValue = $("clockValue");
    this.clockPhase = $("clockPhase");
    this.clockFill = $("clockFill");
    this.clockMark = $("clockMark");
    this.weatherPill = $("weatherPill");
    this.objectiveName = $("objectiveName");
    this.objectiveDist = $("objectiveDist");
    this.speedValue = $("speedValue");
    this.gearValue = $("gearValue");
    this.gearLabel = $("gearLabel");
    this.rpmFill = $("rpmFill");
    this.rpmBar = this.rpmFill ? this.rpmFill.parentElement : null;
    this.shiftHint = $("shiftHint");
    this.nitroFill = $("nitroFill");
    this.fuelFill = $("fuelFill");
    this.fuelWrap = $("fuelWrap");
    this.damageCard = $("damageCard");
    this.damageLabel = this.damageCard
      ? this.damageCard.querySelector(".card-label")
      : null;
    this.damageFill = $("damageFill");
    this.damageValue = $("damageValue");
    this._lastDamage = -1;
    this.gaugeArc = $("gaugeArc");
    this.needle = $("gaugeNeedle");
    this.gaugeTicks = $("gaugeTicks");
    this.speedlines = $("speedlines");
    this.paintSpeedlines();
    this.prompt = $("prompt");
    this.promptText = $("promptText");
    this.challenge = $("challengeHud");
    this.challengeTitle = $("challengeTitle");
    this.challengeScore = $("challengeScore");
    this.challengeTarget = $("challengeTarget");
    this.challengeFill = $("challengeFill");
    this.challengeHint = $("challengeHint");
    this.driftHud = $("driftHud");
    this.driftPoints = $("driftPoints");
    this.driftMult = $("driftMult");
    this.driftSub = $("driftSub");
    this._lastDriftMult = 0;
    this.raceHud = $("raceHud");
    this.racePos = $("racePos");
    this.raceTotal = $("raceTotal");
    this.raceName = $("raceName");
    this.raceLap = $("raceLap");
    this.raceTime = $("raceTime");
    this.letterbox = $("letterbox");
    this.intro = $("introOverlay");
    this.introKicker = $("introKicker");
    this.introName = $("introEventName");
    this.introLen = $("introLen");
    this.introRivals = $("introRivals");
    this.introReward = $("introReward");
    this.introTip = $("introTip");
    this.countdown = $("countdown");
    this.countdownNum = $("countdownNum");
    this.goText = $("goText");
    this.toasts = $("toasts");
    this.results = $("resultsScreen");
    this.resultPlace = $("resultPlace");
    this.resultOrd = $("resultOrd");
    this.resultKicker = $("resultKicker");
    this.resultName = $("resultName");
    this.resultTime = $("resultTime");
    this.resultPayout = $("resultPayout");
    this.resultBest = $("resultBest");
    this.resultLapRow = $("resultLapRow");
    this.resultLap = $("resultLap");
    this.resultField = $("resultField");
    this.resultFieldRows = $("resultFieldRows");
    this.resultUnlock = $("resultUnlock");
    this.resultUnlockName = $("resultUnlockName");
    this.btnRetry = $("btnResultRetry");
    this.btnContinue = $("btnResultContinue");
    this.navHud = $("navHud");
    this.navInst = $("navInst");
    this.navDest = $("navDest");
    this.navRemain = $("navRemain");
    this.navArrow = $("navArrow");

    this.arcLength = 500;
    try {
      this.arcLength = this.gaugeArc.getTotalLength() || 500;
    } catch {
      /* ignore */
    }
    this.gaugeArc.style.strokeDasharray = `${this.arcLength}`;
    this.gaugeArc.style.strokeDashoffset = `${this.arcLength}`;
    this._buildTicks();

    this._lastGear = "";
    this._lastMoney = null;
    this._lastToast = 0;
    this._promptShown = false;
  }

  _buildTicks() {
    for (let i = 0; i <= 12; i++) {
      const major = i % 2 === 0;
      const angle = -120 + (i / 12) * 240;
      const rad = (angle * Math.PI) / 180;
      const r1 = 84,
        r2 = major ? 72 : 78;
      const cx = 130,
        cy = 150;
      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", cx + Math.sin(rad) * r1);
      line.setAttribute("y1", cy - Math.cos(rad) * r1);
      line.setAttribute("x2", cx + Math.sin(rad) * r2);
      line.setAttribute("y2", cy - Math.cos(rad) * r2);
      if (major) line.setAttribute("class", "major");
      this.gaugeTicks.appendChild(line);
      if (major) {
        const text = document.createElementNS(SVG_NS, "text");
        text.setAttribute("x", cx + Math.sin(rad) * 61);
        text.setAttribute("y", cy - Math.cos(rad) * 61 + 2.5);
        text.textContent = String(i * 25);
        this.gaugeTicks.appendChild(text);
      }
    }
  }

  show() {
    this.root.classList.remove("hidden");
  }
  hide() {
    this.root.classList.add("hidden");
  }

  setMoney(value) {
    if (value === this._lastMoney) return;
    this._lastMoney = value;
    this.money.textContent = formatMoney(value);
  }

  setClock(hour) {
    this.clockValue.textContent = formatClock(hour);
    this.clockPhase.textContent = phaseFor(hour);
    const pct = ((hour % 24) / 24) * 100;
    this.clockFill.style.width = `${pct}%`;
    if (this.clockMark) this.clockMark.style.left = `${pct}%`;
  }

  setDamage(damage) {
    if (!this.damageFill) return;
    const health = Math.round(clamp(100 - (damage || 0), 0, 100));
    if (health === this._lastDamage) return;
    this._lastDamage = health;
    this.damageFill.style.width = `${health}%`;
    this.damageValue.textContent = `${health}%`;
    this.damageCard?.classList.toggle("wrecked", health < 35);
    // Zero condition is a different state, not just a deeper red: the car is
    // legally limited to limp-home speed until the garage sees it.
    const dead = health <= 0;
    this.damageCard?.classList.toggle("dead", dead);
    if (this.damageLabel)
      this.damageLabel.textContent = dead ? "LIMP MODE" : "CONDITION";
  }

  setWeather(label, type = "rain") {
    if (!this.weatherPill) return;
    if (!label) {
      this.weatherPill.classList.add("hidden");
      return;
    }
    this.weatherPill.textContent = label;
    this.weatherPill.className = `clock-weather${type === "snow" ? " snow" : ""}`;
    this.weatherPill.classList.remove("hidden");
  }

  setObjective(name, distance, sub = "") {
    const text = sub ? `${name} — ${sub}` : name;
    // Re-laying out the panel is not free and the objective rarely changes in
    // the middle of a sentence, but the distance line moves the whole time.
    if (text !== this._objText) {
      this._objText = text;
      this.objectiveName.textContent = text;
    }
    const d =
      distance == null ? "--" : `${Math.max(0, Math.round(distance))} m`;
    if (d !== this._objDist) {
      this._objDist = d;
      this.objectiveDist.textContent = d;
    }
  }

  setNav(state) {
    if (!state || !state.active) {
      if (this._navShown) {
        this.navHud.classList.add("hidden");
        this._navShown = false;
      }
      return;
    }
    if (!this._navShown) {
      this.navHud.classList.remove("hidden");
      this._navShown = true;
    }
    const inst = state.arrived ? "DESTINATION REACHED" : state.instruction;
    if (this._navInst !== inst) {
      this.navInst.textContent = inst;
      this._navInst = inst;
    }
    if (this._navDest !== state.label) {
      this.navDest.textContent = state.label;
      this._navDest = state.label;
    }
    const remain = state.arrived
      ? "STOP HERE"
      : `${formatDistance(state.remaining)} REMAINING`;
    if (this._navRemain !== remain) {
      this.navRemain.textContent = remain;
      this._navRemain = remain;
    }
    // Compared on the painted value, not the raw angle: while the car holds a
    // heading the arrow jitters by far less than a tenth of a degree, and only the
    // tenth is ever visible. 60 style writes a second became one over a 10 s coast.
    const arrowDeg = state.arrow.toFixed(1);
    if (this._navArrowDeg !== arrowDeg) {
      this._navArrowDeg = arrowDeg;
      this.navArrow.style.transform = `rotate(${arrowDeg}deg)`;
    }
    this.navHud.classList.toggle("arrived", !!state.arrived);
  }

  showPrompt(text) {
    if (this.promptText.textContent !== text)
      this.promptText.textContent = text;
    if (!this._promptShown) {
      this.prompt.classList.remove("hidden");
      this._promptShown = true;
    }
  }

  hidePrompt() {
    if (this._promptShown) {
      this.prompt.classList.add("hidden");
      this._promptShown = false;
    }
  }

  // The speed-line overlay used to be a full-screen CSS conic gradient with a
  // radial mask. The first time the car passed about 145 km/h the compositor
  // had to build that masked, rotating layer, and the GPU work for it froze
  // the frame for roughly a third of a second — a stutter every fresh profile
  // hit on its first flat-out run. Paint the same radial streaks once into a
  // small bitmap at boot, so showing the overlay is a plain texture blit.
  paintSpeedlines() {
    const el = this.speedlines;
    if (!el || typeof document === "undefined") return;
    if (typeof document.createElement !== "function") return;
    const canvas = document.createElement("canvas");
    const viewW = (typeof window !== "undefined" && window.innerWidth) || 1280;
    const viewH = (typeof window !== "undefined" && window.innerHeight) || 720;
    const w = Math.max(160, Math.round(viewW / 2));
    const h = Math.max(90, Math.round(viewH / 2));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext && canvas.getContext("2d");
    if (!ctx || typeof canvas.toDataURL !== "function") return;
    const cx = w / 2;
    const cy = h * 0.55;
    const radius = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
    // White streaks every 3.4 degrees, 0.4 degrees wide at 5% opacity.
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = Math.max(1, radius * 0.007);
    const spokes = 106;
    for (let i = 0; i < spokes; i++) {
      const angle = (i / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.sin(angle) * radius, cy - Math.cos(angle) * radius);
      ctx.stroke();
    }
    // Radial fade: clear near the middle, solid from 82% of the way out.
    ctx.globalCompositeOperation = "destination-in";
    const fade = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    fade.addColorStop(0, "rgba(0,0,0,0)");
    fade.addColorStop(0.38, "rgba(0,0,0,0)");
    fade.addColorStop(0.82, "rgba(0,0,0,1)");
    fade.addColorStop(1, "rgba(0,0,0,1)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, w, h);
    el.style.backgroundImage = `url(${canvas.toDataURL("image/png")})`;
  }

  update(dt, vehicle, opts = {}) {
    const speed = vehicle.speedKmh;
    const shown = Math.round(speed);
    if (shown !== this._lastSpeed) {
      this._lastSpeed = shown;
      this.speedValue.textContent = String(shown);
    }
    const gear = vehicle.displayGear;
    if (this.gearLabel) {
      this.gearLabel.textContent = vehicle.manual ? "GEAR" : "AUTO";
      this.gearLabel.parentElement?.classList.toggle("auto", !vehicle.manual);
    }
    if (gear !== this._lastGear) {
      this.gearValue.textContent = gear;
      this._lastGear = gear;
    }
    const redline = vehicle.redline || 7600;
    const rpm = clamp(vehicle.rpm / redline, 0, 1);
    // DOM writes are the expensive part of the HUD, so every bar is quantised
    // and only touched when the rendered value actually moves.
    const rpmPct = Math.round((0.06 + rpm * 0.94) * 200) / 2;
    if (rpmPct !== this._lastRpmPct) {
      this._lastRpmPct = rpmPct;
      this.rpmFill.style.width = `${rpmPct}%`;
    }
    this.rpmBar?.classList.toggle("hot", rpm > 0.93);
    this.gearValue.classList.toggle("shift", (vehicle.shiftFlash || 0) > 0.01);
    // A wrecked car is in limp mode: no upshift prompt while the box is locked.
    this.shiftHint?.classList.toggle(
      "on",
      !!vehicle.manual &&
        !vehicle.wrecked &&
        rpm > 0.88 &&
        speed > 14 &&
        !vehicle.shifting,
    );
    const boostRatio = Math.round(vehicle.boostRatio * 200) / 200;
    if (boostRatio !== this._lastBoostRatio) {
      this._lastBoostRatio = boostRatio;
      this.nitroFill.style.transform = `scaleY(${boostRatio})`;
    }
    this.setDamage(vehicle.damage);
    if (this.fuelFill && vehicle.fuel != null) {
      const ratio = clamp(vehicle.fuel / (vehicle.fuelCapacity || 100), 0, 1);
      const q = Math.round(ratio * 200) / 200;
      if (q !== this._lastFuelRatio) {
        this._lastFuelRatio = q;
        this.fuelFill.style.transform = `scaleY(${q})`;
      }
      this.fuelWrap?.classList.toggle("low", ratio < 0.2);
    }

    const g = clamp(speed / 320, 0, 1);
    const dash = Math.round(this.arcLength * (1 - g) * 2) / 2;
    if (dash !== this._lastDash) {
      this._lastDash = dash;
      this.gaugeArc.style.strokeDashoffset = String(dash);
    }
    const angle = Math.round((-120 + g * 240) * 2) / 2;
    if (angle !== this._lastAngle) {
      this._lastAngle = angle;
      this.needle.style.transform = `rotate(${angle}deg)`;
    }

    const lines =
      clamp((speed - 120) / 170, 0, 1) * 0.8 + (vehicle.boosting ? 0.35 : 0);
    const on = lines > 0.12;
    if (on !== this._lastLinesOn) {
      this._lastLinesOn = on;
      this.speedlines.classList.toggle("on", on);
    }
    if (on) {
      const op = Math.round(clamp(lines, 0, 1) * 100) / 100;
      if (op !== this._lastLinesOpacity) {
        this._lastLinesOpacity = op;
        this.speedlines.style.opacity = String(op);
      }
    } else if (this._lastLinesOpacity !== 0) {
      this._lastLinesOpacity = 0;
      this.speedlines.style.opacity = "0";
    }
  }

  toast(title, main, sub = "", kind = "") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`.trim();
    const t = document.createElement("div");
    t.className = "toast-title";
    t.textContent = title;
    const m = document.createElement("div");
    m.className = "toast-main";
    m.textContent = main;
    el.appendChild(t);
    el.appendChild(m);
    if (sub) {
      const s = document.createElement("div");
      s.className = "toast-sub";
      s.textContent = sub;
      el.appendChild(s);
    }
    this.toasts.appendChild(el);
    const life = kind === "unlock" ? 5200 : 3800;
    setTimeout(() => {
      el.classList.add("out");
      setTimeout(() => el.remove(), 400);
    }, life);
  }

  // ── race HUD ───────────────────────────────────────────────
  setRaceVisible(v) {
    this.raceHud.classList.toggle("visible", v);
  }

  updateRace({ position, total, lap, laps, time, name }) {
    const pos = String(position);
    if (pos !== this._racePos) {
      this._racePos = pos;
      this.racePos.textContent = pos;
    }
    const count = String(total);
    if (count !== this._raceTotal) {
      this._raceTotal = count;
      this.raceTotal.textContent = count;
    }
    if (name && name !== this._raceName) {
      this._raceName = name;
      this.raceName.textContent = name;
    }
    const lapText = `LAP ${lap}/${laps}`;
    if (lapText !== this._raceLap) {
      this._raceLap = lapText;
      this.raceLap.textContent = lapText;
    }
    if (
      this._lastRaceTime == null ||
      time < this._lastRaceTime ||
      time - this._lastRaceTime >= 0.05
    ) {
      this._lastRaceTime = time;
      this.raceTime.textContent = formatTime(time);
    }
  }

  // ── letterbox / intro / countdown ─────────────────────────
  setLetterbox(on) {
    this.letterbox.classList.toggle("active", on);
  }

  showIntro(race, distanceKm, rivals, reward) {
    this.introKicker.textContent = `${race.type.toUpperCase()} · ${race.district}`;
    this.introName.textContent = race.name;
    this.introLen.textContent = `${distanceKm.toFixed(1)} KM`;
    this.introRivals.textContent = String(rivals);
    this.introReward.textContent = `$${formatMoney(reward)}`;
    this.introTip.textContent =
      race.tip || "Win to unlock new events across the city.";
    this.intro.classList.add("show");
  }

  hideIntro() {
    this.intro.classList.remove("show");
  }

  showCountdown(value) {
    this.countdown.classList.add("active");
    this.goText.style.display = "none";
    this.countdownNum.style.display = "";
    this.countdownNum.textContent = String(value);
    this.countdownNum.classList.remove("tick");
    void this.countdownNum.offsetWidth;
    this.countdownNum.classList.add("tick");
  }

  showGo() {
    this.countdown.classList.add("active");
    this.countdownNum.style.display = "none";
    this.goText.style.display = "block";
    this.goText.style.animation = "none";
    void this.goText.offsetWidth;
    this.goText.style.animation = "";
  }

  hideCountdown() {
    this.countdown.classList.remove("active");
    this.goText.style.display = "none";
  }

  // ── free roam challenges ─────────────────────────────────
  setChallenge(title, score, target, hint = "") {
    this.challenge.classList.remove("hidden");
    this.challengeTitle.textContent = title;
    this.challengeScore.textContent = formatMoney(score);
    this.challengeTarget.textContent = `/ ${formatMoney(target)}`;
    const pct = clamp(score / target, 0, 1) * 100;
    this.challengeFill.style.width = `${pct}%`;
    this._challengeHint = hint;
  }

  hideChallenge() {
    this.challenge.classList.add("hidden");
  }

  // ── drift chain ───────────────────────────────────────────
  setDriftCombo(state) {
    if (!state) {
      this.driftHud.classList.add("hidden");
      this._lastDriftMult = 0;
      return;
    }
    this.driftHud.classList.remove("hidden");
    this.driftPoints.textContent = formatMoney(state.points);
    this.driftSub.textContent = state.sub || "KEEP IT SLIDING";
    if (state.mult !== this._lastDriftMult) {
      this.driftMult.textContent = `x${state.mult}`;
      if (state.mult > 1) {
        this.driftMult.classList.remove("pop");
        void this.driftMult.offsetWidth;
        this.driftMult.classList.add("pop");
      }
      this._lastDriftMult = state.mult;
    }
  }

  // ── results ───────────────────────────────────────────────
  showResults(data) {
    const { position, name, time, payout, best, unlockName, isRecord } = data;
    this.resultPlace.textContent = String(position);
    this.resultOrd.textContent = ordinal(position).toLowerCase();
    this.resultKicker.textContent =
      data.kicker ||
      (position === 1 ? "EVENT COMPLETE · VICTORY" : "EVENT COMPLETE");
    this.resultName.textContent = name;
    this.resultTime.textContent = data.dnf ? "DNF" : formatTime(time);
    this.resultPayout.textContent = `$${formatMoney(payout)}`;
    this.resultBest.textContent = data.dnf
      ? String(data.reason || "DNF").toUpperCase()
      : best
        ? formatTime(best)
        : "--:--.--";
    const hasLaps = Number.isFinite(data.lap) && Number.isFinite(data.laps);
    this.resultLapRow?.classList.toggle("hidden", !hasLaps);
    if (hasLaps) this.resultLap.textContent = `${data.lap} / ${data.laps}`;
    const field = Array.isArray(data.fieldResults)
      ? data.fieldResults
          .filter((row) => row?.result)
          .sort((a, b) => a.result.position - b.result.position)
      : [];
    this.resultField?.classList.toggle("hidden", field.length === 0);
    if (this.resultFieldRows) {
      this.resultFieldRows.innerHTML = field
        .map(
          (row) => `<div class="result-field-row">
        <b>P${row.result.position}</b><span>${escapeHtml(row.username || `PLAYER ${row.number || "?"}`)}</span>
        <time>${row.result.dnf ? "DNF" : formatTime(row.result.timeMs / 1000)}</time><small>${row.result.dnf ? escapeHtml(String(row.result.reason || "DNF").toUpperCase()) : `BEST ${formatTime(row.result.bestLapMs / 1000)}`}</small>
      </div>`,
        )
        .join("");
    }
    if (unlockName) {
      this.resultUnlock.classList.remove("hidden");
      this.resultUnlockName.textContent = unlockName;
    } else {
      this.resultUnlock.classList.add("hidden");
    }
    this.btnRetry.classList.toggle("hidden", !data.canRetry);
    this.results.classList.remove("hidden");
  }

  hideResults() {
    this.results.classList.add("hidden");
  }

  drawSpeedometerTicks() {
    /* retained for API symmetry */
  }
}

function hexToRgba(hex, a) {
  const n = parseInt(hex.replace("#", ""), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

const RACE_COLORS = {
  won: "#4dffa6",
  available: "#ffb020",
  locked: "#5e6772",
};

const MAP_INK = {
  land: "#eef1ea",
  water: "#a9d7f2",
  waterEdge: "#8bc4e6",
  building: "#dcd8d0",
  buildingMid: "#d3cfc6",
  buildingTall: "#c8c2b8",
  buildingEdge: "rgba(118,109,95,.34)",
  park: "#c8e5c2",
  parkEdge: "#b2d6ab",
  plaza: "#e3e5de",
  roadCasing: "#d1d6d2",
  road: "#ffffff",
  ringCasing: "#e6c67f",
  ring: "#ffd98a",
  path: "#ffffff",
  bridgeCasing: "#c9ced6",
  bridge: "#ffffff",
};

function drawWorldBase(
  ctx,
  s,
  cx,
  cz,
  range,
  detail = true,
  buildings = null,
  opts = null,
) {
  const half = range / 2;
  const toX = (x) => (x - cx) * s;
  const toY = (z) => (z - cz) * s;
  const minBuildingPx = opts && opts.minBuildingPx ? opts.minBuildingPx : 0;

  ctx.fillStyle = MAP_INK.land;
  ctx.fillRect(-half * s, -half * s, range * s, range * s);

  // waterfront east
  const shore = toX(1106);
  ctx.fillStyle = MAP_INK.water;
  ctx.fillRect(shore, -half * s, (half + 400) * s, range * s);
  ctx.strokeStyle = MAP_INK.waterEdge;
  ctx.lineWidth = Math.max(1, 3 * s);
  ctx.beginPath();
  ctx.moveTo(shore, -half * s);
  ctx.lineTo(shore, half * s);
  ctx.stroke();

  // harbour bridges + lookout islands
  for (const bz of COAST_BRIDGES) {
    if (Math.abs(bz - cz) > half + 60) continue;
    const y = toY(bz);
    ctx.strokeStyle = MAP_INK.bridgeCasing;
    ctx.lineWidth = Math.max(2, 26 * s);
    ctx.beginPath();
    ctx.moveTo(shore, y);
    ctx.lineTo(toX(1390), y);
    ctx.stroke();
    ctx.strokeStyle = MAP_INK.bridge;
    ctx.lineWidth = Math.max(1.4, 21 * s);
    ctx.beginPath();
    ctx.moveTo(shore, y);
    ctx.lineTo(toX(1390), y);
    ctx.stroke();
    ctx.fillStyle = MAP_INK.bridgeCasing;
    ctx.beginPath();
    ctx.ellipse(toX(1363), y, 27 * s, 32 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // parkland blocks: green wedges cut into the grid
  ctx.fillStyle = MAP_INK.park;
  for (const key of GREEN_CELLS) {
    const [gx, gz] = key.split(",").map(Number);
    if (
      gx + 64 < cx - half ||
      gx - 64 > cx + half ||
      gz + 64 < cz - half ||
      gz - 64 > cz + half
    )
      continue;
    ctx.fillRect(toX(gx - 63), toY(gz - 63), 126 * s, 126 * s);
  }

  // park
  ctx.fillStyle = MAP_INK.park;
  ctx.fillRect(toX(-62), toY(98), 124 * s, 124 * s);
  ctx.strokeStyle = MAP_INK.parkEdge;
  ctx.lineWidth = Math.max(0.8, 2 * s);
  ctx.strokeRect(toX(-62), toY(98), 124 * s, 124 * s);
  // plaza
  ctx.fillStyle = MAP_INK.plaza;
  ctx.fillRect(toX(-544), toY(416), 128 * s, 128 * s);

  // building footprints
  if (buildings && buildings.length) {
    for (const b of buildings) {
      if (
        b.x + b.w / 2 < cx - half ||
        b.x - b.w / 2 > cx + half ||
        b.z + b.d / 2 < cz - half ||
        b.z - b.d / 2 > cz + half
      )
        continue;
      const bx = toX(b.x - b.w / 2);
      const by = toY(b.z - b.d / 2);
      const bw = Math.max(1, b.w * s);
      const bd = Math.max(1, b.d * s);
      if (minBuildingPx > 0 && bw < minBuildingPx && bd < minBuildingPx)
        continue;
      ctx.fillStyle =
        b.h > 70
          ? MAP_INK.buildingTall
          : b.h > 28
            ? MAP_INK.buildingMid
            : MAP_INK.building;
      ctx.fillRect(bx, by, bw, bd);
      if (bw > 5 && bd > 5) {
        ctx.strokeStyle = MAP_INK.buildingEdge;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx + 0.4, by + 0.4, bw - 0.8, bd - 0.8);
      }
    }
  } else if (detail) {
    ctx.fillStyle = "#e6e7e1";
    for (let i = 0; i < ROAD_LINES.length - 1; i++) {
      for (let j = 0; j < ROAD_LINES.length - 1; j++) {
        const x0 = ROAD_LINES[i] + ROAD_WIDTH / 2,
          x1 = ROAD_LINES[i + 1] - ROAD_WIDTH / 2;
        const z0 = ROAD_LINES[j] + ROAD_WIDTH / 2,
          z1 = ROAD_LINES[j + 1] - ROAD_WIDTH / 2;
        ctx.fillRect(toX(x0), toY(z0), (x1 - x0) * s, (z1 - z0) * s);
      }
    }
  }

  // diagonal boulevards sit on top of the grid, under the orthogonal streets
  drawAvenueLayer(ctx, toX, toY, s);

  // streets: soft casing then white fill
  const roadW = Math.max(2.2, ROAD_WIDTH * s);
  const roadPath = () => {
    ctx.beginPath();
    for (const l of ROAD_LINES) {
      for (const [a, b] of roadSpans(l, "v")) {
        ctx.moveTo(toX(l), toY(a));
        ctx.lineTo(toX(l), toY(b));
      }
      for (const [a, b] of roadSpans(l, "h")) {
        ctx.moveTo(toX(a), toY(l));
        ctx.lineTo(toX(b), toY(l));
      }
    }
  };
  ctx.strokeStyle = MAP_INK.roadCasing;
  ctx.lineWidth = roadW + Math.max(1.2, 3.2 * s);
  roadPath();
  ctx.stroke();
  ctx.strokeStyle = MAP_INK.road;
  ctx.lineWidth = roadW;
  roadPath();
  ctx.stroke();

  // lane markings appear once the streets are wide enough to read them
  if (opts && opts.laneMarkings && roadW > 11) {
    ctx.save();
    ctx.setLineDash([9, 8]);
    ctx.lineCap = "round";
    ctx.lineWidth = 1.5;
    for (const l of ROAD_LINES) {
      ctx.strokeStyle =
        Math.abs(l) <= 240 ? "rgba(226,178,58,.8)" : "rgba(158,166,174,.7)";
      ctx.beginPath();
      for (const [a, b] of roadSpans(l, "v")) {
        ctx.moveTo(toX(l), toY(a));
        ctx.lineTo(toX(l), toY(b));
      }
      for (const [a, b] of roadSpans(l, "h")) {
        ctx.moveTo(toX(a), toY(l));
        ctx.lineTo(toX(b), toY(l));
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // ring motorway
  const ringW = Math.max(2.8, 30 * s);
  ctx.strokeStyle = MAP_INK.ringCasing;
  ctx.lineWidth = ringW + Math.max(1.4, 3.2 * s);
  ctx.strokeRect(toX(-RING), toY(-RING), RING * 2 * s, RING * 2 * s);
  ctx.strokeStyle = MAP_INK.ring;
  ctx.lineWidth = ringW;
  ctx.strokeRect(toX(-RING), toY(-RING), RING * 2 * s, RING * 2 * s);

  // elevated cable-stayed viaduct down the central spine road
  {
    const vx = toX(80);
    const w = Math.max(2.2, 18 * s);
    ctx.strokeStyle = MAP_INK.bridgeCasing;
    ctx.lineWidth = w + Math.max(1.2, 3 * s);
    ctx.beginPath();
    ctx.moveTo(vx, toY(-560));
    ctx.lineTo(vx, toY(560));
    ctx.stroke();
    ctx.strokeStyle = MAP_INK.bridge;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(vx, toY(-560));
    ctx.lineTo(vx, toY(560));
    ctx.stroke();

    ctx.setLineDash([Math.max(2, 6 * s), Math.max(2, 5 * s)]);
    ctx.strokeStyle = MAP_INK.bridgeCasing;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(vx, toY(-860));
    ctx.lineTo(vx, toY(-560));
    ctx.moveTo(vx, toY(560));
    ctx.lineTo(vx, toY(860));
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = MAP_INK.bridgeCasing;
    for (const tz of [-280, 0, 280]) {
      ctx.fillRect(
        vx - Math.max(2, 13.5 * s),
        toY(tz) - Math.max(1, 2 * s),
        Math.max(4, 27 * s),
        Math.max(2, 4 * s),
      );
    }
  }

  // park paths
  ctx.strokeStyle = MAP_INK.path;
  ctx.lineWidth = Math.max(1.2, 10 * s);
  ctx.beginPath();
  ctx.moveTo(toX(0), toY(97));
  ctx.lineTo(toX(0), toY(223));
  ctx.moveTo(toX(-63), toY(160));
  ctx.lineTo(toX(63), toY(160));
  ctx.stroke();

  // The walled compounds and the single mouth a car may check in at. Last, so
  // the spine viaduct and the park paths cannot paint the dot out of existence —
  // two of the four gates sit 17 m off the x=80 street, inside its stroke.
  drawSecurityGates(ctx, toX, toY, s, "all");
}

function drawAvenueLayer(ctx, toX, toY, s) {
  // Diagonal boulevards read as a second, looser network over the grid.
  if (!AVENUES.length) return;
  const trace = (a) => {
    ctx.beginPath();
    ctx.moveTo(toX(a.pts[0][0]), toY(a.pts[0][1]));
    for (let i = 1; i < a.pts.length; i++)
      ctx.lineTo(toX(a.pts[i][0]), toY(a.pts[i][1]));
  };
  ctx.lineJoin = "round";
  for (const a of AVENUES) {
    const w = Math.max(2.4, a.width * s);
    trace(a);
    ctx.strokeStyle = "#d6dbd6";
    ctx.lineWidth = w + Math.max(1.2, 3 * s);
    ctx.stroke();
    ctx.strokeStyle = MAP_INK.road;
    ctx.lineWidth = w;
    ctx.stroke();
  }
  if (26 * s > 14) {
    ctx.save();
    ctx.setLineDash([10, 9]);
    ctx.strokeStyle = "rgba(226,178,58,.6)";
    ctx.lineWidth = 1.4;
    for (const a of AVENUES) {
      trace(a);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawPoiPin(
  ctx,
  x,
  z,
  color,
  letter,
  rot = 0,
  scale = 1,
  label = "",
  clipR = 0,
) {
  // Past the round map clip a pin costs a full draw and shows nothing. The
  // margin keeps a pin whose rim still touches the edge.
  if (clipR && x * x + z * z > clipR * clipR) return;
  ctx.save();
  ctx.translate(x, z);
  if (rot) ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.shadowColor = "rgba(24,32,40,.4)";
  ctx.shadowBlur = 5;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(0, 0, 7.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, 5.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 8px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(letter, 0, 0.5);
  if (label) {
    ctx.save();
    ctx.translate(9, 0);
    if (rot) ctx.rotate(-rot);
    ctx.font = "600 8px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = "rgba(255,255,255,.95)";
    ctx.strokeText(label, 0, 0.5);
    ctx.fillStyle = "#39434d";
    ctx.fillText(label, 0, 0.5);
    ctx.restore();
  }
  ctx.restore();
}

const FUEL_PIN = "#e8542f";

// The forecourts are built by the world, so every map surface reads their
// positions from it rather than keeping a second copy in the data table.
function drawFuelPins(
  ctx,
  world,
  project,
  rot = 0,
  scale = 1,
  label = null,
  clipR = 0,
) {
  for (const st of (world && world.fuelStops) || []) {
    const p = project(st);
    drawPoiPin(ctx, p.x, p.y, FUEL_PIN, "F", rot, scale, "", clipR);
    if (label) label(st.name, p.x + 16, p.y + 5, "#2f3b47");
  }
}

function mapLabel(
  ctx,
  text,
  x,
  y,
  color = "#3d4a56",
  font = "600 11px Inter, system-ui, sans-serif",
) {
  ctx.font = font;
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(255,255,255,.92)";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

const CITY_EXT = 1120;

function drawNavRoute(ctx, nav, player, project, t = 0) {
  if (!nav || !nav.active) return;
  const pts = nav.drawPoints(player);
  if (!pts || pts.length < 2) return;
  const path = () => {
    const p0 = project(pts[0]);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < pts.length; i++) {
      const p = project(pts[i]);
      ctx.lineTo(p.x, p.y);
    }
  };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(26,115,232,.18)";
  ctx.lineWidth = 11;
  path();
  ctx.stroke();
  ctx.strokeStyle = "#1a73e8";
  ctx.lineWidth = 3;
  ctx.setLineDash([13, 10]);
  ctx.lineDashOffset = -((t * 24) % 23);
  path();
  ctx.stroke();
  ctx.setLineDash([]);

  const end = project(pts[pts.length - 1]);
  const pulse = 6.5 + Math.sin(t * 4) * 1.5;
  ctx.strokeStyle = "rgba(26,115,232,.85)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(end.x, end.y, pulse + 3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#1a73e8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(end.x, end.y, 4.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function raceRemaining(route, player) {
  if (!route || route.length < 2) return [];
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < route.length; i++) {
    const dx = route[i].x - player.pos.x;
    const dz = route[i].z - player.pos.z;
    const d = dx * dx + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const out = [{ x: player.pos.x, z: player.pos.z }];
  for (let i = best; i < route.length; i++) out.push(route[i]);
  return out;
}

function strokePath(ctx, pts, project) {
  if (!pts.length) return;
  const p0 = project(pts[0]);
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i++) {
    const p = project(pts[i]);
    ctx.lineTo(p.x, p.y);
  }
}

function drawRaceRoute(ctx, state, player, project, t, wide) {
  const route = state && state.route;
  if (!route || route.length < 2) return;
  const rem = raceRemaining(route, player);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.strokeStyle = "rgba(37,224,255,.13)";
  ctx.lineWidth = wide ? 11 : 7;
  strokePath(ctx, route, project);
  ctx.stroke();

  ctx.strokeStyle = "rgba(37,224,255,.4)";
  ctx.lineWidth = wide ? 2.4 : 2;
  strokePath(ctx, route, project);
  ctx.stroke();

  if (rem.length > 1) {
    ctx.strokeStyle = "rgba(37,224,255,.95)";
    ctx.lineWidth = wide ? 3.2 : 2.8;
    ctx.setLineDash(wide ? [16, 12] : [10, 8]);
    ctx.lineDashOffset = -((t * 26) % 28);
    strokePath(ctx, rem, project);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function drawRaceFlag(ctx, p, color, size) {
  const half = size / 2;
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      ctx.fillStyle = (i + j) % 2 === 0 ? color : "#0a0f15";
      ctx.fillRect(p.x + (i - 1) * half, p.y + (j - 1) * half, half, half);
    }
  }
  ctx.strokeStyle = "rgba(255,255,255,.7)";
  ctx.lineWidth = 1;
  ctx.strokeRect(p.x - half, p.y - half, size, size);
}

function drawRaceMarkers(ctx, state, project, labels) {
  if (!state) return;
  if (state.start) {
    const p = project(state.start);
    drawRaceFlag(ctx, p, "#25e0ff", labels ? 12 : 8);
    if (labels) {
      ctx.font = "700 12px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillStyle = "#9ff4ff";
      ctx.fillText(
        state.closed ? "START / FINISH" : "START",
        p.x + 11,
        p.y + 4,
      );
    }
  }
  if (state.finish && !state.closed) {
    const p = project(state.finish);
    drawRaceFlag(ctx, p, "#ffb020", labels ? 12 : 8);
    if (labels) {
      ctx.font = "700 12px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillStyle = "#ffd68a";
      ctx.fillText("FINISH", p.x + 11, p.y + 4);
    }
  }
}

function drawParkour(ctx, project, s, world, t, labels = false, rot = 0) {
  const tower = world && world.parkourTower;
  const jump = world && world.jumpTower;
  if (!tower && !jump) return;

  const course = (
    center,
    start,
    color,
    rgb,
    ink,
    name,
    short,
    laps,
    launch,
  ) => {
    const c = project(center);
    const r = Math.max(center.half * s, labels ? 26 : 15);
    ctx.fillStyle = `rgba(${rgb},.1)`;
    ctx.fillRect(c.x - r, c.y - r, r * 2, r * 2);
    ctx.strokeStyle = `rgba(${rgb},.5)`;
    ctx.lineWidth = labels ? 2 : 1.4;
    ctx.setLineDash(labels ? [7, 6] : [4, 4]);
    ctx.lineDashOffset = -((t * 14) % 13);
    ctx.beginPath();
    ctx.rect(c.x - r, c.y - r, r * 2, r * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // spiral glyph, one turn per lap
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) {
      const u = i / 48;
      const a = u * Math.PI * 2 * laps - Math.PI / 2;
      const rr = r * (0.16 + 0.86 * u);
      const px = c.x + Math.cos(a) * rr;
      const py = c.y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = `rgba(${rgb},.95)`;
    ctx.lineWidth = labels ? 2.4 : 1.8;
    ctx.stroke();

    if (launch) {
      ctx.beginPath();
      ctx.moveTo(c.x - r * 1.15, c.y + r * 1.05);
      ctx.quadraticCurveTo(c.x - r * 0.35, c.y + r * 1.6, c.x, c.y + r * 0.62);
      ctx.strokeStyle = `rgba(${rgb},.9)`;
      ctx.lineWidth = labels ? 2.2 : 1.6;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (start) drawRaceFlag(ctx, project(start), color, labels ? 12 : 7);
    drawPoiPin(
      ctx,
      c.x + r * 0.72,
      c.y - r * 0.72,
      color,
      short,
      rot,
      labels ? 1.5 : 1.1,
    );
    if (labels)
      mapLabel(
        ctx,
        name,
        c.x + r + 8,
        c.y + r + 14,
        ink,
        "700 15px Inter, system-ui, sans-serif",
      );
  };

  ctx.save();
  if (tower)
    course(
      tower,
      world.stuntStart,
      "#25e0ff",
      "37,224,255",
      "#1b8ea6",
      "APEX PARKOUR TOWER",
      "P",
      4,
      false,
    );
  if (jump)
    course(
      jump,
      world.towerJumpStart,
      "#ffb020",
      "255,176,32",
      "#a8791a",
      "SKYLINE TOWER JUMP",
      "J",
      7,
      true,
    );
  ctx.restore();
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function paintMapButton(ctx, cx, cy, r, ink) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.92)";
  ctx.fill();
  ctx.strokeStyle = "rgba(118,130,140,.5)";
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.strokeStyle = ink || "#39434d";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.42, cy);
  ctx.lineTo(cx + r * 0.42, cy);
  ctx.stroke();
}

export class MiniMap {
  constructor() {
    this.canvas = $("minimap");
    this.ctx = this.canvas.getContext("2d");
    this.size = 320;
    this.range = 860;
    this.t = 0;
    // Zoom is kept in memory only (never written to the save file). Every
    // layer below reads the single shared `s` derived from this value.
    this.zoom = 1;
    this.zoomMin = 1 / 6; // ~6x wider than the default view
    this.zoomMax = 4; // ~4x closer
    this._btnIn = { x: this.size - 40, y: 92, r: 16 };
    this._btnOut = { x: this.size - 40, y: 132, r: 16 };
    this._pill = { x: this.size - 40, y: 172, w: 52, h: 20 };
    this._wireZoom();
  }

  setZoom(value) {
    this.zoom = clamp(value, this.zoomMin, this.zoomMax);
  }

  _applyZoom(factor) {
    this.setZoom(this.zoom * factor);
  }

  _canvasPoint(e) {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: (e.clientX - r.left) * (this.size / r.width),
      y: (e.clientY - r.top) * (this.size / r.height),
    };
  }

  _wireZoom() {
    const cv = this.canvas;
    if (!cv) return;
    // The HUD layer is pointer-events:none; opt just the minimap back in.
    cv.style.pointerEvents = "auto";
    cv.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
        this._applyZoom(Math.exp(-e.deltaY * unit * 0.0014));
      },
      { passive: false },
    );
    cv.addEventListener("click", (e) => {
      const p = this._canvasPoint(e);
      if (!p) return;
      const bi = this._btnIn;
      const bo = this._btnOut;
      const pl = this._pill;
      if (Math.hypot(p.x - bi.x, p.y - bi.y) <= bi.r + 2) this._applyZoom(1.4);
      else if (Math.hypot(p.x - bo.x, p.y - bo.y) <= bo.r + 2)
        this._applyZoom(1 / 1.4);
      else if (
        Math.abs(p.x - pl.x) <= pl.w / 2 &&
        Math.abs(p.y - pl.y) <= pl.h / 2
      )
        this.setZoom(1);
    });
  }

  _drawZoomChrome(ctx) {
    paintMapButton(ctx, this._btnIn.x, this._btnIn.y, this._btnIn.r);
    ctx.beginPath();
    ctx.moveTo(this._btnIn.x, this._btnIn.y - 6.7);
    ctx.lineTo(this._btnIn.x, this._btnIn.y + 6.7);
    ctx.strokeStyle = "#39434d";
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.stroke();
    paintMapButton(ctx, this._btnOut.x, this._btnOut.y, this._btnOut.r);

    const pl = this._pill;
    roundRectPath(ctx, pl.x - pl.w / 2, pl.y - pl.h / 2, pl.w, pl.h, 9);
    ctx.fillStyle = "rgba(255,255,255,.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(118,130,140,.5)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = "#39434d";
    ctx.font = "700 11px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `${this.zoom >= 1 ? this.zoom.toFixed(1) : this.zoom.toFixed(2)}×`,
      pl.x,
      pl.y + 0.5,
    );
    ctx.textBaseline = "alphabetic";
  }

  draw(
    dt,
    player,
    save,
    raceState,
    nav = null,
    traffic = null,
    world = null,
    peers = null,
  ) {
    this.t += dt;
    const ctx = this.ctx;
    const S = this.size;
    // One shared scale: world-to-pixel ratio widens with zoom-out, tightens
    // with zoom-in, and every layer (base map, route, pins, traffic, peers)
    // reads this same value.
    const range = this.range / this.zoom;
    const s = S / range;
    const z = this.zoom;
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = MAP_INK.land;
    ctx.fillRect(0, 0, S, S);

    const rot = player.yaw + Math.PI;
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.rotate(rot);
    drawWorldBase(
      ctx,
      s,
      player.pos.x,
      player.pos.z,
      range,
      false,
      world ? world.buildings : null,
      {
        minBuildingPx: z < 0.55 ? 2.5 : 0,
        laneMarkings: z > 1.5,
      },
    );

    const project = (p) => ({
      x: (p.x - player.pos.x) * s,
      y: (p.z - player.pos.z) * s,
    });

    if (raceState) {
      // closed course: the racing line replaces every checkpoint marker
      drawRaceRoute(ctx, raceState, player, project, this.t, false);
      drawRaceMarkers(ctx, raceState, project, false);
    } else {
      // POI detail fades out when the view gets wide — pins would overlap
      const pinAlpha = z >= 0.5 ? 1 : clamp(0.35 + z * 1.3, 0.35, 1);
      ctx.save();
      ctx.globalAlpha = pinAlpha;
      // race markers
      for (const race of RACES) {
        const won = save.completed.includes(race.id);
        const unlocked =
          !race.requires || save.completed.includes(race.requires);
        const color = won
          ? RACE_COLORS.won
          : unlocked
            ? RACE_COLORS.available
            : RACE_COLORS.locked;
        this._marker(
          ctx,
          (race.start.x - player.pos.x) * s,
          (race.start.z - player.pos.z) * s,
          6,
          color,
          won,
        );
      }
      // garage & dealer
      const pinScale = z < 0.5 ? 0.85 : 1.15;
      // A POI pin has no off-rim arrow the way a race marker does, so anything
      // past the round clip is invisible and still costs a full draw — at the
      // default zoom that is most of the roster. The margin keeps a pin whose
      // edge still reaches the rim.
      const clipR = S / 2 + 16;
      drawPoiPin(
        ctx,
        (GARAGE.x - player.pos.x) * s,
        (GARAGE.z - player.pos.z) * s,
        "#0aa2c0",
        "G",
        rot,
        pinScale,
        "",
        clipR,
      );
      drawPoiPin(
        ctx,
        (DEALER.x - player.pos.x) * s,
        (DEALER.z - player.pos.z) * s,
        "#f0a020",
        "D",
        rot,
        pinScale,
        "",
        clipR,
      );
      for (const lm of LANDMARKS) {
        drawPoiPin(
          ctx,
          (lm.x - player.pos.x) * s,
          (lm.z - player.pos.z) * s,
          lm.color,
          lm.short,
          rot,
          pinScale,
          "",
          clipR,
        );
      }
      drawFuelPins(ctx, world, project, rot, pinScale, null, clipR);
      drawParkour(ctx, project, s, world, this.t, false, rot);
      ctx.restore();
    }

    // rivals
    if (raceState && raceState.rivals) {
      ctx.fillStyle = "#ffb020";
      for (const r of raceState.rivals) {
        const x = (r.pos.x - player.pos.x) * s;
        const z2 = (r.pos.z - player.pos.z) * s;
        if (Math.abs(x) > 190 || Math.abs(z2) > 190) continue;
        ctx.beginPath();
        ctx.arc(x, z2, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // nearby traffic — culled when it would just be noise
    if (traffic && z > 0.3) {
      const limit = 150;
      if (z >= 0.55) {
        for (const c of traffic.parked) {
          const x = (c.pos.x - player.pos.x) * s;
          const z2 = (c.pos.z - player.pos.z) * s;
          if (Math.abs(x) > limit || Math.abs(z2) > limit) continue;
          ctx.fillStyle = "rgba(126,137,148,.6)";
          ctx.fillRect(x - 1.7, z2 - 1.7, 3.4, 3.4);
        }
      }
      ctx.fillStyle = "#e08a1e";
      for (const c of traffic.cars) {
        const x = (c.pos.x - player.pos.x) * s;
        const z2 = (c.pos.z - player.pos.z) * s;
        if (Math.abs(x) > limit || Math.abs(z2) > limit) continue;
        ctx.beginPath();
        ctx.arc(x, z2, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // other drivers in the session
    if (peers) {
      for (const p of peers) {
        const x = (p.pos.x - player.pos.x) * s;
        const z2 = (p.pos.z - player.pos.z) * s;
        if (Math.abs(x) > 175 || Math.abs(z2) > 175) continue;
        ctx.fillStyle = p.color || "#c8352f";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, z2, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    drawNavRoute(
      ctx,
      nav,
      player,
      (p) => ({
        x: (p.x - player.pos.x) * s,
        y: (p.z - player.pos.z) * s,
      }),
      this.t,
    );
    ctx.restore();

    // player arrow (always centred, pointing up)
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.fillStyle = "#1a73e8";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.shadowColor = "rgba(26,115,232,.45)";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7.5, 8.5);
    ctx.lineTo(0, 4.8);
    ctx.lineTo(-7.5, 8.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    this._drawZoomChrome(ctx);
    ctx.restore();
  }

  _marker(ctx, x, z, r, color) {
    if (Math.abs(x) > 150 || Math.abs(z) > 150) {
      const d = Math.hypot(x, z) || 1;
      x = (x / d) * 148;
      z = (z / d) * 148;
      ctx.fillStyle = hexToRgba(color, 0.65);
      ctx.beginPath();
      ctx.arc(x, z, 3, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(x, z - r);
    ctx.lineTo(x + r * 0.86, z + r * 0.6);
    ctx.lineTo(x - r * 0.86, z + r * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

// Per-driver map for the split-screen cells. Every driver gets the same street
// ink as the main minimap centred on their own car, plus the race route, the
// parkour towers and their own next gate. The host cell draws bigger and wider.
const SPLIT_MAP_RANGE = 640;
const SPLIT_MAP_RANGE_BIG = 1500;

export function drawSplitMap(
  ctx,
  size,
  player,
  world,
  raceState,
  peers,
  ownColor,
  opts = {},
) {
  const range = opts.big ? SPLIT_MAP_RANGE_BIG : SPLIT_MAP_RANGE;
  const s = size / range;
  // Chrome is sized off the canvas so it keeps the same physical size whether the
  // chip is drawn at 1x or on a HiDPI display.
  const u = size / (opts.big ? 360 : 170);
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  roundRectPath(ctx, 1.5 * u, 1.5 * u, size - 3 * u, size - 3 * u, 11 * u);
  ctx.clip();
  ctx.translate(size / 2, size / 2);
  const rot = player.yaw + Math.PI;
  ctx.rotate(rot);
  drawWorldBase(
    ctx,
    s,
    player.pos.x,
    player.pos.z,
    range,
    false,
    world ? world.buildings : null,
    { minBuildingPx: 2.4 * u },
  );
  const project = (p) => ({
    x: (p.x - player.pos.x) * s,
    y: (p.z - player.pos.z) * s,
  });
  if (raceState) {
    drawRaceRoute(ctx, raceState, player, project, 0, false);
    drawRaceMarkers(ctx, raceState, project, false);
  }
  if (world) drawParkour(ctx, project, s, world, opts.t || 0, false, rot);
  if (opts.target) {
    const t = project(opts.target);
    const pulse = 1 + 0.14 * Math.sin((opts.t || 0) * 6);
    ctx.strokeStyle = "#25e0ff";
    ctx.lineWidth = 2.2 * u;
    ctx.beginPath();
    ctx.arc(t.x, t.y, 9 * u * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "rgba(37,224,255,.28)";
    ctx.beginPath();
    ctx.arc(t.x, t.y, 4.5 * u, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const p of peers) {
    const px = (p.pos.x - player.pos.x) * s;
    const pz = (p.pos.z - player.pos.z) * s;
    if (Math.abs(px) > size / 2 || Math.abs(pz) > size / 2) continue;
    ctx.fillStyle = p.color;
    ctx.strokeStyle = "rgba(255,255,255,.9)";
    ctx.lineWidth = 1.4 * u;
    ctx.beginPath();
    ctx.arc(px, pz, (p.r || 4.2) * u, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  // Own car: always centred, always pointing up.
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.scale(u, u);
  ctx.fillStyle = ownColor;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -9.5);
  ctx.lineTo(6.4, 7.2);
  ctx.lineTo(0, 4.2);
  ctx.lineTo(-6.4, 7.2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = "rgba(255,255,255,.28)";
  ctx.lineWidth = 1.6 * u;
  roundRectPath(ctx, 0.8 * u, 0.8 * u, size - 1.6 * u, size - 1.6 * u, 12 * u);
  ctx.stroke();
}

// Legacy full-city framing that the split-screen wizard maths assumes.
const MAP_RANGE = 2800;
const PAN_LIMIT = 1500;

const DISTRICTS = [
  ["DOWNTOWN", 0, -30],
  ["MIDTOWN", 240, 240],
  ["FOUNDRY", -720, 720],
  ["NORTHGATE", 400, -640],
  ["OLD TOWN", -640, -240],
  ["COASTLINE", 960, 80],
];

// Mirrors the static geometry in src/world/city.js: every field is one 286x126 m
// apron with a 200 m strip and a parallel taxiway along its own local x, a row of
// four gates at local z 29 and the terminal at local z 52. `yaw` turns the plan
// into world space, so the south field lies along the z 720 street instead of
// across the x 240 one.
const AIRFIELD_L = 286,
  AIRFIELD_D = 126;
const AIRFIELDS = [
  { x: 240, z: 800, yaw: 0, cargo: true },
  { x: 0, z: 720, yaw: Math.PI / 2, cargo: false },
  { x: 240, z: -800, yaw: 0, cargo: false },
];
const FIELD_STRIPS = [
  { x: -34, z: -38, w: 40, l: 200, ink: "#b9c0c5" },
  { x: -34, z: -8, w: 16, l: 200, ink: "#cdd3d7" },
];
const FIELD_GATES = [-121, -83, -45, 45];

// Each field swallowed the street that used to run between its two blocks and
// walled it in, so the maps must not ink a lane that stops at a fence. World
// rects, turned by the field's own yaw, padded past the wall band.
const AIRFIELD_RECTS = AIRFIELDS.map((af) => {
  const c = Math.abs(Math.cos(af.yaw)),
    si = Math.abs(Math.sin(af.yaw));
  const hw = (c * AIRFIELD_L + si * AIRFIELD_D) / 2 + 3;
  const hd = (si * AIRFIELD_L + c * AIRFIELD_D) / 2 + 3;
  return { minX: af.x - hw, maxX: af.x + hw, minZ: af.z - hd, maxZ: af.z + hd };
});

// The walled compounds — three airfields plus the central bus terminal. Each has
// exactly one vehicle gate, a 14 m mouth in the middle of its west wall, and the
// car must stop there and check in before the leaves slide back. That is the one
// opening in a fence the driver has to find, so both maps mark it: a compound
// shown only as a wall reads as a dead end. `gx/gz` are the mouth centres the
// world reports in `airfieldGates`. `walls` also asks for the compound outline;
// the base layer draws wall and dot, the layer on top of the apron schematics
// draws the dot alone so nothing painted later can bury it.
const SECURE_COMPOUNDS = [
  { x: 240, z: 800, hw: 143, hd: 63, gx: 97, gz: 800 },
  { x: 0, z: 720, hw: 63, hd: 143, gx: 0, gz: 577 },
  { x: 240, z: -800, hw: 143, hd: 63, gx: 97, gz: -800 },
  { x: -480, z: -480, hw: 62, hd: 62, gx: -542, gz: -480, service: true },
];

function drawSecurityGates(ctx, toX, toY, s, walls) {
  for (const c of SECURE_COMPOUNDS) {
    if (walls === "all") {
      ctx.strokeStyle = "rgba(120,128,134,.72)";
      ctx.lineWidth = Math.max(0.9, 2.4 * s);
      ctx.strokeRect(
        toX(c.x - c.hw),
        toY(c.z - c.hd),
        c.hw * 2 * s,
        c.hd * 2 * s,
      );
    }
    const r = Math.max(2.4, 5.5 * s);
    ctx.beginPath();
    ctx.arc(toX(c.gx), toY(c.gz), r, 0, Math.PI * 2);
    ctx.fillStyle = "#e2b23a";
    ctx.fill();
    ctx.strokeStyle = "rgba(74,64,48,.85)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

// The stretches of one street a map is allowed to draw. `axis` is 'v' for a line
// of constant x, 'h' for a line of constant z. Streets and airfields never move,
// so each result is built once and shared; the minimap redraws the whole city
// twenty times a second and used to allocate fresh span arrays every time.
const roadSpanCache = new Map();
function roadSpans(l, axis) {
  const key = axis + ":" + l;
  const cached = roadSpanCache.get(key);
  if (cached) return cached;
  let spans = [[-CITY_EXT, CITY_EXT]];
  for (const r of AIRFIELD_RECTS) {
    const [lo, hi] = axis === "v" ? [r.minZ, r.maxZ] : [r.minX, r.maxX];
    const [a, b] = axis === "v" ? [r.minX, r.maxX] : [r.minZ, r.maxZ];
    if (l <= a || l >= b) continue;
    spans = spans.reduce((out, [s, e]) => {
      if (hi <= s || lo >= e) out.push([s, e]);
      else {
        if (s < lo) out.push([s, lo]);
        if (e > hi) out.push([hi, e]);
      }
      return out;
    }, []);
  }
  roadSpanCache.set(key, spans);
  return spans;
}

// Schematic metro alignment through the three subway landmarks (the world
// only exposes station positions, so the line is drawn as an L-shaped run).
const SUBWAY_PATHS = [
  [
    [-160, -800],
    [-160, -160],
  ],
  [
    [-160, -160],
    [-160, 160],
    [800, 160],
  ],
];

const SCALE_STEPS = [25, 50, 100, 200, 500, 1000, 2000, 4000];

function drawCityAdvanced(ctx, s, vcx, vcz, S, world) {
  const toX = (x) => (x - vcx) * s + S / 2;
  const toY = (z) => (z - vcz) * s + S / 2;
  const zf = s / (S / MAP_RANGE); // 1 == classic full-city framing
  const half = S / (2 * s);
  const shoreX = 1106;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, S, S);
  ctx.clip();

  ctx.fillStyle = MAP_INK.land;
  ctx.fillRect(0, 0, S, S);

  // bay water, deep band, promenade strip, shoreline
  const shore = toX(shoreX);
  if (shore > -80 && shore < S + 80) {
    ctx.fillStyle = MAP_INK.water;
    ctx.fillRect(Math.max(shore, 0), 0, S - Math.max(shore, 0), S);
    const deep = Math.max(toX(shoreX + 260), 0);
    if (deep < S) {
      ctx.fillStyle = "rgba(74,150,200,.14)";
      ctx.fillRect(deep, 0, S - deep, S);
    }
    const pw = Math.max(3, 24 * s);
    ctx.fillStyle = "#e4e7df";
    ctx.fillRect(Math.max(shore - pw, 0), 0, pw, S);
    ctx.strokeStyle = MAP_INK.waterEdge;
    ctx.lineWidth = Math.max(1.5, 4 * s);
    ctx.beginPath();
    ctx.moveTo(shore, 0);
    ctx.lineTo(shore, S);
    ctx.stroke();
  }

  // blocks and land use
  const blocks = world && world.blocks;
  if (blocks && blocks.length) {
    for (const b of blocks) {
      const bw = 128 * s;
      const bx = toX(b.x - 64);
      const by = toY(b.z - 64);
      if (bx > S || by > S || bx + bw < 0 || by + bw < 0) continue;
      const kind = b.kind;
      if (kind === "park") continue; // drawn with detail below
      if (
        kind === "airport" ||
        (typeof kind === "string" && kind.indexOf("airfield") === 0)
      )
        continue;
      if (kind === "green") ctx.fillStyle = MAP_INK.park;
      else if (kind === "lot") ctx.fillStyle = "#e3e4de";
      else if (
        kind === "garage" ||
        kind === "dealer" ||
        kind === "stunt" ||
        kind === "jump"
      )
        ctx.fillStyle = MAP_INK.plaza;
      else if (kind === "city") ctx.fillStyle = "#e6e7e1";
      else ctx.fillStyle = "#eaeae3";
      ctx.fillRect(bx, by, bw, bw);
      if (kind === "stunt") {
        ctx.fillStyle = "rgba(37,224,255,.10)";
        ctx.fillRect(bx, by, bw, bw);
      } else if (kind === "jump") {
        ctx.fillStyle = "rgba(255,176,32,.10)";
        ctx.fillRect(bx, by, bw, bw);
      }
      const special = kind !== "city" && kind !== "lot" && kind !== "park";
      if (bw > 14 && special) {
        ctx.strokeStyle = "rgba(118,109,95,.3)";
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bw - 1);
      }
      if (kind === "lot" && bw > 30) {
        ctx.strokeStyle = "rgba(150,155,150,.55)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let k = 1; k < 5; k++) {
          ctx.moveTo(bx + (bw * k) / 5, by + bw * 0.18);
          ctx.lineTo(bx + (bw * k) / 5, by + bw * 0.82);
        }
        ctx.stroke();
      }
    }
  } else {
    ctx.fillStyle = "#e6e7e1";
    for (let i = 0; i < ROAD_LINES.length - 1; i++) {
      for (let j = 0; j < ROAD_LINES.length - 1; j++) {
        const x0 = ROAD_LINES[i] + ROAD_WIDTH / 2,
          x1 = ROAD_LINES[i + 1] - ROAD_WIDTH / 2;
        const z0 = ROAD_LINES[j] + ROAD_WIDTH / 2,
          z1 = ROAD_LINES[j + 1] - ROAD_WIDTH / 2;
        ctx.fillRect(toX(x0), toY(z0), (x1 - x0) * s, (z1 - z0) * s);
      }
    }
  }

  // central park + pond + footpaths
  ctx.fillStyle = MAP_INK.park;
  ctx.fillRect(toX(-62), toY(98), 124 * s, 124 * s);
  ctx.strokeStyle = MAP_INK.parkEdge;
  ctx.lineWidth = Math.max(0.8, 2 * s);
  ctx.strokeRect(toX(-62), toY(98), 124 * s, 124 * s);
  if (9.2 * s > 4) {
    ctx.fillStyle = MAP_INK.water;
    ctx.beginPath();
    ctx.arc(toX(0), toY(160), 9.2 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = MAP_INK.waterEdge;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.strokeStyle = MAP_INK.path;
  ctx.lineWidth = Math.max(1.2, 10 * s);
  ctx.beginPath();
  ctx.moveTo(toX(0), toY(97));
  ctx.lineTo(toX(0), toY(223));
  ctx.moveTo(toX(-63), toY(160));
  ctx.lineTo(toX(63), toY(160));
  ctx.stroke();

  // airport fields and runways
  for (const af of AIRFIELDS) {
    ctx.save();
    ctx.translate(toX(af.x), toY(af.z));
    ctx.rotate(af.yaw);
    ctx.fillStyle = "#e8eaec";
    ctx.fillRect(
      (-AIRFIELD_L / 2) * s,
      (-AIRFIELD_D / 2) * s,
      AIRFIELD_L * s,
      AIRFIELD_D * s,
    );
    ctx.strokeStyle = "rgba(120,128,134,.7)";
    ctx.lineWidth = Math.max(0.8, 2.5 * s);
    ctx.strokeRect(
      (-AIRFIELD_L / 2) * s,
      (-AIRFIELD_D / 2) * s,
      AIRFIELD_L * s,
      AIRFIELD_D * s,
    );
    // terminal the width of the field, then the ramp buildings at the far end
    ctx.fillStyle = "#cfd6da";
    for (const [wx, ww] of [[-36.5, 205]]) {
      ctx.fillRect((wx - ww / 2) * s, (52 - 5.5) * s, ww * s, 11 * s);
    }
    ctx.fillRect((af.cargo ? 75 : 77) * s, 38 * s, 58 * s, 12 * s);
    ctx.fillRect(111 * s, -51 * s, 26 * s, 34 * s);
    if (AIRFIELD_L * s > 26) {
      for (const r of FIELD_STRIPS) {
        ctx.fillStyle = r.ink;
        ctx.fillRect(
          (r.x - r.l / 2) * s,
          (r.z - r.w / 2) * s,
          r.l * s,
          r.w * s,
        );
      }
      ctx.strokeStyle = "rgba(255,255,255,.85)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([9, 7]);
      ctx.beginPath();
      const r0 = FIELD_STRIPS[0];
      ctx.moveTo((r0.x - r0.l / 2 + 8) * s, r0.z * s);
      ctx.lineTo((r0.x + r0.l / 2 - 8) * s, r0.z * s);
      ctx.stroke();
      ctx.setLineDash([]);
      // threshold bars at both strip ends and a lead-in line per stand
      ctx.strokeStyle = "rgba(255,255,255,.7)";
      ctx.beginPath();
      for (const k of [-1, 1]) {
        const xx = (r0.x + k * (r0.l / 2 - 6)) * s;
        ctx.moveTo(xx, (r0.z - r0.w / 2 + 2) * s);
        ctx.lineTo(xx, (r0.z + r0.w / 2 - 2) * s);
      }
      ctx.stroke();
      ctx.strokeStyle = "rgba(214,180,60,.75)";
      ctx.beginPath();
      for (const gx of FIELD_GATES) {
        ctx.moveTo(gx * s, 8 * s);
        ctx.lineTo(gx * s, 30 * s);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // schematic subway lines (under the road paint)
  ctx.save();
  ctx.strokeStyle = "rgba(79,140,255,.38)";
  ctx.lineWidth = Math.max(1.6, 5 * s);
  ctx.setLineDash([14, 10]);
  for (const path of SUBWAY_PATHS) {
    ctx.beginPath();
    ctx.moveTo(toX(path[0][0]), toY(path[0][1]));
    for (let i = 1; i < path.length; i++)
      ctx.lineTo(toX(path[i][0]), toY(path[i][1]));
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // building footprints with subtle drop shadows
  const bs = world && world.buildings;
  if (bs && bs.length) {
    const minPx = zf < 0.55 ? 2.5 : 0;
    const off = zf > 1.6 ? 3 : zf > 0.7 ? 2 : 0;
    for (const b of bs) {
      const bw = Math.max(1, b.w * s);
      const bd = Math.max(1, b.d * s);
      if (minPx > 0 && bw < minPx && bd < minPx) continue;
      const bx = toX(b.x - b.w / 2);
      const by = toY(b.z - b.d / 2);
      if (bx > S || by > S || bx + bw < 0 || by + bd < 0) continue;
      if (off > 0) {
        ctx.fillStyle = "rgba(108,100,84,.22)";
        ctx.fillRect(bx + off, by + off, bw, bd);
      }
      ctx.fillStyle =
        b.h > 70
          ? MAP_INK.buildingTall
          : b.h > 28
            ? MAP_INK.buildingMid
            : MAP_INK.building;
      ctx.fillRect(bx, by, bw, bd);
      if (bw > 6 && bd > 6) {
        ctx.strokeStyle = MAP_INK.buildingEdge;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx + 0.4, by + 0.4, bw - 0.8, bd - 0.8);
      }
      if (b.h > 70 && bw > 5 && zf > 1.1) {
        ctx.fillStyle = "rgba(229,57,53,.8)";
        ctx.beginPath();
        ctx.arc(
          bx + bw / 2,
          by + bd / 2,
          Math.min(2, bw * 0.18),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }
  }

  // diagonal boulevards join the grid beneath the orthogonal streets
  drawAvenueLayer(ctx, toX, toY, s);

  // road hierarchy: minor streets first, then arterials with stronger casing
  const gridPath = (pred) => {
    ctx.beginPath();
    for (const l of ROAD_LINES) {
      if (!pred(l)) continue;
      for (const [a, b] of roadSpans(l, "v")) {
        ctx.moveTo(toX(l), toY(a));
        ctx.lineTo(toX(l), toY(b));
      }
      for (const [a, b] of roadSpans(l, "h")) {
        ctx.moveTo(toX(a), toY(l));
        ctx.lineTo(toX(b), toY(l));
      }
    }
  };
  const isMajor = (l) => Math.abs(l) <= 240;
  const roadW = Math.max(2.2, ROAD_WIDTH * s);
  ctx.lineCap = "butt";
  ctx.strokeStyle = "#d9ded9";
  ctx.lineWidth = Math.max(2.6, (ROAD_WIDTH - 4) * s + Math.max(1, 2.4 * s));
  gridPath((l) => !isMajor(l));
  ctx.stroke();
  ctx.strokeStyle = MAP_INK.road;
  ctx.lineWidth = Math.max(2, (ROAD_WIDTH - 4) * s);
  gridPath((l) => !isMajor(l));
  ctx.stroke();
  ctx.strokeStyle = MAP_INK.roadCasing;
  ctx.lineWidth = Math.max(3, (ROAD_WIDTH + 5) * s + Math.max(1.4, 3.4 * s));
  gridPath(isMajor);
  ctx.stroke();
  ctx.strokeStyle = MAP_INK.road;
  ctx.lineWidth = Math.max(2.6, (ROAD_WIDTH + 5) * s);
  gridPath(isMajor);
  ctx.stroke();
  if (roadW > 13) {
    ctx.save();
    ctx.setLineDash([10, 9]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(226,178,58,.75)";
    gridPath(isMajor);
    ctx.stroke();
    ctx.strokeStyle = "rgba(160,168,176,.6)";
    gridPath((l) => !isMajor(l));
    ctx.stroke();
    ctx.restore();
  }

  // ring motorway
  const ringW = Math.max(2.8, 30 * s);
  ctx.strokeStyle = MAP_INK.ringCasing;
  ctx.lineWidth = ringW + Math.max(1.4, 3.6 * s);
  ctx.strokeRect(toX(-RING), toY(-RING), RING * 2 * s, RING * 2 * s);
  ctx.strokeStyle = MAP_INK.ring;
  ctx.lineWidth = ringW;
  ctx.strokeRect(toX(-RING), toY(-RING), RING * 2 * s, RING * 2 * s);
  if (ringW > 10) {
    ctx.save();
    ctx.setLineDash([12, 10]);
    ctx.strokeStyle = "rgba(255,255,255,.6)";
    ctx.lineWidth = 1.4;
    ctx.strokeRect(toX(-RING), toY(-RING), RING * 2 * s, RING * 2 * s);
    ctx.restore();
  }

  // harbour bridges + lookout islands (real spans when the world exposes them)
  const spans =
    world && world.bridges && world.bridges.length
      ? world.bridges.map((br) => ({
          z: br.z,
          x0: Math.max(shoreX, br.minX),
          x1: br.maxX,
          halfZ: br.halfZ,
        }))
      : COAST_BRIDGES.map((bz) => ({ z: bz, x0: shoreX, x1: 1390, halfZ: 13 }));
  for (const sp of spans) {
    if (Math.abs(sp.z - vcz) > half + 140) continue;
    const y = toY(sp.z);
    const xa = toX(sp.x0);
    const xb = toX(sp.x1);
    ctx.strokeStyle = MAP_INK.bridgeCasing;
    ctx.lineWidth = Math.max(2, 26 * s);
    ctx.beginPath();
    ctx.moveTo(xa, y);
    ctx.lineTo(xb, y);
    ctx.stroke();
    ctx.strokeStyle = MAP_INK.bridge;
    ctx.lineWidth = Math.max(1.4, 21 * s);
    ctx.beginPath();
    ctx.moveTo(xa, y);
    ctx.lineTo(xb, y);
    ctx.stroke();
    if (21 * s > 9) {
      ctx.strokeStyle = "rgba(150,158,166,.55)";
      ctx.lineWidth = 1;
      const hh = Math.max(2, (sp.halfZ || 13) * s);
      ctx.beginPath();
      ctx.moveTo(xa, y - hh);
      ctx.lineTo(xb, y - hh);
      ctx.moveTo(xa, y + hh);
      ctx.lineTo(xb, y + hh);
      ctx.stroke();
    }
    ctx.fillStyle = MAP_INK.bridgeCasing;
    ctx.beginPath();
    ctx.ellipse(toX(1363), y, 27 * s, 32 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // elevated cable-stayed viaduct on the central spine (dashed = ramps)
  {
    const vx = toX(80);
    const w = Math.max(2.2, 18 * s);
    ctx.strokeStyle = MAP_INK.bridgeCasing;
    ctx.lineWidth = w + Math.max(1.2, 3 * s);
    ctx.beginPath();
    ctx.moveTo(vx, toY(-560));
    ctx.lineTo(vx, toY(560));
    ctx.stroke();
    ctx.strokeStyle = MAP_INK.bridge;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(vx, toY(-560));
    ctx.lineTo(vx, toY(560));
    ctx.stroke();
    ctx.setLineDash([Math.max(2, 6 * s), Math.max(2, 5 * s)]);
    ctx.strokeStyle = MAP_INK.bridgeCasing;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(vx, toY(-860));
    ctx.lineTo(vx, toY(-560));
    ctx.moveTo(vx, toY(560));
    ctx.lineTo(vx, toY(860));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = MAP_INK.bridgeCasing;
    for (const tz of [-280, 0, 280]) {
      ctx.fillRect(
        vx - Math.max(2, 13.5 * s),
        toY(tz) - Math.max(1, 2 * s),
        Math.max(4, 27 * s),
        Math.max(2, 4 * s),
      );
    }
    if (w > 12) {
      ctx.strokeStyle = "rgba(150,158,166,.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let tz = -560; tz <= 560; tz += 50) {
        ctx.moveTo(vx - w / 2, toY(tz));
        ctx.lineTo(vx + w / 2, toY(tz));
      }
      ctx.stroke();
    }
  }

  // drift zones and speed traps once you are close enough to care
  if (zf > 1.1) {
    ctx.save();
    ctx.setLineDash([8, 7]);
    ctx.strokeStyle = "rgba(168,18,30,.4)";
    ctx.lineWidth = 1.8;
    for (const dz of DRIFT_ZONES) {
      if (
        Math.abs(dz.x - vcx) > half + dz.radius ||
        Math.abs(dz.z - vcz) > half + dz.radius
      )
        continue;
      ctx.beginPath();
      ctx.arc(toX(dz.x), toY(dz.z), dz.radius * s, 0, Math.PI * 2);
      ctx.stroke();
      if (dz.radius * s > 26) {
        ctx.setLineDash([]);
        mapLabel(
          ctx,
          "DRIFT",
          toX(dz.x),
          toY(dz.z) + 4,
          "rgba(168,18,30,.8)",
          "700 12px Inter, system-ui, sans-serif",
        );
        ctx.setLineDash([8, 7]);
      }
    }
    ctx.restore();
    for (const st of SPEED_TRAPS) {
      if (Math.abs(st.x - vcx) > half + 40 || Math.abs(st.z - vcz) > half + 40)
        continue;
      ctx.fillStyle = "rgba(229,57,53,.85)";
      ctx.beginPath();
      ctx.arc(toX(st.x), toY(st.z), 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  // labels: districts scale with zoom; the bay and viaduct anchor features
  const districtPx = Math.round(clamp(18 * Math.sqrt(zf), 13, 34));
  ctx.textAlign = "center";
  for (const [name, x, z] of DISTRICTS) {
    mapLabel(
      ctx,
      name,
      toX(x),
      toY(z),
      "rgba(96,110,120,.55)",
      `700 ${districtPx}px Inter, system-ui, sans-serif`,
    );
  }
  ctx.textAlign = "left";
  mapLabel(
    ctx,
    "CENTRAL VIADUCT",
    toX(80) + 14,
    toY(180),
    "#2f6f8a",
    "700 14px Inter, system-ui, sans-serif",
  );
  if (shore > -80 && shore < S + 80) {
    const bayPx = Math.round(clamp(16 * Math.sqrt(zf), 12, 26));
    mapLabel(
      ctx,
      "APEX BAY",
      Math.min(shore + 20, S - 110),
      S * 0.14,
      "rgba(47,111,138,.6)",
      `italic 700 ${bayPx}px Inter, system-ui, sans-serif`,
    );
  }

  // The gate mouths again, above the apron slabs and the labels: two of them sit
  // inside the spine road's own stroke, where the base layer could not keep them.
  drawSecurityGates(ctx, toX, toY, s, "dots");

  ctx.restore();
}

export class BigMap {
  constructor(canvasId = "bigmap") {
    this.canvas = $(canvasId);
    this.ctx = this.canvas.getContext("2d");
    this.size = 1400;
    this.range = MAP_RANGE;
    // Pan/zoom is only safe on the map-screen canvas. The setup wizard maps
    // raw canvas pixels straight onto a centred, unzoomed MAP_RANGE square
    // (its _worldFromEvent maths), so every other instance must stay on the
    // legacy path. Callers can also force it: map.interactive = false.
    this.interactive = !!this.canvas && canvasId === "bigmap";
    this.zoom = 1;
    this.zoomMin = 0.9;
    this.zoomMax = 12;
    this.follow = false;
    this.view = { cx: 0, cz: 0 };
    this._static = null;
    this._staticKey = "";
    this._labelBoxes = [];
    this._textCache = new Map();
    this._drag = null;
    this._moved = false;
    this._cx = 0;
    this._cz = 0;
    this._vs = this.size / MAP_RANGE;
    this._lastArgs = [null, null, null, 0, null, null, null];
    const S = this.size;
    this._ui = {
      plus: { x: S - 110, y: 130, r: 42 },
      minus: { x: S - 110, y: 234, r: 42 },
      fit: { x: S - 140, y: 322, w: 200, h: 62 },
      follow: { x: S - 150, y: 404, w: 220, h: 62 },
    };
    if (this.interactive) this._wireView();
  }

  // ── interactive map screen ────────────────────────────────
  _toCanvasXY(e) {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: (e.clientX - r.left) * (this.size / r.width),
      y: (e.clientY - r.top) * (this.size / r.height),
    };
  }

  _inRect(p, rc) {
    return (
      p.x >= rc.x - rc.w / 2 &&
      p.x <= rc.x + rc.w / 2 &&
      p.y >= rc.y - rc.h / 2 &&
      p.y <= rc.y + rc.h / 2
    );
  }

  _zoomTo(value, ax, ay) {
    const nz = clamp(value, this.zoomMin, this.zoomMax);
    if (Math.abs(nz - this.zoom) < 0.0005) return;
    const S = this.size;
    const px = ax == null ? S / 2 : ax;
    const py = ay == null ? S / 2 : ay;
    const s0 = (S / MAP_RANGE) * this.zoom;
    const wx = (px - S / 2) / s0 + this.view.cx;
    const wz = (py - S / 2) / s0 + this.view.cz;
    this.zoom = nz;
    const s1 = (S / MAP_RANGE) * nz;
    this.view.cx = clamp(wx - (px - S / 2) / s1, -PAN_LIMIT, PAN_LIMIT);
    this.view.cz = clamp(wz - (py - S / 2) / s1, -PAN_LIMIT, PAN_LIMIT);
    this._redrawNow();
  }

  _redrawNow() {
    if (this._lastArgs[0])
      this.draw(
        this._lastArgs[0],
        this._lastArgs[1],
        this._lastArgs[2],
        this._lastArgs[3],
        this._lastArgs[4],
        this._lastArgs[5],
        this._lastArgs[6],
      );
  }

  _wireView() {
    const cv = this.canvas;
    cv.addEventListener(
      "wheel",
      (e) => {
        if (!this.interactive) return;
        e.preventDefault();
        const p = this._toCanvasXY(e);
        if (!p) return;
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
        this._zoomTo(this.zoom * Math.exp(-e.deltaY * unit * 0.0014), p.x, p.y);
      },
      { passive: false },
    );

    cv.addEventListener("pointerdown", (e) => {
      if (!this.interactive || this._drag) return;
      const p = this._toCanvasXY(e);
      if (!p) return;
      this._drag = {
        id: e.pointerId,
        sx: p.x,
        sy: p.y,
        cx: this.view.cx,
        cz: this.view.cz,
      };
      this._moved = false;
      try {
        cv.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });
    cv.addEventListener("pointermove", (e) => {
      if (!this.interactive || !this._drag || e.pointerId !== this._drag.id)
        return;
      const p = this._toCanvasXY(e);
      if (!p) return;
      const dx = p.x - this._drag.sx;
      const dy = p.y - this._drag.sy;
      if (!this._moved && Math.abs(dx) + Math.abs(dy) > 6) {
        this._moved = true;
        this.follow = false;
      }
      if (this._moved) {
        const s = this._vs;
        this.view.cx = clamp(this._drag.cx - dx / s, -PAN_LIMIT, PAN_LIMIT);
        this.view.cz = clamp(this._drag.cz - dy / s, -PAN_LIMIT, PAN_LIMIT);
        this._redrawNow();
      }
    });
    const endDrag = (e) => {
      if (!this._drag || (e && e.pointerId !== this._drag.id)) return;
      this._drag = null;
    };
    cv.addEventListener("pointerup", endDrag);
    cv.addEventListener("pointercancel", endDrag);

    // Registered before game.js's map-screen click listener (BigMap is
    // constructed first), so stopImmediatePropagation keeps button presses
    // and drags from also setting a nav destination.
    cv.addEventListener("click", (e) => {
      if (!this.interactive) return;
      const p = this._toCanvasXY(e);
      if (!p) return;
      const ui = this._ui;
      if (
        Math.hypot(p.x - ui.plus.x, p.y - ui.plus.y) <= ui.plus.r + 4 ||
        Math.hypot(p.x - ui.minus.x, p.y - ui.minus.y) <= ui.minus.r + 4
      ) {
        const up =
          Math.hypot(p.x - ui.plus.x, p.y - ui.plus.y) <= ui.plus.r + 4;
        this._zoomTo(up ? this.zoom * 1.45 : this.zoom / 1.45);
        e.stopImmediatePropagation();
        e.preventDefault();
        return;
      }
      if (this._inRect(p, ui.fit)) {
        this.follow = false;
        this.zoom = 1;
        this.view.cx = 0;
        this.view.cz = 0;
        e.stopImmediatePropagation();
        e.preventDefault();
        this._redrawNow();
        return;
      }
      if (this._inRect(p, ui.follow)) {
        this.follow = !this.follow;
        e.stopImmediatePropagation();
        e.preventDefault();
        this._redrawNow();
        return;
      }
      if (this._moved) {
        this._moved = false;
        e.stopImmediatePropagation();
      }
    });
  }

  _measure(text, font) {
    const key = `${font} ${text}`;
    let w = this._textCache.get(key);
    if (w == null) {
      if (this._textCache.size > 500) this._textCache.clear();
      this.ctx.font = font;
      w = this.ctx.measureText(text).width;
      this._textCache.set(key, w);
    }
    return w;
  }

  // Collision-avoiding label: wins only if nothing higher-priority (drawn
  // earlier this frame) already occupies the spot.
  _tryLabel(text, x, y, color, font) {
    const ctx = this.ctx;
    const w = this._measure(text, font);
    const m = /(\d+(?:\.\d+)?)px/.exec(font);
    const h = m ? Number(m[1]) : 14;
    const box = { x0: x - 3, x1: x + w + 3, y0: y - h * 0.85, y1: y + h * 0.4 };
    if (box.x1 < 0 || box.x0 > this.size || box.y1 < 0 || box.y0 > this.size)
      return false;
    for (const b of this._labelBoxes) {
      if (box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)
        return false;
    }
    this._labelBoxes.push(box);
    ctx.textAlign = "left";
    mapLabel(ctx, text, x, y, color, font);
    return true;
  }

  draw(
    player,
    save,
    raceState,
    t = 0,
    nav = null,
    traffic = null,
    world = null,
  ) {
    if (!this.interactive) {
      this._drawLegacy(player, save, raceState, t, nav, traffic, world);
      return;
    }
    const la = this._lastArgs;
    la[0] = player;
    la[1] = save;
    la[2] = raceState;
    la[3] = t;
    la[4] = nav;
    la[5] = traffic;
    la[6] = world;

    const ctx = this.ctx;
    const S = this.size;
    const s = (S / MAP_RANGE) * this.zoom;
    if (this.follow && player) {
      this.view.cx = clamp(player.pos.x, -PAN_LIMIT, PAN_LIMIT);
      this.view.cz = clamp(player.pos.z, -PAN_LIMIT, PAN_LIMIT);
    }
    const cx = this.view.cx;
    const cz = this.view.cz;
    this._cx = cx;
    this._cz = cz;
    this._vs = s;

    // Static layers (base map, blocks, buildings, roads, district labels)
    // are cached per quantised view and only re-rendered when it changes.
    const nb = world && world.buildings ? world.buildings.length : 0;
    const key = `${S}|${this.zoom.toFixed(3)}|${Math.round(cx)}|${Math.round(cz)}|${nb}`;
    if (key !== this._staticKey) {
      this._staticKey = key;
      if (!this._static) this._static = document.createElement("canvas");
      if (this._static.width !== S || this._static.height !== S) {
        this._static.width = S;
        this._static.height = S;
      }
      const g = this._static.getContext("2d");
      g.setTransform(1, 0, 0, 1, 0, 0);
      drawCityAdvanced(g, s, cx, cz, S, world);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.drawImage(this._static, 0, 0);

    const project = (p) => ({
      x: (p.x - cx) * s + S / 2,
      y: (p.z - cz) * s + S / 2,
    });
    this._labelBoxes.length = 0;
    ctx.textBaseline = "alphabetic";

    // dynamic labels scale gently with zoom
    const labPx = Math.round(clamp(14 * Math.sqrt(this.zoom), 12, 24));
    const labFont = `600 ${labPx}px Inter, system-ui, sans-serif`;

    // races first: their labels get collision priority
    for (const race of RACES) {
      const won = save.completed.includes(race.id);
      const unlocked = !race.requires || save.completed.includes(race.requires);
      const color = won
        ? RACE_COLORS.won
        : unlocked
          ? RACE_COLORS.available
          : RACE_COLORS.locked;
      const x = (race.start.x - cx) * s + S / 2;
      const z = (race.start.z - cz) * s + S / 2;
      if (x < -40 || z < -40 || x > S + 40 || z > S + 40) continue;
      const pulse = unlocked && !won ? Math.sin(t * 3 + race.start.x) * 2 : 0;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, z, 10 + pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, z, 7.2 + pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, z, 3.2, 0, Math.PI * 2);
      ctx.fill();
      this._tryLabel(
        race.name,
        x + 16,
        z + 4,
        won ? "#1d7a4f" : unlocked ? "#2f3b47" : "#7b8792",
        labFont,
      );
    }

    // garage / dealer / landmarks
    const gx = (GARAGE.x - cx) * s + S / 2;
    const gz = (GARAGE.z - cz) * s + S / 2;
    drawPoiPin(ctx, gx, gz, "#0aa2c0", "G", 0, 1.7);
    this._tryLabel("APEX GARAGE", gx + 16, gz + 5, "#2f3b47", labFont);

    const dx = (DEALER.x - cx) * s + S / 2;
    const dz = (DEALER.z - cz) * s + S / 2;
    drawPoiPin(ctx, dx, dz, "#f0a020", "D", 0, 1.7);
    this._tryLabel("APEX MOTORS", dx + 16, dz + 5, "#2f3b47", labFont);

    for (const lm of LANDMARKS) {
      const lx = (lm.x - cx) * s + S / 2;
      const lz = (lm.z - cz) * s + S / 2;
      if (lx < -30 || lz < -30 || lx > S + 30 || lz > S + 30) continue;
      drawPoiPin(ctx, lx, lz, lm.color, lm.short, 0, 1.7);
      this._tryLabel(lm.name, lx + 16, lz + 5, "#2f3b47", labFont);
    }

    drawFuelPins(ctx, world, project, 0, 1.7, (name, x, y, color) =>
      this._tryLabel(name, x, y, color, labFont),
    );

    drawParkour(ctx, project, s, world, t, true);

    drawNavRoute(ctx, nav, player, project, t);

    if (raceState) {
      drawRaceRoute(ctx, raceState, player, project, t, true);
      drawRaceMarkers(ctx, raceState, project, true);
    }

    // traffic — parked cars fade at citywide zoom
    if (traffic) {
      if (this.zoom > 0.95) {
        ctx.fillStyle = "rgba(126,137,148,.65)";
        for (const c of traffic.parked) {
          ctx.fillRect(
            (c.pos.x - cx) * s + S / 2 - 1.6,
            (c.pos.z - cz) * s + S / 2 - 1.6,
            3.2,
            3.2,
          );
        }
      }
      ctx.fillStyle = "rgba(224,138,30,.85)";
      for (const c of traffic.cars) {
        ctx.beginPath();
        ctx.arc(
          (c.pos.x - cx) * s + S / 2,
          (c.pos.z - cz) * s + S / 2,
          2.4,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }

    // player
    const px = (player.pos.x - cx) * s + S / 2;
    const pz = (player.pos.z - cz) * s + S / 2;
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(-player.yaw);
    ctx.fillStyle = "#1a73e8";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.6;
    ctx.shadowColor = "rgba(26,115,232,.4)";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(9, 10);
    ctx.lineTo(0, 5);
    ctx.lineTo(-9, 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // The check-in mouths once more, above every label: a landmark name printed
    // across a gate dot hides the one opening in a wall the driver has to find.
    drawSecurityGates(
      ctx,
      (x) => (x - cx) * s + S / 2,
      (z) => (z - cz) * s + S / 2,
      s,
      "dots",
    );

    this._drawChrome(ctx, S, s);
  }

  _drawChrome(ctx, S, s) {
    const ui = this._ui;
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const [b, glyph] of [
      [ui.plus, "+"],
      [ui.minus, "−"],
    ]) {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,255,255,.94)";
      ctx.fill();
      ctx.strokeStyle = "rgba(118,130,140,.5)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#39434d";
      ctx.font = "700 40px Inter, system-ui, sans-serif";
      ctx.fillText(glyph, b.x, b.y + 1);
    }

    ctx.font = "700 22px Inter, system-ui, sans-serif";
    ctx.fillStyle = "rgba(57,67,77,.85)";
    ctx.fillText(
      `${this.zoom >= 1 ? this.zoom.toFixed(1) : this.zoom.toFixed(2)}×`,
      ui.plus.x,
      ui.plus.y - 64,
    );

    for (const [rc, text, active] of [
      [ui.fit, "FIT CITY", false],
      [ui.follow, this.follow ? "FOLLOW: ON" : "FOLLOW: OFF", this.follow],
    ]) {
      roundRectPath(
        ctx,
        rc.x - rc.w / 2,
        rc.y - rc.h / 2,
        rc.w,
        rc.h,
        rc.h / 2,
      );
      ctx.fillStyle = active ? "rgba(26,115,232,.92)" : "rgba(255,255,255,.94)";
      ctx.fill();
      ctx.strokeStyle = active ? "rgba(26,115,232,1)" : "rgba(118,130,140,.5)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = active ? "#ffffff" : "#39434d";
      ctx.font = "700 22px Inter, system-ui, sans-serif";
      ctx.fillText(text, rc.x, rc.y + 1);
    }

    // scale bar
    let m = SCALE_STEPS[SCALE_STEPS.length - 1];
    for (const c of SCALE_STEPS) {
      if (c * s >= 120) {
        m = c;
        break;
      }
    }
    const len = m * s;
    const bx = 64;
    const by = S - 72;
    ctx.strokeStyle = "rgba(57,67,77,.8)";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + len, by);
    ctx.moveTo(bx, by - 10);
    ctx.lineTo(bx, by + 10);
    ctx.moveTo(bx + len, by - 10);
    ctx.lineTo(bx + len, by + 10);
    ctx.stroke();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    mapLabel(
      ctx,
      m >= 1000 ? `${m / 1000} KM` : `${m} M`,
      bx + 8,
      by - 16,
      "rgba(57,67,77,.9)",
      "700 20px Inter, system-ui, sans-serif",
    );

    // north indicator (the map is always north-up)
    const nx = S - 92;
    const ny = S - 92;
    ctx.beginPath();
    ctx.arc(nx, ny, 44, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,.9)";
    ctx.fill();
    ctx.strokeStyle = "rgba(118,130,140,.5)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(nx, ny - 26);
    ctx.lineTo(nx + 10, ny + 4);
    ctx.lineTo(nx, ny - 4);
    ctx.lineTo(nx - 10, ny + 4);
    ctx.closePath();
    ctx.fillStyle = "#e53935";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(nx, ny + 26);
    ctx.lineTo(nx + 10, ny + 4);
    ctx.lineTo(nx, ny + 8);
    ctx.lineTo(nx - 10, ny + 4);
    ctx.closePath();
    ctx.fillStyle = "rgba(126,137,148,.75)";
    ctx.fill();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#39434d";
    ctx.font = "700 16px Inter, system-ui, sans-serif";
    ctx.fillText("N", nx, ny - 34);

    // interaction hint
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    mapLabel(
      ctx,
      "WHEEL ZOOM · DRAG PAN · CLICK MAP TO SET A DESTINATION",
      64,
      84,
      "rgba(96,110,120,.8)",
      "600 20px Inter, system-ui, sans-serif",
    );
    ctx.restore();
  }

  _drawLegacy(
    player,
    save,
    raceState,
    t = 0,
    nav = null,
    traffic = null,
    world = null,
  ) {
    const ctx = this.ctx;
    const S = this.size;
    const range = 2800;
    const s = S / range;
    const cx = 0,
      cz = 0;
    if (this._legProjS !== S) {
      this._legProjS = S;
      this._legProject = (p) => ({
        x: (p.x - cx) * s + S / 2,
        y: (p.z - cz) * s + S / 2,
      });
    }
    const project = this._legProject;

    // The corner minimap never pans and never zooms, so its background — the
    // whole city plan, the district names, every pin, label and parkour marker —
    // is the identical picture in every frame. It used to be repainted 30 times
    // a second, 1 to 6 ms at a time, which is half the frame budget spent on a
    // picture nobody can see change. It is painted once into a backing canvas
    // and blitted; only the things that actually move are drawn per frame.
    const legKey = `${S}|${world && world.buildings ? world.buildings.length : 0}|${save.completed.join(",")}`;
    if (legKey !== this._legKey) {
      this._legKey = legKey;
      this._legProjS = -1;
      if (!this._leg) {
        this._leg = document.createElement("canvas");
        this._leg.width = S;
        this._leg.height = S;
        this._legCtx = this._leg.getContext("2d");
      }
      const lc = this._legCtx;
      lc.setTransform(1, 0, 0, 1, 0, 0);
      lc.clearRect(0, 0, S, S);
      lc.save();
      lc.translate(S / 2, S / 2);
      drawWorldBase(lc, s, cx, cz, range, true, world ? world.buildings : null);
      lc.restore();

      const labels = [
        ["DOWNTOWN", 0, -30],
        ["MIDTOWN", 240, 240],
        ["FOUNDRY", -720, 720],
        ["NORTHGATE", 400, -640],
        ["OLD TOWN", -640, -240],
        ["COASTLINE", 960, 80],
      ];
      lc.textAlign = "center";
      for (const [label, x, z] of labels) {
        mapLabel(
          lc,
          label,
          (x - cx) * s + S / 2,
          (z - cz) * s + S / 2,
          "rgba(96,110,120,.6)",
          "700 18px Inter, system-ui, sans-serif",
        );
      }
      for (const race of RACES) {
        const won = save.completed.includes(race.id);
        const unlocked =
          !race.requires || save.completed.includes(race.requires);
        lc.textAlign = "left";
        mapLabel(
          lc,
          race.name,
          (race.start.x - cx) * s + S / 2 + 16,
          (race.start.z - cz) * s + S / 2 + 4,
          won ? "#1d7a4f" : unlocked ? "#2f3b47" : "#7b8792",
          "600 15px Inter, system-ui, sans-serif",
        );
      }

      const gx = (GARAGE.x - cx) * s + S / 2;
      const gz = (GARAGE.z - cz) * s + S / 2;
      drawPoiPin(lc, gx, gz, "#0aa2c0", "G", 0, 1.7);
      lc.textAlign = "left";
      mapLabel(
        lc,
        "APEX GARAGE",
        gx + 16,
        gz + 5,
        "#2f3b47",
        "600 14px Inter, system-ui, sans-serif",
      );

      const dx = (DEALER.x - cx) * s + S / 2;
      const dz = (DEALER.z - cz) * s + S / 2;
      drawPoiPin(lc, dx, dz, "#f0a020", "D", 0, 1.7);
      mapLabel(
        lc,
        "APEX MOTORS",
        dx + 16,
        dz + 5,
        "#2f3b47",
        "600 14px Inter, system-ui, sans-serif",
      );

      mapLabel(
        lc,
        "CENTRAL VIADUCT",
        (80 - cx) * s + S / 2 + 14,
        (180 - cz) * s + S / 2,
        "#2f6f8a",
        "700 14px Inter, system-ui, sans-serif",
      );

      for (const lm of LANDMARKS) {
        const lx = (lm.x - cx) * s + S / 2;
        const lz = (lm.z - cz) * s + S / 2;
        drawPoiPin(lc, lx, lz, lm.color, lm.short, 0, 1.7);
        mapLabel(
          lc,
          lm.name,
          lx + 16,
          lz + 5,
          "#2f3b47",
          "600 14px Inter, system-ui, sans-serif",
        );
      }

      drawFuelPins(lc, world, project, 0, 1.7, (name, x, y, color) =>
        mapLabel(
          lc,
          name,
          x,
          y,
          color,
          "600 14px Inter, system-ui, sans-serif",
        ),
      );
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.drawImage(this._leg, 0, 0);

    // races: the marker itself still animates, so it stays on the live layer
    for (const race of RACES) {
      const won = save.completed.includes(race.id);
      const unlocked = !race.requires || save.completed.includes(race.requires);
      const color = won
        ? RACE_COLORS.won
        : unlocked
          ? RACE_COLORS.available
          : RACE_COLORS.locked;
      const x = (race.start.x - cx) * s + S / 2;
      const z = (race.start.z - cz) * s + S / 2;
      const pulse = unlocked && !won ? Math.sin(t * 3 + race.start.x) * 2 : 0;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, z, 10 + pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, z, 7.2 + pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, z, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // The course outline runs a moving dash, so it stays on the live layer
    // instead of the cached background.
    drawParkour(ctx, project, s, world, t, true);

    drawNavRoute(ctx, nav, player, project, t);

    if (raceState) {
      drawRaceRoute(ctx, raceState, player, project, t, true);
      drawRaceMarkers(ctx, raceState, project, true);
    }

    // traffic
    if (traffic) {
      ctx.fillStyle = "rgba(126,137,148,.65)";
      for (const c of traffic.parked) {
        ctx.fillRect(
          (c.pos.x - cx) * s + S / 2 - 1.6,
          (c.pos.z - cz) * s + S / 2 - 1.6,
          3.2,
          3.2,
        );
      }
      ctx.fillStyle = "rgba(224,138,30,.85)";
      for (const c of traffic.cars) {
        ctx.beginPath();
        ctx.arc(
          (c.pos.x - cx) * s + S / 2,
          (c.pos.z - cz) * s + S / 2,
          2.4,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }

    // player
    const px = (player.pos.x - cx) * s + S / 2;
    const pz = (player.pos.z - cz) * s + S / 2;
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(-player.yaw);
    ctx.fillStyle = "#1a73e8";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.6;
    ctx.shadowColor = "rgba(26,115,232,.4)";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(9, 10);
    ctx.lineTo(0, 5);
    ctx.lineTo(-9, 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  worldFromEvent(e) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const px = ((e.clientX - rect.left) / rect.width) * this.size;
    const pz = ((e.clientY - rect.top) / rect.height) * this.size;
    if (!this.interactive) {
      // Legacy centred, unzoomed mapping — the wizard maths relies on this.
      const worldPerPx = MAP_RANGE / this.size;
      return {
        x: (px - this.size / 2) * worldPerPx,
        z: (pz - this.size / 2) * worldPerPx,
      };
    }
    const s = this._vs;
    return {
      x: (px - this.size / 2) / s + this._cx,
      z: (pz - this.size / 2) / s + this._cz,
    };
  }
}

export { RACE_COLORS };
