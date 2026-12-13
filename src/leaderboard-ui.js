import { RACE_BY_ID } from './data.js';

const USER_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,23}$/;
const BOARDS = Object.freeze(['play_time', 'best_times', 'parkour']);
const VALID_BOARDS = Object.freeze([...BOARDS, 'race_average']);
const HISTORY_LIMIT = 20;
const GENERIC_ERROR = 'The leaderboard returned an unexpected result. Try again.';

export function formatLeaderboardTime(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 3600000) return '--:--.---';
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor(ms % 60000 / 1000);
  const millis = ms % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function formatPlayTime(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return '--:--:--';
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor(ms % 3600000 / 60000);
  const seconds = Math.floor(ms % 60000 / 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function validTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validUsername(value) {
  return typeof value === 'string' && USER_NAME.test(value);
}

function formatTimestamp(value) {
  return new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export function normalizeLeaderboard(data, board) {
  if (!data || !VALID_BOARDS.includes(board) || data.board !== board
    || !Array.isArray(data.entries) || data.entries.length > 20
    || !validTimestamp(data.publishedAt)
    || !(data.nextRefreshAt === null || validTimestamp(data.nextRefreshAt))) {
    throw new Error('Invalid leaderboard');
  }
  const entries = data.entries.map((entry, index) => {
    if (!entry || entry.rank !== index + 1 || !validUsername(entry.username)) throw new Error('Invalid leaderboard entry');
    if (board === 'play_time') {
      if (!Number.isSafeInteger(entry.playMs) || entry.playMs < 0) throw new Error('Invalid leaderboard entry');
      return { rank: entry.rank, username: entry.username, playMs: entry.playMs };
    }
    if (board === 'best_times') {
      if (!Object.hasOwn(RACE_BY_ID, entry.raceId) || !Number.isSafeInteger(entry.bestMs)
        || entry.bestMs < 1000 || entry.bestMs > 3600000) throw new Error('Invalid leaderboard entry');
      return { rank: entry.rank, raceId: entry.raceId, username: entry.username, bestMs: entry.bestMs };
    }
    if (board === 'parkour') {
      if (!['stunt', 'jump'].includes(entry.course) || !Number.isSafeInteger(entry.bestMs)
        || entry.bestMs < 1000 || entry.bestMs > 3600000) throw new Error('Invalid leaderboard entry');
      return { rank: entry.rank, course: entry.course, username: entry.username, bestMs: entry.bestMs };
    }
    if (!Number.isSafeInteger(entry.averageMs) || entry.averageMs < 1000 || entry.averageMs > 3600000
      || !Number.isSafeInteger(entry.raceCount) || entry.raceCount < 3) {
      throw new Error('Invalid leaderboard entry');
    }
    return { rank: entry.rank, username: entry.username, averageMs: entry.averageMs, raceCount: entry.raceCount };
  });
  return { publishedAt: data.publishedAt, nextRefreshAt: data.nextRefreshAt, entries };
}

export function normalizeLeaderboardRaces(data, username) {
  if (!data || data.username !== username || !validUsername(username)
    || !Number.isSafeInteger(data.averageMs) || data.averageMs < 1000 || data.averageMs > 3600000
    || !Number.isSafeInteger(data.raceCount) || data.raceCount < 3
    || !Number.isSafeInteger(data.total) || data.total !== data.raceCount
    || !Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset > data.total
    || !Number.isSafeInteger(data.limit) || data.limit < 1 || data.limit > 20
    || !Array.isArray(data.races) || data.races.length > data.limit
    || data.offset + data.races.length > data.total || !validTimestamp(data.publishedAt)) {
    throw new Error('Invalid race history');
  }
  const races = data.races.map((race) => {
    if (!race || !Object.hasOwn(RACE_BY_ID, race.raceId)
      || !Number.isSafeInteger(race.runMs) || race.runMs < 1000 || race.runMs > 3600000
      || !Number.isSafeInteger(race.finishPos) || race.finishPos < 0 || race.finishPos > 64
      || !validTimestamp(race.recordedAt)) {
      throw new Error('Invalid race history');
    }
    return {
      raceId: race.raceId, runMs: race.runMs,
      finishPos: race.finishPos, recordedAt: race.recordedAt,
    };
  });
  return {
    averageMs: data.averageMs, raceCount: data.raceCount, total: data.total,
    offset: data.offset, limit: data.limit, publishedAt: data.publishedAt, races,
  };
}

export class LeaderboardDialog {
  constructor({ request, document }) {
    this.request = request;
    this.document = document;
    this.root = document.getElementById('leaderboardScreen');
    this.rows = document.getElementById('leaderboardRows');
    this.columns = document.getElementById('leaderboardColumns');
    this.panel = document.getElementById('leaderboardPanel');
    this.tabs = BOARDS.map((board) => document.getElementById(board === 'play_time' ? 'leaderboardTabPlay' : board === 'best_times' ? 'leaderboardTabRace' : 'leaderboardTabParkour'));
    this.boardNote = document.getElementById('leaderboardBoardNote');
    this.loading = document.getElementById('leaderboardLoading');
    this.empty = document.getElementById('leaderboardEmpty');
    this.error = document.getElementById('leaderboardError');
    this.errorText = document.getElementById('leaderboardErrorText');
    this.status = document.getElementById('leaderboardStatus');
    this.updated = document.getElementById('leaderboardUpdated');
    this.schedule = document.getElementById('leaderboardSchedule');
    this.refresh = document.getElementById('leaderboardRefresh');
    this.retry = document.getElementById('leaderboardRetry');
    this.closeButton = document.getElementById('leaderboardClose');
    this.history = document.getElementById('leaderboardHistory');
    this.historyTitle = document.getElementById('leaderboardHistoryTitle');
    this.historySummary = document.getElementById('leaderboardHistorySummary');
    this.historyRows = document.getElementById('leaderboardHistoryRows');
    this.historyLoading = document.getElementById('leaderboardHistoryLoading');
    this.historyEmpty = document.getElementById('leaderboardHistoryEmpty');
    this.historyError = document.getElementById('leaderboardHistoryError');
    this.historyErrorText = document.getElementById('leaderboardHistoryErrorText');
    this.historyStatus = document.getElementById('leaderboardHistoryStatus');
    this.historyRetry = document.getElementById('leaderboardHistoryRetry');
    this.historyPrev = document.getElementById('leaderboardHistoryPrev');
    this.historyNext = document.getElementById('leaderboardHistoryNext');
    this.historyClose = document.getElementById('leaderboardHistoryClose');
    this.board = 'play_time';
    this.entries = [];
    this.publishedAt = null;
    this.nextRefreshAt = null;
    this.generation = 0;
    this.historyGeneration = 0;
    this.historyUsername = null;
    this.historyOffset = 0;
    this.historyRequestedOffset = 0;
    this.historyReturnFocus = null;
    this.historyTotal = 0;
    this.historyAllowRefresh = true;
    this.background = null;
    this.returnFocus = null;

    for (const id of ['btnGateLeaderboard', 'btnMenuLeaderboard']) {
      document.getElementById(id)?.addEventListener('click', (event) => { void this.open(event.currentTarget); });
    }
    for (const tab of this.tabs) {
      tab?.addEventListener('click', () => { void this._selectBoard(tab.dataset.board); });
      tab?.addEventListener('keydown', (event) => this._tabKeydown(event, tab));
    }
    this.closeButton?.addEventListener('click', () => this.close());
    this.refresh?.addEventListener('click', () => { void this.load(); });
    this.retry?.addEventListener('click', () => { void this.load(); });
    this.historyClose?.addEventListener('click', () => this._closeHistory(true));
    this.historyRetry?.addEventListener('click', () => { void this._loadHistory(this.historyRequestedOffset); });
    this.historyPrev?.addEventListener('click', () => { void this._loadHistory(Math.max(0, this.historyOffset - HISTORY_LIMIT)); });
    this.historyNext?.addEventListener('click', () => { void this._loadHistory(this.historyOffset + HISTORY_LIMIT); });
    document.addEventListener('keydown', (event) => this._keydown(event));
    this._syncTabs();
    this._boardCopy();
  }

  async open(trigger) {
    if (!this.root || !this.root.classList.contains('hidden')) return;
    this.returnFocus = trigger || this.document.activeElement;
    this.background = trigger?.closest?.('.screen') || null;
    if (this.background) this.background.inert = true;
    this.board = 'play_time';
    this.entries = [];
    this.publishedAt = null;
    this.nextRefreshAt = null;
    this._closeHistory(false);
    this._syncTabs();
    this._boardCopy();
    this.root.classList.remove('hidden');
    this.closeButton?.focus();
    await this.load();
  }

  close() {
    if (!this.root || this.root.classList.contains('hidden')) return;
    this.generation += 1;
    this.historyGeneration += 1;
    this.root.classList.add('hidden');
    this._closeHistory(false);
    if (this.background) this.background.inert = false;
    this.background = null;
    this.returnFocus?.focus?.();
    this.returnFocus = null;
  }

  async _selectBoard(board) {
    if (!BOARDS.includes(board) || board === this.board || this.root?.classList.contains('hidden')) return;
    this.board = board;
    this._syncTabs();
    this._boardCopy();
    this._closeHistory(false);
    await this.load();
  }

  _syncTabs() {
    this.tabs.forEach((tab, index) => {
      if (!tab) return;
      const selected = BOARDS[index] === this.board;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-controls', 'leaderboardPanel');
    });
    if (this.panel) this.panel.setAttribute('aria-labelledby', this.board === 'play_time' ? 'leaderboardTabPlay' : 'leaderboardTabRace');
  }

  _tabKeydown(event, tab) {
    const index = BOARDS.indexOf(tab.dataset.board);
    let next = index;
    if (event.code === 'ArrowRight') next = (index + 1) % BOARDS.length;
    else if (event.code === 'ArrowLeft') next = (index - 1 + BOARDS.length) % BOARDS.length;
    else if (event.code === 'Home') next = 0;
    else if (event.code === 'End') next = BOARDS.length - 1;
    else return;
    event.preventDefault();
    this._syncTabs();
    this.tabs[next]?.focus();
    void this._selectBoard(BOARDS[next]);
  }

  _boardCopy() {
    if (!this.boardNote) return;
    this.boardNote.textContent = this.board === 'play_time'
      ? 'ACTIVE ACCOUNTS · GREATEST TOTAL PLAY TIME FIRST · TOP 20'
      : this.board === 'best_times' ? 'FASTEST DRIVER IN EVERY PUBLISHED RACE · LOWER IS BETTER'
        : 'APEX TOWER AND SKYLINE TOWER JUMP · FASTEST COMPLETION TIMES';
    this._renderColumns();
  }

  _renderColumns() {
    if (!this.columns) return;
    const labels = this.board === 'play_time' ? ['POS', 'DRIVER', 'PLAY TIME']
      : this.board === 'best_times' ? ['RACE', 'DRIVER', 'BEST TIME'] : ['COURSE', 'DRIVER', 'BEST TIME'];
    this.columns.className = `leaderboard-columns${this.board !== 'play_time' ? ' race-board' : ''}`;
    this.columns.setAttribute('aria-hidden', 'true');
    this.columns.replaceChildren(...labels.map((label) => {
      const span = this.document.createElement('span');
      span.textContent = label;
      return span;
    }));
  }

  async load() {
    if (!this.root || this.root.classList.contains('hidden')) return;
    const generation = ++this.generation;
    this._closeHistory(false);
    this._state('loading');
    if (this.refresh) this.refresh.disabled = true;
    this.status.textContent = '';
    this.updated.textContent = '';
    this.schedule.textContent = '';
    let out;
    try {
      out = await this.request(`/api/leaderboard?board=${this.board}&limit=20`);
    } catch {
      out = { ok: false };
    }
    if (generation !== this.generation) return;
    if (this.refresh) this.refresh.disabled = false;
    if (!out?.ok) {
      this.errorText.textContent = this._message(out);
      this._state('error');
      return;
    }
    let snapshot;
    try {
      snapshot = normalizeLeaderboard(out.data, this.board);
    } catch {
      this.errorText.textContent = GENERIC_ERROR;
      this._state('error');
      return;
    }
    this.entries = snapshot.entries;
    this.publishedAt = snapshot.publishedAt;
    this.nextRefreshAt = snapshot.nextRefreshAt;
    this.rows.className = `leaderboard-rows${this.board !== 'play_time' ? ' race-board' : ''}`;
    this.rows.dataset.board = this.board;
    this.rows.ariaLabel = this.board === 'play_time' ? 'Play Time leaders' : `${this.board} leaders`;
    this.rows.replaceChildren(...this.entries.map((entry) => this._row(entry)));
    this.status.textContent = this.board === 'play_time'
      ? `${this.entries.length} ACTIVE ${this.entries.length === 1 ? 'DRIVER' : 'DRIVERS'}`
      : `${this.entries.length} RANKED ${this.entries.length === 1 ? 'DRIVER' : 'DRIVERS'}`;
    this.updated.textContent = `PUBLISHED ${formatTimestamp(this.publishedAt)}`;
    this.schedule.textContent = this.nextRefreshAt ? `NEXT REFRESH ${formatTimestamp(this.nextRefreshAt)}` : 'NO REFRESH SCHEDULED';
    this._state(this.entries.length ? 'ready' : 'empty');
  }

  _message(out) {
    return typeof out?.message === 'string' && out.message.length > 0 && out.message.length <= 300
      ? out.message : GENERIC_ERROR;
  }

  _state(state) {
    for (const [name, element] of [['loading', this.loading], ['empty', this.empty], ['error', this.error]]) {
      element?.classList.toggle('hidden', state !== name);
    }
    this.rows?.classList.toggle('hidden', state !== 'ready');
    this.columns?.classList.toggle('hidden', state !== 'ready');
  }

  _row(entry) {
    const row = this.document.createElement('li');
    row.className = `leaderboard-entry rank-${Math.min(entry.rank, 4)}${this.board === 'race_average' ? ' race-board' : ''}`;
    const rank = this.document.createElement('span');
    rank.className = 'leaderboard-rank';
    rank.ariaLabel = `Rank ${entry.rank}`;
    rank.textContent = String(entry.rank).padStart(2, '0');
    const name = this.document.createElement('span');
    name.className = 'leaderboard-name';
    name.ariaLabel = `Driver ${entry.username}`;
    name.textContent = entry.username;
    row.append(rank, name);
    if (this.board === 'play_time') {
      const duration = this.document.createElement('span');
      duration.className = 'leaderboard-time';
      duration.ariaLabel = `Play time ${formatPlayTime(entry.playMs)}`;
      duration.textContent = formatPlayTime(entry.playMs);
      row.append(duration);
    } else if (this.board === 'race_average') {
      const average = this.document.createElement('span');
      average.className = 'leaderboard-time';
      average.ariaLabel = `Average race time ${formatLeaderboardTime(entry.averageMs)}`;
      average.textContent = formatLeaderboardTime(entry.averageMs);
      const history = this.document.createElement('button');
      history.type = 'button';
      history.className = 'leaderboard-history-open btn btn-tiny';
      history.ariaLabel = `View all ${entry.raceCount} recorded career races for ${entry.username}`;
      history.textContent = `${entry.raceCount} RUNS`;
      history.addEventListener('click', (event) => { void this._openHistory(entry.username, true, event.currentTarget); });
      row.append(average, history);
    } else {
      const race = this.document.createElement('span');
      race.className = 'leaderboard-name';
      race.textContent = this.board === 'parkour'
        ? entry.course === 'jump' ? 'SKYLINE TOWER JUMP' : 'APEX PARKOUR TOWER'
        : RACE_BY_ID[entry.raceId].name;
      const time = this.document.createElement('span');
      time.className = 'leaderboard-time';
      time.textContent = formatLeaderboardTime(entry.bestMs);
      row.replaceChildren(race, name, time);
    }
    return row;
  }

  async _openHistory(username, allowRefresh = true, trigger = null) {
    const entry = this.entries.find((item) => item.username === username);
    if (this.board !== 'race_average' || !entry) return;
    this._closeHistory(false);
    const generation = ++this.historyGeneration;
    this.historyUsername = username;
    this.historyOffset = 0;
    this.historyRequestedOffset = 0;
    this.historyReturnFocus = trigger;
    this.historyTotal = entry.raceCount;
    this.historyAllowRefresh = allowRefresh;
    this.historyTitle.textContent = `${username.toUpperCase()} · RACE HISTORY`;
    this.historySummary.textContent = `${formatLeaderboardTime(entry.averageMs)} AVERAGE · ${entry.raceCount} RECORDED RACES · PLAYER-REPORTED`;
    this.history.classList.remove('hidden');
    this.historyRows.replaceChildren();
    this.historyPrev.disabled = true;
    this.historyNext.disabled = true;
    this.historyClose?.focus();
    await this._loadHistory(0, generation);
  }

  _closeHistory(restoreFocus) {
    this.historyGeneration += 1;
    this.historyUsername = null;
    this.historyOffset = 0;
    this.historyRequestedOffset = 0;
    const returnFocus = this.historyReturnFocus;
    this.historyReturnFocus = null;
    this.historyTotal = 0;
    this.history?.classList.add('hidden');
    this.historyRows?.replaceChildren();
    if (restoreFocus && this.board === 'race_average') {
      if (returnFocus?.isConnected) returnFocus.focus();
      else this.tabs[1]?.focus();
    }
  }

  async _loadHistory(offset) {
    if (!this.historyUsername || this.history?.classList.contains('hidden')) return;
    const generation = ++this.historyGeneration;
    this.historyRequestedOffset = offset;
    this._historyState('loading');
    this.historyPrev.disabled = true;
    this.historyNext.disabled = true;
    let out;
    try {
      out = await this.request(`/api/leaderboard/races?username=${encodeURIComponent(this.historyUsername)}&offset=${offset}&limit=${HISTORY_LIMIT}`);
    } catch {
      out = { ok: false };
    }
    if (generation !== this.historyGeneration || !this.historyUsername || this.history.classList.contains('hidden')) return;
    if (!out?.ok) {
      this.historyErrorText.textContent = this._message(out);
      this._historyState('error');
      return;
    }
    let page;
    try {
      page = normalizeLeaderboardRaces(out.data, this.historyUsername);
    } catch {
      this.historyErrorText.textContent = GENERIC_ERROR;
      this._historyState('error');
      return;
    }
    if (page.offset !== offset) {
      this.historyErrorText.textContent = GENERIC_ERROR;
      this._historyState('error');
      return;
    }
    if (page.publishedAt !== this.publishedAt) {
      if (!this.historyAllowRefresh) {
        this.historyErrorText.textContent = 'The published standings changed. Close history and try again.';
        this._historyState('error');
        return;
      }
      const username = this.historyUsername;
      this._closeHistory(false);
      await this.load();
      if (this.board === 'race_average' && this.entries.some((entry) => entry.username === username)) {
        await this._openHistory(username, false);
      }
      return;
    }
    this.historyOffset = page.offset;
    this.historyTotal = page.total;
    this.historySummary.textContent = `${formatLeaderboardTime(page.averageMs)} AVERAGE · ${page.raceCount} RECORDED RACES · PLAYER-REPORTED`;
    this.historyRows.replaceChildren(...page.races.map((race) => this._historyRow(race)));
    const first = page.offset + 1;
    const last = page.offset + page.races.length;
    this.historyStatus.textContent = page.races.length ? `RACES ${first}–${last} OF ${page.total}` : 'NO RECORDED RACES';
    this.historyPrev.disabled = page.offset === 0;
    this.historyNext.disabled = page.offset + HISTORY_LIMIT >= page.total;
    this._historyState(page.races.length ? 'ready' : 'empty');
  }

  _historyRow(race) {
    const row = this.document.createElement('li');
    row.className = 'leaderboard-history-entry';
    const place = race.finishPos > 0 ? `P${race.finishPos}` : 'DNF';
    row.ariaLabel = `${RACE_BY_ID[race.raceId].name}, ${formatLeaderboardTime(race.runMs)}, ${place}, recorded ${formatTimestamp(race.recordedAt)}`;
    const name = this.document.createElement('span');
    name.className = 'leaderboard-history-race';
    name.textContent = RACE_BY_ID[race.raceId].name;
    const time = this.document.createElement('span');
    time.className = 'leaderboard-time';
    time.textContent = formatLeaderboardTime(race.runMs);
    const finish = this.document.createElement('span');
    finish.className = 'leaderboard-history-place';
    finish.textContent = place;
    const recorded = this.document.createElement('time');
    recorded.className = 'leaderboard-history-date';
    recorded.dateTime = race.recordedAt;
    recorded.textContent = formatTimestamp(race.recordedAt);
    row.append(name, time, finish, recorded);
    return row;
  }

  _historyState(state) {
    for (const [name, element] of [['loading', this.historyLoading], ['empty', this.historyEmpty], ['error', this.historyError]]) {
      element?.classList.toggle('hidden', state !== name);
    }
    this.historyRows?.classList.toggle('hidden', state !== 'ready');
    this.historyStatus.classList.toggle('hidden', state !== 'ready');
  }

  _keydown(event) {
    if (!this.root || this.root.classList.contains('hidden')) return;
    if (event.code === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (this.history && !this.history.classList.contains('hidden')) this._closeHistory(true);
      else this.close();
      return;
    }
    if (event.code !== 'Tab') return;
    const items = Array.from(this.root.querySelectorAll('button')).filter((node) => !node.disabled && node.getClientRects().length);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && this.document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && this.document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
