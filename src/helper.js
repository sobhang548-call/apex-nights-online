// Module responsibility: shared browser helpers and small utility primitives.
let panel, log, input, send, status, toggle;
let wired = false;
let generation = 0;
let controller = null;
let busy = false;
let conversation = [];

function setBusy(value) {
  busy = value;
  send.disabled = value;
  input.readOnly = value;
  send.textContent = value ? "WAIT" : "ASK";
}

function row(role, text) {
  const node = document.createElement("div");
  node.className = `gate-helper-line gate-helper-${role === "user" ? "me" : "bot"}`;
  node.textContent = text;
  log.append(node);
  log.scrollTop = log.scrollHeight;
}

function messages(value) {
  if (
    !value ||
    value.ok !== true ||
    !Array.isArray(value.messages) ||
    value.messages.length > 12
  )
    return null;
  const clean = [];
  for (const item of value.messages) {
    if (
      !item ||
      !["user", "assistant"].includes(item.role) ||
      typeof item.text !== "string"
    )
      return null;
    clean.push({ role: item.role, text: item.text.slice(0, 4000) });
  }
  return clean;
}

function show(value) {
  log.textContent = "";
  const next = messages(value) || [];
  conversation = next;
  for (const item of next) row(item.role, item.text);
}

async function api(path, options = {}) {
  try {
    const response = await fetch(path, {
      method: options.body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      ...(options.body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(options.body),
          }),
    });
    let value = null;
    try {
      value = await response.json();
    } catch {
      /* fall back locally below */
    }
    return {
      ok: response.ok && !!value && typeof value === "object",
      data: value,
    };
  } catch (error) {
    if (error?.name === "AbortError")
      return { ok: false, aborted: true, data: null };
    return { ok: false, data: null };
  }
}

function localAnswer(text) {
  const q = text.toLowerCase();
  if (
    /save contents|chat history|personal data|privacy|help.*(?:see|access|send|share)/.test(
      q,
    ) ||
    (/password|cookie|token|secret/.test(q) &&
      /paste|share|send|expose|reveal|request|see|access|store|safe|protect|private/.test(
        q,
      ))
  ) {
    return "I never ask for or repeat passwords, cookies, tokens, secrets, save contents, or personal data, and you should not paste them here. HELP sends only your bounded question plus a fixed system prompt; no account, save, settings, or chat-history data is sent to the model. I cannot read or change your account or career.";
  }
  if (
    /help.*(?:after|sign|career|room|available|open|where)|(?:after|career|room|available|open|where).*help/.test(
      q,
    )
  ) {
    return "The HELP DESK is on the sign-in and create-account screen. It closes after sign-in and is not available in career, races, or rooms.";
  }
  if (
    /voice|microphone|\bmic\b|mute|deafen|realtimekit|echo|recording|transcription/.test(
      q,
    )
  ) {
    return "Room voice uses opt-in audio-only RealtimeKit; JOIN MIC is never automatic. The server checks authoritative room membership and issues authorized, short-lived, room-scoped tokens, so provider secrets stay server-side. Mute and Deafen are local controls. Reconnect, leave, close, and failure paths perform cleanup and restore audio. There is no recording, chat, transcription, summarization, or livestreaming. Game audio ducks while the local mic is live and restores on mute or leave without changing saved volume. Browser echo cancellation is requested, but do not expect or promise absolute acoustic-echo elimination.";
  }
  if (
    /leaderboard|standings|play time|best race|race average|three-race|top 10|top 20/.test(
      q,
    )
  ) {
    return "Public leaderboards show the top 10 from frozen published snapshots. Play Time ranks the greatest total play time first; RACE RECORDS lets you select a street race and shows its fastest records; TOWER PARKOUR shows the fastest APEX PARKOUR TOWER and SKYLINE TOWER JUMP runs. Public refresh only reloads the published snapshot and does not recompute standings. The owner schedules each board independently with a one-time refresh. Yesterday, Last week, Last month, and Last year are live owner dashboard period summaries, not public filters.";
  }
  if (
    /cloud|\bsaves?\b|\bsaving\b|sync|offline|revision|conflict|legacy|another device|cross-device|autosave/.test(
      q,
    )
  ) {
    return "Cloud saves store one career payload per authenticated player; identity comes only from the validated server session. Progress is local-first: changes persist to the account-scoped browser save immediately, and uploads are debounced. The newest valid updatedAt wins; offline or transient writes retry automatically. A revision conflict (save_conflict) fetches the current cloud row and reconciles without erasing newer progress. Device graphics, audio, and control settings stay local and are excluded from cloud career data. An unowned legacy local save can be claimed once by the first signed-in player and is never imported by another account.";
  }
  if (/parkour|apex parkour tower|skyline tower jump|split-screen/.test(q)) {
    return "The two courses are APEX PARKOUR TOWER and SKYLINE TOWER JUMP. In career, approach a course barrier and press Interact, Enter, or F to start. Career climbs pay a completion reward: $20,000 for APEX PARKOUR TOWER and $25,000 for SKYLINE TOWER JUMP. APEX PARKOUR TOWER has 60 seconds; SKYLINE TOWER JUMP has 130 seconds. LOCAL SPLIT-SCREEN supports up to 4 local drivers; join with A and Enter, then Ready up. Local split-screen uses manual shifting for every car, so use Q/E or the HUD shift controls. SEQUENTIAL PARKOUR needs 2–4 drivers. Drivers take turns in player-number order; only the active car can move, and gates must be hit in order. Reset or forfeit is DNF; lowest finish time wins. Online parkour uses the same two courses with server-run sequential turns and ordered gates. Split-screen and online parkour have no career rewards, payouts, unlocks, or records.";
  }
  if (/weather|overcast|\brain\b|\bsnow\b|wet road|visibility/.test(q)) {
    return "Weather changes automatically among clear, rain, and snow. OVERCAST appears before rain or snow. Rain and snow reduce grip and visibility, so brake earlier, steer gently, and leave more room. There is no player weather selector.";
  }
  if (/airport|airfield|bus terminal|bus station|coach terminal|fuel station|gas station|petrol|apex garage|garage|map|navigation|beacon|landmark|city|district|downtown|dockside|sunset|speed trap|drift zone/.test(q)) {
    return "APEX NIGHTS is divided into Dockside and the Coastline, Sunset District, Downtown, Midtown, Northgate, Foundry, West End, and the Ring Highway. The career race chain is Dockside Run → Sunset Sprint → Downtown Dash. The full city route also includes Dockside Sprint → Sunset Strip → Downtown Dash → Neon Mile → Harbor GP → Industrial Loop → Coast Run → Zenith Run → Midtown Mayhem → Ring of Fire → King of the City → City Legend. Use the city map to find every major landmark. AIRPORT / AIRFIELD is the large runway and terminal area: it is a navigation landmark and scenic destination, not a race garage. BUS TERMINAL is the covered transit hub with bus bays; use it as a city landmark when following a route. FUEL STATIONS are the glowing pump stops: slow down, pull beside a pump, and stop until the fuel refills. APEX GARAGE is the repair and customisation home: repair damage for free, tune upgrades, change paint, wheels, rear wing, underglow, and select a fleet car. APEX MOTORS is the dealer for new cars and win-locked models. APEX TOWER is the online multiplayer entrance. The map also marks fuel stations, extra garages, races, speed traps, drift zones, airports, the bus terminal, and other landmarks. Select a marker and follow the cyan navigation beacon; Amber means available, green means won, grey means locked, and cyan means a free-roam challenge.";
  }
  if (
    /tower|online|multiplayer|create room|join code|ready for online|\broom\b|\bhost\b|\bp1\b|countdown|teleport|collision|\bsolo\b/.test(
      q,
    )
  ) {
    return "Sign in, enter career mode, optionally use the garage or customisation, then drive through the open door 1 at APEX TOWER. The car and camera move inside, but no connection starts. Select READY FOR ONLINE at the local READY FOR ONLINE gate to close door 1 and reveal Create Room / Join Code. Cancel or a failed connection reopens the door and returns your car to the street. Rooms use six-character room codes and hold up to four players. The creator is P1 and host; every connected driver must be Ready, though a solo host can Ready and enter free roam. Only career-owned cars can be selected. Only the host/P1 can request a race, and the server checks the host's career save to confirm the selected race is completed. Cars are fixed at condition 100% and damage 0. The server teleports drivers to the starting grid and supplies the countdown; controls stay neutral until racing, and pause is blocked during countdown and racing. Online contacts use swept client-predicted collisions. Finishing waits for official results from the server after all players finish; only the host can return to free roam. Online races have no career rewards, payouts, unlocks, or records.";
  }
  if (/performance|fps|lag|stutter|slow|smooth|adaptive/.test(q)) {
    return "Open SETTINGS → QUALITY & AUDIO. Start with PERFORMANCE, lower RENDER SCALE toward 70–95%, set SHADOW DETAIL to LOW COST, and choose LEAN effects. ADAPTIVE PERFORMANCE is automatic and read-only, not a tuning control; it adjusts runtime quality from frame timing. Lower TRAFFIC DENSITY, close other GPU-heavy tabs, and plug in your charger.";
  }
  if (/quality|graphics|visual|look|blur|sharp/.test(q)) {
    return "Choose QUALITY for the clearest image, raise RENDER SCALE toward 110–125%, and use HIGH DETAIL shadows with CINEMATIC effects. If frames drop, return to BALANCED or lower render scale first. Graphics, audio, and control settings stay on this device.";
  }
  if (
    /career|\bcars?\b|condition|damage|fuel|repair|upgrade|tuning|customi[sz]|cosmetic|fleet|dealer|motors|win lock|limp mode|automatic|manual|buy.*car|unlock.*car/.test(
      q,
    )
  ) {
    return "You start in the BAVARIS SP 320 with $8,500. AUTO cars shift automatically; MANUAL cars use Q/E or the shift controls shown in the HUD. Local split-screen uses manual shifting for every car, so use Q/E or the HUD shift controls. Condition is 100 - damage: damage reduces power and grip, and at 100 damage limp mode locks out drifting and manual shifts until repaired. APEX GARAGE repairs for free and handles tuning, style, and fleet selection; it does not sell fuel. Fuel capacity is 100 litres and pumps charge $3.6 per litre. Empty fuel stalls the engine; roadside refuel arrives after 6 seconds, costs up to $600, and is free if you have no cash. Upgrades are ENGINE (max 5), TURBOCHARGER (max 4), GEARBOX (max 4), TYRES (max 5), SUSPENSION (max 4), BRAKES (max 4), WEIGHT REDUCTION (max 4), and NITROUS (max 3). Buy paint, wheels, rear wings, and underglow per car; METALLIC, GLOSS, and MATTE finishes are included, and owned cosmetics are retained per car. Purchased cars join the fleet immediately and become active; select them at APEX GARAGE or APEX MOTORS. APEX MOTORS dealer win locks are AERO V12 HYPER (5 wins), MARANELLO VELOCITA 812 (6 wins), AERO APEX R (8 wins), ZUFFEN ECLIPSE GT (8 wins), STUTTGAR ROYAL AWD (9 wins), AERO NIGHTDRIVE X (10 wins), and DETROIT MONARCH X (12 wins).";
  }
  if (/xbox|playstation|ps4|ps5|dualshock|dualsense/.test(q)) {
    return "Xbox controllers and PlayStation controllers, including PS5 DualSense and PS4 DualShock, work through the browser Gamepad API. Connect the controller before opening or reloading the game, use a supported desktop browser over HTTPS, then press any button once to wake it. Open SETTINGS → CONTROLLER to confirm detection. Xbox uses RT throttle, LT brake/reverse, A handbrake, X nitrous, LB/RB shift, Y interact, and B camera; PlayStation uses R2, L2, Cross, Square, L1/R1, Triangle, and Circle in the same positions. If it is not detected, reconnect by USB, close controller-mapping apps, reload the page, and click the game once so it has focus. AUTO cars shift automatically; MANUAL cars use LB/RB or L1/R1.";
  }
  if (/control|key|keyboard|controller|gamepad|bind/.test(q)) {
    return "Open SETTINGS → KEYBOARD or CONTROLLER. Select a binding and press the new key or button; conflicting bindings swap automatically. Defaults are W/S/A/D to drive, Space handbrake, both Shift keys for nitrous, F interact, C camera, R reset, and M map. Xbox and PlayStation controllers use the same standard browser layout; connect one before loading, press a button to wake it, and verify it under SETTINGS → CONTROLLER. AUTO cars shift automatically; MANUAL cars use Q/E on keyboard, LB/RB on Xbox, or L1/R1 on PlayStation. Local split-screen uses manual shifting for every car, so use the configured shift buttons or HUD controls.";
  }
  if (/drift|handbrake|nitro|nos|corner|coast/.test(q)) {
    return "Normal cornering stays planted. Brake and tap the handbrake to start a drift, then feed in throttle and countersteer without scrubbing away speed. Drifting recharges nitrous. Lift off to coast, and avoid collisions that can break the drift chain.";
  }
  if (/race|map|traffic|speed trap/.test(q)) {
    return "Race markers appear around the city. Complete races in sequence: after you finish the second race, the next event marker turns amber so you can find it. Finish in first place to record a public race win and earn the main payout; other finishes still unlock the next event but do not create a public leaderboard record. Press M or use the map and cyan navigation arrow to find races, fuel stations, and the garage. Speed traps and drift zones pay extra cash.";
  }
  if (/login|sign|account|password|owner|suspend/.test(q)) {
    return "Use SIGN IN for an existing account or CREATE ACCOUNT for a new driver. New accounts require a driver name, real name, reachable phone number, and a password of at least 8 characters. Phone numbers may include a leading +, spaces, parentheses, or hyphens. One browser holds one account; creating another replaces it after confirmation. Never share your password, verification codes, cookies, tokens, secrets, save contents, or personal data. This helper cannot change accounts.";
  }
  return "I can help with accounts, cloud saves, performance, graphics, controls, planted driving and drifting, cars, parkour, local split-screen, online play, dynamic weather, room voice, leaderboards, and settings. Try “How do cloud saves resolve conflicts?” or “How do I join an online room?” Never share passwords, cookies, tokens, secrets, save contents, or personal data.";
}

function showOffline(text, notice = "") {
  show({
    ok: true,
    messages: [
      { role: "user", text },
      { role: "assistant", text: localAnswer(text) },
    ],
  });
  status.textContent = notice
    ? `Game chatbot — ${notice}`
    : "Game chatbot — offline answers";
  setBusy(false);
}

async function ask(text) {
  const version = generation;
  controller?.abort();
  controller = new AbortController();
  setBusy(true);
  status.textContent = "Thinking…";
  row("user", text);
  input.value = "";
  // Controller help is deterministic and should not be replaced by a generic
  // model response, especially for PlayStation setup and button mapping.
  if (
    /playstation|ps4|ps5|dualshock|dualsense|controller|gamepad|keyboard|bind/.test(
      text.toLowerCase(),
    )
  ) {
    const answer = localAnswer(text);
    row("assistant", answer);
    conversation = [
      ...conversation,
      { role: "user", text },
      { role: "assistant", text: answer },
    ].slice(-12);
    status.textContent = "Game controls help";
    setBusy(false);
    return;
  }
  const requestId = crypto.randomUUID();
  const out = await api("/api/helper/message", {
    body: { requestId, text, history: conversation.slice(-8) },
  });
  if (version !== generation) return;
  const reply = messages(out.data);
  if (
    !out.ok ||
    out.data.state !== "completed" ||
    out.data.complete !== true ||
    out.data.requestId !== requestId ||
    !reply ||
    reply.length < 2 ||
    reply.at(-2)?.role !== "user" ||
    reply.at(-2)?.text !== text ||
    reply.at(-1)?.role !== "assistant"
  ) {
    showOffline(
      text,
      out.data?.error === "helper_rate_limited"
        ? "AI usage limit reached; try later."
        : "AI unavailable.",
    );
    return;
  }
  show({ ok: true, messages: reply });
  status.textContent =
    "Game chatbot — remembers the last few questions. Never share passwords, cookies, tokens, secrets, or save contents.";
  setBusy(false);
}

async function open() {
  const version = ++generation;
  controller?.abort();
  controller = new AbortController();
  panel.classList.remove("hidden");
  toggle.setAttribute("aria-expanded", "true");
  input.focus();
  setBusy(true);
  status.textContent = "Loading…";
  const out = await api("/api/helper");
  if (version !== generation) return;
  const ready = messages(out.data);
  if (
    !out.ok ||
    out.data.state !== "ready" ||
    out.data.complete !== true ||
    !ready
  ) {
    show({
      ok: true,
      messages: [
        {
          role: "assistant",
          text: "The APEX NIGHTS game chatbot is ready. Ask a question in your own words and ask follow-ups about accounts, saving, controls, cars, races, towers, parkour, local split-screen, online rooms, voice, performance, settings, weather, or leaderboards. I remember the last few messages in this chat. Never share passwords, cookies, tokens, secrets, save contents, or personal data.",
        },
      ],
    });
    status.textContent = "Game chatbot — offline answers";
    setBusy(false);
    return;
  }
  show({ ok: true, messages: conversation.length ? conversation : ready });
  status.textContent =
    "Game chatbot — remembers the last few questions. Never share passwords, cookies, tokens, secrets, or save contents.";
  setBusy(false);
}

export function closeHelper() {
  generation++;
  controller?.abort();
  controller = null;
  if (!panel) return;
  panel.classList.add("hidden");
  toggle.setAttribute("aria-expanded", "false");
  setBusy(false);
}

export function toggleHelper() {
  if (!wired) {
    const el = (id) => document.getElementById(id);
    panel = el("gateHelper");
    log = el("gateHelperLog");
    input = el("gateHelperText");
    send = el("gateHelperSend");
    status = el("gateHelperState");
    toggle = el("gateHelp");
    el("gateHelperClose").addEventListener("click", () => {
      closeHelper();
      toggle.focus();
    });
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeHelper();
        toggle.focus();
      }
    });
    el("gateHelperForm").addEventListener("submit", (event) => {
      event.preventDefault();
      if (!busy && input.value.trim()) void ask(input.value.trim());
    });
    wired = true;
  }
  if (panel.classList.contains("hidden")) void open();
  else closeHelper();
}
