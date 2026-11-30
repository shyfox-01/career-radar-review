import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { deduplicateJobs } from "../src/domain/jobs.js";
import {
  changeCompanyPreference,
  normalizeCareerPreferences,
  rolePreferencesChanged,
} from "../src/domain/profile.js";
import { buildShortlist, jobPlace } from "../src/domain/shortlist.js";
import { jobsToXlsx } from "../src/domain/xlsx.js";
import { readJobsXlsx } from "../src/domain/xlsx-import.js";
import { placeText } from "../public/job-visibility.js";
import { createPlacePaySettings, laterChange, withCity } from "../public/place-pay.js";

const job = (id, extra = {}) => ({
  id,
  title: "Staff Nurse",
  company: `Hospital ${id}`,
  status: "new",
  url: `https://example.test/jobs/${id}`,
  ...extra,
});

test("a re-found job keeps the newest readable pay and never loses saved pay", () => {
  const merged = (previous, next) => deduplicateJobs([previous, next])[0].salary;
  // Saved before pay was read, found again with pay.
  assert.equal(merged(job("a"), job("a", { salary: "8-10K" })), "8-10K");
  // The site changed the range.
  assert.equal(merged(job("a", { salary: "8-10K" }), job("a", { salary: "15-20K" })), "15-20K");
  // A richer copy without pay does not erase it.
  assert.equal(
    merged(
      job("a", { salary: "8-10K" }),
      job("a", { salary: "", description: "Long text ".repeat(20) }),
    ),
    "8-10K",
  );
  // Digits drawn in a site's private font are not readable pay.
  assert.equal(merged(job("a", { salary: "8-10K" }), job("a", { salary: "-K" })), "8-10K");
  assert.equal(merged(job("a"), job("a")), undefined);
});

// A stand-in for the 方向 page: just enough DOM for the city chips and pay fields.
function fakePage() {
  const element = (extra = {}) => ({
    hidden: false,
    value: "",
    children: [],
    listeners: {},
    classList: { add() {}, remove() {} },
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
    replaceChildren(...children) {
      this.children = children;
    },
    append(...children) {
      this.children.push(...children);
    },
    focus() {},
    ...extra,
  });
  const label = element();
  const pay = (market) => element({ dataset: { payMarket: market }, closest: () => label });
  const payInputs = [pay("CN"), pay("SG"), pay("HK")];
  const nodes = {
    "city-search": element(),
    "city-options": element(),
    "city-chips": element(),
    "pay-state": element(),
    "city-group": element(),
    "pay-group": element({ querySelectorAll: () => payInputs }),
  };
  const h = (tag, attrs, ...children) => ({ tag, attrs: attrs ?? {}, children });
  return { nodes, payInputs, h, byId: (id) => nodes[id] };
}

// The app's save: changes run one at a time and spread over the preferences saved last.
function queuedSave(state, delay = 20) {
  let queue = Promise.resolve();
  const save = (change) => {
    queue = queue.then(async () => {
      const body = { ...state.preferences, ...change };
      await new Promise((resolve) => setTimeout(resolve, delay));
      state.preferences = normalizeCareerPreferences(body, { previous: state.preferences });
    });
    return queue;
  };
  save.idle = () => queue;
  return save;
}

test("quick city removals and pay edits never bring back or lose a change", async () => {
  const state = { preferences: { chinaCities: ["上海", "杭州", "苏州"], minMonthlyPay: {} } };
  const page = fakePage();
  const save = queuedSave(state);
  const settings = createPlacePaySettings({
    h: page.h,
    icon: () => null,
    byId: page.byId,
    preferences: () => state.preferences,
    markets: () => ["CN", "SG"],
    save,
  });
  settings.render();
  const chips = page.nodes["city-chips"].children;
  const remove = (name) =>
    chips.find((chip) => chip.children[0] === name).children[1].attrs.onclick({});
  // Both clicks land before the first save returns, while the chips still show the old list.
  await Promise.all([remove("上海"), remove("杭州")]);
  assert.deepEqual(state.preferences.chinaCities, ["苏州"]);

  const [cn, sg] = page.payInputs;
  cn.value = "20000";
  sg.value = "5000";
  cn.listeners.change({ stopPropagation() {} });
  sg.listeners.change({ stopPropagation() {} });
  await save.idle();
  assert.deepEqual(state.preferences.minMonthlyPay, { CN: 20000, SG: 5000 });

  // A save that calls the change with the saved preferences gets the same answer.
  const change = laterChange("chinaCities", withCity("成都"), () => state.preferences);
  assert.deepEqual(change(state.preferences), { chinaCities: ["苏州", "成都"] });
  assert.deepEqual({ ...change }, { chinaCities: ["苏州", "成都"] });
});

test("a saved city the current list no longer has never makes a save fail", () => {
  const stored = {
    chinaCities: ["上海", "莱芜", "Atlantis"],
    roleInterests: ["nursing"],
  };
  // The list echoed back: a merged city moves to its current city, an unknown one drops.
  const echoed = normalizeCareerPreferences(stored, { previous: stored });
  assert.deepEqual(echoed.chinaCities, ["上海", "济南"]);
  // Following a company and comparing roles read the stored list without refusing it.
  const followed = changeCompanyPreference(stored, { company: "Clinic", action: "follow" });
  assert.deepEqual(followed.preferredCompanies, ["Clinic"]);
  assert.deepEqual(followed.chinaCities, ["上海", "济南"]);
  assert.equal(rolePreferencesChanged(stored, { ...stored, chinaCities: ["上海"] }), false);
  // A newly added unknown name is still refused.
  assert.throws(
    () => normalizeCareerPreferences({ chinaCities: ["上海", "Narnia"] }, { previous: stored }),
    /城市不在列表中/u,
  );
  assert.throws(() => normalizeCareerPreferences({ chinaCities: ["莱芜"] }), /城市不在列表中/u);
});

test("an exported workbook imports with its pay", async () => {
  const workspace = {
    jobs: [
      job("cn", { market: "CN", location: "上海 浦东", salary: "15-25K·13薪" }),
      job("sg", { market: "SG", location: "Central", salary: "$3,200 – $4,800 per month" }),
    ],
  };
  const { records } = await readJobsXlsx(await jobsToXlsx(workspace, { now: new Date() }));
  const salary = Object.fromEntries(records.map((record) => [record.url, record.salary]));
  assert.deepEqual(salary, {
    "https://example.test/jobs/cn": "15-25K·13薪",
    "https://example.test/jobs/sg": "$3,200 – $4,800 per month",
  });
});

test("the Excel 城市 column reads the place the way the list does", async () => {
  // No market and no source: the list cannot tell it is a mainland job.
  const unplaced = job("unplaced", { location: "上海 浦东" });
  const workspace = { jobs: [unplaced, job("cn", { market: "CN", location: "北京" })] };
  const listed = placeText({ location: unplaced.location, ...jobPlace(unplaced, []) });
  assert.equal(listed, "上海 浦东");
  const zip = await JSZip.loadAsync(await jobsToXlsx(workspace, { now: new Date() }));
  const book = await zip.file("xl/workbook.xml").async("string");
  const id = [...book.matchAll(/<sheet name="([^"]+)" sheetId="(\d+)"/g)].find(([, name]) =>
    name.startsWith("详细信息"),
  )[2];
  const sheet = await zip.file(`xl/worksheets/sheet${id}.xml`).async("string");
  const row = [...sheet.matchAll(/<row\b[^>]*>.*?<\/row>/g)].find(([text]) =>
    text.includes(">unplaced</t>"),
  )[0];
  const cells = [...row.matchAll(/<t[^>]*>(.*?)<\/t>/g)].map(([, text]) => text);
  // 地点 and 城市 both show the site's text, not a city the list never showed.
  assert.equal(cells.filter((text) => text === listed).length, 2);
  assert.ok(!cells.includes("上海"));
});

test("city and pay settings fold nothing for a market no longer chosen, and come back", () => {
  const jobs = [
    job("bj", { market: "CN", location: "北京", salary: "8-10K" }),
    job("sg", { market: "SG", location: "Central", salary: "$2,000 per month" }),
  ];
  const preferences = { chinaCities: ["上海"], minMonthlyPay: { CN: 20000, SG: 6000 } };
  const folds = (markets) =>
    Object.fromEntries(
      buildShortlist(jobs, {
        approvedRoles: ["Staff Nurse"],
        preferences,
        profile: { markets },
        now: "2026-11-25",
      }).jobs.map((entry) => [entry.id, entry.shortlist.fold ?? null]),
    );
  assert.deepEqual(folds(["SG"]), { bj: null, sg: "pay" });
  assert.deepEqual(folds(["CN"]), { bj: "city", sg: null });
  assert.deepEqual(folds(["CN", "SG"]), { bj: "city", sg: "pay" });
  // The settings themselves are untouched, so re-ticking brings them back.
  assert.deepEqual(preferences, { chinaCities: ["上海"], minMonthlyPay: { CN: 20000, SG: 6000 } });
});
