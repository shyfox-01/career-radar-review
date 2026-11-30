// Collects job cards from the job sites the app reads, to build the role list from what
// employers actually post. It runs the app's own site readers and MyCareersFuture search,
// as a person browsing would: each site's industry pages or a search per industry, a few
// pages each, one at a time with a pause between them. Only list pages are read.
//
//   npm run roles:collect        (ROLE_SAMPLES_ROOT picks another folder)
//
// Cards go to <root>/samples.jsonl. A task already in the file is skipped, so an
// interrupted run continues where it stopped. Sites that ask for a sign-in are left out.
import { app, BrowserWindow, session, shell } from "electron";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createElectronSourceSessionController } from "../src/desktop/source-sessions.js";
import { buildSearchPlan } from "../src/domain/jobs.js";
import { createMyCareersFutureSearch } from "../src/providers/local/mycareersfuture.js";
import { createJsonFileRepository } from "../src/store/json-file.js";
import { collectMcfDeep } from "./collect-mcf-deep.mjs";

const root = path.resolve(
  process.env.ROLE_SAMPLES_ROOT ??
    fileURLToPath(new URL("../.career-radar-data/role-samples", import.meta.url)),
);
const only = new Set(
  (process.env.ROLE_SAMPLES_SITES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
app.setPath("userData", path.join(root, "browser"));
app.commandLine.appendSwitch("lang", "en-US");
app.on("window-all-closed", () => {});

// The industry pages JobStreet and JobsDB share.
const SEEK_CLASSIFICATIONS = [
  "accounting",
  "administration-office-support",
  "advertising-arts-media",
  "banking-financial-services",
  "call-centre-customer-service",
  "ceo-general-management",
  "community-services-development",
  "construction",
  "consulting-strategy",
  "design-architecture",
  "education-training",
  "engineering",
  "farming-animals-conservation",
  "government-defence",
  "healthcare-medical",
  "hospitality-tourism",
  "human-resources-recruitment",
  "information-communication-technology",
  "insurance-superannuation",
  "legal",
  "manufacturing-transport-logistics",
  "marketing-communications",
  "mining-resources-energy",
  "real-estate-property",
  "retail-consumer-products",
  "sales",
  "science-technology",
  "self-employment",
  "sport-recreation",
  "trades-services",
];

// One search per industry where a site has no industry pages.
const INDUSTRY_SEARCHES = [
  "accounting",
  "admin",
  "advertising",
  "architecture",
  "banking",
  "construction",
  "consulting",
  "customer service",
  "design",
  "education",
  "engineering",
  "events",
  "food and beverage",
  "general management",
  "healthcare",
  "hospitality",
  "human resources",
  "information technology",
  "insurance",
  "legal",
  "logistics",
  "manufacturing",
  "marketing",
  "media",
  "nursing",
  "pharmaceutical",
  "procurement",
  "property",
  "public relations",
  "real estate",
  "research",
  "retail",
  "sales",
  "science",
  "security",
  "social services",
  "supply chain",
  "telecommunications",
  "tourism",
  "wholesale",
];

const FINANCE_SEARCHES = [
  "analyst",
  "operations",
  "risk",
  "compliance",
  "audit",
  "wealth management",
  "investment",
  "treasury",
  "fund accounting",
  "trading",
];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gap = () => pause(4_000 + Math.floor(Math.random() * 4_000));

function readerTask(market, sourceId, label, searchUrl) {
  const [task] = buildSearchPlan(
    {
      markets: [market],
      roleTitles: [label],
      employmentTypes: ["full_time"],
      selectedSourceIds: [sourceId],
    },
    {},
  );
  return { ...task, id: `${sourceId}:${label}`, searchUrl: searchUrl ?? task.searchUrl };
}

const READER_RUNS = [
  ...SEEK_CLASSIFICATIONS.map((slug) => ({
    task: readerTask("SG", "sg-jobstreet", slug, `https://sg.jobstreet.com/jobs-in-${slug}`),
    pages: 3,
  })),
  ...SEEK_CLASSIFICATIONS.map((slug) => ({
    task: readerTask("HK", "hk-jobsdb", slug, `https://hk.jobsdb.com/jobs-in-${slug}`),
    pages: 2,
  })),
  // Indeed asks for a sign-in after the first page.
  ...INDUSTRY_SEARCHES.map((term) => ({ task: readerTask("SG", "sg-indeed", term), pages: 1 })),
  ...FINANCE_SEARCHES.map((term) => ({ task: readerTask("SG", "sg-efc", term), pages: 1 })),
];

function card(site, label, job) {
  return {
    site,
    label,
    title: job.title,
    company: job.company ?? "",
    url: job.url ?? "",
    description: String(job.description ?? "").slice(0, 1_500),
    classification: job.classification ?? "",
    subClassification: job.subClassification ?? "",
    categories: job.categories ?? [],
    skills: job.skills ?? [],
    positionLevels: job.positionLevels ?? [],
    employmentText: job.employmentText ?? "",
  };
}

async function main() {
  await mkdir(root, { recursive: true });
  const output = path.join(root, "samples.jsonl");
  const progress = path.join(root, "mcf-deep-pages.jsonl");
  const done = new Set();
  const completed = new Map();
  try {
    for (const line of (await readFile(output, "utf8")).split("\n")) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      done.add(entry.taskId ?? `${entry.site}:${entry.label}`);
      if (entry.taskId?.startsWith("sg-mcf-deep:")) completed.set(entry.taskId, entry.resultCount);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    // Empty pages have no cards; keep their completion outside the sample data.
    for (const line of (await readFile(progress, "utf8")).split("\n")) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      completed.set(entry.taskId, entry.resultCount);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const write = (cards) =>
    cards.length
      ? appendFile(output, cards.map((entry) => JSON.stringify(entry)).join("\n") + "\n")
      : Promise.resolve();
  const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);

  const controller = createElectronSourceSessionController({
    BrowserWindow,
    session,
    shell,
    // Reads out of sight; a site that wants a sign-in is left out, not shown.
    hidden: true,
    metadataRepository: createJsonFileRepository(path.join(root, "connections.json")),
  });
  const blocked = new Set();
  for (const { task, pages } of READER_RUNS) {
    if (only.size && !only.has(task.sourceId)) continue;
    if (done.has(task.id) || blocked.has(task.sourceId)) continue;
    const result = await controller.discover([task], { maxPages: pages });
    const failure = [...result.failedTasks, ...result.pendingTasks].find(Boolean);
    const cards = result.jobs.map((job) => card(task.sourceId, task.roleTitle, job));
    await write(cards);
    log(task.id, cards.length, failure ? `(${failure.code})` : "");
    // A site that asks for a sign-in or a check is left alone for the rest of the run.
    if (!cards.length && failure && /login|sign|verif|captcha|blocked/iu.test(failure.code))
      blocked.add(task.sourceId);
    await gap();
  }

  if (!only.size || only.has("sg-mcf")) {
    const search = createMyCareersFutureSearch();
    for (const term of INDUSTRY_SEARCHES) {
      if (done.has(`sg-mcf:${term}`)) continue;
      try {
        const result = await search.search({ query: term, page: 0, limit: 25, details: false });
        const cards = result.listings.map((listing) => card("sg-mcf", term, listing));
        await write(cards);
        log(`sg-mcf:${term}`, cards.length);
      } catch (error) {
        log(`sg-mcf:${term}`, "failed", error.code ?? error.message);
      }
      await gap();
    }
  }
  if (!only.size || only.has("sg-mcf-deep")) {
    await collectMcfDeep({
      terms: INDUSTRY_SEARCHES,
      search: createMyCareersFutureSearch(),
      completed,
      save: async ({ taskId, term, resultCount, listings }) => {
        await write(
          listings.map((listing) => ({
            ...card("sg-mcf", term, listing),
            taskId,
            resultCount,
          })),
        );
        await appendFile(progress, JSON.stringify({ taskId, resultCount }) + "\n");
      },
      gap,
      pause,
      log,
    });
  }
  log("finished");
}

app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => app.quit());
