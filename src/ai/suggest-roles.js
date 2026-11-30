import { MAX_ROLE_SUGGESTIONS, normalizeRoleTitle } from "../domain/roles.js";
import { AiCallError } from "./errors.js";
import { compactResume, estimateTokens } from "./screen.js";
import { RETRY_POLICIES, retryWait } from "./retry.js";
import { readModelJson } from "./model-json.js";

// Role suggestions from the AI: one call reads the redacted resume and the person's stated
// wishes and names job titles to search for, in any field. The fixed role list in
// src/domain/roles.js covers common fields only, so it is the fallback, not the source.

const OUTPUT_TOKENS = 900;
const TITLE_CHARS = 60;
const TITLE_WORDS = 8;

export const ROLE_SYSTEM = [
  "You suggest job titles for one candidate to type into job boards in Singapore, Hong Kong and mainland China, and answer with JSON only, in this shape:",
  '{"roles":[{"title":"...","zh":"...","why":"..."}]}',
  "Give 8 to 10 titles, best fit first.",
  "Order: first the names employers most often post for the candidate's own job, including the local name used in Singapore or Hong Kong when it differs (for example \"Bus Captain\" for a bus driver in Singapore); then nearby jobs the same experience qualifies for. Follow the candidate's stated wishes and leave out work they do not want.",
  'title: a real job title employers post on job boards, in English, at most five words, such as "Staff Nurse" or "Marketing Executive". Never turn a task, duty or skill into a title (not "Vital Signs Technician" or "Cocktail Menu Developer"). Leave out seniority words (Senior, Lead, Head, Director, Supervisor) and job-type words (Intern, Graduate, Trainee); the search adds the job type. Use a Manager title only where the field\'s entry-level title is one, as with Product Manager; otherwise prefer the field\'s usual entry-level title.',
  // A first wording asked for no near-synonyms and "fewer rather than filler"; GPT-6 Luna then
  // gave one to three titles, dropping common names such as Registered Nurse beside Staff Nurse.
  "Different common names for the same job are useful, because employers post under each (for example Registered Nurse and Staff Nurse); do not list mere spelling or word-order variants of one title.",
  "Do not pad the list with general jobs such as customer service, cashier, retail or admin work unless the resume shows that work; a nearby job must use the candidate's actual skills.",
  "zh: the title mainland Chinese job boards use for the same job, in Simplified Chinese only. Two different titles must not share one zh.",
  "why: one point from the resume or the stated wishes that supports the title, written in Simplified Chinese whatever the resume's language, at most 30 characters.",
  "Suggest only titles the resume or the stated wishes support, and do not invent experience.",
  "When an <already_suggested> block is provided, suggest different jobs: do not repeat those titles or alternate names for the same work.",
].join("\n");

export const ROLE_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    roles: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          zh: { type: "string" },
          why: { type: "string" },
        },
        required: ["title", "zh", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["roles"],
  additionalProperties: false,
});

function listText(value) {
  return (Array.isArray(value) ? value : [])
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)
    .slice(0, 20)
    .join(", ");
}

export function buildRolePrompt(resume, preferences = {}, alreadySuggested = []) {
  const wishes = [
    ["Wants roles like", listText(preferences.roleInterests)],
    ["Industries", listText(preferences.industries)],
    ["Skills to emphasise", listText(preferences.emphasizedSkills)],
    ["Does not want", listText(preferences.excludedWork)],
    [
      "Note",
      String(preferences.careerNote ?? "")
        .trim()
        .slice(0, 500),
    ],
  ].filter(([, value]) => value);
  return [
    "<resume>",
    resume || "(no resume)",
    "</resume>",
    "<wishes>",
    ...(wishes.length ? wishes.map(([label, value]) => `${label}: ${value}`) : ["(none stated)"]),
    "</wishes>",
    // A small local model repeats most of the list unless the request ends by asking for new
    // titles outright, and asks for more than usual since repeats are dropped afterwards.
    ...(alreadySuggested.length
      ? [
          "<already_suggested>",
          ...alreadySuggested,
          "</already_suggested>",
          `The candidate has already seen every title in <already_suggested> and wants new ones. Suggest ${MAX_ROLE_SUGGESTIONS} titles that are not in that list and are not another name for a job in it. After the closest fits, include nearby jobs the resume also supports, in this field or a neighbouring one.`,
        ]
      : []),
  ].join("\n");
}

function cleanText(value, limit) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, limit);
}

function hasNonLatinLetters(value) {
  return [...value].some((char) => /\p{L}/u.test(char) && !/\p{Script=Latin}/u.test(char));
}

function isChineseRoleTitle(value) {
  return (
    /\p{Script=Han}/u.test(value) &&
    !/[<>]/u.test(value) &&
    ![...value].some((char) => /\p{L}/u.test(char) && !/[\p{Script=Han}A-Z]/u.test(char))
  );
}

// Keeps the titles that can go into a search as they are: short, plain text, each once.
export function parseRoleList(text) {
  let parsed;
  try {
    parsed = readModelJson(text);
  } catch {
    throw new AiCallError(
      "ai_bad_output",
      "The model's answer was not valid JSON / 模型返回的不是有效 JSON",
    );
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.roles;
  if (!Array.isArray(list))
    throw new AiCallError(
      "ai_bad_output",
      "The model's answer had no role list / 模型返回缺少岗位列表",
    );
  const roles = [];
  const seen = new Set();
  for (const item of list) {
    const title = cleanText(item?.title, 200).replace(/^[\s"'.,;:–—-]+|[\s"'.,;:–—-]+$/gu, "");
    if (
      title.length < 2 ||
      title.length > TITLE_CHARS ||
      title.split(" ").length > TITLE_WORDS ||
      hasNonLatinLetters(title) ||
      /[<>{}\u0000-\u001F\u007F]/u.test(title)
    )
      continue;
    const key = normalizeRoleTitle(title);
    if (seen.has(key)) continue;
    seen.add(key);
    const zh = cleanText(item?.zh, 30);
    roles.push({
      title,
      zh: isChineseRoleTitle(zh) ? zh : "",
      why: cleanText(item?.why, 160).replace(/[<>]/gu, ""),
    });
    if (roles.length >= MAX_ROLE_SUGGESTIONS) break;
  }
  if (!roles.length)
    throw new AiCallError(
      "ai_bad_output",
      "The model suggested no usable job title / 模型没有给出可用的岗位名称",
    );
  return roles;
}

// Asks the model once, within the usage limits like any call. A busy or briefly failing
// service is tried again as screening does, and an unusable answer is asked for once more.
export async function suggestRolesWithModel({
  client,
  budget,
  providerId,
  metered = true,
  overheadTokens = 0,
  resumeText = "",
  preferences = {},
  alreadySuggested = [],
  // The eval passes other levels to compare; the app always uses the default.
  effort = "high",
  retryBaseMs = 1_000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
}) {
  const prompt = buildRolePrompt(compactResume(resumeText), preferences, alreadySuggested);
  // This single role call determines the search terms. The 2026-11-07 blind evaluation
  // found higher effort helped role suggestions, while pricier models did not improve them.
  // API reasoning shares the completion cap; CLI output does not use this token limit.
  const maxOutputTokens = client.kind === "api" && client.supportsEffort ? 4_000 : OUTPUT_TOKENS;
  const allowance = budget.startSearch();
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  let attempt = 0;
  let badAnswers = 0;
  for (;;) {
    const ticket = await budget.reserve(allowance, {
      providerId,
      metered,
      estimatedTokens: estimateTokens(ROLE_SYSTEM + prompt) + maxOutputTokens + overheadTokens,
    });
    let reply;
    try {
      reply = await client.complete({
        system: ROLE_SYSTEM,
        prompt,
        maxOutputTokens,
        effort,
        schema: ROLE_SCHEMA,
      });
      await budget.settle(ticket, reply.usage);
    } catch (error) {
      await budget.recordFailure(providerId, error?.code ?? "ai_failed", error?.message);
      const wait = retryWait(RETRY_POLICIES.search, error, attempt, {
        baseMs: retryBaseMs,
        random,
      });
      if (wait === null) throw error;
      attempt += 1;
      await sleep(wait);
      continue;
    }
    usage.calls += 1;
    usage.inputTokens += Number(reply.usage?.inputTokens) || 0;
    usage.outputTokens += Number(reply.usage?.outputTokens) || 0;
    try {
      if (reply.truncated)
        throw new AiCallError(
          "ai_output_truncated",
          "The model's answer was cut off at the output limit / 模型回答超出输出上限被截断",
        );
      return { roles: parseRoleList(reply.text), usage, model: client.model || null };
    } catch (error) {
      if (!["ai_bad_output", "ai_output_truncated"].includes(error?.code)) throw error;
      badAnswers += 1;
      if (badAnswers >= 2) {
        await budget.recordFailure(providerId, error.code, error.message);
        throw error;
      }
    }
  }
}
