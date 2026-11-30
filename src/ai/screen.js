import { createHash } from "node:crypto";

import { AiBudgetError, QUOTA_ERRORS } from "./budget.js";
import { AiCallError } from "./errors.js";
import { selectResumeLines } from "./resume-selection.js";
import { readModelJson } from "./model-json.js";
import { RETRY_POLICIES, retryWait } from "./retry.js";

// Batched screening: the program does every step that has a fixed answer (the search
// query, the search itself, removing duplicates, remembering earlier verdicts, building
// the saved job), and the model is asked one thing per batch: which of these listings
// fit this resume, and why. One short call per batch replaces a multi-step conversation
// per task, so the resume is sent once per batch instead of once per step.

// Part of every remembered verdict's key; changing what the instructions ask for changes
// this, so verdicts made under the old instructions are not reused.
export const SCREEN_VERSION = "screen-2";
const RESUME_CHARS = 4_000;
const EXCERPT_CHARS = 220;
const SKILLS_SHOWN = 6;
const MAX_CONSECUTIVE_FAILURES = 2;

// Losing the connection, the plan or the key ends the run; one bad answer does not.
const FATAL = new Set([
  ...QUOTA_ERRORS,
  "ai_cancelled",
  "ai_cli_missing",
  "ai_unreachable",
  "local_model_unreachable",
  "local_model_timeout",
  "local_model_unavailable",
]);

// How much the model writes for each listing it keeps. The app asks for "full"; the
// others exist so the screening eval can measure what shorter answers cost in quality.
export const ANSWER_FORMS = Object.freeze(["full", "one", "none"]);

const SHAPES = {
  full: '{"keep":[{"ref":"J1","why":["..."],"gaps":["..."]}]}',
  one: '{"keep":[{"ref":"J1","why":["..."]}]}',
  none: '{"keep":[{"ref":"J1"}]}',
};

const REASON_RULES = {
  full: [
    "why: one to three short points, each naming a skill, task or field found in both the resume and the listing. Being an internship or entry-level is not a point on its own. Do not keep a listing you cannot give such a point for.",
    "gaps: requirements the listing states and the resume does not show, such as years, a degree, a certification or a skill. Empty when none.",
    "Use only refs from the list and leave out listings you do not keep. Keep each point under 15 words.",
  ],
  one: [
    "why: one short point naming a skill, task or field found in both the resume and the listing. Being an internship or entry-level is not a point on its own. Do not keep a listing you cannot give such a point for.",
    "Use only refs from the list and leave out listings you do not keep. Keep the point under 15 words.",
  ],
  none: ["Use only refs from the list and leave out listings you do not keep."],
};

// `yearsByRule`: a fixed rule has already left out listings asking for too many years, so
// the model judges the field only. On the screening eval this kept more of the listings a
// person wanted, full-time ones above all, and left out as many of the rest.
export function screenSystem(answer = "full", { yearsByRule = false } = {}) {
  return [
    "You screen job listings for one candidate and answer with JSON only, in this shape:",
    SHAPES[answer],
    yearsByRule
      ? "Keep a listing unless its work belongs to a different field from the resume. Do not leave a listing out for the years of experience it asks for; that is checked separately. When unsure, keep it: the candidate reviews the kept list, and a missed job costs more than an extra one."
      : "Keep a listing unless its work belongs to a different field from the resume, or it asks for several more years of experience than the resume shows. When unsure, keep it: the candidate reviews the kept list, and a missed job costs more than an extra one.",
    ...REASON_RULES[answer],
  ].join("\n");
}

export function screenSchema(answer = "full") {
  const fields = {
    ref: { type: "string" },
    ...(answer !== "none" ? { why: { type: "array", items: { type: "string" } } } : {}),
    ...(answer === "full" ? { gaps: { type: "array", items: { type: "string" } } } : {}),
  };
  return Object.freeze({
    type: "object",
    properties: {
      keep: {
        type: "array",
        items: {
          type: "object",
          properties: fields,
          required: Object.keys(fields),
          additionalProperties: false,
        },
      },
    },
    required: ["keep"],
    additionalProperties: false,
  });
}

export const SCREEN_SYSTEM = screenSystem("full");
export const SCREEN_SCHEMA = screenSchema("full");

// The resume as the AI sees it: at most `limit` characters, chosen so that headings, skills,
// education and every entry's heading come before description points (see
// resume-selection.js). Repeated lines are sent once.
export function compactResume(text, limit = RESUME_CHARS) {
  return selectResumeLines(text, limit);
}

// The part of a description that says what the job asks for is worth more than the
// company introduction most descriptions open with.
export function requirementExcerpt(description, limit = EXCERPT_CHARS) {
  const text = String(description ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!text) return "";
  const marker = text.search(
    /\b(requirements?|qualifications?|what you(?:'ll)? (?:need|bring|have)|you (?:have|bring|should)|must have|skills (?:and|&) experience|about you|who you are)\b/iu,
  );
  const start = marker > 0 ? marker : 0;
  return text.slice(start, start + limit);
}

export function compactListing(
  ref,
  listing,
  { excerptChars = EXCERPT_CHARS, skillsShown = SKILLS_SHOWN } = {},
) {
  const facts = [
    listing.title,
    listing.company,
    listing.field ? `field: ${listing.field}` : "",
    listing.positionLevels?.join("/"),
    Number.isFinite(listing.minimumYearsExperience) ? `${listing.minimumYearsExperience}+ yrs` : "",
    listing.skills?.length && skillsShown > 0
      ? `skills: ${listing.skills.slice(0, skillsShown).join(", ")}`
      : "",
    excerptChars > 0 ? requirementExcerpt(listing.description, excerptChars) : "",
  ].filter(Boolean);
  return `${ref} | ${facts.join(" | ")}`;
}

// A job a site reader read, as the model sees it: only what its result card showed. Nothing
// is fetched for it. A card's text that only repeats the title (LinkedIn's label) is left out.
export function cardListing(job) {
  const title = String(job?.title ?? "").trim();
  const description = String(job?.description ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  const repeatsTitle =
    !description || description.toLocaleLowerCase("en").startsWith(title.toLocaleLowerCase("en"));
  return {
    title,
    company: String(job?.company ?? "").trim(),
    url: job?.url,
    field: [job?.classification, job?.subClassification]
      .map((part) => String(part ?? "").trim())
      .filter(Boolean)
      .join(" / "),
    description: repeatsTitle ? "" : description,
  };
}

// The same vacancy is often posted again under a new link; its title, company and
// description are what make it the same listing.
export function listingKey(listing) {
  const content = listing?.description
    ? [listing.title, listing.company, listing.description]
        .map((part) =>
          String(part ?? "")
            .toLocaleLowerCase("en")
            .replace(/\s+/gu, " ")
            .trim(),
        )
        .join("\u0000")
    : null;
  const basis = content ?? (listing?.url ? `url:${listing.url}` : null);
  return basis ? createHash("sha256").update(basis).digest("hex").slice(0, 32) : null;
}

// A verdict belongs to the resume it was made for and to the model that made it: after
// switching to another model, its own judgement is asked for again.
export function resumeKey(compactedResume, judge = "") {
  return createHash("sha256")
    .update(`${SCREEN_VERSION}\u0000${judge}\u0000${compactedResume}`)
    .digest("hex")
    .slice(0, 32);
}

// English runs at about four characters per token and Chinese at about one, so each is
// counted on the safe side until the real count comes back.
export function estimateTokens(text) {
  const value = String(text ?? "");
  const wide = (value.match(/[⺀-鿿가-힯＀-￯]/gu) ?? []).length;
  return Math.ceil(wide + (value.length - wide) / 3);
}

// Room for every listing in a batch to be kept with a long answer, so an answer is never
// cut off by the limit; a model is charged only for what it writes.
export function outputCapFor(batchSize) {
  return 500 + Math.max(1, Math.floor(batchSize)) * 120;
}

function textList(value) {
  const items = Array.isArray(value) ? value : value ? [value] : [];
  return items
    .map((item) =>
      String(item ?? "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 200),
    )
    .filter(Boolean)
    .slice(0, 5);
}

export function parseKeepList(text, refs, { requireReason = true } = {}) {
  let parsed;
  try {
    parsed = readModelJson(text);
  } catch {
    throw new AiCallError(
      "ai_bad_output",
      "The model's answer was not valid JSON / 模型返回的不是有效 JSON",
    );
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.keep;
  // A list that holds anything but listings (words in brackets, a second answer) is not a
  // keep list: read as one, it would drop the whole batch without asking again.
  if (
    !Array.isArray(list) ||
    list.some((item) => !item || typeof item !== "object" || Array.isArray(item))
  )
    throw new AiCallError(
      "ai_bad_output",
      "The model's answer had no keep list / 模型返回缺少 keep 列表",
    );
  const allowed = new Set(refs);
  const kept = new Map();
  for (const item of list) {
    let ref = String(item?.ref ?? "")
      .trim()
      .toUpperCase();
    if (/^\d+$/u.test(ref)) ref = `J${ref}`;
    if (!allowed.has(ref)) continue;
    const matchReasons = textList(item.why ?? item.match_reasons);
    // A listing the model cannot argue for is one it has already judged unsuitable.
    if (requireReason && !matchReasons.length) continue;
    kept.set(ref, {
      matchReasons,
      missingRequirements: textList(item.gaps ?? item.missing_requirements),
    });
  }
  return kept;
}

export function buildScreenPrompt(resume, lines) {
  return ["<resume>", resume, "</resume>", "<listings>", ...lines, "</listings>"].join("\n");
}

// Screens the given listings in batches. Each call goes through the budget first, so a
// limit or a stop ends the run before the call, not after.
export async function screenListings({
  client,
  budget,
  allowance,
  providerId,
  metered,
  resume,
  items,
  batchSize = 25,
  maxOutputTokens = 2_000,
  overheadTokens = 0,
  // The answer form and listing layout the app uses unless the screening eval asks for
  // another.
  answer = "full",
  listingOptions = {},
  shouldStop = () => false,
  onBatch = async () => {},
  yearsByRule = false,
  // How retries wait; tests pass a sleep that returns at once.
  retryBaseMs = 1_000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
}) {
  const system = screenSystem(answer, { yearsByRule });
  const schema = answer === "full" ? SCREEN_SCHEMA : screenSchema(answer);
  const failed = [];
  const usage = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    truncated: 0,
    retried: 0,
    reasked: 0,
  };
  let stopped = null;
  let failuresInRow = 0;
  const pending = [];
  for (let offset = 0; offset < items.length; offset += batchSize)
    pending.push({ batch: items.slice(offset, offset + batchSize), split: false });
  while (pending.length) {
    if (shouldStop()) {
      stopped = new AiCallError("ai_cancelled", "Stopped / 已停止");
      break;
    }
    const { batch, split } = pending.shift();
    const refs = batch.map((_, index) => `J${index + 1}`);
    const prompt = buildScreenPrompt(
      resume,
      batch.map((item, index) => compactListing(refs[index], item.listing, listingOptions)),
    );
    // A busy or briefly failing service is tried again a few times within this search;
    // every try is reserved like any call, so a limit or a stop still ends the run first.
    let reply = null;
    let callError = null;
    let reserveError = null;
    for (let attempt = 0; ; attempt += 1) {
      let ticket;
      try {
        ticket = await budget.reserve(allowance, {
          providerId,
          metered,
          estimatedTokens: estimateTokens(system + prompt) + maxOutputTokens + overheadTokens,
        });
      } catch (error) {
        reserveError = error;
        break;
      }
      try {
        reply = await client.complete({ system, prompt, maxOutputTokens, schema });
        await budget.settle(ticket, reply.usage);
        break;
      } catch (error) {
        const wait = retryWait(RETRY_POLICIES.search, error, attempt, {
          baseMs: retryBaseMs,
          random,
        });
        if (wait === null || shouldStop()) {
          callError = error;
          break;
        }
        await sleep(wait);
        // A stop pressed while waiting ends the run here: no further try is reserved or paid,
        // and this try is recorded once, with the batch's failure, as a stop before the wait.
        if (shouldStop()) {
          callError = error;
          break;
        }
        // Each failed try counts toward the connection's pause after repeated failures.
        await budget.recordFailure(providerId, error.code, error.message);
        usage.retried += 1;
      }
    }
    if (reserveError) {
      stopped = reserveError;
      break;
    }
    let kept;
    try {
      if (callError) throw callError;
      usage.calls += 1;
      usage.inputTokens += Number(reply.usage?.inputTokens) || 0;
      usage.outputTokens += Number(reply.usage?.outputTokens) || 0;
      if (reply.truncated) {
        usage.truncated += 1;
        // An answer cut off at the limit says nothing about the listings it did not
        // reach. Each half gets the whole limit once; a half cut off again fails.
        if (batch.length > 1 && !split) {
          pending.unshift(...inHalves(batch));
          continue;
        }
        throw new AiCallError(
          "ai_output_truncated",
          "The model's answer was cut off at the output limit / 模型回答超出输出上限被截断",
        );
      }
      kept = parseKeepList(reply.text, refs, { requireReason: answer !== "none" });
    } catch (error) {
      const code = error?.code ?? "ai_failed";
      // An answer that is not usable JSON is asked for again in two halves, as one cut off
      // at the limit is; a half that fails again counts as failed.
      if (code === "ai_bad_output" && batch.length > 1 && !split) {
        usage.reasked += 1;
        pending.unshift(...inHalves(batch));
        continue;
      }
      // A failed call keeps its reservation: it may have used tokens before it failed.
      await budget.recordFailure(providerId, code, error?.message);
      failed.push({ keys: batch.map((item) => item.key), code, message: error?.message });
      failuresInRow += 1;
      if (FATAL.has(code) || failuresInRow >= MAX_CONSECUTIVE_FAILURES) {
        stopped = error;
        break;
      }
      continue;
    }
    failuresInRow = 0;
    const decisions = new Map(
      batch.map((item, index) => [
        item.key,
        kept.has(refs[index]) ? { keep: true, ...kept.get(refs[index]) } : { keep: false },
      ]),
    );
    await onBatch(decisions);
  }
  return { failed, stopped, usage };
}

function inHalves(batch) {
  const half = Math.ceil(batch.length / 2);
  return [
    { batch: batch.slice(0, half), split: true },
    { batch: batch.slice(half), split: true },
  ];
}

// The search row of the retry table (retry.js), under its earlier name.
export const retryDelay = (error, attempt, options) =>
  retryWait(RETRY_POLICIES.search, error, attempt, options);

export function isBudgetStop(error) {
  return error instanceof AiBudgetError;
}
