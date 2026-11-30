import { classifyJobType } from "../sources/adapters/job-type.js";

const searchTypes = new Set(["internship", "full_time"]);

export function jobSearchTypes(job) {
  return [...new Set([job.targetEmploymentType, ...(job.targetEmploymentTypes ?? [])])].filter(
    (type) => searchTypes.has(type),
  );
}

export function jobTypeView(job, searchPlan = []) {
  if (["internship", "full_time", "part_time"].includes(job.employmentType)) {
    return { type: job.employmentType, basis: "listing" };
  }
  const titleType = classifyJobType(job.title);
  if (titleType !== "unknown") return { type: titleType, basis: "listing" };
  const taskIds = new Set([job.sourceTaskId, ...(job.sourceTaskIds ?? [])].filter(Boolean));
  const types = new Set([
    ...jobSearchTypes(job),
    ...searchPlan
      .filter((task) => taskIds.has(task.id) && searchTypes.has(task.employmentType))
      .map((task) => task.employmentType),
  ]);
  if (types.size === 1) return { type: [...types][0], basis: "search" };
  return { type: null, basis: types.size > 1 ? "mixed_search" : null };
}
