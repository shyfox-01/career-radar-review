// The explanatory checks inside fill and choose, the option fitting the spike found too strict,
// tool calls a local model writes as text, and the local session loop.
import test from "node:test";
import assert from "node:assert/strict";
import { currentRefusal, shapeRefusal } from "../src/apply/agent/checks.js";
import { fitOptionAllowed, withoutInitials } from "../src/apply/drafts.js";
import { lastJsonObject, textToolCalls } from "../src/apply/agent/text-calls.js";
import { runOllamaSession } from "../src/apply/agent/ollama-session.js";
import { classifyQuestion } from "../src/apply/question-kinds.js";
import { RESUMES } from "./fixtures/apply/drafts.js";

const field = (question, extra = {}) => ({ key: "k", question, type: "text", ...extra });
const fact = (commonId, value, extra = {}) => ({ commonId, value, kind: "fact", ...extra });

test("value shape: links only into link fields, address facts only into address fields", () => {
  assert.match(
    shapeRefusal(field("LinkedIn URL"), fact("email", "a@b.co"), "a@b.co"),
    /asks for a link/u,
  );
  assert.match(
    shapeRefusal(
      field("GitHub or personal website"),
      fact("phone", "+65 9876 5432"),
      "+65 9876 5432",
    ),
    /asks for a link/u,
  );
  assert.match(
    shapeRefusal(field("Portfolio URL"), fact("professional_license", "R12345A"), "R12345A"),
    /asks for a link/u,
  );
  assert.equal(
    shapeRefusal(
      field("LinkedIn URL"),
      fact("linkedin", "https://linkedin.com/in/x"),
      "https://linkedin.com/in/x",
    ),
    null,
  );
  assert.match(
    shapeRefusal(field("Postal Code"), fact("city", "Singapore"), "Singapore"),
    /postal code/u,
  );
  assert.equal(shapeRefusal(field("Postal Code"), fact("postal_code", "238801"), "238801"), null);
  assert.match(shapeRefusal(field("Address Line 1"), fact("email", "a@b.co"), "a@b.co"), /e-mail/u);
  assert.match(
    shapeRefusal(field("Preferred name"), fact("postal_code", "238801"), "238801"),
    /part of an address/u,
  );
});

test("value shape: e-mail and phone only where asked; list facts only where named; no fact for a preference", () => {
  assert.match(
    shapeRefusal(field("Name pronunciation"), fact("email", "a@b.co"), "a@b.co"),
    /e-mail/u,
  );
  assert.equal(
    shapeRefusal(field("Email address", { type: "email" }), fact("email", "a@b.co"), "a@b.co"),
    null,
  );
  assert.match(shapeRefusal(field("Current company"), fact("phone", "+65 1"), "+65 1"), /phone/u);
  assert.equal(
    shapeRefusal(field("Mobile number"), fact("phone", "+65 9876 5432"), "+65 9876 5432"),
    null,
  );
  // A country-code field counts as a phone field.
  assert.equal(shapeRefusal(field("Country code"), fact("phone_country_code", "+65"), "+65"), null);
  const languages = fact("languages", ["English", "Tamil"]);
  assert.match(
    shapeRefusal(field("Name pronounciation"), languages, "English, Tamil"),
    /does not name languages/u,
  );
  assert.equal(shapeRefusal(field("Languages spoken"), languages, "English, Tamil"), null);
  assert.match(
    shapeRefusal(field("Which office would you prefer?"), fact("city", "Singapore"), "Singapore"),
    /would prefer/u,
  );
});

test("current questions take only the record with no end date", () => {
  const facts = RESUMES.nurse.bank().facts;
  const past = facts.find((f) => f.value === "Sunrise Nursing Home");
  const now = facts.find((f) => f.value === "Eastbridge General Hospital");
  assert.match(
    currentRefusal(field("Current company"), past, facts, { today: "2026-11-22" }),
    /ended \(2022-12\)\. Use the record with no end date/u,
  );
  assert.equal(currentRefusal(field("Current company"), now, facts, { today: "2026-11-22" }), null);
  assert.equal(
    currentRefusal(field("Previous employer"), past, facts, { today: "2026-11-22" }),
    null,
  );
  const school = facts.find((f) => f.value === "Singapore Institute of Technology");
  assert.match(
    currentRefusal(field("What College or University do you currently attend?"), school, facts, {
      today: "2026-11-22",
    }),
    /current school.*No current record is saved/su,
  );
});

test("option fitting: a school with its initials in brackets, a month inside a range", () => {
  assert.equal(
    withoutInitials("Singapore Management University (SMU)"),
    "Singapore Management University",
  );
  assert.equal(
    withoutInitials("National University of Singapore (NUS)"),
    "National University of Singapore",
  );
  assert.equal(withoutInitials("Bachelor of Engineering (Hons)"), "Bachelor of Engineering (Hons)");
  assert.equal(
    fitOptionAllowed("Singapore Management University", "Singapore Management University (SMU)"),
    true,
  );
  assert.equal(
    fitOptionAllowed("Singapore Management University (SMU)", "Singapore Management University"),
    true,
  );
  assert.equal(fitOptionAllowed("Singapore", "Singapore Management University (SMU)"), false);
  assert.equal(fitOptionAllowed("June 2027", "May - July 2027"), true);
  assert.equal(fitOptionAllowed("May 2027", "May – July 2027"), true);
  assert.equal(fitOptionAllowed("August 2027", "May - July 2027"), false);
  assert.equal(fitOptionAllowed("June 2027", "May - July 2028"), false);
  assert.equal(fitOptionAllowed("December 2027", "Nov 2027 to Jan 2028"), false);
});

test("permission to record or transcribe is a consent however it is worded", () => {
  for (const question of [
    "With your approval, it silently records notes during interviews. Can Metaview transcribe all your interviews?",
    "Do you agree to have this call recorded?",
    "Can we record your video interview?",
    "面试过程是否可以录音？",
  ])
    assert.equal(classifyQuestion({ question }), "consent", question);
  for (const question of [
    "Do you have experience recording patient notes in an EMR?",
    "Record of employment",
  ])
    assert.notEqual(classifyQuestion({ question }), "consent", question);
});

test("tool calls written as text are found, only for tools that exist", () => {
  const names = ["read_page", "fill", "finish"];
  assert.deepEqual(
    textToolCalls('I will call {"name": "fill", "arguments": {"field": 2, "ref": "f_1"}}', names),
    [{ name: "fill", arguments: { field: 2, ref: "f_1" } }],
  );
  assert.deepEqual(
    textToolCalls(
      '<tool_call>[{"function": {"name": "read_page", "arguments": "{}"}}, {"name": "submit"}]</tool_call>',
      names,
    ),
    [{ name: "read_page", arguments: {} }],
  );
  assert.deepEqual(textToolCalls("no calls here", names), []);
  assert.deepEqual(lastJsonObject('{"a":"}"} trailing {"b":1}'), { b: 1 });
});

test("the local loop runs native calls and calls written as text, and nudges a silent model", async () => {
  const calls = [];
  const ended = { done: false };
  const tools = {
    ended,
    specs: () => [
      { name: "read_page", description: "", inputSchema: {} },
      { name: "finish", description: "", inputSchema: {} },
    ],
    names: () => ["read_page", "finish"],
    call: async (name, args) => {
      calls.push(name);
      if (name === "finish") ended.done = true;
      return { text: `${name} ok`, isError: false, args };
    },
  };
  const replies = [
    { message: { content: "Let me think." } },
    { message: { content: "", tool_calls: [{ function: { name: "read_page", arguments: {} } }] } },
    { message: { content: '{"name": "finish", "arguments": {"summary": "done"}}' } },
  ];
  const seen = [];
  const out = await runOllamaSession({
    chat: async ({ messages }) => {
      seen.push(messages.length);
      return replies.shift();
    },
    system: "s",
    prompt: "p",
    tools,
  });
  assert.deepEqual(calls, ["read_page", "finish"]);
  assert.equal(out.outcome, "success");
  assert.equal(out.textCalls, 1);
  assert.equal(out.turns, 3);
});

test("library ids survive the contact filter that every plan-model result goes through", async () => {
  const { createPageTools } = await import("../src/apply/agent/tools.js");
  const { redactContacts } = await import("../src/apply/agent/models.js");
  const bank = RESUMES.nurse.bank();
  const tools = createPageTools({
    app: { id: "a", org: "Fixture Co", fields: [] },
    observe: async () => ({ buttons: [], errors: [] }),
    expectedFor: () => ({ status: "ask" }),
    personOnly: () => null,
    needsWindow: () => false,
    bank: () => bank,
    templates: () => [],
  });
  const listing = (await tools.call("query_memory", {})).text;
  const ids = listing.match(/\b[fct]_[a-p]{10}\b/gu);
  assert.ok(ids.length >= 20);
  const filtered = redactContacts(listing, ["priya.nair@example.com"]);
  for (const id of ids) assert.ok(filtered.includes(id), id);
});
