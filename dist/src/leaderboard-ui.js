// Module responsibility: leaderboard dialog rendering and board selection.
import { RACES, RACE_BY_ID } from "./data.js";

const USER_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,23}$/;
const BOARDS = Object.freeze(["play_time", "best_times", "parkour"]);
const VALID_BOARDS = new Set(BOARDS);
const GENERIC_ERROR =
  "The leaderboard returned an unexpected result. Try again.";
const POLL_INTERVAL_MS = 30_000;

export function formatLeaderboardTime(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 3600000) return "--:--.---";
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  const millis = ms % 1000;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function formatPlayTime(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return "--:--:--";
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function validTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function validUsername(value) {
  return typeof value === "string" && USER_NAME.test(value);
}
function formatTimestamp(value) {
  return new Date(value).toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function normalizeLeaderboard(data, board) {
  if (
    !data ||
    !VALID_BOARDS.has(board) ||
    data.board !== board ||
    !Array.isArray(data.entries) ||
    data.entries.length > 10 ||
    !validTimestamp(data.publishedAt) ||
    !(data.nextRefreshAt === null || validTimestamp(data.nextRefreshAt))
  )
    throw new Error("Invalid leaderboard");
  const entries = data.entries.map((entry, index) => {
    if (!entry || entry.rank !== index + 1 || !validUsername(entry.username))
      throw new Error("Invalid leaderboard entry");
    if (
      board === "play_time" &&
      Number.isSafeInteger(entry.playMs) &&
      entry.playMs >= 0
    ) {
      return {
        rank: entry.rank,
        username: entry.username,
        playMs: entry.playMs,
      };
    }
    if (
      board === "best_times" &&
      Object.hasOwn(RACE_BY_ID, entry.raceId) &&
      Number.isSafeInteger(entry.bestMs) &&
      entry.bestMs >= 1000 &&
      entry.bestMs <= 3600000
    ) {
      return {
        rank: entry.rank,
        raceId: entry.raceId,
        username: entry.username,
        bestMs: entry.bestMs,
      };
    }
    if (
      board === "parkour" &&
      ["stunt", "jump"].includes(entry.course) &&
      Number.isSafeInteger(entry.bestMs) &&
      entry.bestMs >= 1000 &&
      entry.bestMs <= 3600000
    ) {
      return {
        rank: entry.rank,
        course: entry.course,
        username: entry.username,
        bestMs: entry.bestMs,
      };
    }
    throw new Error("Invalid leaderboard entry");
  });
  return {
    publishedAt: data.publishedAt,
    nextRefreshAt: data.nextRefreshAt,
    entries,
  };
}

export class LeaderboardDialog {
  constructor({ request, document, pollIntervalMs = POLL_INTERVAL_MS }) {
    this.request = request;
    this.document = document;
    this.pollIntervalMs = pollIntervalMs;
    this.root = document.getElementById("leaderboardScreen");
    this.rows = document.getElementById("leaderboardRows");
    this.columns = document.getElementById("leaderboardColumns");
    this.panel = document.getElementById("leaderboardPanel");
    this.tabs = BOARDS.map((board) =>
      document.getElementById(
        board === "play_time"
          ? "leaderboardTabPlay"
          : board === "best_times"
            ? "leaderboardTabRace"
            : "leaderboardTabParkour",
      ),
    );
    this.racePicker = document.getElementById("leaderboardRacePicker");
    this.raceSelect = document.getElementById("leaderboardRaceSelect");
    this.boardNote = document.getElementById("leaderboardBoardNote");
    this.loading = document.getElementById("leaderboardLoading");
    this.empty = document.getElementById("leaderboardEmpty");
    this.error = document.getElementById("leaderboardError");
    this.errorText = document.getElementById("leaderboardErrorText");
    this.status = document.getElementById("leaderboardStatus");
    this.updated = document.getElementById("leaderboardUpdated");
    this.schedule = document.getElementById("leaderboardSchedule");
    this.refresh = document.getElementById("leaderboardRefresh");
    this.retry = document.getElementById("leaderboardRetry");
    this.board = "play_time";
    this.selectedRaceId = RACES[0]?.id || "dockside";
    this.selectedCourse = "stunt";
    this.entries = [];
    this.publishedAt = null;
    this.nextRefreshAt = null;
    this.generation = 0;
    this.returnFocus = null;
    this.background = null;
    this.pollTimer = null;

    this.raceSelect?.replaceChildren(
      ...RACES.map((race) => {
        const option = document.createElement("option");
        option.value = race.id;
        option.textContent = race.name;
        return option;
      }),
    );
    if (this.raceSelect) this.raceSelect.value = this.selectedRaceId;
    for (const id of ["btnGateLeaderboard", "btnMenuLeaderboard"]) {
      document.getElementById(id)?.addEventListener("click", (event) => {
        void this.open(event.currentTarget);
      });
    }
    for (const tab of this.tabs) {
      tab?.addEventListener("click", () => {
        void this._selectBoard(tab.dataset.board);
      });
      tab?.addEventListener("keydown", (event) => this._tabKeydown(event, tab));
    }
    this.raceSelect?.addEventListener("change", () => {
      if (this.board === "parkour") this.selectedCourse = this.raceSelect.value;
      else this.selectedRaceId = this.raceSelect.value;
      void this.load();
    });
    document
      .getElementById("leaderboardClose")
      ?.addEventListener("click", () => this.close());
    this.refresh?.addEventListener("click", () => {
      void this.load();
    });
    this.retry?.addEventListener("click", () => {
      void this.load();
    });
    document.addEventListener("keydown", (event) => this._keydown(event));
    this._syncTabs();
    this._boardCopy();
  }

  async open(trigger) {
    if (!this.root || !this.root.classList.contains("hidden")) return;
    this.returnFocus = trigger || this.document.activeElement;
    this.background = trigger?.closest?.(".screen") || null;
    if (this.background) this.background.inert = true;
    this.board = "play_time";
    this._syncTabs();
    this._boardCopy();
    this.root.classList.remove("hidden");
    this.document.getElementById("leaderboardClose")?.focus();
    this.pollTimer = setInterval(() => {
      if (
        this.root?.classList.contains("hidden") ||
        this.document.hidden ||
        !this.loading?.classList.contains("hidden")
      )
        return;
      void this.load();
    }, this.pollIntervalMs);
    this.pollTimer?.unref?.();
    await this.load();
  }

  close() {
    if (!this.root || this.root.classList.contains("hidden")) return;
    this.generation += 1;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.root.classList.add("hidden");
    if (this.background) this.background.inert = false;
    this.background = null;
    this.returnFocus?.focus?.();
    this.returnFocus = null;
  }

  async _selectBoard(board) {
    if (
      !VALID_BOARDS.has(board) ||
      board === this.board ||
      this.root?.classList.contains("hidden")
    )
      return;
    this.board = board;
    this._syncTabs();
    this._boardCopy();
    await this.load();
  }

  _syncTabs() {
    this.tabs.forEach((tab, index) => {
      if (!tab) return;
      const selected = BOARDS[index] === this.board;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute("aria-controls", "leaderboardPanel");
    });
    if (this.panel)
      this.panel.setAttribute(
        "aria-labelledby",
        this.board === "play_time"
          ? "leaderboardTabPlay"
          : this.board === "best_times"
            ? "leaderboardTabRace"
            : "leaderboardTabParkour",
      );
  }

  _tabKeydown(event, tab) {
    const index = BOARDS.indexOf(tab.dataset.board);
    let next = index;
    if (event.code === "ArrowRight") next = (index + 1) % BOARDS.length;
    else if (event.code === "ArrowLeft")
      next = (index - 1 + BOARDS.length) % BOARDS.length;
    else if (event.code === "Home") next = 0;
    else if (event.code === "End") next = BOARDS.length - 1;
    else return;
    event.preventDefault();
    this.tabs[next]?.focus();
    void this._selectBoard(BOARDS[next]);
  }

  _boardCopy() {
    if (this.boardNote)
      this.boardNote.textContent =
        this.board === "play_time"
          ? "ACTIVE ACCOUNTS · GREATEST TOTAL PLAY TIME FIRST · TOP 10"
          : this.board === "best_times"
            ? "SELECT A STREET RACE · FASTEST VERIFIED RECORDS · TOP 10"
            : "SELECT A TOWER · FASTEST VERIFIED RECORDS · TOP 10";
    this.racePicker?.classList.toggle(
      "hidden",
      !["best_times", "parkour"].includes(this.board),
    );
    if (this.raceSelect) {
      const options =
        this.board === "parkour"
          ? [
              ["stunt", "APEX PARKOUR TOWER"],
              ["jump", "SKYLINE TOWER JUMP"],
            ]
          : RACES.map((race) => [race.id, race.name]);
      this.raceSelect.replaceChildren(
        ...options.map(([value, label]) => {
          const option = this.document.createElement("option");
          option.value = value;
          option.textContent = label;
          return option;
        }),
      );
      this.raceSelect.value =
        this.board === "parkour" ? this.selectedCourse : this.selectedRaceId;
    }
    if (this.columns) {
      const labels =
        this.board === "play_time"
          ? ["POS", "DRIVER", "PLAY TIME"]
          : ["POS", "DRIVER", "BEST TIME"];
      this.columns.className = `leaderboard-columns${this.board !== "play_time" ? " race-board" : ""}`;
      this.columns.replaceChildren(
        ...labels.map((label) => {
          const span = this.document.createElement("span");
          span.textContent = label;
          return span;
        }),
      );
    }
  }

  async load() {
    if (!this.root || this.root.classList.contains("hidden")) return;
    const generation = ++this.generation;
    this._boardCopy();
    this._state("loading");
    if (this.refresh) this.refresh.disabled = true;
    let path = `/api/leaderboard?board=${this.board}&limit=10`;
    if (this.board === "best_times")
      path += `&raceId=${encodeURIComponent(this.selectedRaceId)}`;
    if (this.board === "parkour")
      path += `&course=${encodeURIComponent(this.selectedCourse)}`;
    let out;
    try {
      out = await this.request(path);
    } catch {
      out = { ok: false };
    }
    if (generation !== this.generation) return;
    if (this.refresh) this.refresh.disabled = false;
    if (!out?.ok) {
      this.errorText.textContent = this._message(out);
      this._state("error");
      return;
    }
    let snapshot;
    try {
      snapshot = normalizeLeaderboard(out.data, this.board);
    } catch {
      this.errorText.textContent = GENERIC_ERROR;
      this._state("error");
      return;
    }
    this.entries = snapshot.entries;
    this.publishedAt = snapshot.publishedAt;
    this.nextRefreshAt = snapshot.nextRefreshAt;
    this.rows.className = `leaderboard-rows${this.board !== "play_time" ? " race-board" : ""}`;
    this.rows.ariaLabel =
      this.board === "play_time"
        ? "Play Time leaders"
        : this.board === "best_times"
          ? `${RACE_BY_ID[this.selectedRaceId]?.name || "Race"} leaders`
          : `${this.selectedCourse === "jump" ? "Skyline Tower Jump" : "Apex Parkour Tower"} leaders`;
    this.rows.replaceChildren(...this.entries.map((entry) => this._row(entry)));
    this.status.textContent = `${this.entries.length} ${this.entries.length === 1 ? "DRIVER" : "DRIVERS"} RANKED`;
    this.updated.textContent = `PUBLISHED ${formatTimestamp(this.publishedAt)}`;
    this.schedule.textContent = this.nextRefreshAt
      ? `NEXT REFRESH ${formatTimestamp(this.nextRefreshAt)}`
      : "NO REFRESH SCHEDULED";
    this._state(this.entries.length ? "ready" : "empty");
  }

  _message(out) {
    return typeof out?.message === "string" &&
      out.message.length > 0 &&
      out.message.length <= 300
      ? out.message
      : GENERIC_ERROR;
  }
  _state(state) {
    for (const [name, element] of [
      ["loading", this.loading],
      ["empty", this.empty],
      ["error", this.error],
    ])
      element?.classList.toggle("hidden", state !== name);
    this.rows?.classList.toggle("hidden", state !== "ready");
    this.columns?.classList.toggle("hidden", state !== "ready");
  }

  _row(entry) {
    const row = this.document.createElement("li");
    row.className = `leaderboard-entry rank-${Math.min(entry.rank, 4)}${this.board !== "play_time" ? " race-board" : ""}`;
    const rank = this.document.createElement("span");
    rank.className = "leaderboard-rank";
    rank.ariaLabel = `Rank ${entry.rank}`;
    rank.textContent = String(entry.rank).padStart(2, "0");
    const name = this.document.createElement("span");
    name.className = "leaderboard-name";
    const courseName =
      entry.course === "jump" ? "SKYLINE TOWER JUMP" : "APEX PARKOUR TOWER";
    name.ariaLabel = `Driver ${entry.username}${this.board === "parkour" ? `, ${courseName}` : ""}`;
    name.textContent =
      this.board === "parkour"
        ? `${courseName} · ${entry.username}`
        : entry.username;
    const value = this.document.createElement("span");
    value.className = "leaderboard-time";
    if (this.board === "play_time") {
      value.ariaLabel = `Play time ${formatPlayTime(entry.playMs)}`;
      value.textContent = formatPlayTime(entry.playMs);
    } else {
      value.ariaLabel = `Best time ${formatLeaderboardTime(entry.bestMs)}`;
      value.textContent = formatLeaderboardTime(entry.bestMs);
    }
    row.append(rank, name, value);
    if (this.board === "parkour") row.dataset.course = entry.course;
    return row;
  }

  _keydown(event) {
    if (!this.root || this.root.classList.contains("hidden")) return;
    if (event.code === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.code !== "Tab") return;
    const items = Array.from(
      this.root.querySelectorAll("button,select"),
    ).filter((node) => !node.disabled && node.getClientRects().length);
    if (!items.length) return;
    const first = items[0],
      last = items[items.length - 1];
    if (event.shiftKey && this.document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && this.document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
