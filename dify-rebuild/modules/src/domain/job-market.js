import { getSourceById } from "../sources/catalog.js";

export const knownMarket = (market) => (["SG", "CN", "HK"].includes(market) ? market : "");

export function inferJobMarket(job, searchPlan = []) {
  const explicit = knownMarket(job.market);
  if (explicit) return explicit;
  const source = knownMarket(getSourceById(job.sourceId ?? job.source)?.market);
  if (source) return source;
  const ids = new Set([job.sourceTaskId, ...(job.sourceTaskIds ?? [])].filter(Boolean));
  const unique = (tasks) => [...new Set(tasks.map((t) => knownMarket(t.market)).filter(Boolean))];
  const taskMarkets = unique(searchPlan.filter((t) => ids.has(t.id)));
  if (taskMarkets.length === 1) return taskMarkets[0];
  const planMarkets = unique(searchPlan);
  return planMarkets.length === 1 ? planMarkets[0] : "";
}
