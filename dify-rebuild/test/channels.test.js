import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/screening.js";
import {
  companyKey,
  findOtherChannel,
  judge,
  linkKey,
  readChannels,
  routesToMcf,
  saveChannel,
  titleScore,
} from "../src/channels.js";

const mcfJob = {
  url: "https://www.mycareersfuture.gov.sg/job/information-technology/data-analyst-abc-0123456789abcdef0123456789abcdef",
  title: "Data Analyst (1-Year Contract)",
  company: "RECRUITPEDIA PTE. LTD.",
  hiringCompany: "Acme Analytics Pte Ltd",
  sourceId: "sg-mcf",
};
// Posted by the employer itself, so a title match is enough.
const direct = { ...mcfJob, company: "Acme Analytics Pte Ltd", hiringCompany: "" };
const card = (url, title, company, sourceId = "sg-jobstreet") => ({
  url,
  title,
  company,
  sourceId,
  market: "SG",
});
const clock = () => 0;

test("company and title rules", () => {
  assert.equal(companyKey("Acme Analytics Pte. Ltd."), "acme analytics");
  assert.equal(companyKey("ACME ANALYTICS (S) PRIVATE LIMITED"), "acme analytics");
  assert.equal(titleScore("Data Analyst (1-Year Contract)", "Data Analyst"), 1);
  // Posted by a recruiter: a title match still needs the descriptions.
  assert.equal(judge(mcfJob, card("https://x.test/1", "Data Analyst", "Acme Analytics")), "unsure");
  assert.equal(judge(direct, card("https://x.test/1", "Data Analyst", "Acme Analytics")), "same");
  assert.equal(
    judge(direct, card("https://x.test/2", "Junior Data Analyst, Marketing", "Acme Analytics")),
    "unsure",
  );
  assert.equal(
    judge(mcfJob, card("https://x.test/3", "Data Analyst", "Other Company")),
    "different",
  );
  // A one-word company inside a longer name is not enough.
  assert.equal(
    judge(
      { ...mcfJob, hiringCompany: "" },
      card("https://x.test/4", "Data Analyst", "Recruitpedia Holdings Group"),
    ),
    "different",
  );
  // Different notes in brackets: different jobs, without asking the model.
  assert.equal(
    judge(
      direct,
      card("https://x.test/5", "Data Analyst (Tech MNC / AB Testing)", "Acme Analytics"),
    ),
    "same",
  );
  assert.equal(
    judge(
      { ...direct, title: "Data Analyst (Bank | Up to 8k)" },
      card("https://x.test/5", "Data Analyst (Tech MNC / AB Testing)", "Acme Analytics"),
    ),
    "different",
  );
  assert.equal(
    judge(
      { ...direct, title: "Data Analyst (Central, Banking)" },
      card("https://x.test/6", "Data Analyst (Banking)", "Acme Analytics"),
    ),
    "same",
  );
  assert.equal(routesToMcf("https://www.mycareersfuture.gov.sg/job/x"), true);
  assert.equal(routesToMcf("https://sg.jobstreet.com/job/1"), false);
  assert.equal(linkKey("https://www.Example.test/a/?b=1#c"), linkKey("https://example.test/a"));
});

test("a match already in the ledger is used without searching", async () => {
  let searched = 0;
  const result = await findOtherChannel(direct, {
    ledger: [card("https://sg.jobstreet.com/job/1", "Data Analyst", "Acme Analytics")],
    search: async () => {
      searched += 1;
      return { status: "more", cards: [] };
    },
    inspect: async () => ({ finalUrl: "https://sg.jobstreet.com/job/1", applyLinks: [] }),
    clock,
  });
  assert.equal(result.state, "found");
  assert.equal(result.channel.via, "ledger");
  assert.equal(searched, 0);
  assert.equal(result.tokens, 0);
});

test("a candidate that sends the applicant back to MCF is never a channel, and is opened once", async () => {
  const opened = [];
  const back = card("https://sg.jobstreet.com/job/2?ref=a", "Data Analyst", "Acme Analytics");
  const result = await findOtherChannel(direct, {
    ledger: [back],
    search: async () => ({
      status: "more",
      // The same posting again under another tracking parameter, and an MCF mirror.
      cards: [
        { ...back, url: "https://sg.jobstreet.com/job/2?ref=b" },
        card(mcfJob.url, "Data Analyst", "Acme Analytics", "sg-mcf"),
      ],
    }),
    inspect: async (url) => {
      opened.push(url);
      return { finalUrl: url, applyLinks: ["https://www.mycareersfuture.gov.sg/job/abc"] };
    },
    clock,
  });
  assert.equal(result.state, "mcf_only");
  assert.deepEqual(opened, ["https://sg.jobstreet.com/job/2?ref=a"]);
  assert.equal(result.evidence.routedBack.length, 1);
});

test("a redirect to MCF also counts as going back", async () => {
  const result = await findOtherChannel(direct, {
    ledger: [
      card("https://sg.indeed.com/viewjob?jk=1", "Data Analyst", "Acme Analytics", "sg-indeed"),
    ],
    inspect: async () => ({ finalUrl: "https://www.mycareersfuture.gov.sg/job/x", applyLinks: [] }),
    clock,
  });
  assert.equal(result.state, "mcf_only");
});

test("uncertain titles go to the model, and only 'same' is accepted", async () => {
  const calls = [];
  const result = await findOtherChannel(mcfJob, {
    ledger: [
      card("https://sg.jobstreet.com/job/3", "Junior Data Analyst, Marketing", "Acme Analytics"),
    ],
    confirm: async (job, candidate) => {
      calls.push(candidate.title);
      return { verdict: "same", tokens: 420 };
    },
    inspect: async (url) => ({ finalUrl: url, applyLinks: [] }),
    clock,
  });
  assert.equal(result.state, "found");
  assert.equal(result.tokens, 420);
  assert.deepEqual(calls, ["Junior Data Analyst, Marketing"]);
  const unsure = await findOtherChannel(mcfJob, {
    ledger: [
      card("https://sg.jobstreet.com/job/4", "Junior Data Analyst, Marketing", "Acme Analytics"),
    ],
    confirm: async () => ({ verdict: "unsure", tokens: 300 }),
    clock,
  });
  assert.equal(unsure.state, "mcf_only");
});

test("sign-in walls and the budget give 'incomplete', not 'MCF only'", async () => {
  const walled = await findOtherChannel(mcfJob, {
    search: async (sourceId) =>
      sourceId === "sg-jobstreet"
        ? { status: "login_required", cards: [] }
        : { status: "more", cards: [] },
    clock,
  });
  assert.equal(walled.state, "incomplete");
  let now = 0;
  const slow = await findOtherChannel(mcfJob, {
    search: async () => {
      now += 40_000;
      return { status: "more", cards: [] };
    },
    clock: () => now,
  });
  assert.equal(slow.state, "incomplete");
  assert.equal(slow.searches, 2);
});

test("results are stored apart from the ledger", (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  saveChannel(db, "w", mcfJob.url, {
    state: "found",
    channel: {
      url: "https://sg.jobstreet.com/job/1",
      source: "JobStreet Singapore",
      title: "Data Analyst",
    },
    evidence: { searched: [] },
    tokens: 0,
    ms: 12,
    searches: 0,
    details: 1,
  });
  const row = readChannels(db, "w").get(mcfJob.url);
  assert.equal(row.state, "found");
  assert.equal(row.channel_url, "https://sg.jobstreet.com/job/1");
  assert.equal(db.prepare("SELECT count(*) n FROM jobs").get().n, 0);
});

test("the employer's own page found by web search is used, after the page check", async () => {
  const offered = [];
  const result = await findOtherChannel(
    { ...direct, title: "Global Trade Data Analyst" },
    {
      webSearch: async () => ({
        status: "ok",
        results: [
          { title: "Global Trade Data Analyst at Acme", url: "https://sg.jooble.org/jdp/1" },
          { title: "Data Analyst", url: "https://www.mycareersfuture.gov.sg/job/x" },
          {
            title: "Global Trade Data Analyst",
            url: "https://acme.wd5.myworkdayjobs.com/Acme/job/Singapore/Global-Trade-Data-Analyst",
          },
        ],
      }),
      pick: async (job, results) => {
        offered.push(...results.map(({ url }) => url));
        return { index: 1, tokens: 300 };
      },
      readPage: async (url) => ({
        finalUrl: url,
        applyLinks: [],
        heading: "Global Trade Data Analyst",
        text: "Collect and analyse trade data.",
      }),
      confirm: async () => ({ verdict: "same", tokens: 500 }),
      clock,
    },
  );
  assert.equal(result.state, "found");
  assert.equal(result.channel.via, "web");
  assert.equal(result.channel.source, "acme.wd5.myworkdayjobs.com");
  assert.equal(result.tokens, 800);
  assert.deepEqual(offered, [
    "https://acme.wd5.myworkdayjobs.com/Acme/job/Singapore/Global-Trade-Data-Analyst",
  ]);
});

test("a picked page that leads back to MCF, or a different job code, is not a channel", async () => {
  const web = {
    webSearch: async () => ({
      status: "ok",
      results: [{ title: "Data Analyst (DMODT)", url: "https://careers.example.test/job/1" }],
    }),
    pick: async () => ({ index: 1, tokens: 200 }),
    confirm: async () => ({ verdict: "same", tokens: 0 }),
    clock,
  };
  const back = await findOtherChannel(direct, {
    ...web,
    readPage: async () => ({
      finalUrl: "https://careers.example.test/job/1",
      applyLinks: ["https://www.mycareersfuture.gov.sg/job/abc"],
      heading: "Data Analyst",
      text: "",
    }),
  });
  assert.equal(back.state, "mcf_only");
  assert.equal(back.evidence.routedBack.length, 1);
  let asked = 0;
  const code = await findOtherChannel(
    { ...direct, title: "Data Analyst (DMOAT)" },
    {
      ...web,
      confirm: async () => {
        asked += 1;
        return { verdict: "same", tokens: 0 };
      },
      readPage: async (url) => ({
        finalUrl: url,
        applyLinks: [],
        heading: "Data Analyst (DMODT)",
        text: "",
      }),
    },
  );
  assert.equal(code.state, "mcf_only");
  assert.equal(asked, 0);
});

test("only employer pages reach the model", async () => {
  const { employerPage } = await import("../src/channels.js");
  const names = ["Agilent Technologies Singapore (International) Pte Ltd"];
  assert.equal(employerPage("https://agilent.wd5.myworkdayjobs.com/x", names), true);
  assert.equal(
    employerPage("https://careers.singhealth.com.sg/job/1", ["National Cancer Centre"]),
    true,
  );
  assert.equal(
    employerPage("https://www.robertwalters.com.sg/job/1", ["Robert Walters (Singapore) Pte Ltd"]),
    true,
  );
  assert.equal(employerPage("https://www.opentalent.in/jobs/1", names), false);
  assert.equal(employerPage("https://sg.workus.org/jobs/view/1", names), false);
  assert.equal(
    employerPage("https://hirocareers.com/jobs/1", ["Sciente International Pte Ltd"]),
    false,
  );
  // A common word like "national" in a domain is not the company's name.
  assert.equal(
    employerPage("https://www.nationalgeographic.com/", ["National Cancer Centre"]),
    false,
  );
});
