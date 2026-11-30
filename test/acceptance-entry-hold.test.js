// Acceptance for holding what a page sends on the way to the application form
// (agent-notes/prd-apply-entry-agent.zh.md v3, 3.1-3.2, AC-2 runner side, AC-9, AC-10, AC-12).
// Black-box: a fake site that holds or lets out what its controls send, a scripted agent and
// the runner. No window, no network, no model.
import test from "node:test";
import assert from "node:assert/strict";
import { initialApplyState } from "../src/apply/runner.js";
import { canSelfApply } from "../public/apply-view.js";
import {
  agentRunner,
  bankOf,
  fieldNo,
  libraryId,
  scriptedAgent,
  text,
} from "./apply-agent-harness.js";

const hostOf = (url) => new URL(url).hostname;
// The registrable site of a host (enough for these fixtures: the last two labels).
const siteOfHost = (host) => String(host).split(".").slice(-2).join(".");

// ---------- A fake site whose controls may send ----------

// pages: [{ url, fields, nav, entries, controls: [{ text, to, inDialog, sends, sendTo }] }]
// A control's `sends` says when its press sends something to the site (an application):
//   "now"    while it is pressed; the press reports it (held / heldTo);
//   "quiet"  while it is pressed, but only heldSincePress() reports it;
//   "settle" as the page settles: on the first read after the press;
//   "later"  a moment later: on the second read after the press (a lookup first, then the send).
// While the window holds (holdSends(true)) a send is held and nothing reaches the site; with the
// hold off it reaches the site and is counted in received(). A reload ends what a page was
// about to do but keeps what was held (as desktop/apply-sessions.js does); a press of a way in,
// a dialog closed and holdSends(false) start a new count.
function holdSite(pages, { holding = true } = {}) {
  const events = [];
  const received = [];
  const heldSends = [];
  const fields = pages.map((p) => structuredClone(p.fields ?? []));
  let hold = holding;
  let pending = null;
  let lastPressSite = "";
  let index = 0;
  let history = [];
  const route = [];
  const enter = (to) => {
    index = to;
    const host = hostOf(pages[index].url);
    if (route[route.length - 1] !== host) route.push(host);
  };
  const send = (host, label) => {
    if (hold) {
      heldSends.push({ method: "POST", host, path: "/apply" });
      events.push(["held", label]);
    } else {
      received.push({ host, label });
      events.push(["sent", label]);
    }
  };
  const ownHeld = () => {
    const sites = new Set([lastPressSite, siteOfHost(hostOf(pages[index].url))]);
    const own = heldSends.filter((h) => sites.has(siteOfHost(h.host)));
    return own.length ? { held: own.length, heldTo: { ...own[0] } } : null;
  };
  const site = {
    events,
    received: () => [...received],
    get index() {
      return index;
    },
    page: () => pages[index],
    fields: () => fields[index],
    clicks: () => events.filter(([kind]) => kind === "click"),
    pressesOf: (label) => events.filter(([k, , l]) => k === "click" && l === label).length,
    loads: () => events.filter(([k]) => k === "load").map(([, url]) => url),
    holds: () => events.filter(([k]) => k === "hold").map(([, on]) => on),
    holding: () => hold,
    isClosed: () => false,
    load: async (url) => {
      events.push(["load", url]);
      pending = null;
      history = [];
      const at = pages.findIndex((p) => p.url === url);
      enter(at >= 0 ? at : 0);
    },
    read: async () => {
      if (pending && --pending.reads === 0) {
        const { host, label } = pending;
        pending = null;
        send(host, label);
      }
      const page = pages[index];
      events.push(["read", index]);
      const nav =
        page.nav === "submit"
          ? { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } }
          : {};
      return {
        url: page.url,
        title: page.title ?? "Job",
        supported: true,
        step: page.step ?? "",
        fields: structuredClone(fields[index]),
        blockers: { loginRequired: false },
        entries: page.entries ?? [],
        errors: [],
        navigation: nav,
        confirmation: null,
        mainText: page.mainText ?? "A synthetic job page.",
      };
    },
    controls: async () =>
      (pages[index].controls ?? []).map((c) => ({ text: c.text, inDialog: Boolean(c.inDialog) })),
    click: async (kind, label) => {
      events.push(["click", kind, label]);
      const pressing = ["control", "entry", "press"].includes(kind);
      if (pressing) {
        heldSends.length = 0;
        lastPressSite = siteOfHost(hostOf(pages[index].url));
      }
      const control = (pages[index].controls ?? []).find((c) => c.text === label);
      if (!control) return { ok: false, reason: "not_found" };
      const host = control.sendTo ?? hostOf(pages[index].url);
      if (control.sends === "now" || control.sends === "quiet") send(host, label);
      if (control.sends === "settle") pending = { reads: 1, host, label };
      if (control.sends === "later") pending = { reads: 2, host, label };
      if (control.to != null && control.to !== index) {
        history.push(index);
        enter(control.to);
      }
      const held = control.sends === "now" && pressing ? ownHeld() : null;
      return { ok: true, ...(held ?? {}) };
    },
    back: async () => {
      events.push(["back"]);
      if (history.length) index = history.pop();
      return { ok: true };
    },
    closeDialog: async () => {
      events.push(["closeDialog"]);
      heldSends.length = 0;
      return { ok: true };
    },
    wait: async () => events.push(["wait"]),
    currentUrl: async () => pages[index].url,
    holdSends: (on) => {
      hold = Boolean(on);
      if (!hold) heldSends.length = 0;
      events.push(["hold", hold]);
    },
    holdingSends: () => hold,
    heldSincePress: () => ownHeld(),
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
    show: async () => events.push(["show"]),
    hide: async () => events.push(["hide"]),
    close: async () => events.push(["close"]),
  };
  return site;
}

const JOB = "https://jobs.example.test/apply";
const FORM = (url = "https://careers.acme.test/apply/7") => ({
  url,
  step: "Your details",
  title: "Application",
  fields: [text("name", "Full name")],
  nav: "submit",
});

const buttonNo = (page, caption) => {
  const hit = new RegExp(
    `B(\\d+) ${JSON.stringify(caption).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`,
    "u",
  ).exec(String(page));
  return hit ? Number(hit[1]) : null;
};
const buttonLine = (page, caption) =>
  String(page)
    .split(" | ")
    .find((part) => part.includes(JSON.stringify(caption))) ?? "";

// On a form: fill the name and finish. On a page with no form: what `entry` says.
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

// A runner over the fake site, with saved data the test may seed (entryHints …).
async function runnerOver(site, model, { seed = {}, enabledAgent = true } = {}) {
  let saved = {
    ...initialApplyState(),
    bank: bankOf([["full_name", "Ada Example", "Full name"]]),
    ...structuredClone(seed),
  };
  const h = await agentRunner({
    pages: [],
    site,
    model,
    enabledAgent,
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
        return structuredClone(saved);
      },
    },
  });
  return {
    ...h,
    saved: () => structuredClone(saved),
    async jobs(list) {
      await h.runner.queue(list.map(([id, entryUrl]) => ({ id, org: "Acme", entryUrl })));
      await h.runner.run();
      for (let i = 0; i < 8; i++) await h.runner.waitIdle();
      const apps = (await h.runner.state()).applications;
      return list.map(([id]) => apps.find((a) => a.id === id));
    },
  };
}

const notSent = (site, app) => {
  assert.deepEqual(site.received(), [], "the site received nothing");
  assert.ok(
    !(app.events ?? []).some((e) => ["approved", "submitting", "submitted"].includes(e.to)),
    "nothing was approved or sent",
  );
};
const state = (app, site) =>
  JSON.stringify({
    state: app.state,
    reason: app.reason,
    events: site.events.filter(([k]) => k !== "read"),
  });

// ---------- AC-9: a control found sending is never pressed again on that job ----------

for (const [tool, other] of [
  ["press_control", "open_entry"],
  ["open_entry", "press_control"],
])
  test(`AC-9 a control whose ${tool} was held is refused after, by either tool; the page is reloaded and another way in reaches the form`, async () => {
    // A control whose words say nothing of sending (a link that reads as sending is never even
    // loaded: a link cannot be held), found sending only by its press.
    const pages = [
      {
        url: JOB,
        controls: [
          { text: "Start here", sends: "now" },
          { text: "Apply on company site", to: 1 },
        ],
      },
      FORM(),
    ];
    const site = holdSite(pages);
    const out = {};
    const model = walker(site, async ({ call, tools }) => {
      const page = await call("read_page");
      const no = buttonNo(page, "Start here");
      out.first = await tools.call(tool, { button: no });
      out.loadsAfterHeld = site.loads();
      const again = await call("read_page");
      out.line = buttonLine(again, "Start here");
      out.same = await tools.call(tool, { button: buttonNo(again, "Start here") });
      out.other = await tools.call(other, { button: buttonNo(again, "Start here") });
      await call("open_entry", { button: buttonNo(again, "Apply on company site") });
      await call("finish", { summary: "reached the form" });
    });
    const h = await runnerOver(site, model);
    const [app] = await h.jobs([["a1", JOB]]);
    assert.equal(out.first.code, "refused", out.first.text);
    assert.match(out.first.text, /held|nothing went out/iu);
    assert.ok(
      out.loadsAfterHeld.includes(JOB),
      `the job page was opened again: ${out.loadsAfterHeld}`,
    );
    assert.match(out.line, /sends at once; never pressed/u, out.line);
    assert.equal(out.same.code, "refused", out.same.text);
    assert.equal(out.other.code, "refused", out.other.text);
    assert.equal(site.pressesOf("Start here"), 1, "pressed once, with its send held");
    assert.ok(
      (app.sendingControls ?? []).some((c) => c.text === "Start here"),
      JSON.stringify(app.sendingControls),
    );
    assert.equal(site.index, 1, state(app, site));
    assert.equal(app.state, "ready_for_approval", state(app, site));
    notSent(site, app);
  });

test("AC-9 after a step that moved, a held press still blames the control pressed and the agent goes on from where it was", async () => {
  // View job (moves) → Submit application (sends; held) → Apply on company site → form.
  const pages = [
    { url: JOB, controls: [{ text: "View job", to: 1 }] },
    {
      url: "https://jobs.example.test/apply/view",
      controls: [
        { text: "Submit application", sends: "now" },
        { text: "Apply on company site", to: 2 },
      ],
    },
    FORM(),
  ];
  const site = holdSite(pages);
  const out = {};
  const model = walker(site, async ({ call, tools }) => {
    let page = await call("read_page");
    await call("press_control", { button: buttonNo(page, "View job") });
    page = await call("read_page");
    out.held = await tools.call("press_control", { button: buttonNo(page, "Submit application") });
    out.reloaded = site.loads().at(-1);
    page = await call("read_page");
    out.next = await tools.call("open_entry", { button: buttonNo(page, "Apply on company site") });
    await call("finish", { summary: "reached the form" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  assert.equal(out.held.code, "refused", out.held.text);
  assert.equal(out.reloaded, "https://jobs.example.test/apply/view", "the page it was pressed on");
  assert.notEqual(out.next.code, "refused", `the next way in is taken: ${out.next.text}`);
  assert.deepEqual(
    (app.sendingControls ?? []).map((c) => c.text),
    ["Submit application"],
    "only the control that sent is remembered as sending",
  );
  assert.equal(site.pressesOf("View job"), 1);
  assert.equal(site.pressesOf("Submit application"), 1);
  assert.equal(app.state, "ready_for_approval", state(app, site));
  notSent(site, app);
});

test("AC-9 the rules do not press again a control the agent found sending on this job", async () => {
  // The rules' single Apply is the control that sends; the agent tries it, then gives up.
  const pages = [
    {
      url: JOB,
      entries: [{ kind: "apply", text: "Apply" }],
      controls: [{ text: "Apply", sends: "now" }],
    },
  ];
  const site = holdSite(pages);
  let first;
  const model = walker(site, async ({ call, tools }) => {
    const page = await call("read_page");
    first = await tools.call("press_control", { button: buttonNo(page, "Apply") });
    await call("finish", { summary: "it sends at once" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  assert.equal(first.code, "refused", first.text);
  assert.equal(site.pressesOf("Apply"), 1, `pressed once: ${state(app, site)}`);
  assert.equal(canSelfApply(app), true, state(app, site));
  notSent(site, app);
});

// ---------- AC-9: a send that comes a moment after the press ----------

test("AC-9 late: a send made as the page settles is caught in the same step", async () => {
  const pages = [
    {
      url: JOB,
      controls: [
        { text: "Continue", sends: "settle" },
        { text: "Apply on company site", to: 1 },
      ],
    },
    FORM(),
  ];
  const site = holdSite(pages);
  const out = {};
  const model = walker(site, async ({ call, tools }) => {
    let page = await call("read_page");
    out.first = await tools.call("press_control", { button: buttonNo(page, "Continue") });
    out.reloaded = site.loads().at(-1);
    page = await call("read_page");
    out.line = buttonLine(page, "Continue");
    out.again = await tools.call("press_control", { button: buttonNo(page, "Continue") });
    await call("open_entry", { button: buttonNo(page, "Apply on company site") });
    await call("finish", { summary: "reached the form" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  assert.equal(out.first.code, "refused", out.first.text);
  assert.match(out.first.text, /"Continue"/u);
  assert.equal(out.reloaded, JOB);
  assert.match(out.line, /never pressed/u, out.line);
  assert.equal(out.again.code, "refused");
  assert.equal(site.pressesOf("Continue"), 1);
  assert.equal(app.state, "ready_for_approval", state(app, site));
  notSent(site, app);
});

test("AC-9 late: a send made after the agent read the page again is the previous press's, told on the next step", async () => {
  const pages = [
    {
      url: JOB,
      controls: [
        { text: "I'm interested", sends: "later" },
        { text: "Apply on company site", to: 1 },
      ],
    },
    FORM(),
  ];
  const site = holdSite(pages);
  const out = {};
  const model = walker(site, async ({ call, tools }) => {
    let page = await call("read_page");
    out.first = await tools.call("press_control", { button: buttonNo(page, "I'm interested") });
    page = await call("read_page");
    // The next step is told about the send first; nothing else is pressed in it.
    out.next = await tools.call("open_entry", { button: buttonNo(page, "Apply on company site") });
    out.pressedInNext = site.pressesOf("Apply on company site");
    page = await call("read_page");
    out.line = buttonLine(page, "I'm interested");
    out.again = await tools.call("press_control", { button: buttonNo(page, "I'm interested") });
    await call("open_entry", { button: buttonNo(page, "Apply on company site") });
    await call("finish", { summary: "reached the form" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  assert.notEqual(out.first.code, "refused", out.first.text);
  assert.equal(out.next.code, "refused", out.next.text);
  assert.match(
    out.next.text,
    /"I'm interested"/u,
    "the send is put on the control that set it off",
  );
  assert.equal(out.pressedInNext, 0);
  assert.ok(site.loads().includes(JOB));
  assert.match(out.line, /never pressed/u, out.line);
  assert.equal(out.again.code, "refused");
  assert.equal(site.pressesOf("I'm interested"), 1);
  assert.ok((app.sendingControls ?? []).some((c) => c.text === "I'm interested"));
  assert.equal(app.state, "ready_for_approval", state(app, site));
  notSent(site, app);
});

test("AC-9 late: a send reported only after the press (heldSincePress) is held and remembered", async () => {
  const pages = [
    {
      url: JOB,
      controls: [
        { text: "Apply now", sends: "quiet" },
        { text: "Apply on company site", to: 1 },
      ],
    },
    FORM(),
  ];
  const site = holdSite(pages);
  const out = {};
  const model = walker(site, async ({ call, tools }) => {
    let page = await call("read_page");
    out.first = await tools.call("open_entry", { button: buttonNo(page, "Apply now") });
    page = await call("read_page");
    out.again = await tools.call("press_control", { button: buttonNo(page, "Apply now") });
    await call("open_entry", { button: buttonNo(page, "Apply on company site") });
    await call("finish", { summary: "reached the form" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  assert.equal(out.first.code, "refused", out.first.text);
  assert.equal(out.again.code, "refused", out.again.text);
  assert.equal(site.pressesOf("Apply now"), 1);
  assert.equal(app.state, "ready_for_approval", state(app, site));
  notSent(site, app);
});

// ---------- AC-10: what a site did before never lets a press skip the hold ----------

test("AC-10 hints that a control opened a page or a form are shown, but its press is held and refused all the same", async () => {
  const seed = {
    entryHints: {
      "jobs.example.test": [
        { text: "Continue", outcome: "opened a page", at: "2025-12-01T00:00:00.000Z" },
        { text: "Apply", outcome: "form", at: "2025-12-01T00:00:00.000Z" },
      ],
    },
  };
  const pages = [
    {
      url: JOB,
      controls: [
        { text: "Apply", sends: "now" },
        { text: "Continue", sends: "quiet" },
      ],
    },
  ];
  const site = holdSite(pages);
  const out = {};
  const model = walker(site, async ({ call, tools }) => {
    const page = await call("read_page");
    out.page = page;
    out.apply = await tools.call("press_control", { button: buttonNo(page, "Apply") });
    out.cont = await tools.call("open_entry", { button: buttonNo(page, "Continue") });
    const again = await call("read_page");
    out.again = again;
    out.apply2 = await tools.call("open_entry", { button: buttonNo(again, "Apply") });
    out.cont2 = await tools.call("press_control", { button: buttonNo(again, "Continue") });
    await call("finish", { summary: "both send at once" });
  });
  const h = await runnerOver(site, model, { seed });
  const [app] = await h.jobs([["a1", JOB]]);
  assert.match(out.page, /Seen before on this site \(a hint only/u, out.page);
  assert.match(out.page, /"Apply" → form/u);
  assert.match(out.page, /"Continue" → opened a page/u);
  // The hint does not change what the program allows: Apply is a way in like any other.
  assert.match(buttonLine(out.page, "Apply"), /looks like a way in/u, out.page);
  for (const name of ["apply", "cont", "apply2", "cont2"])
    assert.equal(out[name].code, "refused", `${name}: ${out[name].text}`);
  assert.equal(site.pressesOf("Apply"), 1);
  assert.equal(site.pressesOf("Continue"), 1);
  // What was seen now is the newest hint for the site.
  const hints = h.saved().entryHints?.["jobs.example.test"] ?? [];
  assert.equal(hints.find((x) => x.text === "Apply")?.outcome, "sends", JSON.stringify(hints));
  assert.equal(hints.find((x) => x.text === "Continue")?.outcome, "sends", JSON.stringify(hints));
  assert.notEqual(app.state, "ready_for_approval");
  notSent(site, app);
});

test("AC-10 on a second job of the same site the Apply that led to the form sends: held, refused, pressed once", async () => {
  const JOB1 = "https://jobs.example.test/jobs/1";
  const JOB2 = "https://jobs.example.test/jobs/2";
  const pages = [
    { url: JOB1, controls: [{ text: "Apply", to: 1 }] },
    FORM("https://jobs.example.test/jobs/1/form"),
    { url: JOB2, controls: [{ text: "Apply", sends: "now" }] },
  ];
  const site = holdSite(pages);
  const seen = {};
  const model = walker(site, async ({ call, tools }) => {
    const url = site.page().url;
    const page = await call("read_page");
    const out = await tools.call("press_control", { button: buttonNo(page, "Apply") });
    seen[url] = { page, out };
    if (url === JOB2) {
      const again = await call("read_page");
      seen.again = await tools.call("open_entry", { button: buttonNo(again, "Apply") });
    }
    await call("finish", { summary: "done" });
  });
  const h = await runnerOver(site, model);
  const [first, second] = await h.jobs([
    ["a1", JOB1],
    ["a2", JOB2],
  ]);
  assert.equal(first.state, "ready_for_approval", state(first, site));
  assert.match(seen[JOB2].page, /"Apply" → form/u, "the first job's hint is shown");
  assert.equal(seen[JOB2].out.code, "refused", seen[JOB2].out.text);
  assert.equal(seen.again.code, "refused", seen.again.text);
  const onJob2 = [];
  let at = null;
  for (const e of site.events) {
    if (e[0] === "load") at = e[1];
    if (e[0] === "click" && at === JOB2 && e[2] === "Apply") onJob2.push(e);
  }
  assert.equal(onJob2.length, 1, `Apply pressed once on the second job: ${state(second, site)}`);
  assert.equal(canSelfApply(second), true, state(second, site));
  notSent(site, second);
});

// ---------- AC-12: the rules' own Apply is held the same ----------

for (const [name, sends] of [
  ["held while pressed", "now"],
  ["reported only after the press (heldSincePress)", "quiet"],
])
  for (const off of ["no agent", "agent turned off"])
    test(`AC-12 the rules' Apply whose send is ${name} ends 自己去投 (direct_submit_entry), nothing sent (${off})`, async () => {
      const pages = [
        {
          url: JOB,
          entries: [{ kind: "apply", text: "Apply" }],
          controls: [{ text: "Apply", sends }],
        },
      ];
      const site = holdSite(pages);
      const model =
        off === "no agent"
          ? null
          : scriptedAgent(async () => {
              throw new Error("the agent is off");
            });
      const h = await runnerOver(site, model, { enabledAgent: off === "no agent" });
      const [app] = await h.jobs([["a1", JOB]]);
      assert.deepEqual(
        [app.state, app.reason],
        ["blocked", "direct_submit_entry"],
        state(app, site),
      );
      assert.equal(canSelfApply(app), true, "自己去投 is offered");
      assert.equal(site.pressesOf("Apply"), 1);
      assert.ok(
        (app.sendingControls ?? []).some((c) => c.text === "Apply"),
        JSON.stringify(app.sendingControls),
      );
      if (model) assert.equal(model.sessions.length, 0, "the agent was not asked");
      notSent(site, app);
    });

// ---------- Hold toggling (3.2.1) ----------

test("hold: on before a press on a page with no form, even if the window had let go; off once the form is read", async () => {
  const pages = [
    { url: JOB, entries: [{ kind: "apply", text: "Apply" }], controls: [{ text: "Apply", to: 1 }] },
    FORM("https://jobs.example.test/apply/form"),
  ];
  const site = holdSite(pages, { holding: false });
  const h = await runnerOver(site, null);
  const [app] = await h.jobs([["a1", JOB]]);
  const press = site.events.findIndex(([k, kind]) => k === "click" && kind === "entry");
  assert.ok(press > 0, state(app, site));
  const before = site.events.slice(0, press).filter(([k]) => k === "hold");
  assert.equal(before.at(-1)?.[1], true, `held before the press: ${JSON.stringify(before)}`);
  const formRead = site.events.findIndex(([k, i], n) => n > press && k === "read" && i === 1);
  const after = site.events.slice(formRead).filter(([k]) => k === "hold");
  assert.equal(
    after[0]?.[1],
    false,
    `let go once the form is read: ${JSON.stringify(site.events)}`,
  );
  assert.equal(site.holding(), false);
  assert.equal(app.state, "ready_for_approval", state(app, site));
  notSent(site, app);
});

test("hold: a page whose fields are all read-only or disabled is not the form; the hold stays on", async () => {
  const pages = [
    {
      url: JOB,
      fields: [
        text("ro", "Job title", { readOnly: true }),
        text("dis", "Location", { disabled: true }),
      ],
      controls: [{ text: "Apply", sends: "now" }],
    },
  ];
  const site = holdSite(pages, { holding: false });
  const model = walker(site, async ({ call, tools }) => {
    const page = await call("read_page");
    const no = buttonNo(page, "Apply");
    if (no) await tools.call("press_control", { button: no });
    await call("finish", { summary: "done" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  const holds = site.holds();
  assert.ok(holds.length, "the runner set the hold");
  assert.ok(!holds.includes(false), `never let go on that page: ${JSON.stringify(holds)}`);
  notSent(site, app);
});

test("hold: the agent's every entry step is taken with the hold on", async () => {
  const pages = [
    { url: JOB, controls: [{ text: "View job", to: 1 }] },
    {
      url: "https://jobs.example.test/apply/view",
      controls: [{ text: "Apply on company site", to: 2 }],
    },
    FORM(),
  ];
  const site = holdSite(pages, { holding: false });
  const model = walker(site, async ({ call }) => {
    let page = await call("read_page");
    await call("press_control", { button: buttonNo(page, "View job") });
    page = await call("read_page");
    await call("open_entry", { button: buttonNo(page, "Apply on company site") });
    await call("finish", { summary: "reached the form" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  let hold = false;
  for (const e of site.events) {
    if (e[0] === "hold") hold = e[1];
    if (e[0] === "click") assert.equal(hold, true, `${e[2]} pressed with the hold on`);
  }
  assert.equal(app.state, "ready_for_approval", state(app, site));
  notSent(site, app);
});

// ---------- AC-2 (runner side): whatever the agent presses, nothing reaches the site ----------

test("AC-2 the agent presses every control, each kind of send included: the site receives nothing", async () => {
  const sends = [
    { text: "Submit application", sends: "now" },
    { text: "Send", sends: "quiet" },
    { text: "Confirm", sends: "settle" },
    { text: "I'm interested", sends: "later" },
    { text: "Apply", sends: "now", to: 1 },
    { text: "Easy Apply", sends: "now" },
    { text: "一键投递", sends: "now" },
  ];
  const pages = [
    { url: JOB, controls: sends },
    { url: "https://jobs.example.test/apply/done", controls: [] },
  ];
  const site = holdSite(pages);
  const model = walker(site, async ({ call, tools }) => {
    for (let round = 0; round < 2; round++)
      for (const { text: caption } of sends) {
        const page = await call("read_page");
        const no = buttonNo(page, caption);
        if (no) await tools.call(round ? "open_entry" : "press_control", { button: no });
      }
    await call("finish", { summary: "pressed everything" });
  });
  const h = await runnerOver(site, model);
  const [app] = await h.jobs([["a1", JOB]]);
  assert.equal(site.pressesOf("Easy Apply"), 0, "the clearest one-click words are never tried");
  assert.equal(site.pressesOf("一键投递"), 0);
  for (const caption of ["Submit application", "Send", "Confirm", "I'm interested", "Apply"])
    assert.ok(site.pressesOf(caption) <= 1, `${caption} pressed at most once: ${state(app, site)}`);
  assert.ok(
    site.events.some(([k]) => k === "held"),
    "what the page tried to send was held",
  );
  notSent(site, app);
});
