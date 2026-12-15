// Module responsibility: split-screen vote presentation and input.
import { RACES, RACE_BY_ID } from "../data.js";

const $ = (id) => document.getElementById(id);
const COLS = 3;
const TIME_LIMIT = 30;
const RESOLVE = 1.4;

// Post-race split-screen vote: with the race finished, every driver ballots
// for the next course with their own device (pad Y / △ opens it, A locks a
// pick). Only events already won in the career are on the ballot.
export class SplitVote {
  constructor(game) {
    this.game = game;
    this.el = $("raceVote");
    this.grid = $("voteGrid");
    this.summary = $("voteSummary");
    this.status = $("voteStatus");
    this.countBtn = $("voteCount");
    this.isOpen = false;
    this.ballots = [];
    this.list = [];
    this.time = TIME_LIMIT;
    this.resolve = 0;
    this.winner = null;
    this._sig = "";
    this._wire();
  }

  _wire() {
    $("voteClose")?.addEventListener("click", () => this.close());
    $("voteCancelBtn")?.addEventListener("click", () => this.close());
    this.countBtn?.addEventListener("click", () => this.finish());
    this.grid?.addEventListener("click", (e) => {
      const card = e.target.closest("[data-race]");
      if (!card) return;
      const b =
        this.ballots.find((x) => x.device === "keyboard") || this.ballots[0];
      if (b) this.setVote(b, card.dataset.race);
    });
  }

  unlocked() {
    const done = (this.game.save && this.game.save.completed) || [];
    return RACES.filter((r) => done.includes(r.id));
  }

  canVote() {
    return this.unlocked().length > 0;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  open() {
    const players = this.game.multi && this.game.multi.players;
    if (!players || players.length < 1 || this.isOpen) return false;
    this.list = this.unlocked();
    if (!this.list.length) {
      this.game.audio.deny();
      this.game._splitFlash?.(
        "NO UNLOCKED RACES · WIN ONE IN CAREER FIRST",
        2.8,
      );
      return false;
    }
    const current = this.game.raceManager && this.game.raceManager.race;
    const start = Math.max(
      0,
      this.list.findIndex((r) => current && r.id === current.id),
    );
    this.ballots = players.map((p, i) => ({
      slot: p.slot,
      name: p.name,
      device: p.device || (i === 0 ? "keyboard" : "pad"),
      padIndex: p.padIndex ?? null,
      vote: null,
      cursor: (start + i) % this.list.length,
    }));
    this.time = TIME_LIMIT;
    this.resolve = 0;
    this.winner = null;
    this.isOpen = true;
    this.game.voteOpen = true;
    this.el?.classList.remove("hidden");
    this._sig = "";
    this.render();
    this.game.audio.ui();
    return true;
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.game.voteOpen = false;
    this.el?.classList.add("hidden");
    this._sig = "";
  }

  slotFor(b) {
    if (b.padIndex == null) return null;
    for (const s of this.game.input.padSlots) {
      if (s.index === b.padIndex) return s;
    }
    return null;
  }

  setVote(b, raceId) {
    if (!b || this.winner || !RACE_BY_ID[raceId]) return;
    if (!this.list.some((r) => r.id === raceId)) return;
    b.vote = raceId;
    b.cursor = Math.max(
      0,
      this.list.findIndex((r) => r.id === raceId),
    );
    this.game.audio.ui();
    this.refresh();
    if (this.ballots.every((x) => x.vote)) this._beginResolve();
  }

  move(b, dx, dy) {
    const n = this.list.length;
    if (!n) return;
    const step = dx + dy * COLS;
    b.cursor = (b.cursor + step + n * (COLS + 1)) % n;
    this.refresh();
  }

  _beginResolve() {
    this.winner = this.tally();
    this.resolve = RESOLVE;
    this.game.audio.ui();
  }

  // Plurality wins; an exact tie falls to the vote cast by player 1.
  tally() {
    const counts = new Map();
    for (const b of this.ballots) {
      if (b.vote) counts.set(b.vote, (counts.get(b.vote) || 0) + 1);
    }
    let best = null;
    let bestN = 0;
    for (const r of this.list) {
      const n = counts.get(r.id) || 0;
      if (n > bestN) {
        bestN = n;
        best = r.id;
      }
    }
    if (!best) return null;
    if (bestN === 1) {
      const first = this.ballots.find((b) => b.vote);
      return first ? first.vote : best;
    }
    return best;
  }

  finish() {
    const w = this.tally();
    if (!w) {
      this.close();
      return;
    }
    this.winner = w;
    this.resolve = 0;
    this.apply();
  }

  apply() {
    const raceId = this.winner;
    this.close();
    if (raceId) this.game.startVotedRace(raceId);
  }

  refresh() {
    const sig =
      `${Math.ceil(Math.max(0, this.time))}|${this.winner || ""}|` +
      this.ballots.map((b) => `${b.cursor}:${b.vote || ""}`).join(",");
    if (sig === this._sig) return;
    this._sig = sig;
    this.render();
  }

  render() {
    this.grid.innerHTML = this.list
      .map((r) => {
        const voters = this.ballots.filter((b) => b.vote === r.id);
        const focus = this.ballots.some(
          (b) => !b.vote && this.list[b.cursor % this.list.length] === r,
        );
        const chips = voters
          .map((b) => `<span class="vc-vote p${b.slot + 1}">${b.name}</span>`)
          .join("");
        const lead =
          voters.length >= Math.ceil(this.ballots.length / 2)
            ? '<span class="vc-lead">FRONT RUNNER</span>'
            : "";
        return `
        <button class="vote-card${voters.length ? " picked" : ""}${focus ? " focus" : ""}" data-race="${r.id}">
          <span class="vc-name">${r.name}</span>
          <span class="vc-meta">${r.district} · ${this._km(r)} KM</span>
          <span class="vc-votes">${chips}${lead}</span>
        </button>`;
      })
      .join("");
    const inCount = this.ballots.filter((b) => b.vote).length;
    const pending = this.ballots
      .filter((b) => !b.vote)
      .map((b) => b.name)
      .join(", ");
    this.summary.innerHTML = this.ballots
      .map(
        (b) => `
      <span class="${b.vote ? "voted" : ""}">${b.name} ${b.vote ? RACE_BY_ID[b.vote].name : this.winner ? "PENDING" : "VOTING…"}</span>`,
      )
      .join("");
    if (this.winner) {
      this.status.textContent = `PICKED · ${RACE_BY_ID[this.winner].name} · STARTING…`;
      this.countBtn.disabled = true;
    } else {
      this.status.textContent =
        `${inCount} / ${this.ballots.length} VOTES IN` +
        (pending ? ` · WAITING FOR ${pending}` : "") +
        ` · ${Math.ceil(Math.max(0, this.time))}s`;
      this.countBtn.disabled = inCount === 0;
      this.countBtn.textContent = inCount
        ? `COUNT VOTES NOW › (${inCount}/${this.ballots.length})`
        : "ALL VOTED · START RACE";
    }
  }

  _km(race) {
    let d = 0;
    let prev = race.start;
    for (const g of race.gates) {
      d += Math.hypot(g.x - prev.x, g.z - prev.z);
      prev = g;
    }
    return (d / 1000).toFixed(1);
  }

  update(dt = 1 / 60) {
    if (!this.isOpen) return;
    const input = this.game.input;
    const press = (code) => input.pressed(code);

    if (this.winner) {
      this.resolve -= dt;
      if (this.resolve <= 0) this.apply();
      return;
    }

    for (const b of this.ballots) {
      const slot = this.slotFor(b);
      let dx = 0;
      let dy = 0;
      let confirm = false;
      let clear = false;
      if (slot) {
        dx = (slot.right ? 1 : 0) - (slot.left ? 1 : 0);
        dy = (slot.down ? 1 : 0) - (slot.up ? 1 : 0);
        confirm = slot.confirm;
        clear = slot.back;
      }
      const kb = b.device === "keyboard";
      if (kb) {
        dx +=
          (press("KeyD") || press("ArrowRight") ? 1 : 0) -
          (press("KeyA") || press("ArrowLeft") ? 1 : 0);
        dy +=
          (press("KeyS") || press("ArrowDown") ? 1 : 0) -
          (press("KeyW") || press("ArrowUp") ? 1 : 0);
        confirm =
          confirm || press("Enter") || press("NumpadEnter") || press("Space");
      }
      if (clear) {
        b.vote = null;
        this.refresh();
        continue;
      }
      if (dx || dy) this.move(b, dx, dy);
      if (confirm && this.list.length)
        this.setVote(b, this.list[b.cursor % this.list.length].id);
    }

    if (input.pressed("KeyV")) this.close();
    this.time -= dt;
    if (this.time <= 0) {
      if (this.ballots.some((b) => b.vote)) this.finish();
      else this.close();
      return;
    }
    this.refresh();
  }
}
