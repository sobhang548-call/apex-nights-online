// Module responsibility: settings screen controls and persistence.
import {
  ACTIONS,
  PAD_LABELS,
  defaultControls,
  keyLabel,
  swapBinding,
  validKey,
} from "../input.js";
import { defaultSettings, writeSave } from "../storage.js";

const $ = (id) => document.getElementById(id);
const padLabel = (index) => (index < 0 ? "UNBOUND" : PAD_LABELS[index]);
const visibleControls = (root) =>
  Array.from(
    root.querySelectorAll('button, select, input, [tabindex="0"]'),
  ).filter(
    (el) =>
      !el.disabled &&
      !el.closest("[inert]") &&
      el.tabIndex >= 0 &&
      el.getClientRects().length,
  );

export class SettingsUI {
  constructor(game, input, menuNav, applyQuality, applyAdvanced = () => {}) {
    this.game = game;
    this.input = input;
    this.menuNav = menuNav;
    this.applyQuality = applyQuality;
    this.applyAdvanced = applyAdvanced;
    this.screen = $("settingsScreen");
    this.isOpen = false;
    this.capturing = null;
    this.tabs = Array.from(this.screen.querySelectorAll('[role="tab"]'));
    this.panels = Array.from(this.screen.querySelectorAll('[role="tabpanel"]'));
    this.keyButtons = new Map();
    this.padSelects = new Map();
    this.buildBindings();
    this.tabs.forEach((tab) =>
      tab.addEventListener("click", () => this.selectTab(tab)),
    );
    this.screen
      .querySelector("[data-close]")
      .addEventListener("click", () => this.close());
    $("settingsCancelCapture").addEventListener("click", () =>
      this.cancelCapture(),
    );
    this.screen.querySelectorAll("[data-reset-controls]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const section = btn.dataset.resetControls;
        const defaults = defaultControls();
        this.input.controls[section] = defaults[section];
        if (section === "pad")
          this.input.controls.sensitivity = defaults.sensitivity;
        this.commitControls(
          `${section === "pad" ? "Controller" : "Keyboard"} defaults restored.`,
        );
      }),
    );
    $("padSensitivity").addEventListener("input", (e) => {
      this.input.controls.sensitivity = Number(e.target.value);
      this.commitControls("Joystick sensitivity updated.");
    });
    $("qualitySeg")
      .querySelectorAll("button")
      .forEach((btn) =>
        btn.addEventListener("click", () => {
          this.game.save.settings.quality = btn.dataset.q;
          this.applyQuality(btn.dataset.q);
          this.refreshQuality();
          this.persist("Quality updated.");
        }),
      );
    $("volumeRange").addEventListener("input", (e) => {
      this.game.save.settings.volume = Number(e.target.value);
      this.game.audio.setVolume(Number(e.target.value) / 100);
      this.refreshQuality();
      this.persist("Volume updated.");
    });
    for (const name of ["music", "engine", "effects", "weather"]) {
      $(`${name}Range`).addEventListener("input", (e) => {
        const value = Number(e.target.value);
        this.game.save.settings[name] = value;
        this.game.audio.setCategory(name, value / 100);
        this.refreshQuality();
        this.persist(`${name[0].toUpperCase()}${name.slice(1)} level updated.`);
      });
    }
    $("renderScaleRange").addEventListener("input", (e) => {
      this.game.save.settings.renderScale = Number(e.target.value);
      this.applyAdvanced(this.game.save.settings, "renderScale");
      this.refreshQuality();
      this.persist("Render scale updated.");
    });
    $("shadowQualitySelect").addEventListener("change", (e) => {
      this.game.save.settings.shadowQuality = e.target.value;
      this.applyAdvanced(this.game.save.settings, "shadow");
      this.refreshQuality();
      this.persist("Shadow detail updated.");
    });
    $("lightingQualitySelect").addEventListener("change", (e) => {
      this.game.save.settings.lightingQuality = e.target.value;
      this.applyAdvanced(this.game.save.settings, "lighting");
      this.refreshQuality();
      this.persist("Lighting detail updated.");
    });
    $("effectsQualitySelect").addEventListener("change", (e) => {
      this.game.save.settings.effectsQuality = e.target.value;
      this.applyAdvanced(this.game.save.settings, "effects");
      this.refreshQuality();
      this.persist("Effects detail updated.");
    });
    $("antiAliasingSelect").addEventListener("change", (e) => {
      this.game.save.settings.antiAliasing = e.target.value;
      this.applyAdvanced(this.game.save.settings, "antiAliasing");
      this.refreshQuality();
      this.persist("Anti-aliasing updated.");
    });
    $("settingsResetQuality").addEventListener("click", () => {
      const defaults = defaultSettings();
      Object.assign(this.game.save.settings, {
        quality: defaults.quality,
        volume: defaults.volume,
        music: defaults.music,
        engine: defaults.engine,
        effects: defaults.effects,
        weather: defaults.weather,
        renderScale: defaults.renderScale,
        shadowQuality: defaults.shadowQuality,
        lightingQuality: defaults.lightingQuality,
        effectsQuality: defaults.effectsQuality,
        antiAliasing: defaults.antiAliasing,
      });
      this.applyQuality(this.game.save.settings.quality);
      this.game.audio.setVolume(defaults.volume / 100);
      for (const name of ["music", "engine", "effects", "weather"]) {
        this.game.audio.setCategory(name, defaults[name] / 100);
      }
      this.refreshQuality();
      this.persist("Quality and audio defaults restored.");
    });
    // Capture phase intercepts Escape before the application's pause listener.
    window.addEventListener("keydown", (e) => this.onKey(e), true);
    this.refreshBindings();
    this.refreshQuality();
    this.initTutorialLanguage();
  }

  initTutorialLanguage() {
    const buttons = Array.from(document.querySelectorAll("[data-tutorial-language]"));
    const panels = Array.from(document.querySelectorAll("[data-tutorial-panel]"));
    if (!buttons.length || !panels.length) return;
    const saved = window.localStorage.getItem("apex-nights-tutorial-language");
    const apply = (language) => {
      const next = language === "fa" ? "fa" : "en";
      buttons.forEach((button) => {
        const active = button.dataset.tutorialLanguage === next;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      panels.forEach((panel) => {
        const active = panel.dataset.tutorialPanel === next;
        panel.classList.toggle("hidden", !active);
        panel.hidden = !active;
      });
      window.localStorage.setItem("apex-nights-tutorial-language", next);
    };
    buttons.forEach((button) =>
      button.addEventListener("click", () => apply(button.dataset.tutorialLanguage)),
    );
    apply(saved || "en");
  }

  buildBindings() {
    for (const action of ACTIONS) {
      if (action.key) {
        const row = document.createElement("div");
        row.className = "binding-row";
        const label = document.createElement("span");
        label.textContent = action.label;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "binding-key";
        button.addEventListener("click", () => this.startCapture(action));
        row.append(label, button);
        $("keyboardBindings").append(row);
        this.keyButtons.set(action.id, button);
      }
      const row = document.createElement("div");
      row.className = "binding-row";
      const label = document.createElement("label");
      label.htmlFor = `bindPad-${action.id}`;
      label.textContent = action.label;
      const select = document.createElement("select");
      select.id = label.htmlFor;
      select.add(new Option("UNBOUND", "-1"));
      PAD_LABELS.forEach((text, index) => {
        if (index !== 9 && index !== 16)
          select.add(new Option(text, String(index)));
      });
      select.addEventListener("change", () => {
        const other = swapBinding(
          this.input.controls.pad,
          action.id,
          Number(select.value),
        );
        this.commitControls(this.bindingMessage(action, other));
      });
      row.append(label, select);
      $("padBindings").append(row);
      this.padSelects.set(action.id, select);
    }
  }

  bindingMessage(action, other) {
    return other
      ? `${action.label} swapped with ${ACTIONS.find((a) => a.id === other).label}.`
      : `${action.label} updated.`;
  }

  open() {
    if (this.isOpen || !["menu", "paused"].includes(this.game.state)) return;
    this.returnFocus = document.activeElement;
    this.isOpen = true;
    // Keep the underlying menu/pause intact but inaccessible to clicks and Tab.
    this.underlay = $(
      this.game.state === "menu" ? "menuScreen" : "pauseScreen",
    );
    this.wasInert = this.underlay.inert;
    this.underlay.inert = true;
    this.underlay.classList.add("parked");
    this.screen.classList.remove("hidden");
    this.input.setMenuMode(true);
    this.input.releaseAll();
    this.menuNav.clear();
    this.refreshBindings();
    this.refreshQuality();
    this.status("Changes save automatically. Conflicting bindings swap.");
    this.tabs
      .find((tab) => tab.getAttribute("aria-selected") === "true")
      .focus();
  }

  close() {
    if (!this.isOpen) return;
    this.cancelCapture(false);
    this.isOpen = false;
    this.screen.classList.add("hidden");
    this.underlay.inert = this.wasInert;
    this.underlay.classList.remove("parked");
    this.input.releaseAll();
    this.menuNav.clear();
    this.returnFocus?.focus();
  }

  selectTab(tab) {
    if (this.capturing) return;
    this.tabs.forEach((t) => {
      const selected = t === tab;
      t.setAttribute("aria-selected", String(selected));
      t.tabIndex = selected ? 0 : -1;
    });
    this.panels.forEach((panel) => {
      const hidden = panel.id !== tab.dataset.settingsTab;
      panel.hidden = hidden;
      panel.classList.toggle("hidden", hidden);
    });
    this.input.releaseAll();
    this.menuNav.clear();
    tab.focus();
  }

  startCapture(action) {
    this.capturing = action;
    $("settingsCapture").classList.remove("hidden");
    $("settingsCaptureText").textContent =
      `Press a new key for ${action.label}. Escape / pad B cancels.`;
    this.tabs[0].parentElement.inert = true;
    this.panels.forEach((panel) => {
      panel.inert = true;
    });
    this.status(`Listening for ${action.label}…`);
    this.input.setCapture((value, device) => {
      if (
        (device === "keyboard" && value === "Escape") ||
        (device === "pad" && (value === 1 || value === 9))
      ) {
        this.cancelCapture();
        return;
      }
      if (device !== "keyboard") return;
      if (!validKey(value)) {
        this.status(
          "That key is reserved or unsupported. Choose another key, or Escape to cancel.",
        );
        return;
      }
      const other = swapBinding(this.input.controls.keyboard, action.id, value);
      this.cancelCapture(false);
      this.commitControls(this.bindingMessage(action, other));
    });
    $("settingsCancelCapture").focus();
  }

  cancelCapture(announce = true) {
    const action = this.capturing;
    this.capturing = null;
    this.input.setCapture(null);
    $("settingsCapture").classList.add("hidden");
    this.tabs[0].parentElement.inert = false;
    this.panels.forEach((panel) => {
      panel.inert = false;
    });
    if (action) {
      this.menuNav.clear();
      this.keyButtons.get(action.id)?.focus();
      if (announce) this.status("Capture cancelled. Binding unchanged.");
    }
  }

  onKey(e) {
    if (!this.isOpen) return;
    if (e.code === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      // Escape backs out one layer: cancel a live capture first, close otherwise.
      if (this.capturing) this.cancelCapture();
      else this.close();
      return;
    }
    if (e.key === "Tab") {
      const controls = visibleControls(this.screen);
      const first = controls[0],
        last = controls[controls.length - 1];
      if (
        e.shiftKey &&
        (document.activeElement === first ||
          !controls.includes(document.activeElement))
      ) {
        e.preventDefault();
        last?.focus();
      } else if (
        !e.shiftKey &&
        (document.activeElement === last ||
          !controls.includes(document.activeElement))
      ) {
        e.preventDefault();
        first?.focus();
      }
    }
    const tab = e.target.closest('[role="tab"]');
    if (tab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const i =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? this.tabs.length - 1
            : (this.tabs.indexOf(tab) +
                (e.key === "ArrowRight" ? 1 : -1) +
                this.tabs.length) %
              this.tabs.length;
      this.selectTab(this.tabs[i]);
    }
  }

  update() {
    if (!this.isOpen) return;
    this.refreshAdaptiveQuality();
    const names = this.input.padSlots
      .map((s) => `PAD ${s.index + 1}: ${s.name}`)
      .join(" · ");
    const status =
      names ||
      "No controller detected. Connect one and press a button; bindings can be edited offline.";
    if (this.padStatus !== status) {
      this.padStatus = status;
      $("settingsPadStatus").textContent = status;
    }
  }

  commitControls(message) {
    this.input.configure(this.input.controls);
    this.game.save.settings.controls = this.input.controls;
    this.refreshBindings();
    this.persist(message);
  }

  persist(message) {
    // Write only the existing save object; autosave would copy a split session
    // car's pose/fuel into the parked career car.
    const saved = writeSave(this.game.save, { touch: false });
    this.status(
      saved
        ? `${message} Saved.`
        : `${message} Not saved: browser storage is unavailable.`,
    );
  }

  status(text) {
    $("settingsStatus").textContent = text;
  }

  refreshQuality() {
    const {
      quality,
      volume,
      renderScale,
      shadowQuality,
      lightingQuality,
      effectsQuality,
      antiAliasing,
    } = this.game.save.settings;
    $("qualitySeg")
      .querySelectorAll("button")
      .forEach((btn) => {
        const selected = btn.dataset.q === quality;
        btn.classList.toggle("active", selected);
        btn.setAttribute("aria-pressed", String(selected));
      });
    $("volumeRange").value = String(volume);
    $("volumeValue").textContent = `${volume}%`;
    for (const name of ["music", "engine", "effects", "weather"]) {
      const value = this.game.save.settings[name];
      $(`${name}Range`).value = String(value);
      $(`${name}Value`).textContent = `${value}%`;
    }
    $("renderScaleRange").value = String(renderScale);
    $("renderScaleValue").textContent = `${renderScale}%`;
    $("shadowQualitySelect").value = shadowQuality;
    $("lightingQualitySelect").value = lightingQuality;
    $("effectsQualitySelect").value = effectsQuality;
    $("antiAliasingSelect").value = antiAliasing;
    this.refreshAdaptiveQuality();
  }

  refreshAdaptiveQuality() {
    const output = $("adaptiveQualityValue");
    const profile = this.game.adaptiveQuality?.profile;
    if (!output || !profile) return;
    const text =
      profile.renderScale === 1
        ? "AUTO · FULL"
        : `AUTO · ${Math.round(profile.renderScale * 100)}%`;
    if (output.textContent !== text) output.textContent = text;
  }

  refreshBindings() {
    const controls = this.input.controls;
    for (const action of ACTIONS) {
      const button = this.keyButtons.get(action.id);
      if (button) {
        button.textContent = keyLabel(controls.keyboard[action.id]);
        button.setAttribute(
          "aria-label",
          `${action.label}: ${button.textContent}. Change binding`,
        );
      }
      this.padSelects.get(action.id).value = String(controls.pad[action.id]);
    }
    $("padSensitivity").value = String(controls.sensitivity);
    $("padSensitivityValue").textContent =
      `${controls.sensitivity.toFixed(2)}×`;
    $("padSensitivity").setAttribute(
      "aria-valuetext",
      `${controls.sensitivity.toFixed(2)} times`,
    );
    const hints = ACTIONS.filter(
      (a) =>
        a.key &&
        ![
          "chase",
          "hood",
          "cameraLeft",
          "cameraRight",
          "rear",
          "vote",
        ].includes(a.id),
    );
    for (const [target, tutorial] of [
      [$("menuControlHints"), false],
      [$("tutorialBindings"), true],
    ]) {
      target.replaceChildren();
      for (const action of hints) {
        const row = document.createElement("div");
        row.className = tutorial ? "guide-row settings-guide-row" : "foot-item";
        const kb = document.createElement("span");
        kb.className = tutorial ? "" : "kb-only";
        kb.textContent = `${keyLabel(controls.keyboard[action.id])} · ${action.label}`;
        const pad = document.createElement("span");
        pad.className = tutorial ? "settings-pad-hint" : "pad-only";
        const binding =
          action.id === "left" || action.id === "right"
            ? "Left stick"
            : padLabel(controls.pad[action.id]);
        pad.textContent = tutorial ? binding : `${binding} · ${action.label}`;
        row.append(kb, pad);
        target.append(row);
      }
    }
    // Static HTML hints we own, excluding the lobby's deliberately fixed keys.
    for (const kbd of document.querySelectorAll("[data-key-action]")) {
      kbd.textContent = keyLabel(controls.keyboard[kbd.dataset.keyAction]);
    }
  }
}
