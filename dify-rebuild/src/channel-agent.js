// The agent way of finding another channel for an MCF job: the model chooses each tool call,
// the tools here enforce the rules, and a claimed find is verified in code before it counts.
// The fixed-order harness in channels.js is the other way; both write the same result shape.
import {
  companyNames,
  isAggregator,
  judge,
  linkKey,
  notesConflict,
  routesToMcf,
} from "./channels.js";

export const AGENT_LIMITS = Object.freeze({ steps: 8, ms: 90_000 });
const boardIds = {
  jobstreet: "sg-jobstreet",
  indeed: "sg-indeed",
  efinancialcareers: "sg-efc",
  glints: "sg-glints",
};

export async function runChannelAgent(
  job,
  {
    plan,
    ledger = [],
    webSearch,
    search,
    readPage,
    inspect,
    confirm,
    hints = "",
    limits = AGENT_LIMITS,
    clock = () => performance.now(),
  },
) {
  const started = clock();
  const seen = new Set([linkKey(job.url)]);
  const steps = [];
  const evidence = { steps, routedBack: [], rejected: [] };
  let list = [];
  const opened = new Map();
  let tokens = 0;
  let unreadable = 0;
  const done = (state, channel = null) => ({
    state,
    channel,
    evidence,
    tokens,
    searches: steps.filter((step) => /search/u.test(step.action)).length,
    details: opened.size,
    ms: clock() - started,
  });
  // Results the model may refer to by number. MCF links, aggregators and pages already seen
  // are taken out here, and the model is told how many.
  const offer = (items) => {
    const kept = [];
    let removed = 0;
    for (const item of items) {
      if (routesToMcf(item.url) || isAggregator(item.url) || seen.has(linkKey(item.url))) {
        removed += 1;
        continue;
      }
      kept.push(item);
    }
    list = kept.slice(0, 8);
    return {
      results: list.map(({ title, company, url, snippet }, index) => ({
        n: index + 1,
        title,
        company,
        url,
        snippet: (snippet ?? "").slice(0, 140),
      })),
      removed,
    };
  };

  for (let step = 0; step < limits.steps; step += 1) {
    if (clock() - started > limits.ms) return done("incomplete");
    const state = {
      job: {
        title: job.title,
        company: job.company,
        hiringCompany: job.hiringCompany || null,
        postedByRecruiter: Boolean(job.hiringCompany) || undefined,
        description: (job.description ?? "").slice(0, 500),
      },
      steps: steps.map(({ action, args, observation }) => ({ action, args, observation })),
      remaining: limits.steps - step,
    };
    const choice = await plan(state, hints, limits.steps);
    tokens += choice.tokens ?? 0;
    const action = choice.action ?? { action: "abort" };
    // A step the model could not produce is not a conclusion about the job.
    if (action.action === "abort") {
      steps.push({ action: "abort", args: {}, observation: { error: "planner failed" } });
      return done("incomplete");
    }
    const record = { action: action.action, args: { ...action } };
    delete record.args.action;
    steps.push(record);

    if (action.action === "ledger") {
      const matches = ledger.filter(
        (card) => (!card.market || card.market === "SG") && judge(job, card) !== "different",
      );
      record.observation = offer(matches);
    } else if (action.action === "web_search" && webSearch) {
      const web = await webSearch(
        action.query || `${job.hiringCompany || job.company} ${job.title} careers`,
      );
      if (web.status !== "ok") unreadable += 1;
      record.observation = { status: web.status, ...offer(web.results ?? []) };
    } else if (action.action === "board_search" && search && boardIds[action.site]) {
      const result = await search(
        boardIds[action.site],
        action.query || `${job.title} ${job.company}`,
      );
      if (["login_required", "verification_required", "unreadable"].includes(result.status))
        unreadable += 1;
      record.observation = { status: result.status, ...offer(result.cards ?? []) };
    } else if (action.action === "open_result") {
      const chosen = list[action.result - 1];
      if (!chosen) {
        record.observation = { error: "No such result in the latest list." };
        continue;
      }
      seen.add(linkKey(chosen.url));
      const read = chosen.sourceId && chosen.sourceId !== "web" && inspect ? inspect : readPage;
      const page = read ? await read(chosen.url) : null;
      if (!page) {
        unreadable += 1;
        record.observation = { error: "The page could not be read." };
        continue;
      }
      const back = routesToMcf(page.finalUrl) || (page.applyLinks ?? []).some(routesToMcf);
      if (back) evidence.routedBack.push(chosen.url);
      opened.set(action.result, { item: chosen, page, back });
      record.observation = back
        ? { result: action.result, leadsBackToMcf: true }
        : {
            result: action.result,
            finalUrl: page.finalUrl,
            heading: page.heading ?? chosen.title,
            text: (page.text ?? chosen.description ?? "").slice(0, 700),
          };
    } else if (action.action === "finish" && action.verdict === "found") {
      // Verified in code: an opened page from the latest list, not leading back to MCF or to
      // an aggregator, not a different job by its title notes, and the same job by the check.
      const entry = opened.get(action.result);
      const chosen = list[action.result - 1];
      let why = null;
      if (!entry || entry.item !== chosen) why = "Open the result before choosing it.";
      else if (entry.back) why = "That page leads back to MCF.";
      else if (isAggregator(entry.page.finalUrl)) why = "That site copies listings from elsewhere.";
      else {
        const candidate = {
          // A job board's own listing link; a web page's address after redirects.
          url:
            chosen.sourceId && chosen.sourceId !== "web"
              ? chosen.url
              : entry.page.finalUrl || chosen.url,
          title: entry.page.heading || chosen.title,
          company: chosen.company || job.hiringCompany || job.company,
          description: entry.page.text ?? chosen.description ?? "",
        };
        if (notesConflict(job.title, candidate.title)) why = "The title names a different job.";
        else {
          const answer = await confirm(job, candidate);
          tokens += answer.tokens ?? 0;
          if (answer.verdict === "same")
            return done("found", {
              url: candidate.url,
              source: chosen.source ?? new URL(candidate.url).hostname.replace(/^www\./u, ""),
              sourceId: chosen.sourceId ?? "web",
              title: candidate.title,
              company: candidate.company,
              via: `agent:${steps.length}`,
            });
          why = "The same-job check did not confirm it.";
        }
      }
      evidence.rejected.push({ url: chosen?.url ?? null, why });
      record.observation = { rejected: why };
    } else if (action.action === "finish") {
      return done(unreadable ? "incomplete" : "mcf_only");
    } else {
      record.observation = { error: "That tool is not available." };
    }
  }
  return done("incomplete");
}

// Calls the agent-step workflow; returns the chosen action and its token cost.
export function planWith(run, workspace) {
  return async (state, hints, maxSteps) => {
    try {
      const output = await run({
        schema_version: "1",
        workspace_ref: workspace,
        state_json: JSON.stringify(state),
        hints,
        max_steps: String(maxSteps),
      });
      return { action: JSON.parse(output.action_json), tokens: output.total_tokens ?? 0 };
    } catch {
      return { action: { action: "abort" }, tokens: 0 };
    }
  };
}

export { companyNames };
