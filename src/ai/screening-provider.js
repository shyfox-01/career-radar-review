import { canonicalUrl } from "../domain/jobs.js";
import { namedRoles } from "../domain/title-match.js";
import { createMyCareersFutureSearch } from "../providers/local/mycareersfuture.js";
import { seedQuery } from "../providers/local/agent.js";
import { listingToJob } from "../providers/local/listing-job.js";
import { deriveProviderState } from "../providers/provider.js";
import { ruleVerdict } from "./rules.js";
import { compactResume, estimateTokens, listingKey, resumeKey, screenListings } from "./screen.js";
import { suggestRolesWithModel } from "./suggest-roles.js";
import { prepareResumeSeed } from "../apply/resume-seed.js";
import { createQuestionExplanationCache, explainQuestionsWithModel } from "./explain-question.js";

const MAX_DROPPED_SHOWN = 200;

const defaultSearchTools = () => [createMyCareersFutureSearch()];
// The sources an AI connection searches by itself, whichever connection is chosen. A task on
// any other source is run by a site reader or not at all.
export const AI_SEARCH_SOURCE_IDS = Object.freeze(
  defaultSearchTools().map((tool) => tool.sourceId),
);

// The match notes of jobs already in the list, by link.
function knownNotes(jobs) {
  const notes = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const url = canonicalUrl(job?.url);
    if (!url) continue;
    notes.set(url, {
      keep: !job.aiDropped,
      ...(job.dropReason ? { reason: job.dropReason } : {}),
      matchReasons: Array.isArray(job.matchReasons) ? job.matchReasons : [],
      missingRequirements: Array.isArray(job.missingRequirements) ? job.missingRequirements : [],
      ...(job.selectedBy ? { selectedBy: job.selectedBy } : {}),
    });
  }
  return notes;
}

// Whether a listing's title plainly names the role one of its searches was for.
function titleFits(entry) {
  return entry.tasks.some((task) =>
    namedRoles(entry.listing.title, [task.roleTitle]).some((match) => match.specific),
  );
}

// One provider for every backend that can answer a prompt: an API key, a plan CLI or a
// local model. The backend is a client with complete(); everything else is the same, so
// switching backends changes cost and quality, never what the program does.
const CHOICE_SYSTEM = "You answer multiple-choice questions. Reply with JSON only.";
const DRAFT_SYSTEM =
  "You draft short answers to job application questions, only from the facts you are given. Reply with JSON only.";
const MAX_CHOICE_OUTPUT = 256;

export function createScreeningProvider({
  id,
  name,
  mode,
  metered = true,
  // Builds the client when a search starts; throws a readable error when it cannot.
  getClient,
  // Reads whether the backend is set up, without calling a model.
  checkStatus,
  budget,
  cache = null,
  questionCache = createQuestionExplanationCache(),
  searchTools = defaultSearchTools(),
  batchSize = 25,
  listingsPerTask = 25,
  maxOutputTokens = 2_000,
  // Instructions a CLI adds to every call on its own, counted in each reservation.
  overheadTokens = 0,
  // The fixed rules that settle a listing before the model (see rules.js); null runs none.
  rules = null,
  // Replaces the model calls for screening, with screenListings' arguments and result. A
  // Dify connection (dify.js) uses it; such a connection only screens, so the other model
  // tasks (role suggestions, question help, resume reading) are not offered.
  screener = null,
  now = () => new Date().toISOString(),
}) {
  const tools = new Map(searchTools.map((tool) => [tool.sourceId, tool]));
  // One search is one click of Search, including the batches it continues on its own.
  let allowance = null;
  const capabilities = Object.freeze({
    discovery: true,
    webSearch: false,
    structuredOutput: true,
    localModel: mode === "local",
    sourceIds: Object.freeze([...tools.keys()]),
    // It can also judge listings a site reader has already read.
    screensListings: true,
    // And suggest job titles to search for from the resume.
    suggestsRoles: !screener,
    explainsQuestions: !screener,
    seedsResume: !screener,
  });

  async function status() {
    const checked = await checkStatus();
    return {
      id,
      name,
      ...deriveProviderState({
        installed: checked.installed,
        authenticated: checked.authenticated,
        compatible: checked.compatible ?? true,
        capabilities,
      }),
      model: checked.model ?? null,
      mode,
      metered,
      capabilities,
      detail: checked.detail ?? null,
    };
  }

  // Runs each task's search with its fixed query and collects the listings, one entry
  // per vacancy however many tasks found it.
  async function gather(plan, shouldStop) {
    const entries = new Map();
    const taskKeys = new Map();
    const unsupportedTaskIds = [];
    const failedTasks = [];
    const scans = [];
    for (const task of plan) {
      const tool = tools.get(task.sourceId);
      if (!tool) {
        unsupportedTaskIds.push(task.id);
        continue;
      }
      if (shouldStop()) break;
      try {
        const result = await tool.search({
          query: seedQuery(task),
          page: 0,
          employmentType: task.employmentType,
          limit: listingsPerTask,
        });
        const keys = [];
        for (const listing of result.listings ?? []) {
          const key = listingKey(listing);
          if (!key) continue;
          const entry = entries.get(key) ?? { key, listing, sourceName: tool.name, tasks: [] };
          if (!entry.tasks.includes(task)) entry.tasks.push(task);
          entries.set(key, entry);
          keys.push(key);
        }
        taskKeys.set(task.id, { task, keys: [...new Set(keys)] });
        scans.push({ taskId: task.id, sourceId: task.sourceId, pagesRead: 1 });
      } catch (error) {
        failedTasks.push({
          taskId: task.id,
          sourceId: task.sourceId,
          code: error?.code ?? "source_api_failed",
          message: error?.message ?? "Source search failed / 来源搜索失败",
        });
      }
    }
    return { entries, taskKeys, unsupportedTaskIds, failedTasks, scans };
  }

  // Gives every listing a verdict. A listing already in the job list keeps its saved notes,
  // one a fixed rule settles is left out with the rule's reason, one judged before for this
  // resume and model reuses that verdict, and the rest go to the model in batches within
  // this search's allowance. `onDecided` runs whenever verdicts arrive, so a caller can
  // save them while later batches are still running.
  async function judge(
    entries,
    { input, client, selectedBy, shouldStop, onDecided, answer = "full" },
  ) {
    const resume = compactResume(input.redactedResume);
    // A verdict given in another answer form is not reused: the forms keep different amounts.
    const resumeId = resumeKey(resume, answer === "full" ? selectedBy : `${selectedBy}:${answer}`);
    const decisions = new Map();
    const knownKeys = new Set();
    // What this search did with each listing, so the user can see what the model left
    // out and how many listings it judged.
    const screening = {
      listings: entries.size,
      known: 0,
      ruled: 0,
      remembered: 0,
      screened: 0,
      kept: 0,
      dropped: [],
      failed: 0,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      truncated: 0,
      bySource: {},
      titleFit: { judged: 0, dropped: 0 },
    };
    const dropped = (entry, remembered, reason = null, fits = false) =>
      screening.dropped.push({
        title: entry.listing.title,
        company: entry.listing.company,
        url: entry.listing.url,
        remembered,
        ...(reason ? { reason } : {}),
        ...(fits ? { titleFits: true } : {}),
      });
    // A listing already in the job list keeps its saved notes. Judging it again would
    // pay for an answer the saved job does not take.
    const known = knownNotes(input.knownJobs);
    for (const [key, entry] of entries) {
      const saved = known.get(canonicalUrl(entry.listing.url));
      if (saved) {
        decisions.set(key, { keep: true, ...saved });
        knownKeys.add(key);
        screening.known += 1;
        continue;
      }
      // Rules are checked again on every search and never remembered, so changing a rule
      // takes effect at once.
      const ruled = rules ? ruleVerdict(entry.listing, rules) : null;
      if (ruled) {
        decisions.set(key, { keep: false, ...ruled, selectedBy: "rules" });
        screening.ruled += 1;
        dropped(entry, false, ruled.reason);
        continue;
      }
      const remembered = await cache?.get(resumeId, key);
      if (!remembered) continue;
      decisions.set(key, remembered);
      screening.remembered += 1;
      if (!remembered.keep) dropped(entry, true);
    }
    await onDecided(decisions);

    const pending = [...entries.values()].filter((entry) => !decisions.has(entry.key));
    const { failed, stopped, usage } = await (screener ?? screenListings)({
      client,
      budget,
      allowance,
      providerId: id,
      metered,
      resume,
      items: pending,
      batchSize,
      maxOutputTokens,
      overheadTokens,
      answer,
      // The experience rule, when on, has settled years; the model judges the field.
      yearsByRule: Number.isFinite(rules?.minimumYears),
      shouldStop,
      onBatch: async (batch) => {
        for (const [key, decision] of batch) {
          const entry = entries.get(key);
          decisions.set(key, decision);
          screening.screened += 1;
          if (decision.keep) screening.kept += 1;
          // Quality signals: how much each site keeps, and how often the model turns down a
          // listing whose title plainly names the role searched for.
          const site = (screening.bySource[entry.sourceName ?? "?"] ??= { judged: 0, kept: 0 });
          site.judged += 1;
          if (decision.keep) site.kept += 1;
          const fits = titleFits(entry);
          if (fits) {
            screening.titleFit.judged += 1;
            if (!decision.keep) screening.titleFit.dropped += 1;
          }
          if (!decision.keep) dropped(entry, false, null, fits);
        }
        await cache?.putMany(resumeId, batch);
        await onDecided(decisions);
      },
    });
    Object.assign(screening, usage, {
      failed: failed.reduce((sum, entry) => sum + entry.keys.length, 0),
      dropped: screening.dropped.slice(0, MAX_DROPPED_SHOWN),
      droppedCount: screening.dropped.length,
      selectedBy,
    });
    return { decisions, knownKeys, screening, failed, stopped };
  }

  async function discover(input, options = {}) {
    const shouldStop = options.shouldStop ?? (() => false);
    const client = await getClient();
    const selectedBy = `${id}:${client.model || "default"}`;
    const gathered = await gather(input.plan ?? [], shouldStop);
    const { entries, taskKeys } = gathered;

    const jobs = [];
    const completedTaskIds = [];
    const reported = new Set();
    const seenAt = now();
    function jobsFor(decisions, task, keys) {
      return keys
        .filter((key) => decisions.get(key)?.keep)
        .map((key) => {
          const entry = entries.get(key);
          return listingToJob(entry.listing, {
            task,
            sourceName: entry.sourceName,
            notes: decisions.get(key),
            selectedBy: decisions.get(key).selectedBy ?? selectedBy,
            seenAt,
            sourceTaskIds: entry.tasks.map((candidate) => candidate.id),
          });
        });
    }
    // A task is reported as soon as every listing it found has a verdict, so its jobs
    // are saved while later batches are still running.
    async function reportFinished(decisions) {
      for (const [taskId, { task, keys }] of taskKeys) {
        if (shouldStop()) return;
        if (reported.has(taskId) || !keys.every((key) => decisions.has(key))) continue;
        reported.add(taskId);
        const found = jobsFor(decisions, task, keys);
        jobs.push(...found);
        completedTaskIds.push(taskId);
        await options.onTaskDone?.(task, {
          jobs: found,
          pagesRead: 1,
          jobCount: keys.length,
          outcome: "finished",
        });
      }
    }

    if (!input.continuation || !allowance) allowance = budget.startSearch();
    const { decisions, screening, failed, stopped } = await judge(entries, {
      input,
      client,
      selectedBy,
      shouldStop,
      onDecided: reportFinished,
    });

    const failedTasks = [...gathered.failedTasks];
    const failedKeys = new Map(failed.flatMap((entry) => entry.keys.map((key) => [key, entry])));
    for (const [taskId, { task, keys }] of taskKeys) {
      if (reported.has(taskId)) continue;
      // Verdicts already given are kept, so the next search pays only for the rest.
      const found = jobsFor(decisions, task, keys);
      jobs.push(...found);
      // A paused task is left unfinished and runs again next time; a failed one says why.
      const failure =
        keys.map((key) => failedKeys.get(key)).find(Boolean) ??
        (stopped?.code === "ai_cancelled" ? null : stopped);
      const outcome =
        stopped?.code === "ai_cancelled" || shouldStop()
          ? "cancelled"
          : (failure?.code ?? "incomplete");
      const scan = gathered.scans.find((scan) => scan.taskId === taskId);
      if (scan) scan.stopReason = outcome;
      if (found.length) await options.onTaskDone?.(task, { jobs: found, pagesRead: 1, outcome });
      if (!failure) continue;
      failedTasks.push({
        taskId,
        sourceId: task.sourceId,
        code: failure.code ?? "ai_failed",
        message: failure.message ?? "AI screening failed / AI 筛选失败",
      });
    }
    return {
      jobs,
      completedTaskIds,
      unsupportedTaskIds: gathered.unsupportedTaskIds,
      failedTasks,
      scans: gathered.scans.map((scan) => ({
        ...scan,
        stopReason: reported.has(scan.taskId) ? "finished" : scan.stopReason,
      })),
      screening,
    };
  }

  // Judges listings a site reader has already read, from the text of the reader's own
  // result cards: nothing is searched or fetched. Each verdict names the listing by its
  // link. A listing left without one (a stop, the usage limit, a failed batch) is judged
  // the next time a reader finds it.
  async function screen(input, options = {}) {
    const shouldStop = options.shouldStop ?? (() => false);
    const client = await getClient();
    const selectedBy = `${id}:${client.model || "default"}`;
    // Cards with the same title, company and text under different links are one vacancy,
    // judged once; the verdict goes to every link.
    const entries = new Map();
    for (const item of input.listings ?? []) {
      const key = item?.listing?.url ? listingKey(item.listing) : null;
      if (!key) continue;
      const entry = entries.get(key) ?? {
        key,
        listing: item.listing,
        sourceName: item.sourceName,
        tasks: [],
        urls: [],
      };
      for (const task of item.tasks ?? (item.task ? [item.task] : []))
        if (
          !entry.tasks.some((known) => known.id === task.id && known.roleTitle === task.roleTitle)
        )
          entry.tasks.push(task);
      if (!entry.urls.includes(item.listing.url)) entry.urls.push(item.listing.url);
      entries.set(key, entry);
    }
    // Part of the search whose sources were just read: it shares that search's allowance,
    // or starts it when the search has made no AI call yet.
    allowance ??= budget.startSearch();
    const { decisions, knownKeys, screening, stopped } = await judge(entries, {
      input,
      client,
      selectedBy,
      shouldStop,
      onDecided: async () => {},
      // A card shows only a title and a line of text. Asked to argue for each card it
      // keeps, a small local model kept about three in four plainly fitting ones in a real
      // search; asked only which to keep, nine in ten, so cards are judged without reasons.
      answer: "none",
    });
    const verdicts = [];
    for (const [key, entry] of entries) {
      const decision = decisions.get(key);
      if (!decision || knownKeys.has(key)) continue;
      for (const url of entry.urls)
        verdicts.push({
          url,
          keep: Boolean(decision.keep),
          matchReasons: decision.keep ? (decision.matchReasons ?? []) : [],
          missingRequirements: decision.keep ? (decision.missingRequirements ?? []) : [],
          selectedBy: decision.selectedBy ?? selectedBy,
          ...(decision.reason ? { reason: decision.reason } : {}),
          // Kept, but held for the person to judge (a Dify workflow's hold).
          ...(decision.keep && decision.hold ? { hold: decision.hold } : {}),
        });
    }
    screening.unjudged = entries.size - decisions.size;
    return {
      verdicts,
      screening,
      stopped:
        stopped && stopped.code !== "ai_cancelled"
          ? {
              code: stopped.code ?? "ai_failed",
              message: stopped.message ?? "AI screening failed / AI 筛选失败",
            }
          : null,
    };
  }

  // Suggests job titles to search for, from the redacted resume and the person's stated
  // wishes: one call, within the usage limits like any other.
  async function suggestRoles(input = {}, options = {}) {
    const client = await getClient();
    return suggestRolesWithModel({
      client,
      budget,
      providerId: id,
      metered,
      overheadTokens,
      resumeText: input.redactedResume,
      preferences: input.preferences,
      alreadySuggested: input.alreadySuggested,
      ...options,
    });
  }

  // One multiple-choice question for the application helper (src/apply/choices.js): a short
  // JSON answer, one attempt, within the usage limits like any other call.
  // A choice answers in a few tokens; a drafted answer or a proposed question type needs a
  // little more room, never more than MAX_CHOICE_OUTPUT.
  async function chooseOne({
    kind,
    prompt,
    schema,
    timeoutMs = 30_000,
    maxOutputTokens: asked,
  } = {}) {
    const client = await getClient();
    const maxOutputTokens = Math.min(
      MAX_CHOICE_OUTPUT,
      Math.max(64, Number.isInteger(asked) ? asked : 64),
    );
    const system = kind === "draft" ? DRAFT_SYSTEM : CHOICE_SYSTEM;
    const ticket = await budget.reserve(budget.startSearch(), {
      providerId: id,
      metered,
      estimatedTokens: estimateTokens(system + String(prompt)) + maxOutputTokens + overheadTokens,
    });
    try {
      const reply = await client.complete({
        system,
        prompt: String(prompt),
        schema,
        maxOutputTokens,
        timeoutMs,
        signal: AbortSignal.timeout(timeoutMs),
      });
      await budget.settle(ticket, reply.usage);
      return reply.text;
    } catch (error) {
      await budget.recordFailure(id, error?.code ?? "ai_failed", error?.message);
      throw error;
    }
  }

  async function explainQuestions(input = {}) {
    return explainQuestionsWithModel({
      questions: input.questions ?? [],
      privateValues: input.privateValues ?? [],
      getClient,
      budget,
      providerId: id,
      metered,
      overheadTokens,
      cache: questionCache,
      outputTokenFloor: maxOutputTokens,
    });
  }

  return {
    id,
    name,
    // Called once per click of Search, before any of its batches.
    beginSearch() {
      allowance = null;
    },
    async detect() {
      return { installed: (await checkStatus()).installed };
    },
    status,
    capabilities: () => capabilities,
    discover,
    screen,
    ...(screener
      ? {}
      : {
          suggestRoles,
          explainQuestions,
          chooseOne,
          seedResume: ({ workspace, bank }) =>
            prepareResumeSeed({
              workspace,
              bank,
              getClient,
              budget,
              providerId: id,
              metered,
              overheadTokens,
            }),
        }),
  };
}
