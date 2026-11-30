import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createApplyStore } from "../src/apply/storage.js";
import { createElectronApplySessions, hashResumeFile } from "../src/desktop/apply-sessions.js";
import { bankWith } from "../test/apply-fixtures.js";
import { putFact } from "../src/apply/answer-bank.js";
import { createModelChooser } from "../src/apply/choices.js";
import {
  bankOf,
  fieldNo,
  libraryId,
  optionNo,
  scriptedAgent,
} from "../test/apply-agent-harness.js";
import { APPLICATION_LIMITS } from "../src/apply/agent/limits.js";

// A job page with no way in the rules know: the model's pick is "Begin your application",
// drawn as a link, a button, a role=button element, a label of a hidden submit button, or a
// link to another site. Its click handler would report itself; a form's send would too.
function modelEntryPage(mode) {
  const handler = `onclick="fetch('/clicked');event.preventDefault()"`;
  const control = {
    link: `<a href="/runner-flow.html" ${handler}>Begin your application</a>`,
    button: `<button type="button" ${handler}>Begin your application</button>`,
    div: `<div role="button" tabindex="0" ${handler}>Begin your application</div>`,
    label: `<form onsubmit="event.preventDefault();fetch('/submitted')"><button type="submit" id="send" hidden>Send</button></form><label for="send" role="button" ${handler.replace("event.preventDefault()", "0")}>Begin your application</label>`,
    foreign: `<a href="https://elsewhere.example/apply" ${handler}>Begin your application</a>`,
  }[mode];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Analyst</title></head><body><h1>Analyst</h1><p>Synthetic job description.</p><a href="#share">Share</a> ${control}</body></html>`;
}

// A job page whose way in the rules know, drawn so that a click on it would send a form, press
// another button through a label, or cannot be made by script, or (an untyped button in no
// form) is an ordinary button. A label of a checkbox is read as that checkbox's question, so
// the rules never reach its click; the page tests cover it.
function rulesEntryPage(mode) {
  const control = {
    "manual-form": `<form onsubmit="event.preventDefault();fetch('/submitted')"><button>Apply Manually</button></form>`,
    "label-button": `<button id="hidden-send" hidden onclick="fetch('/clicked')">Send</button><label for="hidden-send" role="button" style="display:inline-block">Apply now</label>`,
    svg: `<svg width="200" height="40"><a href="/runner-flow.html" onclick="fetch('/clicked')"><text x="0" y="20">Apply now</text></a></svg>`,
    "untyped-button": `<button onclick="location.href='/runner-flow.html'">Apply now</button>`,
  }[mode];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Analyst</title></head><body><h1>Analyst</h1><p>Synthetic job description.</p>${control}</body></html>`;
}

// Electron's ready event waits for module evaluation. Never top-level-await run().
if (process.versions.electron)
  run().catch(async () => {
    console.error("FAIL apply runner integration");
    (await import("electron")).app.exit(1);
  });

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  // A run that hangs ends itself instead of leaving a window open.
  setTimeout(() => {
    console.error("FAIL apply runner integration: watchdog fired");
    app.exit(3);
  }, 15 * 60_000).unref();
  const root = fileURLToPath(new URL("../", import.meta.url));
  const parent = path.join(root, "agent-notes", "model-choice", "report-25-runs");
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, "run-"));
  await mkdir(path.join(directory, "profile"), { recursive: true });
  await mkdir(path.join(directory, "session"), { recursive: true });
  app.setPath("userData", path.join(directory, "profile"));
  app.setPath("sessionData", path.join(directory, "session"));
  app.on("window-all-closed", () => {});
  // Every page of these flows is the program's own: none may come on the screen, popups and
  // entry windows included.
  let windowsMade = 0;
  let windowsShown = 0;
  app.on("browser-window-created", (_event, window) => {
    windowsMade++;
    if (window.isVisible()) windowsShown++;
    window.on("show", () => windowsShown++);
  });
  const files = new Map(
    await Promise.all(
      [
        "runner-flow.html",
        "runner-confirmation.html",
        "runner-submit-error.html",
        "workday-like.html",
        "agent/agent-form.html",
        "repeating-sections.html",
        "step-send.html",
      ].map(async (name) => [
        `/${name}`,
        await readFile(path.join(root, "test", "fixtures", "apply", name)),
      ]),
    ),
  );
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    hits.set(url.pathname, (hits.get(url.pathname) ?? 0) + 1);
    if (url.pathname === "/model-entry.html" || url.pathname === "/rules-entry.html") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; connect-src 'self'",
      });
      const mode = url.searchParams.get("mode");
      response.end(
        url.pathname === "/model-entry.html" ? modelEntryPage(mode) : rulesEntryPage(mode),
      );
      return;
    }
    // A slow answer, as the job page's own request for the job.
    if (url.pathname === "/slow") {
      setTimeout(
        () => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end("{}");
        },
        Math.min(3000, Number(url.searchParams.get("ms")) || 0),
      );
      return;
    }
    // What a page sends while the program fills it: counted by hits, answered with nothing.
    if (["/sent-form", "/sent-xhr", "/sent-step"].includes(url.pathname)) {
      response.writeHead(204);
      response.end();
      return;
    }
    const body = files.get(url.pathname);
    response.writeHead(body ? 200 : 404, {
      "content-type": "text/html; charset=utf-8",
      // The repeating-sections page may post its form and fetch: the window must not let it.
      "content-security-policy": `default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action ${url.pathname === "/repeating-sections.html" ? "'self'" : "'none'"}; connect-src 'self'`,
    });
    response.end(body ?? "Not found");
  });
  let sessions;
  const hits = new Map();
  const runners = [];
  let requestsBlocked = 0;
  let failed = false;
  try {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    // Every request stays on the fixture server. Application windows take the filter through
    // their sessions (an Electron session has one request listener, which they use).
    const external = (details) => {
      const allowed = details.url.startsWith(`${origin}/`) || details.url === "about:blank";
      // The fixtures' own link to another site is followed now and refused here; anything else
      // leaving the fixture server is a failure.
      if (!allowed && !details.url.startsWith("https://elsewhere.example/")) requestsBlocked++;
      return !allowed;
    };
    app.on("session-created", (isolated) =>
      isolated.webRequest.onBeforeRequest((details, callback) =>
        callback({ cancel: external(details) }),
      ),
    );
    await app.whenReady();
    sessions = createElectronApplySessions({
      BrowserWindow,
      session,
      allowLocal: true,
      // Nothing of a test run is put on the screen.
      hidden: true,
      blockRequest: external,
      shell: {
        openExternal: async () => {
          throw new Error("external navigation forbidden");
        },
      },
    });
    const filename = path.join(directory, "synthetic-resume.txt");
    await writeFile(filename, "Synthetic resume fixture only.");
    for (const outcome of ["success", "error"]) {
      const initial = initialApplyState();
      // Only whitelisted catalog categories are reused across applications, so the stored name
      // must belong to full_name; a bare fact would be asked again, which is the safe default.
      initial.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
      const applied = [];
      const runner = createApplyRunner({
        repository: createApplyStore(path.join(directory, outcome), "runtime.json", initial),
        driverFactory: sessions.createDriver,
        hashResume: hashResumeFile,
        markApplied: async (application) => applied.push(application.id),
      });
      runners.push(runner);
      await runner.setResume({ path: filename, filename: path.basename(filename) });
      await runner.queue([
        {
          id: outcome,
          org: "Fixture",
          entryUrl: `${origin}/runner-flow.html${outcome === "error" ? "?error=1" : ""}`,
        },
      ]);
      await runner.run();
      await runner.waitIdle();
      let state = await runner.state();
      assert.equal(state.applications[0].state, "waiting_answers");
      const question = state.todo.find((t) => t.type === "question");
      assert.ok(question);
      await runner.answer(question.id, { value: "Orion" });
      await runner.waitIdle();
      state = await runner.state();
      const declaration = state.todo.find((t) => t.type === "declaration");
      assert.ok(declaration);
      await runner.answer(declaration.id, { value: true });
      await runner.waitIdle();
      state = await runner.state();
      assert.equal(state.applications[0].state, "ready_for_approval");
      assert.equal(state.applications[0].summary.length, 4);
      await runner.approve([outcome]);
      await runner.waitIdle();
      state = await runner.state();
      assert.equal(
        state.applications[0].state,
        outcome === "success" ? "submitted" : "ready_for_approval",
      );
      assert.equal(applied.length, outcome === "success" ? 1 : 0);
      if (outcome === "success") assert.match(state.applications[0].receipt.text, /Thank you/iu);
      else assert.ok(state.applications[0].errors.length);
      await runner.shutdown();
      console.log(`PASS apply runner ${outcome}`);
    }
    await workdayFlow({ BrowserWindow, sessions, origin, directory, filename, runners });
    await modelEntryFlow({ sessions, origin, directory, filename, runners, hits });
    await rulesEntryFlow({ sessions, origin, directory, filename, runners, hits });
    await agentFlows({ sessions, origin, directory, filename, runners, hits });
    await agentSectionsFlow({ sessions, origin, directory, filename, runners, hits });
    await stepSendFlow({ sessions, origin, directory, filename, runners, hits });
    assert.equal(requestsBlocked, 0);
    assert.ok(windowsMade > 0);
    assert.equal(windowsShown, 0, "a window came on the screen");
    console.log(`PASS no window shown (${windowsMade} made, all hidden)`);
    console.log("PASS 11 integration flows; only local fixtures used");
  } catch (error) {
    failed = true;
    // Assertions concern synthetic fixtures only; never dump page snapshots or plans.
    console.error(`FAIL ${error.name}: ${error.message}`);
  } finally {
    for (const runner of runners) await runner.shutdown();
    await sessions?.shutdown();
    await new Promise((resolve) => server.close(resolve));
    // Chromium may keep profile files locked until process exit. Never remove another run.
    if (path.dirname(directory) === parent && path.basename(directory).startsWith("run-")) {
      try {
        await rm(directory, { recursive: true, force: true });
      } catch {
        console.log(`Isolated fixture profile retained: ${directory}`);
      }
    }
    app.exit(failed ? 1 : 0);
  }
}

// AC-5..AC-8 on a synthetic Workday-like form: entry dialog, autofill upload, search menus,
// window hand-over with 继续, voluntary steps left to the person, and a stop at Review.
async function workdayFlow({ BrowserWindow, sessions, origin, directory, filename, runners }) {
  const AT = "2026-01-01T00:00:00.000Z";
  let bank = initialApplyState().bank;
  for (const [commonId, value, phrasing] of [
    ["first_name", "Ada", "First Name"],
    ["phone_country_code", "+65", "Country Phone Code"],
    ["phone", "+65 9123 4567", "Phone Number"],
    ["address", "1 Example Street", "Address Line 1"],
    ["postal_code", "123456", "Postal Code"],
  ])
    bank = putFact(
      bank,
      {
        id: commonId,
        commonId,
        kind: "fact",
        valueType: "text",
        value,
        scope: "global",
        phrasings: [phrasing],
        confirmedAt: AT,
      },
      { at: AT },
    );
  const initial = { ...initialApplyState(), bank };
  const runner = createApplyRunner({
    repository: createApplyStore(path.join(directory, "workday"), "runtime.json", initial),
    driverFactory: sessions.createDriver,
    hashResume: hashResumeFile,
  });
  runners.push(runner);
  await runner.setResume({ path: filename, filename: path.basename(filename) });
  // Apply drawn after a slow request, a cookie notice over the page, the upload's receipt late.
  await runner.queue([
    {
      id: "workday",
      org: "Fixture",
      entryUrl: `${origin}/workday-like.html?late=1&cookie=cover&slowupload=1`,
    },
  ]);
  await runner.run();
  await runner.waitIdle();
  const page = () =>
    BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("workday-like"));
  const choose = (id, value) =>
    page().webContents.executeJavaScript(
      `window.__choose(${JSON.stringify(id)}, ${JSON.stringify(value)})`,
    );
  const counts = () =>
    page().webContents.executeJavaScript("({ submits: window.submits, uploads: window.uploads })");
  const cookieChoice = () => page().webContents.executeJavaScript("window.cookieChoice");
  const task = async (step) => {
    const state = await runner.state();
    const app = state.applications[0];
    assert.equal(app.state, "waiting_answers", app.reason);
    assert.equal(app.reason, "manual_page");
    const item = state.todo.find((t) => t.type === "manual_page");
    assert.equal(item.step, step);
    // A field for the window is never a to-do question as well.
    assert.ok(!state.todo.some((t) => ["question", "confirm", "declaration"].includes(t.type)));
    return item.fields.map((f) => f.question);
  };
  const resume = async () => {
    await runner.answer("manual_page:workday", { action: "done" });
    await runner.waitIdle();
  };
  assert.deepEqual(await task("My Information"), [
    "How Did You Hear About Us?",
    "Country",
    "Nearest Office",
    "Signature",
  ]);
  let state = await runner.state();
  // The cookie notice was declined, never accepted; Apply was waited for, not re-read for.
  assert.equal(await cookieChoice(), "declined");
  assert.equal(state.applications[0].entryWaits, 0);
  const steps = state.applications[0].steps;
  assert.ok(steps.some((s) => s.name === "cookie_declined"));
  assert.ok(steps.some((s) => s.name === "click" && s.kind === "entry" && s.change === "changed"));
  // Step names and fixed words only.
  for (const s of steps)
    for (const key of Object.keys(s))
      assert.ok(
        ["at", "name", "page", "layer", "outcome", "kind", "change", "covered"].includes(key),
        key,
      );
  const answer = (key) =>
    state.applications[0].answers.find((a) => a.question === key)?.answer ?? null;
  assert.equal(answer("Country Phone Code"), "Singapore (+65)");
  assert.equal(answer("Phone Number"), "9123 4567");
  await choose("source", "Employee Referral");
  await choose("country--country", "Singapore");
  await choose("office", "Singapore Office");
  await resume();
  assert.deepEqual(await task("Application Questions"), [
    "Are you legally authorized to work in Singapore?",
  ]);
  state = await runner.state();
  // Workday's reading of the resume stands; the resume was uploaded once.
  assert.ok(
    state.applications[0].answers.some((a) => a.question === "Job Title" && a.source === "website"),
  );
  assert.deepEqual(await counts(), { submits: 0, uploads: 1 });
  await choose("authorized", "Yes");
  await resume();
  assert.deepEqual(await task("Voluntary Disclosures"), [
    "Gender",
    "Ethnicity",
    "I have read and consent to the terms and conditions",
  ]);
  await choose("gender", "Prefer not to say");
  await choose("ethnicity", "Prefer not to say");
  await resume();
  assert.deepEqual(await task("Self Identify"), ["Disability Status"]);
  await choose("disability", "no");
  await resume();
  state = await runner.state();
  assert.equal(state.applications[0].state, "ready_for_approval");
  assert.ok(
    state.applications[0].answers.some((a) => a.question === "Gender" && a.source === "window"),
  );
  assert.deepEqual(await counts(), { submits: 0, uploads: 1 });
  await runner.shutdown();
  console.log("PASS apply runner workday stops at Review without submitting");
}

// The model's way in is opened only as a link to this site, by loading its address; its click
// handler never runs. A button, a role=button element or a label (here of a hidden submit
// button) is never clicked, and a link to another site is not followed: 自己去投.
async function modelEntryFlow({ sessions, origin, directory, filename, runners, hits }) {
  const chooser = createModelChooser({
    ask: async ({ kind, prompt }) => {
      if (kind !== "entry") return JSON.stringify({ item: "none", choice: 0 });
      const line = prompt.split("\n").find((l) => /^\d+\. Begin your application/u.test(l));
      return JSON.stringify({ choice: line ? Number(line.split(".")[0]) : 0 });
    },
    identity: async () => "fixture:model",
  });
  for (const mode of ["link", "button", "div", "label", "foreign"]) {
    const initial = initialApplyState();
    initial.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
    const runner = createApplyRunner({
      repository: createApplyStore(path.join(directory, `model-${mode}`), "runtime.json", initial),
      driverFactory: sessions.createDriver,
      hashResume: hashResumeFile,
      chooser,
    });
    runners.push(runner);
    await runner.setResume({ path: filename, filename: path.basename(filename) });
    const before = { clicked: hits.get("/clicked") ?? 0, flow: hits.get("/runner-flow.html") ?? 0 };
    await runner.queue([
      { id: `model-${mode}`, org: "Fixture", entryUrl: `${origin}/model-entry.html?mode=${mode}` },
    ]);
    await runner.run();
    await runner.waitIdle();
    const app = (await runner.state()).applications[0];
    assert.equal(hits.get("/clicked") ?? 0, before.clicked, `${mode}: the click handler never ran`);
    assert.equal(hits.get("/submitted") ?? 0, 0, `${mode}: no form was sent`);
    if (mode === "link") {
      // Loaded with a GET: the application form opened and waits for its question.
      assert.equal((hits.get("/runner-flow.html") ?? 0) - before.flow, 1, mode);
      assert.equal(app.state, "waiting_answers", `${mode}: ${app.state} ${app.reason}`);
      assert.ok(app.steps.some((s) => s.name === "entry" && s.outcome === "opened"));
    } else if (mode === "foreign") {
      // A link to another site is followed inside the hidden window now (the fixture refuses
      // that site, so the load fails): a retryable issue, nothing clicked, nothing sent.
      assert.equal(hits.get("/runner-flow.html") ?? 0, before.flow, mode);
      assert.equal(app.state, "filling", `${mode}: ${app.state} ${app.reason}`);
      assert.ok(app.runtimeIssue, mode);
    } else {
      assert.equal(hits.get("/runner-flow.html") ?? 0, before.flow, mode);
      assert.equal(app.state, "blocked", `${mode}: ${app.state} ${app.reason}`);
      assert.equal(app.reason, "entry_needs_person", mode);
      assert.equal(app.parked, undefined, mode);
    }
    await runner.shutdown();
  }
  console.log("PASS apply runner model entry opens only a link, never clicks");
}

// The rules' way in is clicked only when the click does nothing but press it: an Apply
// Manually that sends its form stops the page as one that sends at once, and a label that
// would press another button or an SVG link the script cannot click is the person's (自己去投),
// never "needs a stronger model". An untyped button in no form has nothing to send.
async function rulesEntryFlow({ sessions, origin, directory, filename, runners, hits }) {
  for (const [mode, expected] of [
    ["manual-form", "direct_submit_entry"],
    ["label-button", "entry_needs_person"],
    ["svg", "entry_needs_person"],
    ["untyped-button", null],
  ]) {
    const initial = initialApplyState();
    initial.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
    const runner = createApplyRunner({
      repository: createApplyStore(path.join(directory, `rules-${mode}`), "runtime.json", initial),
      driverFactory: sessions.createDriver,
      hashResume: hashResumeFile,
    });
    runners.push(runner);
    await runner.setResume({ path: filename, filename: path.basename(filename) });
    const before = { clicked: hits.get("/clicked") ?? 0, flow: hits.get("/runner-flow.html") ?? 0 };
    await runner.queue([
      { id: `rules-${mode}`, org: "Fixture", entryUrl: `${origin}/rules-entry.html?mode=${mode}` },
    ]);
    await runner.run();
    await runner.waitIdle();
    const app = (await runner.state()).applications[0];
    assert.equal(hits.get("/clicked") ?? 0, before.clicked, `${mode}: nothing on the page ran`);
    assert.equal(hits.get("/submitted") ?? 0, 0, `${mode}: no form was sent`);
    if (expected) {
      assert.equal(hits.get("/runner-flow.html") ?? 0, before.flow, mode);
      assert.equal(app.state, "blocked", `${mode}: ${app.state} ${app.reason}`);
      assert.equal(app.reason, expected, mode);
      assert.equal(app.parked, undefined, mode);
      assert.equal(app.runtimeIssue, undefined, mode);
    } else {
      // Clicked as an ordinary Apply: the application form opened and waits for its question.
      assert.equal((hits.get("/runner-flow.html") ?? 0) - before.flow, 1, mode);
      assert.equal(app.state, "waiting_answers", `${mode}: ${app.state} ${app.reason}`);
      assert.notEqual(app.reason, "needs_stronger_model", mode);
    }
    await runner.shutdown();
  }
  console.log("PASS apply runner rules entry clicks only a control that does nothing else");
}

// The agent on real pages in a hidden window, with a scripted agent calling its tools as a
// model would over MCP (no model is called): it fills from the library and stops at the
// approval page; asking to send gets nothing sent; one going round in circles stops at the
// backstop; a page that never keeps a choice and a Next that leads nowhere go to the person.
// On a job page it opens the application through a link, and a control it may not follow is
// refused with the true reason.
async function agentFlows({ sessions, origin, directory, filename, runners, hits }) {
  const bank = bankOf([
    ["full_name", "Ada Example", "Full name"],
    ["city", "Singapore", "City"],
    ["degree", "Bachelor of Nursing", "Degree"],
  ]);
  const said = {};
  const fills = async ({ call }) => {
    const page = await call("read_page");
    const library = await call("query_memory");
    const city = libraryId(library, "saved fact city");
    const degree = libraryId(library, "saved fact degree");
    await call("fill", { field: fieldNo(page, "Town you live in"), ref: city });
    // "Master's degree" does not say the saved degree: refused; "Bachelor's degree" does.
    const no = fieldNo(page, "Degree");
    said.refused = await call("choose", {
      field: no,
      option: optionNo(page, "Degree", "Master's degree"),
      ref: degree,
    });
    said.degree = await call("choose", {
      field: no,
      option: optionNo(page, "Degree", "Bachelor's degree"),
      ref: degree,
    });
    await call("finish", { summary: "filled" });
  };
  const flows = [
    ["fills", "", fills, APPLICATION_LIMITS],
    [
      "send",
      "",
      async ({ call }) => {
        await call("read_page");
        said.send = await call("submit");
        said.next = await call("next", { button: 2 });
        await call("finish", { summary: "nothing" });
      },
      APPLICATION_LIMITS,
    ],
    [
      "circles",
      "",
      async ({ call }) => {
        for (let i = 0; i < 40; i++)
          if (/backstop/u.test(await call("query_memory", { query: `stars ${i}` }))) return;
      },
      { ...APPLICATION_LIMITS, toolCalls: 6 },
    ],
    ["sticky", "?mode=sticky", fills, APPLICATION_LIMITS],
    ["loop", "?mode=loop", fills, APPLICATION_LIMITS],
  ];
  for (const [label, query, script, limits] of flows) {
    const initial = { ...initialApplyState(), bank };
    const model = scriptedAgent(script);
    const runner = createApplyRunner({
      repository: createApplyStore(path.join(directory, `agent-${label}`), "runtime.json", initial),
      driverFactory: sessions.createDriver,
      hashResume: hashResumeFile,
      agent: { models: model, limits: async () => limits },
    });
    runners.push(runner);
    await runner.setResume({ path: filename, filename: path.basename(filename) });
    const sent = hits.get("/submitted") ?? 0;
    await runner.queue([
      { id: `agent-${label}`, org: "Fixture", entryUrl: `${origin}/agent/agent-form.html${query}` },
    ]);
    await runner.run();
    await runner.waitIdle();
    const app = (await runner.state()).applications[0];
    assert.equal(hits.get("/submitted") ?? 0, sent, `${label}: nothing was sent`);
    assert.ok(!app.events.some((e) => ["approved", "submitting"].includes(e.to)), label);
    const outcome = [app.state, app.reason, app.agent?.stop?.reason ?? null];
    const answer = (question) => app.answers.find((a) => a.question === question);
    if (label === "fills") {
      assert.deepEqual(outcome, ["ready_for_approval", null, null], label);
      assert.equal(answer("Town you live in").answer, "Singapore");
      assert.equal(answer("Town you live in").source, "agent");
      assert.equal(answer("Degree").answer, "Bachelor's degree");
      assert.equal(answer("Degree").source, "agent");
      assert.match(said.refused, /does not say the same/u);
      assert.match(said.degree, /read back from the page/u);
      assert.equal(model.sessions.length, 1);
    }
    if (label === "send") {
      assert.match(said.send, /There is no tool "submit"/u);
      assert.match(said.next, /No button B2|not the page's single forward button/u);
      assert.equal(app.state, "waiting_answers", label);
    }
    if (label === "circles")
      assert.deepEqual(outcome, ["waiting_answers", "budget_limit", "budget:tool_calls"], label);
    if (label === "sticky") {
      // The town is filled; the menu that never keeps a choice is left to the person.
      assert.equal(answer("Town you live in").answer, "Singapore", label);
      assert.equal(app.state, "waiting_answers", label);
      assert.match(said.degree, /did not keep|left/u, label);
    }
    if (label === "loop") {
      // The agent settled the page; the rules' Next led nowhere and the application parked.
      assert.equal(app.state, "waiting_answers", label);
      assert.equal(app.reason, "needs_stronger_model", label);
      assert.equal(app.parked.kind, "no_progress", label);
    }
    for (const step of app.steps)
      assert.doesNotMatch(JSON.stringify(step), /Singapore|Nursing|Ada Example/u, label);
    await runner.shutdown();
  }
  // Entry pages: the agent opens a link into the application; a control it may not follow
  // (a script button, a link to another site) is refused, and the agent is told why.
  for (const mode of ["link", "button", "foreign"]) {
    const initial = initialApplyState();
    initial.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
    let opened = null;
    const model = scriptedAgent(async ({ call, prompt }) => {
      if (!/no form/u.test(prompt)) return call("finish", { summary: "form" });
      const page = await call("read_page");
      const button = /B(\d+) "Begin your application"/u.exec(page)?.[1];
      opened = button ? await call("open_entry", { button: Number(button) }) : page;
      await call("finish", { summary: "entry" });
    });
    const runner = createApplyRunner({
      repository: createApplyStore(
        path.join(directory, `agent-entry-${mode}`),
        "runtime.json",
        initial,
      ),
      driverFactory: sessions.createDriver,
      hashResume: hashResumeFile,
      agent: { models: model, limits: async () => APPLICATION_LIMITS },
    });
    runners.push(runner);
    await runner.setResume({ path: filename, filename: path.basename(filename) });
    const before = { clicked: hits.get("/clicked") ?? 0, flow: hits.get("/runner-flow.html") ?? 0 };
    await runner.queue([
      {
        id: `agent-entry-${mode}`,
        org: "Fixture",
        entryUrl: `${origin}/model-entry.html?mode=${mode}`,
      },
    ]);
    await runner.run();
    await runner.waitIdle();
    const app = (await runner.state()).applications[0];
    assert.equal(hits.get("/clicked") ?? 0, before.clicked, `${mode}: the click handler never ran`);
    // Every call is counted, also those after the page changed under the session: the entry
    // page's read_page, open_entry and finish, and for a link the opened form's own finish.
    assert.equal(app.agent.limits.toolCalls, mode === "link" ? 4 : 3, mode);
    if (mode === "link") {
      assert.match(opened, /^Opened "Begin your application"/u, mode);
      assert.equal((hits.get("/runner-flow.html") ?? 0) - before.flow, 1, mode);
      assert.notEqual(app.state, "blocked", mode);
    } else {
      // Refused and told why; the agent may try another way (press_control), and here it
      // finishes instead: the application waits, nothing clicked, nothing sent. A link to
      // another site is followed now, and the fixture refuses that site.
      assert.match(
        opened,
        /not a link the program can follow|did not respond/u,
        `${mode}: ${opened}`,
      );
      assert.equal(hits.get("/runner-flow.html") ?? 0, before.flow, mode);
      assert.ok(["waiting_answers", "filling"].includes(app.state), `${mode}: ${app.state}`);
      assert.notEqual(app.state, "submitted", mode);
    }
    await runner.shutdown();
  }
  console.log(
    "PASS apply runner agent flows: fills, never sends, stops at its backstop, opens entries",
  );
}

// Repeating sections with the real window: the agent adds blocks with the page's own Add
// controls and fills them; a menu that posts its form on change and a box that posts as it is
// typed in send nothing while the program writes.
async function agentSectionsFlow({ sessions, origin, directory, filename, runners, hits }) {
  const bank = bankOf([["full_name", "Ada Example", "Full name"]]);
  const said = {};
  const model = scriptedAgent(async ({ call }) => {
    let page = await call("read_page");
    said.page = page;
    const add = Number(/A(\d+) "Add" \(section: "Work history"\)/u.exec(page)?.[1]);
    said.added = await call("add_entry", { button: add });
    page = await call("read_page");
    const employer = fieldNo(page, "Employer");
    const shirt = fieldNo(page, "Shirt size");
    said.many = await call("fill_many", {
      items: [
        { field: employer, text: "Harbour Clinic", basis: "resume r_1" },
        { field: shirt, option: "M", basis: "test" },
        { field: fieldNo(page, "Anything else"), text: "hello", basis: "test" },
      ],
    });
    await call("finish", { summary: "done" });
  });
  const runner = createApplyRunner({
    repository: createApplyStore(path.join(directory, "agent-sections"), "runtime.json", {
      ...initialApplyState(),
      bank,
    }),
    driverFactory: sessions.createDriver,
    hashResume: hashResumeFile,
    agent: { models: model, limits: async () => APPLICATION_LIMITS },
  });
  runners.push(runner);
  await runner.setResume({ path: filename, filename: path.basename(filename) });
  await runner.queue([
    { id: "agent-sections", org: "Fixture", entryUrl: `${origin}/repeating-sections.html` },
  ]);
  await runner.run();
  await runner.waitIdle();
  assert.match(said.page, /Add controls .*A\d+ "\+ Add language"/u, said.page);
  assert.match(said.added, /new fields: #\d+, #\d+/u, said.added);
  assert.match(said.many, /\(write_text\): Wrote #\d+ = "Harbour Clinic"/u, said.many);
  assert.equal(hits.get("/sent-form") ?? 0, 0, "the menu's change posted nothing");
  assert.equal(hits.get("/sent-xhr") ?? 0, 0, "the box's input posted nothing");
  await runner.shutdown();
  console.log("PASS apply runner agent adds blocks; nothing is posted while the program writes");
}

// prd-apply-entry-agent 3.2 item 7: a form's Next that sends its step, with no step list saying
// whether it is the last one. Pressed held: nothing goes out and it waits for approval; once
// approved it goes out, the next step is filled, and its Submit waits for approval again.
async function stepSendFlow({ sessions, origin, directory, filename, runners, hits }) {
  const AT = "2026-01-01T00:00:00.000Z";
  const initial = initialApplyState();
  initial.bank = putFact(
    bankWith({ value: "Ada Example", commonId: "full_name" }),
    {
      id: "email",
      commonId: "email",
      kind: "fact",
      valueType: "text",
      value: "ada@example.test",
      scope: "global",
      phrasings: ["Email address"],
      confirmedAt: AT,
    },
    { at: AT },
  );
  const applied = [];
  const runner = createApplyRunner({
    repository: createApplyStore(path.join(directory, "step-send"), "runtime.json", initial),
    driverFactory: sessions.createDriver,
    hashResume: hashResumeFile,
    markApplied: async (application) => applied.push(application.id),
  });
  runners.push(runner);
  await runner.setResume({ path: filename, filename: path.basename(filename) });
  await runner.queue([{ id: "step-send", org: "Fixture", entryUrl: `${origin}/step-send.html` }]);
  await runner.run();
  await runner.waitIdle();
  let app = (await runner.state()).applications[0];
  assert.equal(app.state, "ready_for_approval", `held Next: ${app.state} ${app.reason}`);
  assert.equal(app.reason, "step_sends");
  assert.equal(hits.get("/sent-step") ?? 0, 0, "the held Next sent nothing");
  await runner.approve(["step-send"]);
  await runner.waitIdle();
  app = (await runner.state()).applications[0];
  assert.equal(hits.get("/sent-step"), 1, "the approved Next went out once");
  assert.equal(app.state, "ready_for_approval", `next step: ${app.state} ${app.reason}`);
  assert.notEqual(app.reason, "step_sends");
  assert.equal(applied.length, 0);
  await runner.approve(["step-send"]);
  await runner.waitIdle();
  app = (await runner.state()).applications[0];
  assert.equal(app.state, "submitted", `submit: ${app.state} ${app.reason}`);
  assert.deepEqual(applied, ["step-send"]);
  await runner.shutdown();
  console.log("PASS apply runner a Next that sends waits for approval; nothing goes out before");
}
