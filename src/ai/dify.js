// Screening on a self-hosted Dify workflow, as one more AI connection. The app keeps
// reading sources, saving jobs and showing them as before; only the screening call goes to
// the published Dify workflow (dify-rebuild/workflow/build.js), which runs the rules, an
// injection check and the model, and returns an ID and a status for each listing in the
// batch. Job facts never come from the workflow: a verdict is attached to the listing the
// app sent under that ID.
import { createHash } from "node:crypto";
import { AiCallError } from "./errors.js";

export const SCHEMA_VERSION = "1";
// The model's window is 8,192 tokens (num_ctx in the workflow). The resume plus a batch's
// listings stay under this estimate, which leaves room for the prompt and the answer.
export const PROMPT_TOKENS = 5500;
const MAX_BATCH = 12;
const PER_CARD_CHARS = 700;
// The reason the workflow gives when its model step fell back to the default value.
export const MODEL_UNANSWERED = "模型失败或输出不完整";
// The workflow's rule step writes reasons that start with "规则：".
const RULE_REASON = /^规则[：:]/u;

// A conservative token estimate: CJK text runs about one token per character, other text
// about one per 3.5 characters.
export function estimateDifyTokens(text = "") {
  const cjk = (text.match(/[　-鿿가-힯＀-￯]/gu) ?? []).length;
  return cjk + Math.ceil((text.length - cjk) / 3.5);
}

const boilerplate =
  /\b(?:benefits?|perks|we offer|annual leave|medical (?:benefits|insurance|coverage)|insurance|bonus(?:es)?|ea licen[cs]e|licen[cs]e no|registration no|reg\.? no|pdpa|personal data|equal opportunit\w*|only shortlisted|regret that only|how to apply|interested (?:applicants|candidates)|send (?:your |an? )?(?:updated )?(?:resume|cv)|click (?:on )?apply|apply now|whatsapp)\b|https?:\/\/|www\.|\S+@\S+\.\w+|\bR\d{6,}\b|福利|五险一金|年假|有意者|投递简历|请发送|联系电话|微信/iu;
const essential =
  /\b(?:require\w*|qualif\w*|responsib\w*|dut(?:y|ies)|skills?|experience|degree|diploma|proficien\w*|knowledge|must|able to|familiar|you will|you'll)\b|任职|要求|职责|经验|学历|技能|熟悉|负责/iu;

// Keeps what the decision needs within `limit` characters: requirement and duty lines
// first, then the rest in order; benefits, application instructions, licence numbers and
// links go. Chosen lines keep their original order.
export function compressDescription(text = "", limit = PER_CARD_CHARS) {
  const segments = String(text)
    .split(/\n+|(?<=[.!?;。！？；])\s+/u)
    .map((segment) => segment.replace(/\s+/gu, " ").trim())
    .filter((segment) => segment && !boilerplate.test(segment));
  const order = [
    ...segments.flatMap((segment, index) => (essential.test(segment) ? [index] : [])),
    ...segments.flatMap((segment, index) => (essential.test(segment) ? [] : [index])),
  ];
  const chosen = new Map();
  let used = 0;
  for (const index of order) {
    const room = limit - used - (chosen.size ? 1 : 0);
    if (room <= 0) break;
    const segment = segments[index].slice(0, room);
    chosen.set(index, segment);
    used += segment.length + (chosen.size > 1 ? 1 : 0);
  }
  return [...chosen.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, segment]) => segment)
    .join("\n");
}

const cardTokens = ({ title = "", company = "", description = "" }, limit) =>
  estimateDifyTokens(`${title}${company}${compressDescription(description, limit)}`) + 20;

// How many of these listings, in order, fit one call with this resume: at least one, at
// most 12. A long or Chinese resume means fewer listings per call, not shorter ones.
export function fitBatch(resume, listings) {
  let tokens = estimateDifyTokens(resume);
  let count = 0;
  for (const listing of listings.slice(0, MAX_BATCH)) {
    tokens += cardTokens(listing, PER_CARD_CHARS);
    if (count && tokens > PROMPT_TOKENS) break;
    count += 1;
  }
  return Math.max(1, count);
}

// The workflow's inputs for one batch. Listings are numbered 1..n; the numbers are the only
// thing the workflow can refer to.
export function workflowInputs({ workspace, resume, role }, listings) {
  let perCard = PER_CARD_CHARS;
  const total = (limit) =>
    estimateDifyTokens(resume) +
    listings.reduce((sum, listing) => sum + cardTokens(listing, limit), 0);
  while (perCard > 160 && total(perCard) > PROMPT_TOKENS) perCard -= 20;
  const inputs = {
    schema_version: SCHEMA_VERSION,
    workspace_ref: workspace,
    input_revision: createHash("sha256").update(`${resume}\n${role}`).digest("hex").slice(0, 16),
    resume,
    role,
    cards_json: JSON.stringify(
      listings.map(({ title, company, description, cardOnly, minimumYears }, index) => ({
        id: String(index + 1),
        title: title ?? "",
        company: company ?? "",
        description: compressDescription(description ?? "", perCard),
        card_only: Boolean(cardOnly),
        minimum_years: Number.isFinite(minimumYears) ? minimumYears : null,
      })),
    ),
    scenario: "normal",
  };
  inputs.operation_id = createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
  return inputs;
}

// The workflow's answer must echo the contract and cover exactly the batch it was sent.
export function readDecisions(output, inputs) {
  for (const key of ["schema_version", "workspace_ref", "operation_id", "input_revision"])
    if (output?.[key] !== inputs[key])
      throw new AiCallError("ai_bad_output", "The Dify workflow answered another request");
  const sent = JSON.parse(inputs.cards_json).map(({ id }) => id);
  let decisions;
  try {
    decisions = JSON.parse(output.decisions_json);
  } catch {
    throw new AiCallError("ai_bad_output", "The Dify workflow's answer is not JSON");
  }
  const allowed = new Set(sent);
  if (!Array.isArray(decisions) || decisions.length !== allowed.size)
    throw new AiCallError("ai_bad_output", "The Dify workflow did not answer for every listing");
  const valid = new Map();
  for (const { id, status, reason } of decisions) {
    if (
      !allowed.has(id) ||
      valid.has(id) ||
      !["keep", "drop", "pending"].includes(status) ||
      typeof reason !== "string" ||
      reason.length > 120
    )
      throw new AiCallError("ai_bad_output", "The Dify workflow's answer is not valid");
    valid.set(id, { status, reason });
  }
  return valid;
}

// Calls the published workflow. Only this computer over HTTP, or HTTPS elsewhere.
export function connectDify(baseUrl, appKey, fetchImpl = fetch) {
  const url = new URL(`${String(baseUrl).replace(/\/+$/u, "")}/workflows/run`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  )
    throw new TypeError("The Dify address must be https, or http on this computer");
  return async (inputs, { signal } = {}) => {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        redirect: "error",
        signal: signal ?? AbortSignal.timeout(90_000),
        headers: { Authorization: `Bearer ${appKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          inputs,
          response_mode: "blocking",
          user: `career-radar-${inputs.workspace_ref}`,
        }),
      });
    } catch (error) {
      throw new AiCallError(
        "ai_unreachable",
        `Dify is not reachable / 无法连接 Dify：${error?.message ?? error}`,
      );
    }
    if (response.status === 401 || response.status === 403)
      throw new AiCallError("ai_auth_failed", "Dify refused the app key / Dify 拒绝了应用密钥");
    if (!response.ok)
      throw new AiCallError("ai_failed", `Dify HTTP ${response.status} / Dify 请求失败`);
    const { data } = await response.json();
    if (data?.status !== "succeeded" || !data.outputs)
      throw new AiCallError("ai_failed", "The Dify workflow did not finish / Dify 工作流未完成");
    return { ...data.outputs, total_tokens: data.total_tokens ?? 0 };
  };
}

// A replacement for screenListings (screen.js) with the same arguments and result, so the
// screening provider treats a Dify connection like any other. A listing the workflow keeps
// is kept; one it drops is dropped, with the reason only when a fixed rule decided it (the
// app shows a reason as "按规则排除"); one it holds for a person (an injection attempt,
// too little text) stays in the list, marked with why it is held. If the
// model step gave no verdict, screening stops: those listings get none and are judged again
// next time, rather than being counted as dropped.
export function createDifyScreener({ run, workspace = "career-radar" }) {
  return async function screenWithDify({
    budget,
    allowance,
    providerId,
    resume,
    items,
    shouldStop = () => false,
    onBatch = async () => {},
  }) {
    const failed = [];
    const usage = { calls: 0, inputTokens: 0, outputTokens: 0, truncated: 0, retried: 0 };
    let stopped = null;
    const role = [
      ...new Set(items.flatMap((item) => (item.tasks ?? []).map((task) => task.roleTitle))),
    ]
      .filter(Boolean)
      .join(" / ");
    const listings = items.map((item) => ({
      title: item.listing.title,
      company: item.listing.company,
      description: item.listing.description,
      // The workflow reads a site's result card (a title, a line of text) more leniently than
      // a full listing.
      cardOnly: !item.listing.description || item.listing.description.length < 200,
      minimumYears: item.listing.minimumYearsExperience,
    }));
    for (let offset = 0; offset < items.length; ) {
      if (shouldStop()) {
        stopped = new AiCallError("ai_cancelled", "Stopped / 已停止");
        break;
      }
      const size = fitBatch(resume, listings.slice(offset));
      const batch = items.slice(offset, offset + size);
      const inputs = workflowInputs(
        { workspace, resume, role },
        listings.slice(offset, offset + size),
      );
      offset += size;
      let ticket;
      try {
        ticket = await budget.reserve(allowance, {
          providerId,
          metered: false,
          estimatedTokens: estimateDifyTokens(resume + inputs.cards_json) + 500,
        });
      } catch (error) {
        stopped = error;
        break;
      }
      let decisions;
      try {
        const output = await run(inputs);
        usage.calls += 1;
        usage.inputTokens += Number(output.total_tokens) || 0;
        await budget.settle(ticket, {
          inputTokens: Number(output.total_tokens) || 0,
          outputTokens: 0,
        });
        decisions = readDecisions(output, inputs);
      } catch (error) {
        await budget.recordFailure(providerId, error?.code ?? "ai_failed", error?.message);
        failed.push({
          keys: batch.map((item) => item.key),
          code: error?.code ?? "ai_failed",
          message: error?.message,
        });
        // Dify down or answering wrongly: stop rather than send more batches to it.
        stopped = error;
        break;
      }
      const verdicts = new Map();
      const unanswered = [];
      for (const [index, item] of batch.entries()) {
        const { status, reason } = decisions.get(String(index + 1));
        if (status === "keep")
          verdicts.set(item.key, { keep: true, matchReasons: [], missingRequirements: [] });
        else if (status === "drop")
          verdicts.set(item.key, { keep: false, ...(RULE_REASON.test(reason) ? { reason } : {}) });
        else if (reason === MODEL_UNANSWERED) unanswered.push(item.key);
        else
          verdicts.set(item.key, {
            keep: true,
            matchReasons: [],
            missingRequirements: [],
            hold: reason,
          });
      }
      if (verdicts.size) await onBatch(verdicts);
      if (unanswered.length) {
        const error = new AiCallError(
          "ai_model_unanswered",
          "Dify finished, but the model gave no verdict; screening stopped / Dify 运行完成，但模型没有给出筛选结论，筛选已停止",
        );
        await budget.recordFailure(providerId, error.code, error.message);
        failed.push({ keys: unanswered, code: error.code, message: error.message });
        stopped = error;
        break;
      }
    }
    return { failed, stopped, usage };
  };
}

// Suggestions for jobs the screening already kept: what fits and what to strengthen, written
// by a separate notes workflow (dify-rebuild/workflow/notes.js). They are stored apart from
// the decision and nothing reads them back into screening or ranking, so the explanation
// cannot move the decision. Each job is sent with a batch-local number, and an answer only
// attaches to the job the app sent under that number.
export function createDifyNotes({ run, workspace }) {
  return async ({ resume, role, jobs, batch = 6 }) => {
    const notes = [];
    let failed = 0;
    let tokens = 0;
    // The prompt alone did not keep the language: name it, from the resume itself.
    const language =
      (resume.match(/[一-鿿]/gu) ?? []).length > resume.length / 3 ? "简体中文" : "English";
    for (let offset = 0; offset < jobs.length; offset += batch) {
      const slice = jobs.slice(offset, offset + batch);
      const inputs = {
        schema_version: SCHEMA_VERSION,
        workspace_ref: workspace,
        resume,
        role,
        language,
        jobs_json: JSON.stringify(
          slice.map((job, index) => ({
            id: String(index + 1),
            title: job.title ?? "",
            company: job.company ?? "",
            description: compressDescription(job.description ?? job.snippet ?? "", 700),
          })),
        ),
      };
      inputs.operation_id = createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
      let answered;
      try {
        const output = await run(inputs);
        tokens += Number(output.total_tokens) || 0;
        if (output.workspace_ref !== workspace) throw new Error("Unexpected notes result");
        answered = JSON.parse(output.notes_json);
        if (!Array.isArray(answered)) throw new Error("Unexpected notes result");
      } catch (error) {
        if (error instanceof AiCallError && error.code === "ai_auth_failed") throw error;
        failed += slice.length;
        continue;
      }
      const seen = new Set();
      for (const item of answered) {
        const job = slice[Number(item?.id) - 1];
        if (!job || seen.has(job.id)) continue;
        const fit = typeof item.fit === "string" ? item.fit.trim().slice(0, 600) : "";
        const gap = typeof item.gap === "string" ? item.gap.trim().slice(0, 600) : "";
        if (!fit && !gap) continue;
        seen.add(job.id);
        notes.push({ id: job.id, fit, gap });
      }
      failed += slice.length - seen.size;
    }
    return { notes, failed, tokens };
  };
}
