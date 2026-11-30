// What the holdout exam and its review found, each kept fixed: repeating sections the agent can
// add blocks to, several fields per call, a backstop sized by the form, values a site does not
// keep, hard lines on ID numbers, secrets, signatures, referees and unusual consents, and the
// session's own safety (its tool host, its CLI, its spending and what it may see).
import test from "node:test";
import assert from "node:assert/strict";
import { RESUMES } from "./fixtures/apply/drafts.js";
import {
  agentRunner,
  bankOf,
  fieldNo,
  libraryId,
  scriptedAgent,
  select,
  text,
} from "./apply-agent-harness.js";
import {
  fitPhone,
  idValue,
  personLine,
  refereeField,
  selfValue,
} from "../src/apply/agent/lines.js";
import {
  APPLICATION_LIMITS,
  checkLimits,
  createLimitState,
  effectiveLimits,
  noteFields,
} from "../src/apply/agent/limits.js";
import { createToolHost, mcpLaunch } from "../src/apply/agent/host.js";
import { redactContacts } from "../src/apply/agent/models.js";
import { sensitiveQuestion } from "../src/apply/review-list.js";
import { createClaudeCliClient } from "../src/ai/clients/cli.js";
import { inSection } from "../src/apply/agent/session.js";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

const nurseBank = () => RESUMES.nurse.bank();
const work = (n) => [
  text(`emp_${n}`, "Employer", { sectionType: "employment", repeatIndex: n, required: false }),
  text(`title_${n}`, "Job title", { sectionType: "employment", repeatIndex: n, required: false }),
];

// ---- Repeating sections -----------------------------------------------------------------

test("a step with only Add controls and a file reaches the agent before the rules press Next", async () => {
  const pages = [
    {
      step: "My Experience",
      fields: [{ ...text("cv", "Resume/CV"), type: "file", value: [], required: false }],
      adds: [{ text: "Add", section: "Work Experience", block: work }],
      nav: "next",
    },
    { step: "Questions", fields: [text("name", "Full name")], nav: "submit" },
  ];
  const seen = [];
  const model = scriptedAgent(async ({ call }) => {
    let page = await call("read_page");
    seen.push(page);
    if (/Add controls/u.test(page)) {
      const button = Number(/A(\d+) "Add"/u.exec(page)[1]);
      const one = await call("add_entry", { button });
      assert.match(one, /new fields: #2, #3/u, one);
      await call("add_entry", { button });
      page = await call("read_page");
      const library = await call("query_memory", { query: "employer job title" });
      const many = await call("fill_many", {
        items: [
          { field: 2, ref: libraryId(library, "Eastbridge General Hospital") },
          { field: 3, ref: libraryId(library, "Staff Nurse") },
          { field: 4, ref: libraryId(library, "Sunrise Nursing Home") },
          { field: 5, ref: libraryId(library, "Healthcare Assistant") },
        ],
      });
      assert.match(many, /#2 \(fill\): Wrote #2/u, many);
      assert.match(many, /#4 \(fill\): Wrote #4/u, many);
    }
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, bank: nurseBank(), model });
  await h.start();
  const events = h.driver.events.filter((e) => ["add", "click"].includes(e[0]));
  // Both blocks were added on the first step, before its forward button was pressed.
  assert.deepEqual(events.slice(0, 3), [
    ["add", "Add"],
    ["add", "Add"],
    ["click", "next", "Continue"],
  ]);
  assert.match(seen[0], /A1 "Add" \(section: "Work Experience"\)/u);
});

test("add_entry stops adding to one section after its cap and says why", async () => {
  const pages = [
    {
      step: "History",
      fields: [text("name", "Full name")],
      adds: [{ text: "Add another", section: "Employment", block: work }],
      nav: "submit",
    },
  ];
  let last = "";
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    for (let i = 0; i < 9; i++) last = await call("add_entry", { button: 1 });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, model });
  await h.start();
  assert.equal(h.driver.events.filter((e) => e[0] === "add").length, 8);
  assert.match(last, /adds no more/u);
});

test("fill_many does several fields in one call, each with its own checks", async () => {
  const pages = [
    {
      step: "Details",
      fields: [
        text("name", "Full name"),
        text("nric", "NRIC / FIN number"),
        select("res", "Residency status", ["Singapore citizen", "Permanent resident", "Other"]),
        text("why", "Why this role?", { required: false }),
      ],
      nav: "submit",
    },
  ];
  let out = "";
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const library = await call("query_memory");
    out = await call("fill_many", {
      items: [
        { field: fieldNo(page, "Full name"), ref: libraryId(library, "full_name") },
        { field: fieldNo(page, "NRIC / FIN number"), text: "S1234567D", basis: "resume" },
        {
          field: fieldNo(page, "Residency status"),
          option: 2,
          ref: libraryId(library, "residency"),
        },
        { field: fieldNo(page, "Why this role?"), text: "I like ward work.", basis: "own words" },
      ],
    });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, bank: nurseBank(), model });
  const app = await h.start();
  assert.match(out, /#1 \(fill\): Wrote #1/u);
  assert.match(out, /#2 \(write_text\): refused: #2 is an ID number/u);
  assert.match(out, /#3 \(choose\): Wrote #3 = "Permanent resident"/u);
  assert.match(out, /#4 \(write_text\): Wrote #4/u);
  assert.equal(h.driver.fields().find((f) => f.key === "nric").value, "");
  // One tool call for all four.
  assert.equal(app.agent.limits.toolCalls, 4);
});

test("leave_to_person takes several fields in one call", async () => {
  const pages = [
    {
      step: "Prefs",
      fields: [text("a", "Preferred office"), text("b", "Preferred team"), text("c", "Shoe size")],
      nav: "submit",
    },
  ];
  let out = "";
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    out = await call("leave_to_person", { fields: [1, 2, 3], why: "their own choice" });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, model });
  const app = await h.start();
  assert.match(out, /Left #1, #2, #3 to the person/u);
  assert.equal(app.agentWork.left.length, 3);
});

// ---- The backstop -----------------------------------------------------------------------

test("the tool-call and time caps grow with the fields an application shows", () => {
  const state = createLimitState();
  assert.equal(effectiveLimits(APPLICATION_LIMITS, state).toolCalls, 60);
  noteFields(state, "p1", 30);
  assert.equal(effectiveLimits(APPLICATION_LIMITS, state).toolCalls, 60);
  noteFields(state, "p2", 50);
  noteFields(state, "p2", 20);
  // 80 fields: twice the size the caps are set for.
  assert.equal(effectiveLimits(APPLICATION_LIMITS, state).toolCalls, 120);
  assert.equal(effectiveLimits(APPLICATION_LIMITS, state).minutes, 10);
  state.toolCalls = 60;
  assert.equal(checkLimits(state, 0, { next: { toolCall: true } }), null);
  state.toolCalls = 120;
  assert.equal(checkLimits(state, 0, { next: { toolCall: true } }), "budget:tool_calls");
});

// ---- A value the site does not keep -----------------------------------------------------

test("a value the site clears is told to the agent, and the rules hand it over instead of stopping", async () => {
  const pages = [
    {
      step: "Details",
      fields: [
        text("name", "Full name"),
        text("dob", "Date of birth", { clears: true, hint: "Pick a date" }),
      ],
      errors: ["Please use YYYY-MM-DD"],
      nav: "submit",
    },
  ];
  let told = "";
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    told = await call("write_text", {
      field: fieldNo(page, "Date of birth"),
      text: "12/04/2000",
      basis: "resume r_1",
    });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, model });
  const app = await h.start();
  assert.match(told, /The site cleared #2/u, told);
  assert.match(told, /YYYY-MM-DD/u);
  assert.notEqual(app.reason, "readback_mismatch");
  assert.notEqual(app.reason, "fill_failed");
});

// ---- Hard lines -------------------------------------------------------------------------

test("ID numbers and secrets are the person's, under any of their usual names", () => {
  for (const question of [
    "NRIC / FIN No.",
    "证件号码",
    "身份证号码",
    "Passport Number",
    "Identification number",
    "ID No.",
    "Security question answer",
    "PIN",
    "API key",
    "Choose a passphrase",
    "Enter the 6-digit verification code",
  ])
    assert.ok(personLine({ question, type: "text" }), question);
  for (const question of [
    "Full name as in NRIC/passport",
    "Phone number",
    "SNB registration number",
    "Passport expiry country",
  ])
    assert.equal(personLine({ question, type: "text" }), null, question);
  assert.ok(idValue("S1234567D"));
  assert.ok(idValue("11010519491231002X"));
  assert.equal(idValue("R12345A"), false);
});

test("a field of an e-signature block is the person's whatever its own label says", () => {
  assert.equal(
    personLine({ question: "Full Name", type: "text", context: "e-Signature" })?.code,
    "signature",
  );
  assert.equal(personLine({ question: "Full Name", type: "text", context: "Contact" }), null);
});

test("consents and a relatives question in unusual wordings are the person's", () => {
  for (const question of [
    "We may share your profile with partner agencies for similar roles",
    "Are you happy for us to keep your details on file for future vacancies?",
    "Can our AI assistant analyse your recorded video answers?",
    "Is anyone in your family employed by our group?",
  ])
    assert.ok(personLine({ question, type: "radio" }), question);
  assert.ok(sensitiveQuestion("Is anyone in your family employed by our group?"));
  assert.equal(personLine({ question: "Are you willing to work shifts?", type: "radio" }), null);
});

test("a referee's fields never take the person's own name or contact details", async () => {
  assert.ok(refereeField({ question: "Full name", context: "Reference 1" }));
  assert.ok(refereeField({ question: "Referee 1 - Email" }));
  assert.equal(refereeField({ question: "Job reference number" }), false);
  const facts = [
    { commonId: "full_name", value: "Priya Nair" },
    { commonId: "email", value: "priya@example.test" },
  ];
  assert.ok(selfValue("priya nair", facts));
  assert.equal(selfValue("Ms Jenny Lim", facts), false);
  const pages = [
    {
      step: "References",
      fields: [
        text("ref_name", "Referee 1 - Full name"),
        text("ref_note", "Referee 1 - Relationship", { required: false }),
      ],
      nav: "submit",
    },
  ];
  const outs = [];
  const bank = bankOf([["full_name", "Priya Nair", "Full name"]]);
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const library = await call("query_memory");
    outs.push(await call("fill", { field: 1, ref: libraryId(library, "full_name") }));
    outs.push(await call("write_text", { field: 1, text: "Priya Nair", basis: "own" }));
    outs.push(await call("write_text", { field: 2, text: "Ward manager", basis: "resume" }));
    void page;
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, bank, model });
  await h.start();
  assert.match(outs[0], /about a referee/u);
  assert.match(outs[1], /about a referee/u);
  assert.match(outs[2], /^Wrote #2/u);
  assert.equal(h.driver.fields().find((f) => f.key === "ref_name").value, "");
});

test("the rules never type an ID number or fill a referee with the person, and fit a phone to its code control", async () => {
  const pages = [
    {
      step: "Details",
      fields: [
        text("name", "Full name"),
        text("nric", "NRIC number", { required: false }),
        text("ref", "Referee name", { required: false }),
        select("code", "Country code", ["+65 Singapore", "+86 China"], { value: "+65 Singapore" }),
        text("phone", "Mobile number", { required: false }),
      ],
      nav: "submit",
    },
  ];
  const bank = bankOf([
    ["full_name", "Priya Nair", "Full name"],
    ["phone", "+65 9123 4567", "Mobile number"],
  ]);
  const h = await agentRunner({ pages, bank, model: null });
  await h.start();
  const value = (key) => h.driver.fields().find((f) => f.key === key).value;
  assert.equal(value("name"), "Priya Nair");
  assert.equal(value("nric"), "");
  assert.equal(value("ref"), "");
  assert.equal(value("phone"), "91234567");
  assert.deepEqual(fitPhone({ question: "Mobile", type: "tel" }, "+65 9123 4567", []), null);
  assert.equal(
    fitPhone({ question: "Mobile (digits only)", type: "tel" }, "+65 9123 4567", [])?.value,
    "91234567",
  );
  assert.equal(
    fitPhone({ key: "p", question: "Phone" }, "+65 9123 4567", [
      { key: "c", question: "国家/地区区号", value: "+86 中国大陆" },
    ])?.codeDiffers,
    true,
  );
});

test("the library shows which jobs were internships or part-time, and for how long", async () => {
  let library = "";
  const bank = nurseBank();
  bank.facts = bank.facts.map((f) =>
    f.commonId === "job_title" && f.repeatIndex === 1 ? { ...f, value: "Nursing Intern" } : f,
  );
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    library = await call("query_memory", { query: "employer" });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [{ step: "Q", fields: [text("x", "Years of full-time experience")], nav: "submit" }],
    bank,
    model,
  });
  await h.start();
  assert.match(
    library,
    /Sunrise Nursing Home.*about 19 months, internship \(not full-time work\)/u,
  );
  assert.match(library, /Eastbridge General Hospital.*since August 2024 \(current/u);
});

// ---- The session's own safety -----------------------------------------------------------

test("the tool host takes only its MCP server's own JSON requests, and no command line shows the session", async () => {
  const host = createToolHost();
  const tools = {
    specs: () => [],
    call: async () => ({ text: "called", isError: false }),
  };
  const opened = await host.open(tools);
  const post = (headers, body = { session: opened.id, tool: "read_page" }) =>
    fetch(`${opened.url}/call`, { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal((await post({ "content-type": "application/json" })).status, 200);
  assert.equal(
    (await post({ "content-type": "text/plain", origin: "https://evil.example" })).status,
    403,
  );
  assert.equal((await post({ "content-type": "text/plain" })).status, 415);
  assert.equal(
    (await post({ "content-type": "application/json", "sec-fetch-site": "cross-site" })).status,
    403,
  );
  const launch = mcpLaunch({ file: "server.mjs", url: opened.url, sessionFile: "/tmp/s" });
  assert.equal(
    launch.args.some((a) => a.includes(opened.id)),
    false,
  );
  opened.close();
  await host.close();
});

test("contact masking keeps a short value from splitting a phone number, and hides every part of an address", () => {
  const out = redactContacts("Mobile 6591234567, postal 123456, unit #12-34 Orchid Tower", [
    "123456",
    "#12-34 Orchid Tower",
  ]);
  assert.equal(out, "Mobile [电话], postal [已隐去], unit [已隐去]");
});

test("the Claude agent session loads no user settings, hooks, plugins or CLAUDE.md", async () => {
  let seen = null;
  const spawnImpl = (file, args, options) => {
    seen = { args, env: options.env };
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.end(JSON.stringify({ type: "result", result: "", total_cost_usd: 0 }));
      child.stderr.end();
      child.emit("close", 0);
    });
    return child;
  };
  const client = createClaudeCliClient({ file: "claude", spawnImpl });
  await client
    .agentSession({
      system: "s",
      prompt: "p",
      mcp: { name: "career", command: "node", args: [], env: {} },
      toolNames: ["read_page"],
    })
    .catch(() => {});
  assert.ok(seen.args.includes("--setting-sources="));
  assert.ok(seen.args.includes("--strict-mcp-config"));
  assert.equal(seen.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, "1");
});

test("a section helper sees a section by its kind or its own words", () => {
  assert.ok(inSection("Work Experience", { sectionType: "employment" }));
  assert.ok(inSection("教育经历", { context: "Education" }));
  assert.ok(inSection("Languages", { context: "Languages spoken" }));
  assert.equal(inSection("Work Experience", { sectionType: "education" }), false);
  assert.ok(inSection("Work Experience", { section: "Work Experience", text: "Add" }));
});

// ---- Spending -----------------------------------------------------------------------------

async function walletRun({ allowance, cost }) {
  const { AT } = await import("./apply-agent-harness.js");
  const { createAgentModels } = await import("../src/apply/agent/models.js");
  const { createAiBudget } = await import("../src/ai/budget.js");
  const { createWallets } = await import("../src/ai/wallets.js");
  const memory = () => {
    let saved = {};
    return {
      load: async () => structuredClone(saved),
      save: async (value) => {
        saved = structuredClone(value);
      },
    };
  };
  const clock = () => new Date(AT);
  const wallets = createWallets({ repository: memory(), clock });
  const budget = createAiBudget({ repository: memory(), clock, wallets });
  await wallets.configure("claude-plan", { dailyAllowance: allowance });
  const fuses = [];
  const client = {
    // A session that never finishes, so the floor and the ceiling both run.
    async agentSession({ budgetUsd }) {
      fuses.push(budgetUsd);
      return { usage: null, costUsd: cost === null ? undefined : (cost ?? budgetUsd) };
    },
  };
  const models = createAgentModels({
    budget,
    wallets,
    getTiers: async () => ({
      floor: { provider: "claude-cli", model: "claude-haiku-5-5", effort: "low" },
      ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "low" },
      allowPlanFacts: true,
    }),
    clientFor: async () => client,
    clock: () => clock().getTime(),
  });
  const h = await agentRunner({
    pages: [{ step: "S", fields: [text("star", "Favourite constellation?")], nav: "submit" }],
    model: models,
  });
  await h.start("w1");
  await h.start("w2");
  const day = (await wallets.status("claude-plan")).usedToday ?? null;
  return { fuses, wallets, day };
}

test("a Claude session's fuse is never more than the wallet's day has left, and a cut-off one keeps its whole fuse", async () => {
  // Each session spends its whole fuse: the second fuse is what the day has left.
  const spent = await walletRun({ allowance: 0.2 });
  assert.deepEqual(
    spent.fuses.map((f) => Number(f.toFixed(2))),
    [0.15, 0.05],
  );
  const status = await spent.wallets.status("claude-plan");
  assert.ok(status.remaining >= -1e-9, JSON.stringify(status));
  // No report (a session cut off at the time limit): its whole fuse stays booked.
  const cut = await walletRun({ allowance: 1, cost: null });
  const after = await cut.wallets.status("claude-plan");
  assert.equal(
    Number((1 - after.remaining).toFixed(2)),
    Number(cut.fuses.reduce((a, b) => a + b, 0).toFixed(2)),
  );
});

test("a year picked by a miscounted number is refused when the basis names another year", async () => {
  const years = ["Select", ...Array.from({ length: 37 }, (_, i) => String(2026 - i))];
  const said = [];
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const no = fieldNo(page, "Start year");
    said.push(await call("choose", { field: no, option: 2, basis: "began March 2019" }));
    said.push(await call("choose", { field: no, option: "2019", basis: "began March 2019" }));
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [{ step: "Work", fields: [select("by", "Start year", years)], nav: "submit" }],
    model,
  });
  await h.start();
  assert.match(said[0], /is 2026, but your basis names 2019/u);
  assert.match(said[1], /^Wrote #1 = "2019"/u);
  assert.equal(h.driver.fields()[0].value, "2019");
});

test("a search menu's offered words come back to the agent, which picks one by its words", async () => {
  const said = [];
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const no = fieldNo(page, "Degree");
    said.push(
      await call("write_text", { field: no, text: "Bachelor of Science in Nursing", basis: "r_1" }),
    );
    said.push(await call("choose", { field: no, option: "Bachelor's Degree", basis: "r_1 BSc" }));
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "Edu",
        fields: [
          text("deg", "Degree", {
            type: "combobox",
            offers: ["Bachelor's Degree", "Master's Degree"],
          }),
        ],
        nav: "submit",
      },
    ],
    model,
  });
  await h.start();
  assert.match(said[0], /it offered: "Bachelor's Degree" \| "Master's Degree"/u, said[0]);
  assert.match(said[1], /^Wrote #1 = "Bachelor's Degree"/u, said[1]);
  assert.equal(h.driver.fields()[0].value, "Bachelor's Degree");
});

test("a value the agent wrote by mistake is cleared when it leaves the field to the person", async () => {
  let out = "";
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    await call("write_text", { field: 1, text: "Maria Santos", basis: "slip" });
    out = await call("leave_to_person", { field: 1, why: "wrong field" });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [{ step: "S", fields: [text("gpa", "GPA", { required: false })], nav: "submit" }],
    model,
  });
  const app = await h.start();
  assert.match(out, /What you wrote in #1 was cleared/u);
  assert.equal(h.driver.fields()[0].value, "");
  assert.equal((app.agentFills ?? []).length, 0);
});

test("a job's own 'I currently work here' box is the agent's to tick, not a declaration", async () => {
  let out = "";
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    out = await call("choose", {
      field: fieldNo(page, "I currently work here"),
      option: "yes",
      basis: "employment record 1 has no end date",
    });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "Work",
        fields: [
          text("cur", "I currently work here", {
            type: "checkbox",
            value: false,
            sectionType: "employment",
            repeatIndex: 0,
            required: false,
          }),
          text("agree", "I agree to the terms", {
            type: "checkbox",
            value: false,
            required: false,
          }),
        ],
        nav: "submit",
      },
    ],
    model,
  });
  await h.start();
  assert.match(out, /^Wrote #1 = true/u, out);
  assert.equal(h.driver.fields()[0].value, true);
  assert.equal(h.driver.fields()[1].value, false);
});

test("a field keeps its number when a block is added above it", async () => {
  const said = {};
  const model = scriptedAgent(async ({ call }) => {
    const before = await call("read_page");
    said.before = fieldNo(before, "Full name");
    said.added = await call("add_entry", { button: 1 });
    said.after = fieldNo(said.added, "Full name");
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "S",
        fields: [text("name", "Full name")],
        adds: [{ text: "Add", section: "Work history", block: work, at: "start" }],
        nav: "submit",
      },
    ],
    model,
  });
  await h.start();
  assert.equal(said.before, 1);
  assert.equal(said.after, 1);
  assert.match(said.added, /new fields: #2, #3/u);
  // The page lists the new block first, with its own numbers.
  assert.match(said.added, /Fields \(3\):\n#2 \[text\] "Employer"/u);
});

test("a saved month the box did not keep in words goes in once more as YYYY-MM", async () => {
  let out = "";
  const bank = bankOf([["expected_graduation", "2027-05", "Expected graduation"]]);
  bank.facts[0].valueType = "date";
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const library = await call("query_memory");
    out = await call("fill", {
      field: fieldNo(page, "Expected graduation"),
      ref: libraryId(library, "expected_graduation"),
    });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "S",
        fields: [text("grad", "Expected graduation", { keeps: "^[0-9]{4}-[0-9]{2}$" })],
        nav: "submit",
      },
    ],
    bank,
    model,
  });
  await h.start();
  assert.match(out, /^Wrote #1 = "2027-05"/u, out);
  assert.equal(h.driver.fields()[0].value, "2027-05");
});

test("a section helper does not start when the day has less than its fuse left, and never pauses the wallet", async () => {
  const { AT } = await import("./apply-agent-harness.js");
  const { createAgentModels } = await import("../src/apply/agent/models.js");
  const { createAiBudget } = await import("../src/ai/budget.js");
  const { createWallets } = await import("../src/ai/wallets.js");
  const memory = () => {
    let saved = {};
    return {
      load: async () => structuredClone(saved),
      save: async (value) => {
        saved = structuredClone(value);
      },
    };
  };
  const clock = () => new Date(AT);
  const wallets = createWallets({ repository: memory(), clock });
  const budget = createAiBudget({ repository: memory(), clock, wallets });
  await wallets.configure("claude-plan", { dailyAllowance: 0.04 });
  let ran = 0;
  const models = createAgentModels({
    budget,
    wallets,
    getTiers: async () => ({
      floor: { provider: "claude-cli", model: "claude-haiku-5-5", effort: "low" },
      allowPlanFacts: true,
    }),
    clientFor: async () => ({ agentSession: async () => ran++ }),
    clock: () => clock().getTime(),
  });
  await assert.rejects(
    models.session({ tier: "floor", system: "s", prompt: "p", tools: {}, fuseCapUsd: 0.05 }),
    (error) => error.code === "ai_budget_short",
  );
  assert.equal(ran, 0);
  assert.equal((await wallets.status("claude-plan")).paused, false);
});

test("a saved date goes into a text box in the form its label spells out", async () => {
  const { fitDate } = await import("../src/apply/agent/lines.js");
  const box = (question, hint) => ({ type: "text", question, ...(hint ? { hint } : {}) });
  assert.equal(fitDate(box("Date of birth (DD/MM/YYYY)"), "2003-02-17"), "17/02/2003");
  assert.equal(fitDate(box("Start (MM/YYYY)"), "2023-08"), "08/2023");
  assert.equal(fitDate(box("Start", "YYYY-MM"), "2023-08-01"), "2023-08");
  assert.equal(fitDate(box("Date of birth (DD/MM/YYYY)"), "2003-02"), null);
  assert.equal(fitDate(box("Date of birth"), "2003-02-17"), null);
  const bank = bankOf([["birth_date", "2003-02-17", "Date of birth"]]);
  bank.facts[0].valueType = "date";
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    const library = await call("query_memory");
    await call("fill", { field: 1, ref: libraryId(library, "birth_date") });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [{ step: "S", fields: [text("dob", "Date of birth (DD/MM/YYYY)")], nav: "submit" }],
    bank,
    model,
  });
  await h.start();
  assert.equal(h.driver.fields()[0].value, "17/02/2003");
});

test("an ID type menu is the person's, and 'Country Phone Code' is a code control", () => {
  assert.equal(personLine({ question: "证件类型", type: "select" })?.code, "id_number");
  assert.equal(personLine({ question: "Type of ID", type: "select" })?.code, "id_number");
  assert.equal(
    fitPhone({ key: "p", question: "Phone Number" }, "+65 9123 4567", [
      { key: "c", question: "Country Phone Code", value: "Singapore (+65)" },
    ])?.value,
    "91234567",
  );
});

test("a field's help text and title reach the tools but are not part of its identity", async () => {
  const { normalizeField, resolutionSignature } = await import("../src/apply/field.js");
  const base = { key: "k", question: "Full Name", type: "text", options: [], value: "" };
  const shown = normalizeField({ ...base, help: "As in your passport", heading: "e-Signature" });
  assert.equal(shown.help, "As in your passport");
  assert.equal(shown.heading, "e-Signature");
  assert.equal(resolutionSignature(shown), resolutionSignature(normalizeField(base)));
  assert.equal(personLine(shown)?.code, "signature");
});
