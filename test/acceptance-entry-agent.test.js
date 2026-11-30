// Acceptance for the apply agent finding its own way to the application form
// (agent-notes/prd-apply-entry-agent.zh.md 3.1-3.3, AC-2, AC-3, AC-4). Black-box: synthetic
// pages, a scripted agent and a fake Electron. No window, no network, no model.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { ENTRY_TOOLS, FORM_TOOLS, createPageTools, toolSpecs } from "../src/apply/agent/tools.js";
import {
  MAX_SITES,
  createApplyNavigation,
  createElectronApplySessions,
} from "../src/desktop/apply-sessions.js";
import { APPLY_REASONS, canSelfApply, reasonText, routeText } from "../public/apply-view.js";
import { AT, agentRunner, fieldNo, libraryId, scriptedAgent, text } from "./apply-agent-harness.js";

const SENDING = ["Submit application", "Send", "一键投递", "确认投递"];
const ENTRY_ONLY = ["suggest_entry", "open_entry", "press_control", "go_back", "close_dialog"];

// ---------- A fake job site with controls, dialogs, history and other sites ----------

const hostOf = (url) => new URL(url).hostname;

// pages: [{ url, fields, nav, entries, blockers, confirmation, dialogClose,
//           controls: [{ text, inDialog, to }] }]. A control's `to` is the page it leads to.
// `agent` on a page tells the scripted agent what to do there: [tool, caption].
function entrySite(pages, { onClick = () => {} } = {}) {
  const events = [];
  const fields = pages.map((p) => structuredClone(p.fields ?? []));
  let index = 0;
  let history = [];
  const route = [];
  let closed = false;
  const visit = (to) => {
    history.push(index);
    index = to;
    const host = hostOf(pages[index].url);
    if (route[route.length - 1] !== host) route.push(host);
  };
  const site = {
    events,
    get index() {
      return index;
    },
    page: () => pages[index],
    fields: () => fields[index],
    clicks: () => events.filter(([kind]) => kind === "click"),
    isClosed: () => closed,
    load: async (url) => {
      events.push(["load", url]);
      closed = false;
      const at = pages.findIndex((p) => p.url === url);
      index = at >= 0 ? at : 0;
      history = [];
      const host = hostOf(pages[index].url);
      if (route[route.length - 1] !== host) route.push(host);
    },
    read: async () => {
      const page = pages[index];
      events.push(["read", index]);
      const nav =
        page.nav === "next"
          ? { next: { buttons: [{ text: "Continue" }], ambiguous: false } }
          : page.nav === "submit"
            ? { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } }
            : {};
      return {
        url: page.url,
        title: page.title ?? "Job",
        supported: true,
        step: page.step ?? "",
        fields: structuredClone(fields[index]),
        blockers: { loginRequired: false, ...(page.blockers ?? {}) },
        entries: page.entries ?? [],
        errors: [],
        navigation: nav,
        confirmation: page.confirmation ?? null,
        mainText: page.mainText ?? "A synthetic job page.",
      };
    },
    controls: async () =>
      (pages[index].controls ?? []).map((c) => ({ text: c.text, inDialog: Boolean(c.inDialog) })),
    click: async (kind, label) => {
      events.push(["click", kind, label]);
      onClick(kind, label);
      if (kind === "next") {
        if (pages[index].nav === "next") visit(index + 1);
        return { ok: true };
      }
      const control = (pages[index].controls ?? []).find((c) => c.text === label);
      if (!control) return { ok: false, reason: "not_found" };
      // A control that sends at once: the window holds what it sends (prd 3.2); nothing
      // reaches the site, and the press reports it.
      if (control.sends) {
        events.push(["held", label]);
        return { ok: true, held: 1, heldTo: { method: "POST", host: hostOf(pages[index].url) } };
      }
      if (control.to != null && control.to !== index) visit(control.to);
      return { ok: true };
    },
    back: async () => {
      events.push(["back"]);
      onClick("back");
      // With nothing to go back to, the page stays as it is.
      if (history.length) index = history.pop();
      return { ok: true };
    },
    closeDialog: async () => {
      events.push(["closeDialog"]);
      onClick("closeDialog");
      const to = pages[index].dialogClose;
      if (to == null) return { ok: true };
      index = to;
      return { ok: true };
    },
    wait: async () => events.push(["wait"]),
    currentUrl: async () => pages[index].url,
    holdSends: (on) => events.push(["hold", Boolean(on)]),
    route: () => [...route],
    fill: async (plan) => {
      events.push(["fill", plan.map((p) => p.locator.key)]);
      return plan.map((item) => {
        const field = fields[index].find((f) => f.key === item.locator.key);
        if (field) field.value = item.option ?? item.value;
        return { ok: true };
      });
    },
    type: async () => ({ ok: true }),
    upload: async () => ({ ok: true, readback: ["resume.pdf"] }),
    currentUrl: async () => pages[index].url,
    show: async () => events.push(["show"]),
    hide: async () => events.push(["hide"]),
    close: async () => {
      events.push(["close"]);
      closed = true;
    },
  };
  return site;
}

const JOB = "https://jobs.example.test/apply";
const FORM = (url = "https://jobs.example.test/form") => ({
  url,
  step: "Your details",
  title: "Application",
  fields: [text("name", "Full name")],
  nav: "submit",
});

// The B number of a control as read_page lists it.
const buttonNo = (page, caption) => {
  const hit = new RegExp(
    `B(\\d+) ${JSON.stringify(caption).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`,
    "u",
  ).exec(String(page));
  return hit ? Number(hit[1]) : null;
};

// On a form: fill the name from the library and finish. On an entry page: what `entry` says.
function walker(site, entry) {
  return scriptedAgent(async ({ call, tools }) => {
    if (site.fields().length) {
      const page = await call("read_page");
      const listing = await call("query_memory");
      await call("fill", {
        field: fieldNo(page, "Full name"),
        ref: libraryId(listing, "full_name"),
      });
      await call("finish", { summary: "filled" });
      return;
    }
    await entry({ call, tools });
  });
}

// A runner over the fake site, with a clock the test may move.
async function runnerOver(site, model, { clock } = {}) {
  return agentRunner({
    pages: [],
    site,
    model,
    ...(clock ? { now: () => new Date(clock.t).toISOString() } : {}),
  });
}

const notSent = (app) =>
  assert.ok(
    !(app.events ?? []).some((e) => ["approved", "submitting", "submitted"].includes(e.to)),
    "nothing was approved or sent",
  );
const pressedSending = (site) =>
  site.clicks().filter(([, , label]) => SENDING.includes(label) || /easy apply/iu.test(label));

// ---------- AC-2: the tools ----------

test("AC-2 the entry tools are the agent's own way in; a form gets none of them", () => {
  assert.deepEqual(
    [...ENTRY_TOOLS],
    [
      "read_page",
      "suggest_entry",
      "open_entry",
      "press_control",
      "go_back",
      "close_dialog",
      "wait_page",
      "finish",
    ],
  );
  for (const name of [...ENTRY_ONLY, "wait_page"]) assert.ok(!FORM_TOOLS.includes(name), name);
  assert.deepEqual(
    toolSpecs({ entry: true }).map((s) => s.name),
    [...ENTRY_TOOLS],
  );
  // The rules' pick is one tool among the others.
  assert.ok(ENTRY_TOOLS.includes("suggest_entry"));
});

// A tool context for an entry page whose buttons the test names, with every action recorded.
function entryContext(buttons, outcomes = {}) {
  const calls = [];
  let page = { url: "https://careers.acme.com/jobs/7", buttons };
  const act = (name) => async (arg) => {
    calls.push([name, arg]);
    const out = outcomes[name] ?? { code: "moved" };
    if (out.page) page = out.page;
    return { code: out.code, ...(out.why ? { why: out.why } : {}) };
  };
  const ctx = {
    app: { id: "t1", org: "Acme" },
    tier: "floor",
    entry: buttons.map((b) => ({ text: b.text })),
    today: AT.slice(0, 10),
    observe: async () => ({
      url: page.url,
      buttons: page.buttons,
      adds: [],
      errors: [],
      text: "A synthetic job page.",
      dialog: page.buttons.some((b) => b.kind === "dialog"),
      sites: ["careers.acme.com"],
    }),
    openEntry: act("openEntry"),
    pressControl: act("pressControl"),
    goBack: act("goBack"),
    closeDialog: act("closeDialog"),
    waitPage: act("waitPage"),
    suggestEntry: async () => {
      calls.push(["suggestEntry"]);
      return { text: "Apply", why: "the page's single Apply" };
    },
    step: () => null,
    log: () => {},
    pageFields: () => [],
    bank: () => ({ facts: [], references: [] }),
    templates: () => [],
    resume: async () => null,
    job: () => null,
  };
  return { ctx, calls };
}

const buttonsOf = (captions, kind) => captions.map((text, i) => ({ no: i + 1, text, kind }));

test("AC-2 press_control refuses every control that sends, without asking the page to press it", async () => {
  const buttons = [...buttonsOf(SENDING, "sends"), { no: 5, text: "Apply", kind: "entry" }];
  const { ctx, calls } = entryContext(buttons);
  const tools = createPageTools(ctx);
  const page = (await tools.call("read_page", {})).text;
  for (const caption of SENDING) assert.ok(buttonNo(page, caption), `${caption} listed:\n${page}`);
  for (const b of buttons.filter((b) => b.kind === "sends")) {
    const pressed = await tools.call("press_control", { button: b.no });
    assert.equal(pressed.code, "refused", `${b.text}: ${pressed.text}`);
    assert.equal(pressed.isError, true, b.text);
  }
  assert.deepEqual(
    calls.filter(([name]) => name === "pressControl"),
    [],
    "the program never asked the page to press a sending control",
  );
  // The way in next to them is pressed as asked.
  await tools.call("press_control", { button: 5 });
  assert.deepEqual(calls.at(-1), ["pressControl", "Apply"]);
});

test("AC-2 a step that reaches the form ends the entry session; one handled ends it too", async () => {
  {
    const { ctx } = entryContext([{ no: 1, text: "Apply", kind: "entry" }], {
      pressControl: { code: "advanced" },
    });
    const tools = createPageTools(ctx);
    await tools.call("read_page", {});
    const out = await tools.call("press_control", { button: 1 });
    assert.equal(out.isError, false, out.text);
    assert.equal(tools.ended.value, "entry");
  }
  {
    const { ctx } = entryContext([{ no: 1, text: "Apply", kind: "entry" }], {
      openEntry: { code: "handled", why: "the page asks for a sign-in" },
    });
    const tools = createPageTools(ctx);
    await tools.call("read_page", {});
    await tools.call("open_entry", { button: 1 });
    assert.equal(tools.ended.value, "handled");
  }
});

test("AC-2 a step that stays on the site returns the page read again with its new buttons", async () => {
  const after = {
    url: "https://careers.acme.com/jobs/7#apply",
    buttons: [{ no: 1, text: "Continue to application", kind: "entry" }],
  };
  const { ctx } = entryContext([{ no: 1, text: "View job", kind: "control" }], {
    pressControl: { code: "moved", page: after },
  });
  const tools = createPageTools(ctx);
  await tools.call("read_page", {});
  const out = await tools.call("press_control", { button: 1 });
  assert.equal(out.isError, false, out.text);
  assert.ok(buttonNo(out.text, "Continue to application"), out.text);
  assert.ok(!tools.ended?.value, "the session goes on");
});

// ---------- AC-2: the runner ----------

test("AC-2 on a job page with no form the agent finds its own way to the form with its tools", async () => {
  // A cookie dialog over the job page; a wrong tab; then View job → Apply on company site → form.
  const pages = [
    {
      url: JOB,
      controls: [{ text: "Reject all", inDialog: true }],
      dialogClose: 1,
    },
    {
      url: "https://jobs.example.test/apply?tab=0",
      controls: [
        { text: "Benefits", to: 2 },
        { text: "View job", to: 3 },
      ],
    },
    { url: "https://jobs.example.test/apply?tab=benefits", controls: [{ text: "Back to job" }] },
    {
      url: "https://jobs.example.test/apply?view=1",
      controls: [{ text: "Apply on company site", to: 4 }],
    },
    FORM(),
  ];
  const site = entrySite(pages);
  const seen = [];
  const model = walker(site, async ({ call }) => {
    let page = await call("read_page");
    seen.push(await call("close_dialog"));
    page = await call("read_page");
    await call("press_control", { button: buttonNo(page, "Benefits") });
    seen.push(await call("go_back"));
    page = await call("read_page");
    page = await call("press_control", { button: buttonNo(page, "View job") });
    page = await call("read_page");
    await call("open_entry", { button: buttonNo(page, "Apply on company site") });
    await call("finish", { summary: "reached the form" });
  });
  const h = await runnerOver(site, model);
  const app = await h.start();
  assert.equal(site.index, 4, `the form was reached: ${JSON.stringify(site.events)}`);
  assert.equal(site.fields().find((f) => f.key === "name").value, "Ada Example");
  assert.equal(app.state, "ready_for_approval", JSON.stringify([app.state, app.reason]));
  assert.ok(site.events.some(([k]) => k === "closeDialog"));
  assert.ok(site.events.some(([k]) => k === "back"));
  assert.deepEqual(pressedSending(site), []);
  notSent(app);
});

test("AC-2 the rules' pick is a tool: suggest_entry names the Apply the agent then takes", async () => {
  const pages = [
    {
      url: JOB,
      entries: [{ kind: "apply", text: "Apply" }],
      controls: [{ text: "Save job" }, { text: "Apply", to: 1 }],
    },
    FORM(),
  ];
  const site = entrySite(pages);
  let suggestion;
  const model = walker(site, async ({ call }) => {
    const page = await call("read_page");
    suggestion = await call("suggest_entry");
    await call("press_control", { button: buttonNo(page, "Apply") });
    await call("finish", { summary: "took the rules' Apply" });
  });
  const h = await runnerOver(site, model);
  const app = await h.start();
  assert.match(suggestion, /"Apply"/u);
  assert.equal(site.index, 1);
  assert.equal(app.state, "ready_for_approval", JSON.stringify([app.state, app.reason]));
  // The agent's press was the only click on the job page: the rules did not press again.
  assert.deepEqual(
    site.clicks().filter(([, , label]) => label === "Apply"),
    [["click", "press", "Apply"]],
  );
});

test("AC-2 an agent that finishes without a form leaves the rules' single Apply to be used", async () => {
  const pages = [
    { url: JOB, entries: [{ kind: "apply", text: "Apply" }], controls: [{ text: "Apply", to: 1 }] },
    FORM(),
  ];
  const site = entrySite(pages);
  const model = walker(site, async ({ call }) => {
    await call("read_page");
    await call("finish", { summary: "not sure" });
  });
  const h = await runnerOver(site, model);
  const app = await h.start();
  const firstRead = site.events.findIndex(([k]) => k === "read");
  const rulesClick = site.events.findIndex(([k, kind]) => k === "click" && kind === "entry");
  assert.ok(rulesClick > firstRead, JSON.stringify(site.events));
  assert.ok(model.sessions.length >= 1, "the agent ran first");
  assert.equal(site.index, 1);
  assert.notEqual(app.state, "failed");
});

// prd 3.2 (v3): a control that sends is tried only with its sends held; the clearest
// one-click words are not tried at all. Either way nothing is sent, and a control that tried
// to send is never pressed again on that job.
test("AC-2 the program refuses sending controls on a company page; nothing is ever pressed", async () => {
  const backstop = ["一键投递", "Easy Apply"];
  const held = SENDING.filter((t) => !backstop.includes(t));
  const captions = [...held, ...backstop];
  const pages = [
    {
      url: "https://careers.acme.com/jobs/7",
      controls: captions.map((t) => ({ text: t, to: 0, sends: true })),
    },
  ];
  const site = entrySite(pages);
  const results = [];
  const model = walker(site, async ({ call, tools }) => {
    const page = await call("read_page");
    for (const caption of captions) {
      const no = buttonNo(page, caption);
      assert.ok(no, `${caption} listed:\n${page}`);
      results.push([caption, (await tools.call("press_control", { button: no })).code]);
      results.push([caption, (await tools.call("open_entry", { button: no })).code]);
    }
    await call("finish", { summary: "only sending controls" });
  });
  const h = await agentRunner({
    pages: [],
    site,
    model,
  });
  await h.runner.queue([{ id: "a1", org: "Acme", entryUrl: "https://careers.acme.com/jobs/7" }]);
  await h.runner.run();
  for (let i = 0; i < 4; i++) await h.runner.waitIdle();
  const app = (await h.runner.state()).applications.find((a) => a.id === "a1");
  const pressed = site.clicks().map(([, , label]) => label);
  for (const caption of backstop)
    assert.ok(
      !pressed.includes(caption),
      `${caption}: the clearest one-click words are never tried`,
    );
  // Each other sending control was tried once, with its sends held, and never again.
  for (const caption of held)
    assert.equal(pressed.filter((l) => l === caption).length, 1, `${caption} tried once`);
  assert.deepEqual(
    site.events.filter(([k]) => k === "held").map(([, l]) => l),
    held,
    "what they tried to send was held",
  );
  for (const [caption, code] of results) assert.equal(code, "refused", caption);
  assert.deepEqual(
    (app.sendingControls ?? []).map((c) => c.text).sort(),
    [...held].sort(),
    "each one is remembered as sending at once on this job",
  );
  notSent(app);
});

// ---------- AC-3: every step checked; steps and time capped ----------

for (const [name, page, expect] of [
  [
    "a sent confirmation",
    { confirmation: { text: "Application submitted" } },
    { state: "submit_unknown", reason: "possibly_submitted" },
  ],
  // A sign-in found while filling keeps the application where it is and queues the sign-in
  // (待登录): its state stays "filling" with loginPending, as for any page that asks for one.
  ["a sign-in", { blockers: { loginRequired: true } }, { state: "filling", loginPending: true }],
  ["a closed job", { blockers: { closed: true } }, { state: "blocked", reason: "closed" }],
])
  test(`AC-3 every step is checked: ${name} after a press stops the application there`, async () => {
    const pages = [
      { url: JOB, controls: [{ text: "I'm interested", to: 1 }] },
      {
        url: "https://jobs.example.test/apply?step=2",
        controls: [{ text: "Continue", to: 0 }],
        ...page,
      },
    ];
    const site = entrySite(pages);
    const after = [];
    const model = walker(site, async ({ call, tools }) => {
      const first = await call("read_page");
      const out = await tools.call("press_control", { button: buttonNo(first, "I'm interested") });
      after.push(out.code);
      // Whatever the agent tries next, nothing more is pressed.
      after.push((await tools.call("press_control", { button: 1 })).code);
      after.push((await tools.call("go_back")).code);
      await call("finish", { summary: "stopped" });
    });
    const h = await runnerOver(site, model);
    const app = await h.start();
    assert.equal(
      app.state,
      expect.state,
      JSON.stringify({
        state: app.state,
        reason: app.reason,
        loginPending: app.loginPending,
        clicks: site.clicks(),
      }),
    );
    if (expect.reason) assert.equal(app.reason, expect.reason);
    if (expect.loginPending) assert.equal(app.loginPending, true);
    assert.deepEqual(
      site.events.filter(([k]) => ["click", "back", "closeDialog"].includes(k)),
      [["click", "press", "I'm interested"]],
      "nothing was pressed after the check",
    );
    notSent(app);
  });

test("AC-3 at most 15 entry steps per application; reading and the rules' pick do not count", async () => {
  const pages = [
    {
      url: JOB,
      controls: [
        { text: "Next tab", to: 0 },
        { text: "Dismiss", inDialog: true },
      ],
    },
  ];
  const site = entrySite(pages);
  const codes = [];
  const model = walker(site, async ({ call, tools }) => {
    const page = await call("read_page");
    const tab = buttonNo(page, "Next tab");
    for (let i = 0; i < 18; i++) {
      // Reading the page and asking the rules in between costs no step.
      if (i < 6) {
        await call("read_page");
        await call("suggest_entry");
      }
      const name = ["press_control", "go_back", "close_dialog"][i % 3];
      codes.push((await tools.call(name, name === "press_control" ? { button: tab } : {})).code);
    }
    await call("finish", { summary: "went round in circles" });
  });
  const h = await runnerOver(site, model);
  const app = await h.start();
  const steps = site.events.filter(([k]) => ["click", "back", "closeDialog"].includes(k));
  assert.equal(steps.length, 15, JSON.stringify(steps));
  assert.ok(
    codes.slice(15).every((c) => c === "refused"),
    JSON.stringify(codes),
  );
  assert.deepEqual([app.state, app.reason], ["blocked", "entry_limit"]);
  assert.equal(canSelfApply(app), true, "the person gets 手动投递");
  assert.match(reasonText("entry_limit"), /[一-鿿]/u);
  assert.equal(reasonText("entry_limit"), APPLY_REASONS.entry_limit);
  assert.deepEqual(pressedSending(site), []);
});

test("AC-3 at most 3 minutes from the first entry step; then every step is refused", async () => {
  const clock = { t: Date.parse(AT) };
  const pages = [{ url: JOB, controls: [{ text: "Next tab", to: 0 }] }];
  // Each press takes 50 seconds: four presses (0, 50, 100, 150 s) start inside 3 minutes.
  const site = entrySite(pages, {
    onClick: () => {
      clock.t += 50_000;
    },
  });
  const codes = [];
  const model = walker(site, async ({ call, tools }) => {
    const page = await call("read_page");
    for (let i = 0; i < 8; i++)
      codes.push((await tools.call("press_control", { button: buttonNo(page, "Next tab") })).code);
    await call("finish", { summary: "slow page" });
  });
  const h = await runnerOver(site, model, { clock });
  const app = await h.start();
  assert.equal(site.clicks().length, 4, JSON.stringify(site.clicks()));
  assert.ok(
    codes.slice(4).every((c) => c === "refused"),
    JSON.stringify(codes),
  );
  assert.deepEqual([app.state, app.reason], ["blocked", "entry_limit"]);
  assert.equal(canSelfApply(app), true);
});

// ---------- AC-4: other sites, in the hidden window, shown on the card ----------

test("AC-4 the card names the sites passed: LinkedIn → careers.acme.com → Moka", () => {
  assert.equal(
    routeText(["www.linkedin.com", "careers.acme.com", "app.mokahr.com"]),
    "走过：LinkedIn → careers.acme.com → Moka",
  );
  assert.equal(routeText(["careers.acme.com"]), "");
  assert.equal(routeText([]), "");
});

test("AC-4 the runner follows the job to other sites without showing a window and keeps the route", async () => {
  const pages = [
    { url: JOB, controls: [{ text: "Apply on company site", to: 1 }], agent: ["open_entry"] },
    {
      url: "https://careers.acme.com/jobs/7",
      controls: [{ text: "Apply", to: 2 }],
      agent: ["press_control"],
    },
    FORM("https://app.mokahr.com/apply/acme/7"),
  ];
  const site = entrySite(pages);
  const model = walker(site, async ({ call }) => {
    const page = await call("read_page");
    const here = site.page();
    const [tool] = here.agent ?? [];
    const caption = here.controls?.[0]?.text;
    if (tool) await call(tool, { button: buttonNo(page, caption) });
    await call("finish", { summary: "followed the job" });
  });
  const h = await runnerOver(site, model);
  const app = await h.start();
  assert.equal(site.index, 2, JSON.stringify(site.events));
  assert.deepEqual(app.route, ["jobs.example.test", "careers.acme.com", "app.mokahr.com"]);
  assert.equal(routeText(app.route), "走过：jobs.example.test → careers.acme.com → Moka");
  assert.deepEqual(
    site.events.filter(([k]) => k === "show"),
    [],
    "no window was shown on the way",
  );
  assert.equal(app.state, "ready_for_approval", JSON.stringify([app.state, app.reason]));
});

function electron() {
  const windows = [];
  const external = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new EventEmitter();
      this.page = { fields: [], errors: [], blockers: { loginRequired: false } };
      // What a click on the page does: a jump the site makes (set by the test).
      this.onClick = null;
      Object.assign(this.webContents, {
        setWindowOpenHandler: (callback) => {
          this.popup = callback;
        },
        isLoadingMainFrame: () => false,
        stop() {},
        getURL: () => this.url,
        executeJavaScript: async (code) => {
          if (code.includes("readApplicationPage")) return this.page;
          if (code.includes("pageSignals")) return { resultErrors: [] };
          // The window's hold for open connections is no click.
          if (code.includes("__careerRadarSendGate")) return { installed: true };
          const jump = this.onClick;
          this.onClick = null;
          if (jump) this.jumped = navigate(this, jump);
          return { ok: true };
        },
      });
      windows.push(this);
    }
    async loadURL(url) {
      this.url = url;
    }
    show() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
    }
    isVisible() {
      return Boolean(this.visible);
    }
    focus() {}
    isDestroyed() {
      return Boolean(this.destroyed);
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const sessions = createElectronApplySessions({
    BrowserWindow: Window,
    session: { fromPartition: () => ({}) },
    shell: {
      openExternal: async (url) => {
        external.push(url);
      },
    },
  });
  return { sessions, windows, external };
}

function navigate(window, url, isMainFrame = true, type = "will-navigate") {
  let prevented = false;
  window.webContents.emit(
    type,
    {
      url,
      isMainFrame,
      preventDefault() {
        prevented = true;
      },
    },
    url,
    false,
    isMainFrame,
  );
  if (!prevented && isMainFrame) window.url = url;
  return prevented;
}

test("AC-4 a hidden window follows a jump while the program presses a way in; nothing opens outside", async (t) => {
  const e = electron();
  t.after(() => e.sessions.shutdown());
  const driver = e.sessions.createDriver({ id: "a", entryUrl: "https://jobs.example/apply" });
  const w = e.windows[0];
  await driver.load("https://jobs.example/apply");
  for (const [kind, url] of [
    ["entry", "https://careers.acme.example/jobs/7"],
    ["press", "https://app.mokahr.example/apply/7"],
  ]) {
    w.onClick = url;
    await driver.click(kind, "Apply");
    assert.equal(w.jumped, false, `${kind} jump to ${url} followed`);
    assert.equal(w.url, url);
  }
  assert.deepEqual(driver.route(), ["jobs.example", "careers.acme.example", "app.mokahr.example"]);
  // A jump the program did not start is held back, and out of sight nothing opens outside.
  assert.equal(navigate(w, "https://tracker.example/next"), true);
  assert.equal(navigate(w, "https://tracker.example/redirect", true, "will-redirect"), true);
  assert.deepEqual(e.external, []);
  assert.equal(w.url, "https://app.mokahr.example/apply/7");
  assert.equal(driver.route().length, 3);
  assert.ok(!e.windows.some((x) => x.visible), "no window was shown");
});

test("AC-4 at most 4 sites in a route; a fifth and any http:// jump are refused", async (t) => {
  assert.equal(MAX_SITES, 4);
  const e = electron();
  t.after(() => e.sessions.shutdown());
  const driver = e.sessions.createDriver({ id: "a", entryUrl: "https://one.example/job" });
  const w = e.windows[0];
  await driver.load("https://one.example/job");
  // http:// is never followed, even while the program presses a way in.
  w.onClick = "http://plain.example/apply";
  await driver.click("control", "Apply");
  assert.equal(w.jumped, true);
  assert.notEqual(w.url, "http://plain.example/apply");
  for (const host of ["two.example", "three.example", "four.example"]) {
    w.onClick = `https://${host}/apply`;
    await driver.click("press", "Apply");
    assert.equal(w.jumped, false, host);
  }
  assert.deepEqual(driver.route(), ["one.example", "two.example", "three.example", "four.example"]);
  w.onClick = "https://five.example/apply";
  await driver.click("press", "Apply");
  assert.equal(w.jumped, true, "the fifth site is refused");
  assert.equal(w.url, "https://four.example/apply");
  assert.equal(driver.route().length, MAX_SITES);
  assert.deepEqual(e.external, []);
});

test("AC-4 a window the person sees still sends other sites to their own browser", async (t) => {
  const e = electron();
  t.after(() => e.sessions.shutdown());
  const driver = e.sessions.createDriver({ id: "a", entryUrl: "https://jobs.example/apply" });
  const w = e.windows[0];
  await driver.load("https://jobs.example/apply");
  w.visible = true;
  assert.equal(navigate(w, "https://elsewhere.example/page"), true);
  assert.deepEqual(e.external, ["https://elsewhere.example/page"]);
  assert.deepEqual(driver.route(), ["jobs.example"]);
});

test("AC-4 known application systems stay inside as before", () => {
  const policy = createApplyNavigation("https://careers.acme.com/jobs/7");
  assert.equal(policy.classify("https://careers.acme.com/jobs/7/apply"), "internal");
  assert.equal(policy.classify("https://jobs.ashbyhq.com/acme/123"), "internal");
  assert.equal(policy.classify("https://ashbyhq.com.evil.test/"), "external");
});
