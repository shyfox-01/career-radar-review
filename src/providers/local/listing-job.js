import { classifyJobType } from "../../sources/adapters/job-type.js";

// A listing the program read from a source becomes a saved job. Every field comes from
// the source; only the match notes are the model's, so a saved job's title, company and
// link are always the ones the source returned.
export function listingToJob(
  listing,
  { task, sourceName, notes, selectedBy, seenAt, sourceTaskIds },
) {
  return {
    title: listing.title,
    company: listing.company,
    rawCompany: listing.company,
    url: listing.url,
    location: listing.location,
    postedAt: listing.postedAt,
    postedText: listing.postedAt ?? "",
    expiresAt: listing.expiresAt,
    source: sourceName,
    sourceId: task.sourceId,
    sourceTaskId: task.id,
    ...(sourceTaskIds?.length > 1 ? { sourceTaskIds } : {}),
    market: task.market,
    employmentType: classifyJobType(listing.title, listing.employmentText),
    targetEmploymentType: task.employmentType,
    verification: "source_checked",
    matchReasons: notes.matchReasons,
    missingRequirements: notes.missingRequirements,
    // Kept, but held for the person to judge, with why (a Dify workflow's hold).
    ...(notes.hold ? { aiHold: notes.hold } : {}),
    selectedBy,
    salary: typeof listing.salary === "string" ? listing.salary : "",
    skills: listing.skills,
    description: listing.description.slice(0, 1_500),
    classification: listing.categories.join(", "),
    subClassification: listing.positionLevels.join(", "),
    firstSeenAt: seenAt,
    lastSeenAt: seenAt,
    sourceFieldWarnings: [],
  };
}
