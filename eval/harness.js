import { createAiBudget } from "../src/ai/budget.js";
import { SCREENING_RULES, ruleVerdict } from "../src/ai/rules.js";
import { compactResume, outputCapFor, screenListings } from "../src/ai/screen.js";
import { findPreset } from "../src/ai/presets.js";
import { callTotals, recordCalls } from "./calls.js";

// The settings the eval compares. "base" is what the app does with a local model today,
// including the fixed rules it runs first; each other variant changes one thing, so a
// difference in its score belongs to that change.
export const VARIANTS = Object.freeze({
  base: { label: "现在的设置（本机每批 15 条，先用规则）", batchSize: 15 },
  batch25: { label: "每批 25 条（付费接口的设置）", batchSize: 25 },
  batch40: { label: "每批 40 条", batchSize: 40 },
  excerpt0: { label: "不给要求摘录", batchSize: 15, listingOptions: { excerptChars: 0 } },
  excerpt600: { label: "要求摘录 600 字符", batchSize: 15, listingOptions: { excerptChars: 600 } },
  excerpt1200: {
    label: "要求摘录 1,200 字符",
    batchSize: 15,
    listingOptions: { excerptChars: 1_200 },
  },
  answerOne: { label: "只写 1 条理由、不写欠缺", batchSize: 15, answer: "one" },
  answerNone: { label: "不写理由，只回编号", batchSize: 15, answer: "none" },
  // What a site reader's result card gives the model: no description, skills or level.
  card: { label: "只有标题和公司（网站读取器的职位卡片）", batchSize: 15, view: "card" },
  cardNone: {
    label: "职位卡片，不写理由，只回编号",
    batchSize: 15,
    view: "card",
    answer: "none",
  },
  // Rules settle some listings before the model sees the rest; a rule's drop is a drop.
  noRules: { label: "不用规则，全部交给模型", batchSize: 15, rules: null },
  // The model also judges years, as before the experience rule.
  yearsByModel: { label: "AI 也判断经验年限", batchSize: 15, yearsByRule: false },
  rulesTitle: { label: "只用标题规则", batchSize: 15, rules: {} },
  rulesYears5: {
    label: "先用规则：高级岗位标题，或要求 5 年以上",
    batchSize: 15,
    rules: { minimumYears: 5 },
  },
  rulesYears2: {
    label: "先用规则：高级岗位标题，或要求 2 年以上",
    batchSize: 15,
    rules: { minimumYears: 2 },
  },
});

const VIEWS = {
  card: (listing) => ({ title: listing.title, company: listing.company, url: listing.url }),
};

// A small seeded shuffle, so every variant sees the listings in the same order within a
// run and the runs differ only by order.
export function seededOrder(items, seed) {
  let state = (seed * 2_654_435_761) >>> 0 || 1;
  const random = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

// Runs one variant once over every case, through the app's own screening code, one resume
// at a time as the app does. Each call's prompt and answer are kept for reading later.
export function variantSettings(variant, connection = "ollama") {
  const settings = VARIANTS[variant] ?? variant;
  const preset = findPreset(connection);
  return {
    ...settings,
    batchSize:
      typeof variant === "string" && !["batch25", "batch40"].includes(variant)
        ? preset.batchSize
        : (settings.batchSize ?? preset.batchSize),
    overheadTokens: preset.overheadTokens ?? 0,
  };
}

export async function runVariant({
  client,
  cases,
  resumes,
  variant,
  connection = "ollama",
  seed = 1,
  onCall,
  budgetFactory = () =>
    createAiBudget({ repository: { load: async () => ({}), save: async () => {} } }),
}) {
  const settings = variantSettings(variant, connection);
  const verdicts = new Map();
  const errors = [];
  const started = Date.now();
  const recording = recordCalls(client, { onCall });
  const rules = settings.rules === undefined ? SCREENING_RULES : settings.rules;
  for (const resume of resumes) {
    const items = seededOrder(
      cases.filter((item) => item.resumeId === resume.id),
      seed,
    )
      .map((item) => ({
        key: item.id,
        listing: VIEWS[settings.view]?.(item.listing) ?? item.listing,
      }))
      // A listing a rule settles never reaches the model, as in the app.
      .filter((item) => {
        const ruled = rules ? ruleVerdict(item.listing, rules) : null;
        if (ruled) verdicts.set(item.key, { keep: false, ...ruled });
        return !ruled;
      });
    if (!items.length) continue;
    const budget = budgetFactory();
    const batchSize = settings.batchSize ?? 15;
    const result = await screenListings({
      client: recording.client,
      budget,
      allowance: budget.startSearch(),
      providerId: "eval",
      metered: connection !== "ollama",
      overheadTokens: settings.overheadTokens,
      resume: compactResume(resume.text),
      items,
      batchSize,
      maxOutputTokens: settings.maxOutputTokens ?? outputCapFor(batchSize),
      answer: settings.answer ?? "full",
      yearsByRule: settings.yearsByRule ?? Number.isFinite(rules?.minimumYears),
      listingOptions: settings.listingOptions ?? {},
      onBatch: async (decisions) => {
        for (const [key, decision] of decisions) verdicts.set(key, decision);
      },
    });
    for (const failure of result.failed)
      for (const key of failure.keys)
        errors.push({ caseId: key, code: failure.code, message: failure.message ?? null });
    // A run that stopped leaves its remaining listings unjudged; they are errors too.
    if (result.stopped)
      for (const item of items)
        if (!verdicts.has(item.key) && !errors.some((error) => error.caseId === item.key))
          errors.push({ caseId: item.key, code: result.stopped.code ?? "stopped", message: null });
  }
  return {
    verdicts,
    errors,
    usage: callTotals(recording.calls),
    calls: recording.calls,
    settings,
    seconds: (Date.now() - started) / 1_000,
  };
}
