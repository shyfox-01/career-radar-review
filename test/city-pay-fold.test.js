import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { buildShortlist } from "../src/domain/shortlist.js";
import { createCareerRadarServer } from "../src/server.js";
import {
  placePayFoldText,
  placeText,
  payText,
  monthlyPayText,
  shortlistSummaryText,
  visibleJob,
} from "../public/job-visibility.js";
import { searchCities, typedMonthlyPay } from "../public/place-pay.js";

const now = "2026-11-25";
const job = (id, extra = {}) => ({
  id,
  title: "Staff Nurse",
  company: `Hospital ${id}`,
  status: "new",
  ...extra,
});
const ranked = (jobs, preferences) =>
  buildShortlist(jobs, { approvedRoles: ["Staff Nurse"], preferences, now });
const byId = (result) => Object.fromEntries(result.jobs.map((entry) => [entry.id, entry]));

test("jobs outside the chosen cities fold with the city they are in", () => {
  const result = ranked(
    [
      job("bj", { market: "CN", location: "北京 海淀区 清河" }),
      job("sh", { market: "CN", location: "【 上海-浦东新区 】" }),
      job("ks", { market: "CN", location: "昆山" }),
      job("cd", { market: "CN", location: "成都·高新区" }),
    ],
    { chinaCities: ["上海", "苏州"] },
  );
  const jobs = byId(result);
  assert.equal(jobs.sh.shortlist.listed, true);
  assert.equal(jobs.ks.shortlist.listed, true);
  assert.deepEqual(jobs.bj.shortlist, { listed: false, fold: "city", cities: ["北京"] });
  assert.deepEqual(jobs.cd.shortlist, { listed: false, fold: "city", cities: ["成都"] });
  assert.equal(result.summary.folded.city, 2);
  assert.equal(placePayFoldText(jobs.cd), "城市不在你选的范围（成都）");
  assert.match(shortlistSummaryText(result.summary, { city: "城市不符" }), /收起：城市不符 2/u);
});

test("city choice never folds nationwide, unread, empty or non-mainland places", () => {
  const result = ranked(
    [
      job("all", { market: "CN", location: "全国" }),
      job("remote", { market: "CN", location: "远程" }),
      job("many", { market: "CN", location: "北京/上海/深圳" }),
      job("unread", { market: "CN", location: "某开发区" }),
      job("blank", { market: "CN", location: "" }),
      job("sg", { market: "SG", location: "Central, Singapore" }),
      job("hk", { market: "HK", location: "Kowloon" }),
    ],
    { chinaCities: ["上海"] },
  );
  for (const entry of result.jobs) assert.equal(entry.shortlist.listed, true, entry.id);
  // No chosen city means every city.
  const open = ranked([job("bj", { market: "CN", location: "北京" })], { chinaCities: [] });
  assert.equal(open.jobs[0].shortlist.listed, true);
});

test("pay clearly below the minimum folds; unstated pay and other markets do not", () => {
  const result = ranked(
    [
      job("a", { market: "CN", salary: "1.5-2万" }),
      job("b", { market: "CN", salary: "20-30K" }),
      job("c", { market: "CN", salary: "1-1.5万" }),
      job("d", { market: "CN", salary: "8-10K·13薪" }),
      job("e", { market: "CN", salary: "面议" }),
      job("f", { market: "CN", salary: "" }),
      job("g", { market: "CN", salary: "-K" }),
      job("h", { market: "SG", salary: "$3,200 – $4,800 per month" }),
      job("i", { market: "SG", salary: "$1,800 – $2,200 per month" }),
      job("j", { market: "HK", salary: "HK$12K/month" }),
    ],
    { minMonthlyPay: { CN: 20000, SG: 3000 } },
  );
  const jobs = byId(result);
  for (const id of ["a", "b", "e", "f", "g", "h", "j"])
    assert.equal(jobs[id].shortlist.listed, true, id);
  for (const id of ["c", "d", "i"]) assert.equal(jobs[id].shortlist.fold, "pay", id);
  assert.deepEqual(jobs.d.shortlist, { listed: false, fold: "pay", market: "CN", minimum: 20000 });
  assert.equal(placePayFoldText(jobs.d), "工资 8-10K·13薪，明显低于你的最低月薪 2 万");
  assert.equal(
    placePayFoldText(jobs.i),
    "工资 $1,800 – $2,200 per month，明显低于你的最低月薪 3,000 新元",
  );
  assert.equal(result.summary.folded.pay, 3);
});

test("saved jobs stay listed and other fold reasons come first", () => {
  const result = ranked(
    [
      job("saved", { market: "CN", location: "北京", salary: "5-6K", status: "saved" }),
      job("title", { market: "CN", location: "北京", title: "Chef" }),
    ],
    { chinaCities: ["上海"], minMonthlyPay: { CN: 20000 } },
  );
  const jobs = byId(result);
  assert.equal(jobs.saved.shortlist.listed, true);
  assert.equal(jobs.title.shortlist.fold, "not_named");
  // Folded jobs stay in the full list; folding only keeps them off the shortlist.
  assert.equal(visibleJob(jobs.title), true);
});

test("the market comes from the source when the job record has none", () => {
  const result = ranked([job("liepin", { sourceId: "cn-liepin", location: "广州" })], {
    chinaCities: ["深圳"],
  });
  assert.equal(result.jobs[0].shortlist.fold, "city");
});

test("the list shows the city for mainland jobs and the site's text elsewhere", () => {
  assert.equal(placeText({ market: "CN", location: "义乌", cities: ["金华"] }), "金华");
  assert.equal(placeText({ market: "CN", location: "全国", cities: [], anywhere: true }), "全国");
  assert.equal(placeText({ market: "CN", location: "某开发区", cities: [] }), "城市未识别");
  assert.equal(placeText({ market: "CN", location: "" }), "");
  assert.equal(placeText({ market: "SG", location: "Central, Singapore" }), "Central, Singapore");
  assert.equal(payText(" 15-25K·13薪 "), "15-25K·13薪");
  assert.equal(payText("-K"), "");
  assert.equal(monthlyPayText(8000, "CN"), "8,000 元");
  assert.equal(monthlyPayText(15000, "CN"), "1.5 万");
  assert.equal(monthlyPayText(18000, "HK"), "18,000 港币");
});

test("the city picker finds cities by name, pinyin and initials", () => {
  assert.deepEqual(searchCities("苏州")[0], { name: "苏州", province: "江苏" });
  assert.equal(searchCities("suzhou")[0].name, "苏州");
  assert.equal(searchCities("Su Zhou")[0].name, "苏州");
  assert.equal(searchCities("上海市")[0].name, "上海");
  assert.ok(searchCities("sz").some((city) => city.name === "深圳"));
  assert.ok(searchCities("江苏").every((city) => city.province === "江苏"));
  assert.ok(!searchCities("苏州", ["苏州"]).some((city) => city.name === "苏州"));
  assert.deepEqual(searchCities("  "), []);
  assert.ok(searchCities("zh").length <= 8);
  assert.equal(typedMonthlyPay("", "CN"), null);
  assert.equal(typedMonthlyPay("20000", "CN"), 20000);
  assert.equal(typedMonthlyPay("0", "CN"), undefined);
  assert.equal(typedMonthlyPay("200000", "SG"), undefined);
  assert.equal(typedMonthlyPay("", "SG", true), undefined);
});

async function server(t) {
  const parent = path.resolve("agent-notes/model-choice/tmp-city-pay");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, "server-"));
  const instance = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: null,
    allowPlanCli: false,
  });
  await new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => instance.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const endpoint = `http://127.0.0.1:${instance.address().port}/api/workspaces/citypay`;
  return async (suffix, method = "GET", body) => {
    const response = await fetch(endpoint + suffix, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

test("the server checks and saves cities and minimums, then folds the list with them", async (t) => {
  const api = await server(t);
  const put = await api("", "PUT", {
    jobs: [
      job("bj", { market: "CN", location: "北京 朝阳区", url: "https://example.test/1" }),
      job("low", {
        market: "CN",
        location: "上海",
        salary: "8-10K",
        url: "https://example.test/2",
      }),
      job("ok", { market: "CN", location: "上海", salary: "面议", url: "https://example.test/3" }),
    ],
    approvedRoles: ["Staff Nurse"],
  });
  assert.equal(put.status, 200);
  for (const bad of [
    { chinaCities: ["Atlantis"] },
    { minMonthlyPay: { CN: -1 } },
    { minMonthlyPay: { CN: 9e9 } },
    { minMonthlyPay: { XX: 100 } },
  ]) {
    const refused = await api("/preferences", "PUT", bad);
    assert.equal(refused.status, 400, JSON.stringify(bad));
  }
  const saved = await api("/preferences", "PUT", {
    chinaCities: ["上海"],
    minMonthlyPay: { CN: "20000" },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.preferences.chinaCities, ["上海"]);
  assert.deepEqual(saved.body.preferences.minMonthlyPay, { CN: 20000 });
  const jobs = Object.fromEntries(saved.body.jobs.map((entry) => [entry.id, entry]));
  assert.equal(jobs.bj.shortlist.fold, "city");
  assert.equal(jobs.low.shortlist.fold, "pay");
  assert.equal(jobs.ok.shortlist.listed, true);
  assert.deepEqual(jobs.bj.shortlistEvidence.place, {
    market: "CN",
    cities: ["北京"],
    anywhere: false,
  });
  assert.deepEqual(saved.body.shortlistSummary.folded, { city: 1, pay: 1 });
  // Derived fields are not written back to the saved workspace.
  const reloaded = await api("");
  assert.deepEqual(reloaded.body.preferences.minMonthlyPay, { CN: 20000 });
});
