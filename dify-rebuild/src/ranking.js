import { buildShortlist } from "../modules/src/domain/shortlist.js";
import { canonicalUrl } from "../modules/src/domain/jobs.js";

const order = { keep: 0, pending: 1, drop: 2 };
export function mergeAcrossSources(jobs) {
  const byLink = new Map();
  for (const job of jobs) {
    const key = canonicalUrl(job.url) ?? job.url;
    const prior = byLink.get(key);
    if (!prior) {
      byLink.set(key, job);
      continue;
    }
    const preferred = order[job.status] < order[prior.status] ? job : prior;
    byLink.set(key, {
      ...preferred,
      source: [...new Set([...prior.source.split(" · "), job.source])].join(" · "),
    });
  }
  return [...byLink.values()];
}
export function rankJobs(jobs, roles) {
  const { jobs: ranked } = buildShortlist(
    jobs.map((job) => ({ ...job, aiDropped: job.status !== "keep" })),
    { approvedRoles: [...new Set(roles.filter(Boolean))] },
  );
  return ranked.sort(
    (left, right) =>
      (left.shortlist?.rank ?? Infinity) - (right.shortlist?.rank ?? Infinity) ||
      order[left.status] - order[right.status] ||
      right.shortlistPoints - left.shortlistPoints,
  );
}
