import test from "node:test";
import assert from "node:assert/strict";

import { collectMcfDeep } from "../scripts/collect-mcf-deep.mjs";
import { buildRoleCatalog } from "../scripts/build-role-catalog.mjs";
import { roleStats } from "../scripts/role-stats.mjs";

function harness(respond, completed = new Map()) {
  const calls = [],
    saved = [],
    waits = [],
    logs = [];
  let gaps = 0;
  return {
    calls,
    saved,
    waits,
    logs,
    get gaps() {
      return gaps;
    },
    run: (terms) =>
      collectMcfDeep({
        terms,
        completed,
        search: {
          search: async (options) => {
            calls.push(options);
            return respond(options, calls.length);
          },
        },
        save: async (page) => saved.push(page),
        pause: async (ms) => waits.push(ms),
        gap: async () => {
          gaps += 1;
        },
        log: (...parts) => logs.push(parts.join(" ")),
      }),
  };
}

// Raw page size, rather than the number of valid listings, determines exhaustion.
const fullPage = () => ({ resultCount: 100, listings: [{ title: "Chef", company: "Example" }] });

test("deep sampling reads pages 0 through 4 per term without details and pauses per page", async () => {
  const h = harness(fullPage);
  await h.run(["food and beverage", "healthcare"]);
  assert.equal(h.calls.length, 10);
  assert.equal(h.gaps, 10);
  assert.deepEqual(h.waits, []);
  for (const [index, term] of ["food and beverage", "healthcare"].entries()) {
    for (let page = 0; page < 5; page += 1) {
      assert.deepEqual(h.calls[index * 5 + page], {
        query: term,
        page,
        limit: 100,
        details: false,
      });
      assert.equal(h.saved[index * 5 + page].taskId, `sg-mcf-deep:${term}:${page}`);
    }
  }
});

test("deep sampling resumes saved tasks and remembers short and empty pages", async () => {
  for (const resultCount of [0, 37]) {
    const completed = new Map([["sg-mcf-deep:healthcare:0", 100]]);
    const h = harness(() => ({ resultCount, listings: [] }), completed);
    await h.run(["healthcare", "retail"]);
    assert.deepEqual(
      h.calls.map(({ query, page }) => [query, page]),
      [
        ["healthcare", 1],
        ["retail", 0],
      ],
    );
    assert.equal(h.saved.length, 2);
    assert.equal(completed.get("sg-mcf-deep:healthcare:1"), resultCount);
    const resumed = harness(() => assert.fail("a completed term must not be searched"), completed);
    await resumed.run(["healthcare", "retail"]);
    assert.equal(resumed.calls.length, 0);
  }
});

test("deep sampling waits 60 seconds and retries the same page once", async () => {
  const h = harness((options, attempt) => {
    if (attempt === 1) throw new Error("rate limited");
    return { resultCount: 0, listings: [] };
  });
  await h.run(["healthcare"]);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls[0], h.calls[1]);
  assert.deepEqual(h.waits, [60_000]);
  assert.equal(h.saved.length, 1);
  assert.equal(h.gaps, 1);
});

test("deep sampling stops the stage after three pages fail both attempts", async () => {
  const completed = new Map();
  const h = harness(() => {
    throw new Error("unreachable");
  }, completed);
  await h.run(["healthcare", "retail"]);
  assert.deepEqual(
    h.calls.map(({ page }) => page),
    [0, 0, 1, 1, 2, 2],
  );
  assert.deepEqual(h.waits, [60_000, 60_000, 60_000]);
  assert.equal(h.saved.length, 0);
  assert.equal(completed.size, 0);
  assert.match(h.logs.at(-1), /3 consecutive pages failed after retry/u);
});

test("a successful page resets consecutive failures and failed pages remain resumable", async () => {
  const completed = new Map();
  const h = harness(({ page }) => {
    if (page !== 2) throw new Error("unreachable");
    return fullPage();
  }, completed);
  await h.run(["healthcare"]);
  assert.deepEqual(
    h.calls.map(({ page }) => page),
    [0, 0, 1, 1, 2, 3, 3, 4, 4],
  );
  assert.deepEqual([...completed.keys()], ["sg-mcf-deep:healthcare:2"]);
  assert.ok(!h.logs.some((line) => line.includes("stopped")));
  const resumed = harness(fullPage, completed);
  await resumed.run(["healthcare"]);
  assert.deepEqual(
    resumed.calls.map(({ page }) => page),
    [0, 1, 3, 4],
  );
});

test("stats and catalog count cross-query duplicates once, including coverage", () => {
  const cards = Array.from({ length: 4 }, (_, index) => ({
    site: "sg-mcf",
    label: "healthcare",
    title: "Registered Nurse",
    company: `Hospital ${index}`,
  }));
  const repeated = [
    ...cards,
    ...cards.map((card) => ({
      ...card,
      label: "nursing",
      title: "Senior Registered Nurse",
      company: card.company.toUpperCase(),
      taskId: "sg-mcf-deep:nursing:0",
    })),
    { site: "sg-mcf", label: "retail", title: "Florist", company: "Flower Shop" },
  ];
  const { groups, total, covered } = roleStats(repeated);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].postings, 4);
  assert.equal(groups[0].employers, 4);
  assert.equal(total, 5);
  assert.equal(covered, 4);
  const curation = [
    { id: "nurse", title: "Registered Nurse", family: "healthcare", zh: "护士", stems: [] },
  ];
  const result = buildRoleCatalog(repeated, curation);
  assert.equal(result.total, 5);
  assert.equal(result.matched, 4);
  assert.equal(result.catalog[0].employers, 4);
});

test("deep-page review includes low-ranked occupations by employer breadth", () => {
  const cards = [];
  const post = (title, company) =>
    cards.push({ title, company, site: "sg-mcf", label: "deep industry search" });
  for (let index = 0; index < 15; index += 1)
    for (let employer = 0; employer < 5; employer += 1)
      post(`Occupation ${index} Specialist`, `Employer ${employer}`);
  for (let employer = 0; employer < 3; employer += 1) post("Pharmacist", `Pharmacy ${employer}`);
  post("Florist", "Flower Shop A");
  post("Florist", "Flower Shop B");
  // Several titles and repeated searches from one employer must not create breadth.
  post("Rare Occupation Officer", "One Employer");
  post("Rare Occupation Assistant", "ONE EMPLOYER");
  post("Senior Rare Occupation Officer", "One Employer");
  const { groups } = roleStats([...cards, ...cards]);
  assert.equal(groups.find((group) => group.stem === "pharmacist").employers, 3);
  assert.equal(groups.find((group) => group.stem === "florist").employers, 2);
  assert.ok(!groups.some((group) => group.stem === "rare occupation"));
});
