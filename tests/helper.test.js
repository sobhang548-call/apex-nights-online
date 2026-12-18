import test from "node:test";
import assert from "node:assert/strict";

let fixtureNumber = 0;

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeElement({ hidden = false } = {}) {
  const classes = new Set(hidden ? ["hidden"] : []);
  const listeners = new Map();
  const children = [];
  let text = "";
  return {
    children,
    disabled: false,
    readOnly: false,
    value: "",
    scrollTop: 0,
    scrollHeight: 100,
    attributes: {},
    classList: {
      contains: (name) => classes.has(name),
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
    },
    get textContent() {
      return text;
    },
    set textContent(value) {
      text = String(value);
      if (text === "") children.length = 0;
    },
    get innerHTML() {
      return "";
    },
    set innerHTML(value) {
      assert.fail(`helper must render with textContent, not ${value}`);
    },
    append(node) {
      children.push(node);
      text += node.textContent;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || [])
        fn({ preventDefault() {}, ...event });
    },
    focus() {
      this.focused = true;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
}

function fixture(t) {
  const number = ++fixtureNumber;
  const ids = [
    "gateHelper",
    "gateHelperLog",
    "gateHelperText",
    "gateHelperSend",
    "gateHelperState",
    "gateHelp",
    "gateHelperClose",
    "gateHelperForm",
  ];
  const elements = Object.fromEntries(
    ids.map((id) => [id, fakeElement({ hidden: id === "gateHelper" })]),
  );
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  const oldFetch = globalThis.fetch;
  const calls = [];
  globalThis.document = {
    getElementById: (id) => elements[id] || null,
    createElement: () => fakeElement(),
  };
  globalThis.window = { location: { hostname: "localhost", search: "" } };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    throw new Error(`unexpected fetch: ${url}`);
  };
  return {
    elements,
    calls,
    helper: null,
    async load() {
      this.helper = await import(`../src/helper.js?fixture=${number}`);
      return this.helper;
    },
    submit() {
      elements.gateHelperForm.dispatch("submit");
    },
    cleanup() {
      this.helper?.closeHelper();
      globalThis.document = oldDocument;
      globalThis.window = oldWindow;
      globalThis.fetch = oldFetch;
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const completed = (
  requestId,
  answer = "Try PERFORMANCE mode and lower render scale.",
) => ({
  ok: true,
  state: "completed",
  complete: true,
  requestId,
  messages: [
    { role: "user", text: "How do I improve FPS?" },
    { role: "assistant", text: answer },
  ],
});

async function offlineAnswer(t, question) {
  const f = fixture(t);
  t.after(() => f.cleanup());
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    if (url === "/api/helper")
      return Response.json({
        ok: true,
        state: "ready",
        complete: true,
        messages: [],
      });
    return Response.json({ error: "helper_unavailable" }, { status: 503 });
  };
  const helper = await f.load();
  helper.toggleHelper();
  await settle();
  f.elements.gateHelperText.value = question;
  f.submit();
  await settle();
  const answer = f.elements.gateHelperLog.children.at(-1)?.textContent || "";
  assert.match(f.elements.gateHelperState.textContent, /Game chatbot|Offline game help/i);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    ["/api/helper", "/api/helper/message"],
  );
  return { answer, state: f.elements.gateHelperState.textContent };
}

test("helper opens with only a cancellable same-origin GET and renders AI text safely", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  const helper = await f.load();
  const waiting = deferred();
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    return waiting.promise;
  };

  helper.toggleHelper();
  assert.equal(f.elements.gateHelper.classList.contains("hidden"), false);
  assert.equal(f.elements.gateHelp.attributes["aria-expanded"], "true");
  assert.match(f.elements.gateHelperState.textContent, /Loading/i);
  assert.equal(f.elements.gateHelperSend.disabled, true);
  assert.equal(f.elements.gateHelperSend.textContent, "WAIT");
  assert.equal(f.elements.gateHelperText.readOnly, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "/api/helper");
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(f.calls[0].init.credentials, "same-origin");
  assert.equal(f.calls[0].init.cache, "no-store");
  assert.ok(f.calls[0].init.signal instanceof AbortSignal);

  waiting.resolve(
    Response.json({
      ok: true,
      state: "ready",
      complete: true,
      messages: [{ role: "assistant", text: "AI game help is ready." }],
    }),
  );
  await settle();
  assert.equal(f.elements.gateHelperLog.textContent, "AI game help is ready.");
  assert.equal(f.elements.gateHelperLog.innerHTML, "");
  assert.match(f.elements.gateHelperState.textContent, /AI game help|Game chatbot/i);
  assert.equal(f.elements.gateHelperSend.disabled, false);
  assert.equal(f.elements.gateHelperText.readOnly, false);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    ["/api/helper"],
  );
});

test("helper asks with one same-origin JSON POST and preserves loading, busy, and AI states", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  const helper = await f.load();
  const waiting = deferred();
  let sent;
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    if (url === "/api/helper")
      return Response.json({
        ok: true,
        state: "ready",
        complete: true,
        messages: [],
      });
    sent = JSON.parse(init.body);
    return waiting.promise;
  };

  helper.toggleHelper();
  await settle();
  f.elements.gateHelperText.value = "How do I improve FPS?";
  f.submit();
  assert.equal(f.elements.gateHelperState.textContent, "Thinking…");
  assert.equal(f.elements.gateHelperSend.disabled, true);
  assert.equal(f.elements.gateHelperText.value, "");
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].url, "/api/helper/message");
  assert.equal(f.calls[1].init.method, "POST");
  assert.equal(f.calls[1].init.credentials, "same-origin");
  assert.equal(f.calls[1].init.cache, "no-store");
  assert.equal(f.calls[1].init.headers["content-type"], "application/json");
  assert.ok(f.calls[1].init.signal instanceof AbortSignal);
  assert.match(
    sent.requestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  assert.deepEqual(Object.keys(sent).sort(), ["history", "requestId", "text"]);
  assert.deepEqual(sent.history, []);
  assert.equal(sent.text, "How do I improve FPS?");

  const answer = '<script>alert("not rendered")</script> Use BALANCED mode.';
  waiting.resolve(
    Response.json({
      ...completed(sent.requestId, answer),
      messages: [
        { role: "user", text: sent.text },
        { role: "assistant", text: answer },
      ],
    }),
  );
  await settle();
  assert.match(f.elements.gateHelperLog.textContent, /<script>alert/);
  assert.equal(f.elements.gateHelperLog.innerHTML, "");
  assert.match(f.elements.gateHelperState.textContent, /AI game help|Game chatbot/i);
  assert.equal(f.elements.gateHelperSend.disabled, false);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    ["/api/helper", "/api/helper/message"],
  );
});

test("provider errors retain a labelled offline answer and never expose provider detail", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  const helper = await f.load();
  const question = "How do I enter Apex Tower and join an online room?";
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    if (url === "/api/helper")
      return Response.json({
        ok: true,
        state: "ready",
        complete: true,
        messages: [],
      });
    return Response.json(
      { error: "provider-secret-model-detail" },
      { status: 503 },
    );
  };

  helper.toggleHelper();
  await settle();
  f.elements.gateHelperText.value = question;
  f.submit();
  await settle();
  const rendered = f.elements.gateHelperLog.textContent;
  assert.match(rendered, /Offline game help|door 1/i);
  assert.match(rendered, /READY FOR ONLINE/);
  assert.match(rendered, /Create Room/);
  assert.match(rendered, /Join Code/);
  assert.match(
    rendered,
    /returns? (?:your )?car to the street|returns? to the street/i,
  );
  assert.match(f.elements.gateHelperState.textContent, /Game chatbot|Offline game help/i);
  assert.doesNotMatch(
    `${rendered} ${f.elements.gateHelperState.textContent}`,
    /provider-secret-model-detail/,
  );
  assert.equal(f.elements.gateHelperSend.disabled, false);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    ["/api/helper", "/api/helper/message"],
  );
});

test("closing aborts requests and an older GET cannot overwrite a reopened helper", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  const helper = await f.load();
  const first = deferred();
  let gets = 0;
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    gets += 1;
    if (gets === 1) return first.promise;
    return Response.json({
      ok: true,
      state: "ready",
      complete: true,
      messages: [{ role: "assistant", text: "Fresh AI help." }],
    });
  };

  helper.toggleHelper();
  helper.closeHelper();
  assert.equal(f.calls[0].init.signal.aborted, true);
  assert.equal(f.elements.gateHelper.classList.contains("hidden"), true);
  assert.equal(f.elements.gateHelp.attributes["aria-expanded"], "false");
  assert.equal(f.elements.gateHelperSend.disabled, false);

  helper.toggleHelper();
  await settle();
  first.resolve(
    Response.json({
      ok: true,
      state: "ready",
      complete: true,
      messages: [{ role: "assistant", text: "Stale AI help." }],
    }),
  );
  await settle();
  assert.equal(f.elements.gateHelperLog.textContent, "Fresh AI help.");
  assert.equal(f.calls[1].init.signal.aborted, false);
});

test("closing aborts a message and a late reply cannot replace the next conversation", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  const helper = await f.load();
  const oldReply = deferred();
  let posts = 0;
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    if (url === "/api/helper")
      return Response.json({
        ok: true,
        state: "ready",
        complete: true,
        messages: [],
      });
    posts += 1;
    if (posts === 1) return oldReply.promise;
    const body = JSON.parse(init.body);
    return Response.json({
      ...completed(body.requestId, "New AI answer."),
      messages: [
        { role: "user", text: body.text },
        { role: "assistant", text: "New AI answer." },
      ],
    });
  };

  helper.toggleHelper();
  await settle();
  f.elements.gateHelperText.value = "First question";
  f.submit();
  const firstPost = f.calls.find((call) => call.init.method === "POST");
  helper.closeHelper();
  assert.equal(firstPost.init.signal.aborted, true);

  helper.toggleHelper();
  await settle();
  f.elements.gateHelperText.value = "Second question";
  f.submit();
  await settle();
  const secondRequestId = JSON.parse(
    f.calls.filter((call) => call.init.method === "POST")[1].init.body,
  ).requestId;
  oldReply.resolve(
    Response.json({
      ...completed(secondRequestId, "Old AI answer."),
      messages: [
        { role: "user", text: "First question" },
        { role: "assistant", text: "Old AI answer." },
      ],
    }),
  );
  await settle();
  assert.match(f.elements.gateHelperLog.textContent, /Second question/);
  assert.match(f.elements.gateHelperLog.textContent, /New AI answer/);
  assert.doesNotMatch(
    f.elements.gateHelperLog.textContent,
    /Old AI answer|First question/,
  );
});

test("offline fallback explains account-scoped cloud saves and conflict reconciliation", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How do cloud saves choose progress across devices, retry offline writes, and handle revision conflicts or a legacy save?",
  );
  for (const rule of [
    /one career (?:payload|save).*authenticated player/i,
    /identity.*validated server session/i,
    /local-first/i,
    /account-scoped/i,
    /debounced/i,
    /newest valid updatedAt/i,
    /offline.*retry|retry.*offline/i,
    /revision conflict|save_conflict/i,
    /without erasing newer progress/i,
    /device .*settings.*stay local.*excluded from cloud/i,
    /legacy.*claim.*once/i,
    /never.*another account/i,
  ])
    assert.match(answer, rule);
});

test("offline fallback explains airport, bus terminal, fuel station, garage, map, and tower landmarks", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "Where are the airport, bus terminal, fuel stations, APEX Garage, map, and APEX Tower?",
  );
  for (const rule of [
    /AIRPORT.*AIRFIELD/i,
    /BUS TERMINAL/i,
    /FUEL STATIONS.*pump/i,
    /APEX GARAGE.*repair.*custom/i,
    /APEX MOTORS/i,
    /APEX TOWER/i,
    /cyan navigation beacon/i,
  ])
    assert.match(answer, rule);
});

test("offline fallback explains current career condition, fuel, garage, fleet, and dealer rules", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How do vehicle condition, fuel, free repairs, tuning, cosmetics, fleet, and dealer win locks work?",
  );
  for (const rule of [
    /BAVARIS SP 320/i,
    /\$8,500/i,
    /condition.*100.*damage/i,
    /damage reduces power and grip/i,
    /limp mode/i,
    /APEX GARAGE.*repairs? for free/i,
    /100 litres/i,
    /\$3\.6 per litre/i,
    /empty fuel.*stalls/i,
    /6 seconds/i,
    /up to \$600/i,
    /METALLIC.*GLOSS.*MATTE/i,
    /wheels.*rear wings.*underglow/i,
    /retained.*(?:per car|each car)/i,
    /purchased cars.*fleet/i,
    /AERO V12 HYPER[^.;]{0,30}\b5\b/i,
    /MARANELLO VELOCITA 812[^.;]{0,30}\b6\b/i,
    /AERO APEX R[^.;]{0,30}\b8\b/i,
    /ZUFFEN ECLIPSE GT[^.;]{0,30}\b8\b/i,
    /STUTTGAR ROYAL AWD[^.;]{0,30}\b9\b/i,
    /AERO NIGHTDRIVE X[^.;]{0,30}\b10\b/i,
    /DETROIT MONARCH X[^.;]{0,30}\b12\b/i,
  ])
    assert.match(answer, rule);
  for (const [name, max] of [
    ["ENGINE", 5],
    ["TURBOCHARGER", 4],
    ["GEARBOX", 4],
    ["TYRES", 5],
    ["SUSPENSION", 4],
    ["BRAKES", 4],
    ["WEIGHT REDUCTION", 4],
    ["NITROUS", 3],
  ])
    assert.match(answer, new RegExp(`${name}[^.;]{0,30}\\b${max}\\b`, "i"));
});

test("offline fallback explains the complete online room and race lifecycle", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How do I enter an online room and how do Ready, host races, pause, collisions, and results work?",
  );
  for (const rule of [
    /open door 1 at APEX TOWER/i,
    /local READY FOR ONLINE gate/i,
    /six-character room codes/i,
    /four players/i,
    /P1.*host/i,
    /every connected driver.*Ready/i,
    /solo host.*Ready.*free roam/i,
    /career-owned cars/i,
    /host.*race.*server.*career save.*completed/i,
    /condition.*100%.*damage.*0/i,
    /teleport.*starting grid/i,
    /server.*countdown/i,
    /pause.*countdown.*racing/i,
    /swept client-predicted collisions/i,
    /official results.*(?:server|all players)/i,
    /host.*return.*free roam/i,
    /no career (?:rewards|payout|unlocks|records)/i,
    /Cancel or a failed connection.*reopens.*returns.*street/i,
  ])
    assert.match(answer, rule);
});

test("offline parkour answer covers both courses, sequential local and online turns, and no rewards", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How do APEX PARKOUR TOWER and SKYLINE TOWER JUMP work in career, local split-screen, and online parkour?",
  );
  for (const rule of [
    /APEX PARKOUR TOWER/i,
    /SKYLINE TOWER JUMP/i,
    /career.*Interact, Enter, or F/i,
    /career climbs pay a completion reward/i,
    /LOCAL SPLIT-SCREEN.*up to 4 local drivers/i,
    /join with A.*ENTER/i,
    /SEQUENTIAL PARKOUR needs 2–4 drivers/i,
    /player-number order/i,
    /only the active car can move/i,
    /gates must be hit in order/i,
    /reset or forfeit is DNF/i,
    /lowest finish time wins/i,
    /online parkour.*same two courses/i,
    /server-run sequential turns and ordered gates/i,
    /split-screen and online parkour.*no career rewards, payouts, unlocks, or records/i,
  ])
    assert.match(answer, rule);
});

test("offline city answer covers districts, facilities, the full race chain, and navigation", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "What is in the city, what races and facilities can I find, and how do I navigate?",
  );
  for (const rule of [
    /Dockside.*Coastline.*Sunset District.*Downtown.*Midtown/i,
    /Northgate.*Foundry.*West End.*Ring Highway/i,
    /Dockside Sprint.*Sunset Strip.*Downtown Dash.*Neon Mile.*Harbor GP/i,
    /Industrial Loop.*Coast Run.*Zenith Run.*Midtown Mayhem.*Ring of Fire/i,
    /King of the City.*City Legend/i,
    /APEX GARAGE.*APEX MOTORS/i,
    /fuel stations.*extra garages/i,
    /speed traps.*drift zones.*airports.*landmarks/i,
    /cyan navigation beacon/i,
    /Amber means available.*green means won.*grey means locked/i,
  ])
    assert.match(answer, rule);
});

test("offline weather answer explains automatic changes and their handling effect", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "Why does the weather change between rain and snow, and how should I drive in it?",
  );
  for (const rule of [
    /weather changes automatically/i,
    /clear, rain, and snow/i,
    /OVERCAST.*before rain or snow/i,
    /rain and snow reduce grip and visibility/i,
    /brake earlier/i,
    /no player weather selector/i,
  ])
    assert.match(answer, rule);
});

test("offline fallback explains opt-in audio-only voice and its limits", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How does room voice work? What do Mute and Deafen do, and is it recording or transcription?",
  );
  for (const rule of [
    /opt-in.*audio-only RealtimeKit/i,
    /server.*(?:authorized|issued|minted).*room.*tokens/i,
    /Mute.*Deafen/i,
    /reconnect.*cleanup/i,
    /no recording.*chat.*transcription/i,
    /game audio.*ducks.*local mic/i,
    /browser echo cancellation/i,
    /not.*promise absolute acoustic-echo elimination/i,
  ])
    assert.match(answer, rule);
});

test("offline fallback distinguishes published leaderboards from owner period summaries", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How do Play Time, selectable race records, tower parkour, published standings, refresh periods, and owner summaries work?",
  );
  for (const rule of [
    /Play Time.*(?:greatest|highest|most).*first/i,
    /RACE RECORDS.*select.*street race.*TOWER PARKOUR/i,
    /top 10/i,
    /frozen (?:published )?snapshots?/i,
    /public refresh.*published snapshot.*(?:does not|not).*recompute/i,
    /owner.*one-time refresh/i,
    /Yesterday.*Last week.*Last month.*Last year.*owner dashboard/i,
  ])
    assert.match(answer, rule);
});

test("offline controls answer names both default Shift boost keys and distinguishes transmissions", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "Which default keys boost, shift gears, interact, and change the camera?",
  );
  assert.match(answer, /both Shift keys.*nitrous/i);
  assert.match(answer, /AUTO cars shift automatically/i);
  assert.match(answer, /MANUAL cars use Q\/E/i);
  assert.match(answer, /split-screen.*manual shifting.*every car/i);
  assert.match(answer, /F.*interact/i);
  assert.match(answer, /C.*camera/i);
  assert.doesNotMatch(answer, /only Left Shift/i);
});

test("offline performance answer describes Adaptive Performance as automatic and read-only", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How can I improve FPS? Is Adaptive Performance a tuning slider?",
  );
  assert.match(answer, /PERFORMANCE/i);
  assert.match(
    answer,
    /ADAPTIVE PERFORMANCE.*automatic.*read-only.*not a tuning control/i,
  );
  assert.match(answer, /RENDER SCALE/i);
  assert.doesNotMatch(
    answer,
    /ADAPTIVE PERFORMANCE (?:is )?(?:a )?(?:slider|preset|tuning control)/i,
  );
});

test("offline fallback states HELP closes after sign-in and is not in career or rooms", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "Can I use HELP after I sign in or while I am in a career room?",
  );
  assert.match(answer, /sign-in and create-account screen/i);
  assert.match(answer, /closes after sign-in/i);
  assert.match(answer, /not available.*(?:career|rooms)/i);
});

test("offline privacy answer refuses sensitive data and describes the model boundary", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "Can I paste my password, cookie, room token, or save contents here? Does HELP see my account or chat history?",
  );
  assert.match(
    answer,
    /never (?:ask for|request|repeat).*passwords.*cookies.*tokens.*secrets.*save contents.*personal data/i,
  );
  assert.match(answer, /only.*(?:bounded )?question.*fixed system prompt/i);
  assert.match(
    answer,
    /no account.*save.*(?:settings|history).*sent to the model/i,
  );
});

test("offline readiness copy states that the chatbot covers the whole game", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    throw new Error("offline");
  };
  const helper = await f.load();
  helper.toggleHelper();
  await settle();
  const ready = f.elements.gateHelperLog.textContent;
  assert.match(ready, /game chatbot is ready|Offline game help is ready/i);
  assert.doesNotMatch(ready, /sign-in and create-account screen/i);
  assert.doesNotMatch(ready, /closes after sign-in/i);
  assert.match(ready, /parkour/i);
  assert.match(ready, /split-screen/i);
  assert.match(ready, /weather/i);
  assert.match(
    ready,
    /passwords.*cookies.*tokens.*secrets.*save contents.*personal data/i,
  );
  assert.match(f.elements.gateHelperState.textContent, /Game chatbot|Offline game help/i);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    ["/api/helper"],
  );
});

test("offline password-rule questions retain account help rather than a privacy refusal", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "What are the password requirements for creating an account?",
  );
  assert.match(answer, /CREATE ACCOUNT/i);
  assert.match(answer, /at least 8 characters/i);
  assert.doesNotMatch(answer, /never ask for or repeat/i);
});

test("offline career answer preserves automatic and manual transmission help", async (t) => {
  const { answer } = await offlineAnswer(
    t,
    "How do automatic and manual transmissions work?",
  );
  assert.match(answer, /AUTO cars shift automatically/i);
  assert.match(answer, /MANUAL cars use Q\/E/i);
});

test("offline default answer advertises parkour, split-screen, and weather help", async (t) => {
  const { answer } = await offlineAnswer(t, "What topics can you help with?");
  assert.match(answer, /parkour/i);
  assert.match(answer, /split-screen/i);
  assert.match(answer, /weather/i);
});

test("malformed successful responses fall back offline without SSE, history, or polling", async (t) => {
  const f = fixture(t);
  t.after(() => f.cleanup());
  const helper = await f.load();
  globalThis.fetch = async (url, init) => {
    f.calls.push({ url, init });
    if (url === "/api/helper")
      return Response.json({
        ok: true,
        state: "ready",
        complete: true,
        messages: [],
      });
    return Response.json({
      ok: true,
      state: "running",
      messages: "not-an-array",
    });
  };

  helper.toggleHelper();
  await settle();
  f.elements.gateHelperText.value = "What are the driving controls?";
  f.submit();
  await settle();
  assert.match(f.elements.gateHelperLog.textContent, /W\/S\/A\/D|W, S, A, D/);
  assert.match(f.elements.gateHelperState.textContent, /Game chatbot|Offline game help/i);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    ["/api/helper", "/api/helper/message"],
  );
});
