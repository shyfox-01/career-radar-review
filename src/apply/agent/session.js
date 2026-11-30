// The agent on one page: one session of the agent model with the page's tools (tools.js),
// through the person's tiers and wallets (models.js). The agent drives the page and decides;
// the program keeps the hard lines inside the tools and the backstop caps here. A session
// that ended without finishing (a crash, a model that stopped on its own) gets one more on
// the stronger tier when there is one; then whatever is left is the person's.
//
// Kept on the application (`app.agent`): counts and reason codes, never a value or page text.
import { createHash } from "node:crypto";
import { AgentStopError } from "./models.js";
import {
  APPLICATION_LIMITS,
  checkLimits,
  createLimitState,
  endSession,
  noteFields,
  recordToolCall,
  startSession,
} from "./limits.js";
import { SECTION_SYSTEM, SYSTEM, pageBrief, sectionBrief } from "./prompt.js";
import { createPageTools } from "./tools.js";
import { inSection } from "./lines.js";

export { inSection };

// A section helper (fill_section) gets at most this many tool calls of its own, inside the
// application's backstop.
export const SECTION_TOOL_CALLS = 30;
export const SECTION_FUSE_USD = 0.05;
export const AGENT_STATE_VERSION = 2;
export const STOP_WAIT_REASONS = Object.freeze({
  budget: "budget_limit",
  wallet: "wallet_paused",
});
export function waitReasonFor(stop) {
  if (/^budget:wallet/u.test(stop)) return STOP_WAIT_REASONS.wallet;
  return STOP_WAIT_REASONS.budget;
}

const short = (value) =>
  createHash("sha256")
    .update(String(value ?? ""))
    .digest("hex")
    .slice(0, 16);

export function agentState(app) {
  if (app.agent?.version !== AGENT_STATE_VERSION)
    app.agent = { version: AGENT_STATE_VERSION, limits: createLimitState(), pages: {}, stop: null };
  app.agent.limits ??= createLimitState();
  app.agent.pages ??= {};
  return app.agent;
}

function stopReasonOf(error) {
  if (error instanceof AgentStopError) return error.reason;
  if (error?.code === "wallet_paused")
    return error.pauseReason === "daily"
      ? "budget:wallet_daily"
      : error.pauseReason === "reserve"
        ? "budget:wallet_reserve"
        : "budget:wallet_paused";
  return null;
}
const sameTier = (a, b) =>
  Boolean(a && b) &&
  a.provider === b.provider &&
  a.model === b.model &&
  (a.effort ?? null) === (b.effort ?? null);

// ctx: { app, pageKey, models: { session, available }, limits, tiers: { floor, ceiling },
//   entry, now (ms), privateValues, tools: (tier) => the runner's context for tools.js }
// Returns { status, reason? }: done, entry, handled, stopped (reason: a STOP_REASONS code) or
// unavailable (no model could run it).
export async function runAgentOnPage(ctx) {
  const { app, models, now = () => Date.now() } = ctx;
  const limits = ctx.limits ?? APPLICATION_LIMITS;
  // Read afresh each time: a page change during a session (an entry link opened) moves the
  // application, which may give it a new copy of its agent record.
  const live = () => agentState(app);
  const limitsNow = () => live().limits;
  const pageNow = () => (live().pages[short(ctx.pageKey)] ??= { sessions: 0, ended: [] });
  const finish = (status, reason = null) => {
    if (status === "stopped") live().stop = { reason, at: new Date(now()).toISOString() };
    else if (status !== "unavailable") live().stop = null;
    return reason ? { status, reason } : { status };
  };
  const ladder = ["floor"];
  if (ctx.tiers?.ceiling && !sameTier(ctx.tiers.floor, ctx.tiers.ceiling)) ladder.push("ceiling");
  let ran = false;
  let lastError = null;
  for (const tier of ladder) {
    if (pageNow().sessions >= (limits.sessionsPerPage ?? 2)) break;
    const capped = checkLimits(limitsNow(), now(), { limits });
    if (capped) return finish("stopped", capped);
    const free = await models.available?.(tier, { personal: true }).catch(() => null);
    if (free && !free.ok) {
      if (free.reason === "wallet_paused")
        return finish(
          "stopped",
          stopReasonOf({ code: "wallet_paused", pauseReason: free.pauseReason }),
        );
      lastError ??= { code: free.reason ?? "ai_unavailable" };
      continue;
    }
    // The application's backstop, counted per tool call, sized by the fields it has shown.
    const step = () => {
      noteFields(limitsNow(), short(ctx.pageKey), app.fields?.length ?? 0);
      const stop = checkLimits(limitsNow(), now(), { limits, next: { toolCall: true } });
      if (!stop) recordToolCall(limitsNow());
      return stop;
    };
    // fill_section: one repeating section in a session of its own, which sees only that
    // section's fields and Add controls, with a small budget of its own.
    const section = async (name) => {
      let calls = 0;
      const helper = createPageTools({
        ...ctx.tools(tier),
        only: {
          field: (field) =>
            inSection(name, field) ||
            Object.entries(app.agentWork?.brought ?? {}).some(
              ([section, keys]) => inSection(name, { section }) && keys.includes(field.key),
            ),
          add: (add) => inSection(name, { section: add.section, text: add.text }),
        },
        step: () => {
          if (++calls > SECTION_TOOL_CALLS) return "budget:tool_calls";
          return step();
        },
      });
      const before = (app.agentFills ?? []).length;
      try {
        await models.session({
          tier,
          system: SECTION_SYSTEM,
          prompt: sectionBrief({ app, section: name }),
          tools: helper,
          fuseCapUsd: SECTION_FUSE_USD,
          applicationId: app.id,
          org: app.org,
          privateValues: ctx.privateValues ?? [],
          limitState: limitsNow,
          limits,
        });
      } catch (error) {
        const reason = stopReasonOf(error);
        if (reason)
          return { code: "backstop", text: "The application's budget is used up. Stop now." };
        return {
          code: "error",
          text: "The section helper could not run; fill the section yourself or leave it.",
        };
      }
      // The helper's own cap ends only the helper; the application's backstop ends all.
      if (helper.ended.stop && calls <= SECTION_TOOL_CALLS) {
        tools.ended.stop = helper.ended.stop;
        return { code: "backstop", text: "The application's backstop was reached. Stop now." };
      }
      const wrote = (app.agentFills ?? []).length - before;
      return {
        code: "ok",
        text: `The helper worked on ${JSON.stringify(name)}: ${wrote} field(s) written${helper.ended.summary ? `; it says: ${helper.ended.summary}` : ""}. Call read_page to see the section; do not fill it again.`,
      };
    };
    const tools = createPageTools({
      ...ctx.tools(tier),
      ...(ctx.sections && !ctx.entry ? { section } : {}),
      step,
    });
    pageNow().sessions += 1;
    noteFields(limitsNow(), short(ctx.pageKey), app.fields?.length ?? 0);
    startSession(limitsNow(), now());
    let report = null;
    try {
      report = await models.session({
        tier,
        system: SYSTEM,
        prompt: pageBrief({ app, entry: ctx.entry, pageNumber: app.pageNumber ?? 1 }),
        tools,
        applicationId: app.id,
        org: app.org,
        privateValues: ctx.privateValues ?? [],
        limitState: limitsNow,
        limits,
      });
      ran = true;
    } catch (error) {
      const reason = stopReasonOf(error);
      if (reason) {
        endSession(limitsNow(), now());
        return finish("stopped", reason);
      }
      lastError = error;
    } finally {
      endSession(limitsNow(), now());
    }
    pageNow().ended = [
      ...pageNow().ended,
      tools.ended.value ?? (report ? "no_finish" : "error"),
    ].slice(-4);
    if (tools.ended.stop) return finish("stopped", tools.ended.stop);
    if (tools.ended.value === "entry") return finish("entry");
    if (tools.ended.value === "handled") return finish("handled");
    if (tools.ended.done) return finish("done");
    // Ended without finishing: the stronger tier gets the page once, with what is done kept.
  }
  // Why no model ran, as a code (the runner says it in plain words), never "a stronger model".
  if (!ran)
    return { ...finish("unavailable"), error: lastError?.code ?? (lastError ? "ai_error" : null) };
  return finish("done");
}
