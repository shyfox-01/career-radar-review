import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SINGAPORE_RESIDENCY } from "../src/domain/profile.js";
import { applicantBlock, getSourceById } from "../src/sources/catalog.js";

// The screening eval's files. The sample resumes are part of the project; the collected
// listings, the labels and the results stay on this computer (eval/data, eval/results).
export const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(EVAL_DIR, "data");
export const RESULTS_DIR = path.join(EVAL_DIR, "results");
// Review sheets for a person (eval/review.mjs) and their answers.
export const REVIEW_DIR = path.join(DATA_DIR, "review");

// A listing the candidate should see, one to leave out, or one where either answer is
// fair. "either" cases are reported on their own and never count as right or wrong.
export const LABELS = Object.freeze(["keep", "drop", "either"]);

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
}

// A query is an internship search unless it names another employment type; its key is the
// plain text for an internship search, so older collections keep their meaning.
export function querySpec(entry) {
  const spec =
    typeof entry === "string"
      ? { query: entry, employmentType: "internship" }
      : { query: entry.query, employmentType: entry.employmentType ?? "internship" };
  return {
    ...spec,
    key: spec.employmentType === "internship" ? spec.query : `${spec.employmentType}:${spec.query}`,
  };
}

// The listings come from MyCareersFuture, which takes applications only from Singapore
// Citizens and Permanent Residents. Each sample resume states its status, and one that could
// not apply there is refused: its cases would be about jobs the person cannot apply for.
export const LISTING_SOURCE_ID = "sg-mcf";

export function checkApplicant(resume) {
  if (!SINGAPORE_RESIDENCY.includes(resume.singaporeResidency))
    throw new Error(
      `Resume ${resume.id} needs singaporeResidency (${SINGAPORE_RESIDENCY.join(", ")})`,
    );
  const block = applicantBlock(getSourceById(LISTING_SOURCE_ID), resume);
  if (block)
    throw new Error(`Resume ${resume.id} cannot apply for these listings: ${block.message}`);
}

export async function loadResumes(file = path.join(EVAL_DIR, "resumes.json")) {
  const value = await readJson(file);
  value.resumes.forEach(checkApplicant);
  return {
    ...value,
    resumes: value.resumes.map((resume) => ({ ...resume, queries: resume.queries.map(querySpec) })),
  };
}

export async function loadListings(file = path.join(DATA_DIR, "listings.json")) {
  return readJson(file);
}

export async function loadLabels(file = path.join(DATA_DIR, "labels.json")) {
  return readJson(file, { labels: {} });
}

export async function loadDrafts(file = path.join(DATA_DIR, "draft", "drafts.json")) {
  return readJson(file, null);
}

// Written to a temporary file first, so a crash never leaves half a labels file.
export async function saveLabels(value, file = path.join(DATA_DIR, "labels.json")) {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2));
  await rename(temporary, file);
}

export const caseId = (resumeId, listingId) => `${resumeId}:${listingId}`;

// Two readers' suggestions for each case, labelled independently. A suggestion is only a
// starting point: the answer key holds what a person confirmed.
export function mergeDrafts(labels, drafts) {
  const next = { ...labels };
  const readers = drafts?.readers ?? {};
  const ids = new Set(Object.values(readers).flatMap((byCase) => Object.keys(byCase ?? {})));
  for (const id of ids) {
    const views = Object.entries(readers)
      .map(([reader, byCase]) => (byCase?.[id] ? { reader, ...byCase[id] } : null))
      .filter(Boolean);
    const agree = views.length > 1 && views.every((view) => view.label === views[0].label);
    next[id] = {
      ...next[id],
      draft: {
        readers: views,
        agree,
        sure: agree && views.every((view) => view.confidence === "high"),
        label: agree ? views[0].label : null,
      },
    };
  }
  return next;
}

// Every resume is judged against every listing. A listing one of the resume's own
// queries found is what that resume meets in the app; the rest are extra contrast.
export function buildCases({ resumes, listings, labels = {}, confirmedOnly = false }) {
  const cases = [];
  for (const resume of resumes) {
    for (const entry of listings) {
      const id = caseId(resume.id, entry.id);
      const record = labels[id] ?? null;
      const label = confirmedOnly
        ? record?.confirmed
          ? record.label
          : null
        : (record?.label ?? record?.draft?.label ?? null);
      cases.push({
        id,
        resumeId: resume.id,
        listingId: entry.id,
        listing: entry.listing,
        own: entry.foundBy.some((key) => resume.queries.some((query) => query.key === key)),
        label: LABELS.includes(label) ? label : null,
      });
    }
  }
  return cases;
}
