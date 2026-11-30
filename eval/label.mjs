// The labelling page for the screening eval: shows each resume and listing pair with the
// two readers' suggestions, and saves the answer a person confirms.
//
//   node eval/label.mjs              # then open http://127.0.0.1:4321
//
// It listens on this computer only and writes eval/data/labels.json after every answer.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  DATA_DIR,
  EVAL_DIR,
  LABELS,
  buildCases,
  loadDrafts,
  loadLabels,
  loadListings,
  loadResumes,
  mergeDrafts,
  saveLabels,
} from "./dataset.js";

const PORT = Number(process.env.EVAL_LABEL_PORT ?? 4321);

const { resumes } = await loadResumes();
const { listings } = await loadListings();
const drafts = await loadDrafts();
const store = await loadLabels();
store.labels = mergeDrafts(store.labels ?? {}, drafts);
await saveLabels(store);
const known = new Set(buildCases({ resumes, listings }).map((item) => item.id));

// Chinese reading summaries of the listings, read on every page load so a file written
// while the page is open shows up on the next reload. They help a person read; the
// screening and the answer key use the original text.
async function readingAids() {
  const value = await readFile(path.join(DATA_DIR, "draft", "listings-zh.json"), "utf8")
    .then(JSON.parse)
    .catch(() => ({}));
  return value && typeof value === "object" ? value : {};
}

function caseView(item, aids) {
  const record = store.labels[item.id] ?? {};
  const { listing } = item;
  return {
    id: item.id,
    resumeId: item.resumeId,
    own: item.own,
    listing: {
      title: listing.title,
      company: listing.company,
      url: listing.url,
      positionLevels: listing.positionLevels,
      minimumYearsExperience: listing.minimumYearsExperience,
      employmentTypes: listing.employmentTypes,
      skills: listing.skills,
      description: listing.description,
    },
    zh: aids[item.listingId] ?? null,
    draft: record.draft ?? null,
    label: record.confirmed ? record.label : null,
    note: record.note ?? "",
  };
}

function send(response, status, body, type = "application/json; charset=utf-8") {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readBody(request) {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 1_000_000) throw new Error("Request too large");
  }
  return JSON.parse(text || "{}");
}

function confirm(id, label, note, blind) {
  if (!known.has(id)) throw new Error(`Unknown case ${id}`);
  const record = (store.labels[id] ??= {});
  if (label === null) {
    delete record.label;
    delete record.confirmed;
    delete record.confirmedAt;
    return;
  }
  if (!LABELS.includes(label)) throw new Error(`Unknown label ${label}`);
  record.label = label;
  record.confirmed = true;
  record.confirmedAt = new Date().toISOString();
  // Confirmed without seeing the readers' suggestions, so it can be compared with them.
  if (blind === true) record.blind = true;
  else delete record.blind;
  if (typeof note === "string") record.note = note.slice(0, 500);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/")
      return send(
        response,
        200,
        await readFile(path.join(EVAL_DIR, "label.html"), "utf8"),
        "text/html; charset=utf-8",
      );
    if (request.method === "GET" && url.pathname === "/api/cases") {
      const aids = await readingAids();
      return send(response, 200, {
        resumes: resumes.map(({ id, name, singaporeResidency, text, summaryZh, textZh }) => ({
          id,
          name,
          singaporeResidency,
          text,
          summaryZh,
          textZh,
        })),
        cases: buildCases({ resumes, listings }).map((item) => caseView(item, aids)),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/labels") {
      const body = await readBody(request);
      for (const entry of Array.isArray(body.entries) ? body.entries : [body])
        confirm(entry.id, entry.label ?? null, entry.note, entry.blind);
      await saveLabels(store);
      return send(response, 200, { ok: true });
    }
    send(response, 404, { error: "Not found" });
  } catch (error) {
    send(response, 400, { error: error.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`LABEL_READY http://127.0.0.1:${PORT}`);
});
