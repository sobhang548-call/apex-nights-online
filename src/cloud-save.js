// Module responsibility: account-scoped cloud progress synchronization.
import {
  careerPayload,
  careerProgress,
  chooseNewestSave,
  mergeStarterProgress,
  sameCareerProgress,
  saveTimestamp,
  withLocalRuntime,
} from "./save-contract.js";

const TERMINAL_ERRORS = new Set([
  "invalid_save",
  "invalid_input",
  "payload_too_large",
  "login_required",
  "account_suspended",
  "game_closed",
  "origin_forbidden",
  "method_not_allowed",
  "invalid_cookie",
  "dead_copy",
  "not_found",
]);
const MAX_RETRY_MS = 160_000;
const sameCareer = (left, right) =>
  JSON.stringify(careerPayload(left)) === JSON.stringify(careerPayload(right));

export class ProgressSync {
  constructor({
    request,
    loadLocal,
    persistLocal,
    createLocal,
    onRemoteRestore,
    schedule = (fn, delay = 1500) => setTimeout(fn, delay),
  }) {
    this.request = request;
    this.loadLocal = loadLocal;
    this.persistLocal = persistLocal;
    this.createLocal = createLocal;
    this.onRemoteRestore = onRemoteRestore;
    this.schedule = schedule;
    this.revision = null;
    this.ready = false;
    this.dirty = false;
    this.stopped = false;
    this.terminalError = null;
    this.retryAttempt = 0;
    this.timer = null;
    this.writing = null;
    this.needsRead = false;
    this.pristineOfflineCareer = null;
    this.persistenceFailed = false;
  }

  store(next) {
    if (this.persistLocal(next) === false) {
      this.persistenceFailed = true;
      return false;
    }
    return true;
  }

  async initialize() {
    if (this.stopped) return;
    const local = this.loadLocal();
    const result = await this.request("/api/save");
    if (this.stopped) return;
    if (!result?.ok) {
      if (TERMINAL_ERRORS.has(result?.code)) {
        this.terminalError = result.code;
      } else {
        if (local === null) {
          const created = this.createLocal();
          this.pristineOfflineCareer = JSON.stringify(careerProgress(created));
          this.store(created);
        }
        this.needsRead = true;
        this.dirty = local !== null;
        this.ready = true;
        this.retry();
      }
      return;
    }
    await this.restore(result.data?.save ?? null, local);
    this.ready = true;
    if (this.dirty) this.queue();
  }

  async restore(cloud, previous = null, notify = false) {
    const local = this.loadLocal() ?? previous;
    let selected = null;
    let cloudWins = false;
    if (cloud?.payload) {
      const starter =
        this.pristineOfflineCareer === null
          ? null
          : JSON.parse(this.pristineOfflineCareer);
      const pristine =
        starter !== null &&
        local !== null &&
        sameCareerProgress(local, starter);
      cloudWins =
        local === null ||
        starter !== null ||
        saveTimestamp(cloud.payload) >= saveTimestamp(local);
      if (local === null || pristine) {
        selected = {
          ...careerPayload(cloud.payload),
          settings: local?.settings ?? this.createLocal().settings,
        };
      } else if (starter !== null) {
        selected = {
          ...mergeStarterProgress(starter, local, cloud.payload),
          settings: local.settings,
        };
      } else {
        selected = chooseNewestSave(local, cloud.payload, local.settings);
      }
      if (this.store(selected)) {
        this.dirty =
          starter !== null
            ? !pristine
            : !cloudWins && !sameCareer(local, cloud.payload);
        this.pristineOfflineCareer = null;
      }
    } else {
      if (local === null) this.store(this.createLocal());
      this.dirty = local !== null;
    }
    this.revision = cloud?.revision ?? null;
    this.needsRead = false;
    this.retryAttempt = 0;
    if (
      notify &&
      cloud?.payload &&
      cloudWins &&
      (local === null || !sameCareer(local, cloud.payload))
    ) {
      this.onRemoteRestore?.(selected);
    }
  }

  changed() {
    if (!this.ready || this.stopped) return;
    this.dirty = true;
    this.queue();
  }

  queue() {
    if (this.stopped || this.terminalError || this.timer || this.writing)
      return;
    this.timer = this.schedule(() => {
      this.timer = null;
      return this.flush();
    });
  }

  confirmed() {
    return (
      this.ready &&
      !this.stopped &&
      !this.terminalError &&
      !this.dirty &&
      !this.needsRead &&
      !this.persistenceFailed
    );
  }

  async flush() {
    if (this.writing) {
      await this.writing;
      return this.confirmed();
    }
    if (this.confirmed()) return true;
    if (!this.ready || this.stopped || this.terminalError) return false;
    this.writing = this._flush();
    try {
      await this.writing;
    } finally {
      this.writing = null;
    }
    if (this.dirty && !this.stopped) this.queue();
    return this.confirmed();
  }

  async _flush() {
    for (
      let attempt = 0;
      attempt < 4 && (this.dirty || this.needsRead) && !this.stopped;
      attempt++
    ) {
      if (this.needsRead) {
        const read = await this.request("/api/save");
        if (this.stopped) return;
        if (read?.ok) {
          await this.restore(read.data?.save ?? null, null, true);
          continue;
        }
        if (TERMINAL_ERRORS.has(read?.code)) {
          this.terminalError = read.code;
          this.dirty = false;
          return;
        }
        this.retry();
        return;
      }
      const local = this.loadLocal();
      const payload = careerPayload(local);
      const result = await this.request("/api/save", {
        revision: this.revision,
        save: payload,
      });
      if (this.stopped) return;
      if (result?.ok && result.data?.save) {
        const server = result.data.save;
        this.revision = server.revision;
        const live = this.loadLocal();
        const changedDuringWrite = !sameCareerProgress(live, payload);
        if (changedDuringWrite) {
          const updatedAt = Math.max(
            saveTimestamp(live),
            saveTimestamp(server.payload) + 1,
          );
          this.store({
            ...careerPayload(live),
            settings: live.settings,
            updatedAt,
          });
          this.dirty = true;
        } else {
          if (saveTimestamp(server.payload) !== saveTimestamp(payload)) {
            this.store({
              ...withLocalRuntime(server.payload, live),
              settings: live.settings,
            });
          }
          this.dirty = false;
        }
        this.retryAttempt = 0;
        return;
      }
      if (result?.code === "save_conflict") {
        const cloud = result.data?.save ?? null;
        this.revision = cloud?.revision ?? null;
        if (!cloud?.payload) {
          this.retryAttempt = 0;
          continue;
        }
        const live = this.loadLocal() ?? local;
        const changedDuringWrite = !sameCareerProgress(live, payload);
        if (changedDuringWrite) {
          const updatedAt = Math.max(
            saveTimestamp(live),
            saveTimestamp(cloud.payload) + 1,
          );
          if (
            this.store({
              ...careerPayload(live),
              settings: live.settings,
              updatedAt,
            })
          )
            this.dirty = true;
          this.pristineOfflineCareer = null;
          this.retryAttempt = 0;
          return;
        }
        const selected = chooseNewestSave(
          payload,
          cloud.payload,
          live.settings,
        );
        const localWins = saveTimestamp(payload) > saveTimestamp(cloud.payload);
        const preserved = localWins
          ? { ...withLocalRuntime(selected, live), settings: live.settings }
          : selected;
        if (this.store(preserved)) this.dirty = localWins;
        this.pristineOfflineCareer = null;
        this.retryAttempt = 0;
        if (!localWins && !sameCareer(payload, cloud.payload)) {
          this.onRemoteRestore?.(selected);
        }
        return;
      }
      if (TERMINAL_ERRORS.has(result?.code)) {
        this.terminalError = result.code;
        this.dirty = false;
        return;
      }
      this.retry();
      return;
    }
    if (this.dirty && !this.stopped) this.retry();
  }

  retry() {
    if (this.stopped || this.terminalError || this.timer) return;
    const delay = Math.min(
      5000 * 2 ** Math.min(this.retryAttempt, 5),
      MAX_RETRY_MS,
    );
    this.retryAttempt += 1;
    this.timer = this.schedule(() => {
      this.timer = null;
      if (!this.stopped) return this.flush();
    }, delay);
  }

  async reset() {
    await this.stop();
    const current = this.loadLocal();
    const reset = this.createLocal();
    reset.settings = current?.settings ?? reset.settings;
    reset.updatedAt = Math.max(Date.now(), saveTimestamp(current) + 1);
    let confirmed = false;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await this.request("/api/save", {
          revision: this.revision,
          save: careerPayload(reset),
        });
        if (result?.ok && result.data?.save) {
          this.revision = result.data.save.revision;
          this.dirty = true;
          if (
            this.store({
              ...careerPayload(result.data.save.payload),
              settings: reset.settings,
            })
          ) {
            this.dirty = false;
            this.needsRead = false;
            this.pristineOfflineCareer = null;
            confirmed = true;
            return true;
          }
          return false;
        }
        if (result?.code !== "save_conflict") return false;
        const cloud = result.data?.save ?? null;
        this.revision = cloud?.revision ?? null;
        if (
          cloud?.payload &&
          saveTimestamp(cloud.payload) >= saveTimestamp(reset)
        )
          return false;
      }
      return false;
    } finally {
      if (!confirmed) {
        this.stopped = false;
        if (this.dirty) this.queue();
      }
    }
  }

  async stop() {
    this.stopped = true;
    if (this.timer !== null && typeof clearTimeout === "function")
      clearTimeout(this.timer);
    this.timer = null;
    if (this.writing) await this.writing;
  }
}
