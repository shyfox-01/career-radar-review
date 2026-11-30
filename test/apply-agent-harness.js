// A runner with the agent on, over synthetic pages and a scripted agent. No network, no real
// site, no model: the "agent" is a script that calls the page's tools the way a model would
// through MCP, reading field numbers and library ids from what the tools return.
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { emptyAnswerBank, putFact } from "../src/apply/answer-bank.js";
import { APPLICATION_LIMITS } from "../src/apply/agent/limits.js";

export const AT = "2026-01-01T00:00:00.000Z";
const HASH = "e".repeat(64);

export function bankOf(entries) {
  let bank = emptyAnswerBank();
  for (const [commonId, value, phrasing] of entries)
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
  return bank;
}

export const text = (key, question, extra = {}) => ({
  key,
  question,
  type: "text",
  options: [],
  value: "",
  required: true,
  locator: { key },
  ...extra,
});
export const select = (key, question, options, extra = {}) =>
  text(key, question, { type: "select", options, ...extra });

// pages: [{ step, fields, nav: "next" | "submit" | "none", loop, controls, reveal }]
// reveal(fields) → extra fields shown for the current values (a box after "Other").
// adds: [{ text, section, block(n) → fields of the nth added block }], pressed with addEntry.
// A field with clears: true takes a value and drops it a moment later ("not_kept"); one with
// digitsOnly: true keeps only the last 8 digits of what is written or typed into it.
export function fakeSite(pages) {
  const events = [];
  let index = 0;
  const fields = pages.map((p) => structuredClone(p.fields ?? []));
  // Fields a page shows only for some values (a box after "Other"), kept with their values.
  const extras = pages.map(() => new Map());
  const shown = () => {
    const page = pages[index];
    const list = [...fields[index]];
    for (const f of page.reveal ? page.reveal(fields[index]) : []) {
      if (!extras[index].has(f.key)) extras[index].set(f.key, structuredClone(f));
      list.push(extras[index].get(f.key));
    }
    return list;
  };
  const driver = {
    events,
    get index() {
      return index;
    },
    fields: () => fields[index],
    isClosed: () => false,
    load: async () => {
      events.push(["load"]);
      index = 0;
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
        url: page.url ?? "https://jobs.example.test/apply",
        title: "Application",
        supported: true,
        step: page.step,
        fields: structuredClone(shown()),
        blockers: { loginRequired: false, ...(page.blockers ?? {}) },
        entries: page.entries ?? [],
        errors: page.errors ?? [],
        navigation: nav,
        ...(page.adds?.length
          ? {
              adds: page.adds.map((a, i) => ({
                text: a.text,
                section: a.section ?? "",
                locator: { target: ["add", i] },
              })),
            }
          : {}),
      };
    },
    fill: async (plan) => {
      events.push(["fill", plan.map((p) => p.locator.key)]);
      return plan.map((item) => {
        const field = shown().find((f) => f.key === item.locator.key);
        if (field?.sticky) return { ok: false, reason: "readback_mismatch" };
        // A box that keeps only the last 8 digits of what goes in (a local phone number).
        if (field?.digitsOnly && typeof item.value === "string") {
          field.value = item.value.replace(/\D/gu, "").slice(-8);
          return field.value === item.value
            ? { ok: true }
            : { ok: false, reason: "readback_mismatch", readback: field.value };
        }
        if (field?.clears) return { ok: false, reason: "not_kept", readback: "" };
        // A box that keeps only values in its own form (keeps: a regular expression's source).
        if (field?.keeps && !new RegExp(field.keeps, "u").test(String(item.value ?? "")))
          return { ok: false, reason: "not_kept", readback: "" };
        // A search menu that offers these words for whatever is typed, and keeps only one.
        if (field?.offers && !field.offers.includes(item.option ?? item.value))
          return { ok: false, reason: "option_not_found", offered: field.offers };
        field.value = item.checked ?? item.option ?? item.options ?? item.value;
        return { ok: true };
      });
    },
    addEntry: async (label, target) => {
      const add = pages[index].adds?.[target?.[1]];
      events.push(["add", label]);
      if (!add || add.text !== label) return { ok: false, reason: "not_found" };
      add.count = (add.count ?? 0) + 1;
      // at: "start" puts the new block before the page's other fields.
      const block = structuredClone(add.block(add.count - 1));
      if (add.at === "start") fields[index].unshift(...block);
      else fields[index].push(...block);
      return { ok: true };
    },
    type: async (locator, value) => {
      events.push(["type", locator.key]);
      const field = shown().find((f) => f.key === locator.key);
      if (field?.digitsOnly && typeof value === "string")
        field.value = value.replace(/\D/gu, "").slice(-8);
      return { ok: true };
    },
    click: async (kind, label) => {
      events.push(["click", kind, label]);
      if (kind === "next" && !pages[index].loop) index++;
      if (kind === "control" && pages[index].opens != null) index = pages[index].opens;
      return { ok: true };
    },
    controls: async () => (pages[index].controls ?? []).map((t) => ({ text: t })),
    upload: async () => ({ ok: true, readback: ["resume.pdf"] }),
    currentUrl: async () => "https://jobs.example.test/apply",
    show: async () => events.push(["show"]),
    hide: async () => events.push(["hide"]),
    close: async () => events.push(["close"]),
  };
  return driver;
}

// Reading what the tools said, as a model does.
export const fieldNo = (page, question) => {
  const line = String(page)
    .split("\n")
    .find((l) => l.includes(JSON.stringify(question)));
  return line ? Number(/^#(\d+)/u.exec(line)?.[1]) : null;
};
export const libraryId = (listing, pattern) =>
  String(listing)
    .split("\n")
    .find((l) => (typeof pattern === "string" ? l.includes(pattern) : pattern.test(l)))
    ?.match(/^([fct]_[a-p]{10})/u)?.[1] ?? null;
export const optionNo = (page, question, option) => {
  const line = String(page)
    .split("\n")
    .find((l) => l.includes(JSON.stringify(question)));
  const hit =
    line &&
    new RegExp(`(\\d+)\\) ${option.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?: \\||$)`, "u").exec(
      line,
    );
  return hit ? Number(hit[1]) : null;
};

// An agent model by script: script({ call, tier, prompt, tools }) runs one page's session.
// Every call goes through the page's tools exactly as an MCP tools/call would.
export function scriptedAgent(script, { available = true } = {}) {
  const sessions = [];
  return {
    sessions,
    async session(input) {
      const log = [];
      sessions.push({ tier: input.tier, prompt: input.prompt, log });
      const call = async (name, args = {}) => {
        const out = await input.tools.call(name, args);
        log.push({ name, args, text: out.text, isError: out.isError });
        return out.text;
      };
      const result = await script({
        call,
        tier: input.tier,
        prompt: input.prompt,
        tools: input.tools,
        n: sessions.length,
      });
      if (result instanceof Error) throw result;
      return {
        tier: input.tier,
        provider: "test",
        model: "scripted",
        unit: null,
        units: 0,
        usage: null,
      };
    },
    async ask() {
      const error = new Error("no single answers in this test");
      error.code = "ai_unreachable";
      throw error;
    },
    available: async () => ({ ok: typeof available === "function" ? available() : available }),
  };
}

export async function agentRunner({
  pages,
  bank = bankOf([["full_name", "Ada Example", "Full name"]]),
  model,
  limits = APPLICATION_LIMITS,
  tiers = null,
  site = null,
  enabledAgent = true,
  ...options
}) {
  let saved = initialApplyState();
  saved.bank = bank;
  const driver = site ?? fakeSite(pages);
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
        return structuredClone(saved);
      },
    },
    driverFactory: async () => driver,
    resolveEntry: async (app) => ({ url: app.entryUrl }),
    hashResume: async () => HASH,
    now: () => AT,
    agent: model
      ? {
          models: model,
          enabled: async () => enabledAgent,
          limits: async () => limits,
          tiers: async () => tiers,
        }
      : null,
    ...options,
  });
  await runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
  return {
    runner,
    driver,
    saved: () => structuredClone(saved),
    async start(id = "a1", org = "Fixture Co") {
      await runner.queue([{ id, org, entryUrl: "https://jobs.example.test/apply" }]);
      await runner.run();
      for (let i = 0; i < 4; i++) await runner.waitIdle();
      return (await runner.state()).applications.find((a) => a.id === id);
    },
  };
}
