import { createHash } from "node:crypto";
import { SOURCE_CATALOG, getSourceById } from "../modules/src/sources/catalog.js";
import { createSourceAdapterRegistry } from "../modules/src/sources/adapters/registry.js";
import { createMyCareersFutureSearch } from "../modules/src/providers/local/mycareersfuture.js";

export const sources = SOURCE_CATALOG;
export const sourceById = getSourceById;
export const registry = createSourceAdapterRegistry();
export const hasReader = (source) => source.id === "sg-mcf" || Boolean(registry.get(source.id));

export function safeSourceUrl(source, value, allowAuth = true) {
  try {
    const url = new URL(value);
    const known = [new URL(source.evidenceUrl).hostname, new URL(source.searchUrl("")).hostname];
    const scopes = known.map((host) => host.replace(/^www\d*\./u, ""));
    const auth = allowAuth ? (registry.get(source.id)?.navigationHosts ?? []) : [];
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (scopes.some((scope) => url.hostname === scope || url.hostname.endsWith(`.${scope}`)) ||
        auth.includes(url.hostname))
    );
  } catch {
    return false;
  }
}

function fullCard(job, source) {
  return {
    ...job,
    source: source.name,
    sourceId: source.id,
    market: source.market,
    id: `${source.id}-${createHash("sha256").update(job.url).digest("hex").slice(0, 16)}`,
    employment: job.employmentType ?? job.employmentText ?? "",
  };
}

export function interpret(result, source, fallback) {
  const scan = result.scan ?? {};
  const capability = result.capability ?? {};
  const code = scan.stopReason ?? capability.reason ?? "page_read_failed";
  const next = safeSourceUrl(source, scan.nextUrl, false) ? scan.nextUrl : fallback;
  const status = scan.complete
    ? "complete"
    : code === "page_limit" && next !== fallback
      ? "more"
      : code === "sign_in_required" || capability.authentication === "signed_out"
        ? "login_required"
        : code === "challenge_required" || capability.authentication === "challenge"
          ? "verification_required"
          : ["pagination_unavailable", "pagination_loop"].includes(code)
            ? "end_unconfirmed"
            : ["scroll_limit", "cancelled"].includes(code)
              ? "partial_page"
              : "unreadable";
  return {
    status,
    reason: code,
    capability,
    next: scan.complete ? null : next,
    slots: scan.slotsRead,
    cards: (result.jobs ?? [])
      .filter((job) => safeSourceUrl(source, job.url, false))
      .map((job) => fullCard(job, source)),
    progressed: Boolean(scan.complete || (status === "more" && !scan.lastPageIncomplete)),
  };
}

export async function readPortal(source, scan, driver) {
  const adapter = registry.get(source.id);
  const task = {
    id: scan.workspace,
    sourceId: source.id,
    market: source.market,
    roleTitle: scan.role,
    query: scan.role,
    searchUrl: source.searchUrl(scan.role),
    resumeUrl: scan.next,
    priorResultSlots: scan.slots,
  };
  const deadline = Date.now() + 40000;
  try {
    return interpret(
      await adapter.discover({
        driver,
        source,
        task,
        maxPages: 1,
        shouldStop: () => Date.now() >= deadline,
      }),
      source,
      scan.next,
    );
  } catch (error) {
    return interpret(error.details ?? { scan: { stopReason: error.code } }, source, scan.next);
  }
}

const pageSize = 12;
export async function readMyCareersFuture(source, scan, search = createMyCareersFutureSearch()) {
  if (!["citizen", "pr", "other"].includes(scan.eligibility))
    return { status: "ineligible", reason: "applicant_not_eligible" };
  const page = Number(new URL(scan.next).searchParams.get("page") ?? 0);
  const result = await search.search({ query: scan.role, page, limit: pageSize });
  const done = result.total !== null && page * pageSize + result.resultCount >= result.total;
  const next = new URL(scan.next);
  next.searchParams.set("page", String(page + 1));
  return {
    status: done ? "complete" : result.resultCount && page < 50 ? "more" : "end_unconfirmed",
    next: done ? null : next.href,
    slots: result.resultCount,
    cards: result.listings.map((job) => fullCard(job, source)),
    progressed: done || Boolean(result.resultCount && page < 50),
  };
}
