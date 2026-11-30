import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { createCareerRadarServer } from "../src/server.js";
import { jobsToXlsx } from "../src/domain/xlsx.js";
import { readJobsXlsx, mergeXlsxJobs } from "../src/domain/xlsx-import.js";
import { visibleJob, trackedJob } from "../public/job-visibility.js";

const now = "2026-11-08T12:00:00Z";
const job = (id, status = "new") => ({
  id,
  title: `Nurse Intern ${id}`,
  company: "Example",
  employmentType: "internship",
  market: "SG",
  location: "新加坡",
  source: "LinkedIn",
  sourceId: "sg-linkedin",
  url: `https://example.test/jobs/${id}`,
  status,
  postedText: "3 days ago",
  postedTextAt: now,
  shortlist: { listed: true, rank: 1, points: 4 },
});

async function workbookWith(sheets) {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<workbook><sheets>${sheets.map(([name], i) => `<sheet name="${name}" r:id="s${i}"/>`).join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships>${sheets.map((_, i) => `<Relationship Id="s${i}" Type="test/worksheet" Target="worksheets/s${i}.xml"/>`).join("")}</Relationships>`,
  );
  sheets.forEach(([, xml], i) => zip.file(`xl/worksheets/s${i}.xml`, xml));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
const xmlRows = (rows, start = 1) =>
  `<worksheet><sheetData>${rows.map((cells, i) => `<row r="${i + start}">${cells.map((value, c) => `<c r="${String.fromCharCode(65 + c)}${i + start}" t="inlineStr"><is><t>${value}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`;

test("R20 A1 imports and persists file roles only into a workspace without roles and caps at twelve", async (t) => {
  const { api } = await fixture(t);
  const roles = [
    "Registered Nurse",
    ...Array.from({ length: 13 }, (_, i) => `Role ${i}, special、title`),
  ];
  // The shortlist ages jobs against the real clock, so a fixed post date would fold this job
  // as too old once three weeks have passed.
  const recent = { ...job("roles"), postedTextAt: new Date().toISOString() };
  const file = await jobsToXlsx({ approvedRoles: roles, jobs: [recent] }, { now });
  const result = await api("roles", "/import.xlsx", "POST", file);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.summary.adoptedRoles, roles.slice(0, 12));
  assert.deepEqual((await api("roles")).body.approvedRoles, roles.slice(0, 12));
  assert.equal(result.body.workspace.jobs[0].shortlist.listed, true);
  for (const initial of [
    { approvedRoles: ["Data Analyst"] },
    { profile: { roleTitles: ["Data Analyst"] } },
  ]) {
    await api("existing-roles", "", "PUT", {
      jobs: [],
      approvedRoles: [],
      profile: {},
      ...initial,
    });
    const kept = await api("existing-roles", "/import.xlsx", "POST", file);
    assert.deepEqual(kept.body.summary.adoptedRoles, []);
    assert.deepEqual(kept.body.workspace.approvedRoles, initial.approvedRoles ?? []);
    if (initial.profile)
      assert.deepEqual(kept.body.workspace.profile.roleTitles, initial.profile.roleTitles);
  }
  const fallback = await jobsToXlsx({
    approvedRoles: [],
    profile: { roleTitles: ["Registered Nurse"] },
    jobs: [job("profile")],
  });
  assert.deepEqual(
    (await api("profile", "/import.xlsx", "POST", fallback)).body.summary.adoptedRoles,
    ["Registered Nurse"],
  );
});

test("R20 A1 4564 synthetic jobs imported into an empty workspace retain named shortlist eligibility", async (t) => {
  const { api } = await fixture(t);
  const jobs = Array.from({ length: 4564 }, (_, i) => ({
    ...job(`scale-${i}`),
    company: `Hospital ${i}`,
    shortlist: undefined,
    postedTextAt: new Date().toISOString(),
  }));
  const bytes = await jobsToXlsx({ jobs, approvedRoles: ["Registered Nurse"] });
  const result = await api("scale", "/import.xlsx", "POST", bytes);
  assert.equal(result.status, 200, JSON.stringify(result.body.summary));
  assert.equal(result.body.summary.added, 4564);
  assert.deepEqual(result.body.summary.adoptedRoles, ["Registered Nurse"]);
  assert.ok(result.body.workspace.jobs.filter((j) => j.shortlist.listed).length > 1);
  assert.equal(
    result.body.workspace.jobs.filter((j) => j.shortlist.fold === "not_named").length,
    0,
  );
});

test("R20 A2 reads headers through row twenty and reports only unread job-like sheets", async () => {
  const bytes = await workbookWith([
    [
      "全部·实习",
      xmlRows(
        [
          ["职位", "投递状态", "链接地址"],
          ["Nurse", "已收藏", "https://example.test/n"],
        ],
        20,
      ),
    ],
    ...[
      "投递清单·实习",
      "全部·正式",
      "待复核",
      "类型待确认",
      "搜索覆盖",
      "详细信息",
      "个人说明",
    ].map((name) => [name, xmlRows([["备注"]])]),
    ["全部·兼职", xmlRows([["职位", "投递状态"]], 21)],
  ]);
  const read = await readJobsXlsx(bytes);
  assert.equal(read.records.length, 1);
  assert.deepEqual(read.unreadSheets, [
    "投递清单·实习",
    "全部·正式",
    "待复核",
    "类型待确认",
    "全部·兼职",
  ]);
});

test("R20 A3 #3 #17 no recognized status sheet returns 400 without jobs roles or importHistory changes", async (t) => {
  const { api } = await fixture(t);
  for (const sheets of [
    [
      [
        "Sheet1",
        xmlRows([
          ["title", "status"],
          ["Nurse", "applied"],
        ]),
      ],
    ],
    [
      [
        "详细信息",
        xmlRows([
          ["职位", "类型"],
          ["Nurse", "实习"],
        ]),
      ],
    ],
    [],
  ]) {
    const before = (await api("bad-headers")).body;
    const response = await api("bad-headers", "/import.xlsx", "POST", await workbookWith(sheets));
    assert.equal(response.status, 400);
    assert.ok(
      response.body.error.includes(
        "没有在文件里找到 Career Radar 导出的职位表（需要有“职位”和“投递状态”两列），没有导入任何内容",
      ),
    );
    assert.deepEqual((await api("bad-headers")).body, before);
  }
});

test("R20 #10 removing every hyperlink still adds jobs using detail URLs before grouping", async (t) => {
  const { api } = await fixture(t);
  const zip = await JSZip.loadAsync(await jobsToXlsx({ jobs: [job("a"), job("b")] }));
  for (const file of zip.file(/^xl\/worksheets\/sheet\d+\.xml$/))
    zip.file(file.name, (await file.async("string")).replace(/<hyperlinks>.*?<\/hyperlinks>/g, ""));
  const response = await api(
    "no-hyperlinks",
    "/import.xlsx",
    "POST",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  assert.equal(response.body.summary.added, 2);
  assert.equal(response.body.summary.skipped, 0);
  assert.deepEqual(response.body.workspace.jobs.map((j) => j.url).sort(), [
    job("a").url,
    job("b").url,
  ]);
});

test("R20 #16 copied rows with retained IDs and changed links add independently and preserve original status", async (t) => {
  const { api } = await fixture(t);
  const original = job("a", "saved");
  await api("copied", "", "PUT", { jobs: [original] });
  const copy = {
    ...original,
    title: "Ward Nurse Intern copied",
    url: "https://example.test/another-hospital",
    status: "applied",
  };
  const bytes = await jobsToXlsx({ jobs: [original, copy] });
  for (const target of ["copied", "fresh-copy"]) {
    const result = await api(target, "/import.xlsx", "POST", bytes);
    assert.equal(result.body.workspace.jobs.length, 2);
    assert.equal(result.body.workspace.jobs.find((j) => j.url === original.url).status, "saved");
    assert.equal(result.body.workspace.jobs.find((j) => j.url === copy.url).status, "applied");
    assert.equal(result.body.workspace.jobs.find((j) => j.url === copy.url).title, copy.title);
  }
});

test("R20 #11 #18 decoded XML characters are filtered and prototype names are unknown headers and types", async () => {
  for (const key of ["__proto__", "constructor", "toString"]) {
    const parsed = await readJobsXlsx(
      await workbookWith([
        [
          "全部",
          xmlRows([
            ["职位", "投递状态", "链接地址", "类型", key],
            [
              "Nurse&#xFFFE;&#xFFFF;&#xD800;&#0;&#x1F600;",
              "已投递",
              "https://example.test/n",
              key,
              "polluted",
            ],
          ]),
        ],
      ]),
    );
    assert.equal(parsed.records[0].title, "Nurse😀");
    assert.equal(parsed.records[0].employmentType, undefined);
    assert.equal(Object.values(parsed.records[0]).includes("polluted"), false);
  }
});

test("R20 #14 malformed 200k XML delimiters and attribute names fail within a generous three seconds", async () => {
  for (const xml of ["<".repeat(200000), `<workbook ${"a".repeat(200000)}>`]) {
    const zip = new JSZip();
    zip.file("xl/workbook.xml", xml);
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const start = performance.now();
    await assert.rejects(readJobsXlsx(bytes), /Excel 文件格式不完整/);
    assert.ok(performance.now() - start < 3000);
  }
});

test("R20 #15 declared oversized parts are rejected before inflation and actual bytes are bounded", async (t) => {
  // Replace JSZip's load result with observable streams to test the preflight and immediate stop,
  // without allocating a zip bomb in the test runner.
  const original = JSZip.loadAsync;
  t.after(() => {
    JSZip.loadAsync = original;
  });
  let starts = 0,
    paused = false,
    chunks = 0;
  const fake = (declared, sizes) => ({
    _data: { uncompressedSize: declared },
    internalStream() {
      starts++;
      const handlers = {};
      return {
        on(name, fn) {
          handlers[name] = fn;
          return this;
        },
        pause() {
          paused = true;
        },
        resume() {
          for (const size of sizes) {
            if (paused) break;
            chunks++;
            handlers.data(Buffer.alloc(size, 32));
          }
          if (!paused) handlers.end();
        },
      };
    },
    async() {
      throw new Error("must not inflate via unbounded async");
    },
  });
  JSZip.loadAsync = async () => ({ file: () => fake(30 * 1024 * 1024 + 1, []) });
  await assert.rejects(readJobsXlsx(Buffer.alloc(0)), /文件太大或格式异常，没有导入/);
  assert.equal(starts, 0);
  JSZip.loadAsync = async () => ({ file: () => fake(1, [16 * 1024 * 1024, 16 * 1024 * 1024, 1]) });
  await assert.rejects(readJobsXlsx(Buffer.alloc(0)), /文件太大或格式异常，没有导入/);
  assert.equal(paused, true);
  assert.equal(chunks, 2);
});

test("R20 #15 cumulative decompressed budget rejects over sixty MiB and returns a Chinese 400", async (t) => {
  const { api } = await fixture(t);
  const padding = " ".repeat(21 * 1024 * 1024);
  const bytes = await workbookWith(
    [0, 1, 2].map((i) => [`全部${i}`, xmlRows([["职位", "投递状态"]]) + padding]),
  );
  const response = await api("large", "/import.xlsx", "POST", bytes);
  assert.equal(response.status, 400);
  assert.match(response.body.error, /文件太大或格式异常，没有导入/);
  assert.equal((await api("large")).body.importHistory?.length ?? 0, 0);
});

test("R20 #6 manual CSV and Excel additions persist inferred market", async (t) => {
  const { api, origin } = await fixture(t);
  await api("markets", "", "PUT", { jobs: [], searchPlan: [{ id: "only", market: "HK" }] });
  const manual = await api("markets", "/jobs", "POST", {
    jobs: [
      {
        title: "Nurse",
        company: "Example",
        url: "https://example.test/manual",
        source: "手动添加",
      },
    ],
  });
  assert.equal(manual.body.jobs[0].market, "HK");
  const csv = await fetch(`${origin}/api/workspaces/markets/import.csv`, {
    method: "POST",
    body: "title,company,url\nNurse,Example,https://example.test/csv",
  });
  const csvBody = await csv.json();
  assert.equal(csvBody.workspace.jobs.find((j) => j.url.endsWith("/csv")).market, "HK");
  const excel = await api(
    "markets",
    "/import.xlsx",
    "POST",
    await workbookWith([
      [
        "全部·实习",
        xmlRows([
          ["职位", "投递状态", "链接地址"],
          ["Nurse", "新职位", "https://example.test/excel"],
        ]),
      ],
    ]),
  );
  assert.equal(excel.body.workspace.jobs.find((j) => j.url.endsWith("/excel")).market, "HK");
});

test("R20 #12 automatic viewing only changes status and never defeats dropped or company filters", async (t) => {
  const { api } = await fixture(t);
  const initial = { ...job("hidden"), aiDropped: true };
  await api("viewed", "", "PUT", { jobs: [initial] });
  const result = await api("viewed", "/jobs/hidden/status", "PATCH", {
    status: "viewed",
    onlyIfNew: true,
  });
  const viewed = result.body.jobs[0];
  assert.equal(viewed.status, "viewed");
  assert.equal(viewed.everTracked, undefined);
  assert.equal(viewed.statusUpdatedAt, undefined);
  assert.equal(trackedJob(viewed), false);
  assert.equal(visibleJob(viewed, { showDropped: true }), true);
  assert.equal(visibleJob(viewed), false);
  assert.equal(
    visibleJob(
      { ...viewed, aiDropped: false },
      { preferences: { excludedCompanies: ["Example"] } },
    ),
    false,
  );
});

test("R20 #4 #21 undo restores tracking fields and rejects stale status revisions atomically", async (t) => {
  const { api } = await fixture(t);
  await api("undo", "", "PUT", { jobs: [job("a")] });
  const changed = (await api("undo", "/jobs/a/status", "PATCH", { status: "applied" })).body
    .jobs[0];
  const expected = {
    status: changed.status,
    statusUpdatedAt: changed.statusUpdatedAt,
    statusRevision: changed.statusRevision,
  };
  const restore = { everTracked: null, statusUpdatedAt: null };
  const undone = await api("undo", "/jobs/a/status", "PATCH", { status: "new", expected, restore });
  assert.equal(undone.body.jobs[0].status, "new");
  assert.equal(undone.body.jobs[0].everTracked, undefined);
  assert.equal(undone.body.jobs[0].statusUpdatedAt, undefined);
  await api("undo", "/jobs/a/status", "PATCH", { status: "applied" });
  const stale = await api("undo", "/jobs/a/status", "PATCH", { status: "new", expected, restore });
  assert.equal(stale.status, 400);
  assert.match(stale.body.error, /撤销已过期/);
  assert.equal((await api("undo")).body.jobs[0].status, "applied");
});

test("R20 #7 download filename agrees with the workbook local export date at 07:30", async (t) => {
  const { origin } = await fixture(t);
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T07:30:00+08:00") });
  const response = await fetch(`${origin}/api/workspaces/date/export.xlsx`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /career-radar-jobs-2026-11-09-0730/);
  assert.equal(
    decodeURIComponent(response.headers.get("content-disposition").split("UTF-8''")[1]),
    "Career Radar 职位 2026-11-09 0730.xlsx",
  );
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  assert.match(await zip.file("xl/worksheets/sheet1.xml").async("string"), /导出于 2026-11-09/);
});
async function editStatuses(bytes, edits) {
  const zip = await JSZip.loadAsync(bytes);
  for (const [part, replacements] of Object.entries(edits)) {
    let xml = await zip.file(part).async("string");
    for (const [id, status, col] of replacements)
      xml = xml.replace(/<row\b[^>]*>.*?<\/row>/g, (row) =>
        row.includes(`>${id}</t>`)
          ? row.replace(
              new RegExp(`(<c r="${col}\\d+"[^>]*><is><t[^>]*>)[^<]*(</t>)`),
              `$1${status}$2`,
            )
          : row,
      );
    zip.file(part, xml);
  }
  return zip.generateAsync({ type: "nodebuffer" });
}
async function fixture(t, options = {}) {
  const parent = path.resolve("agent-notes/model-choice/tmp-19");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, "xlsx-"));
  const server = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: null,
    allowPlanCli: false,
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function api(workspace, suffix = "", method = "GET", body) {
    const excel = suffix === "/import.xlsx";
    const response = await fetch(`${origin}/api/workspaces/${workspace}${suffix}`, {
      method,
      headers: excel
        ? { "x-filename": encodeURIComponent("朋友的清单.xlsx") }
        : { "content-type": "application/json" },
      body: body === undefined ? undefined : excel ? body : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  return { api, origin };
}

test("R19 export-edit-import advances status, keeps newer App progress, ignores new and prioritizes rejection", async (t) => {
  const { api } = await fixture(t);
  const initial = [
    job("advance"),
    job("keep", "interview"),
    job("ignore", "applied"),
    job("reject", "offer"),
    job("already-rejected", "rejected"),
  ];
  await api("one", "", "PUT", { jobs: initial, approvedRoles: ["Registered Nurse"] });
  const file = await editStatuses(await jobsToXlsx({ jobs: initial }, { now }), {
    "xl/worksheets/sheet1.xml": [
      ["advance", "已投递", "E"],
      ["keep", "已查看", "E"],
      ["ignore", "新职位", "E"],
      ["reject", "未通过", "E"],
      ["already-rejected", "已获 Offer", "E"],
    ],
    "xl/worksheets/sheet2.xml": [
      ["advance", "已投递", "D"],
      ["keep", "已查看", "D"],
      ["ignore", "新职位", "D"],
      ["reject", "未通过", "D"],
      ["already-rejected", "已获 Offer", "D"],
    ],
  });
  const result = await api("one", "/import.xlsx", "POST", file);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.summary, {
    adoptedRoles: [],
    unreadSheets: [],
    rows: 10,
    jobs: 5,
    updated: 2,
    keptApp: 2,
    added: 0,
    skipped: 0,
  });
  const statuses = Object.fromEntries(result.body.workspace.jobs.map((j) => [j.id, j.status]));
  assert.deepEqual(statuses, {
    advance: "applied",
    keep: "interview",
    ignore: "applied",
    reject: "rejected",
    "already-rejected": "rejected",
  });
  for (const id of ["advance", "reject"]) {
    const changed = result.body.workspace.jobs.find((j) => j.id === id);
    assert.ok(changed.statusUpdatedAt);
    assert.equal(changed.everTracked, true);
  }
  assert.equal(result.body.workspace.importHistory.at(-1).updated, 2);
  assert.equal(result.body.workspace.importHistory.at(-1).filename, "朋友的清单.xlsx");
  const again = await api("one", "/import.xlsx", "POST", file);
  assert.equal(again.body.summary.updated, 0);
  assert.equal(again.body.summary.added, 0);
});

test("R19 two sheet statuses merge by furthest progress and a friend's workbook imports once into an empty workspace", async (t) => {
  const { api } = await fixture(t);
  const file = await editStatuses(await jobsToXlsx({ jobs: [job("shared")] }, { now }), {
    "xl/worksheets/sheet1.xml": [["shared", "已收藏", "E"]],
    "xl/worksheets/sheet2.xml": [["shared", "面试中", "D"]],
  });
  const first = await api("friend", "/import.xlsx", "POST", file);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.summary, {
    adoptedRoles: [],
    unreadSheets: [],
    rows: 2,
    jobs: 1,
    updated: 0,
    keptApp: 0,
    added: 1,
    skipped: 0,
  });
  const added = first.body.workspace.jobs[0];
  assert.equal(added.status, "interview");
  assert.equal(added.employmentType, "internship");
  assert.equal(added.postedAt, "2026-11-05");
  assert.equal(added.company, "Example");
  assert.equal(added.source, "LinkedIn Jobs");
  assert.equal(added.market, "SG");
  assert.equal(added.everTracked, true);
  assert.notEqual(added.id, "shared");
  const second = await api("friend", "/import.xlsx", "POST", file);
  assert.equal(second.body.summary.added, 0);
  assert.equal(second.body.workspace.jobs.length, 1);
  assert.equal(second.body.workspace.jobs[0].id, added.id);
});

test("R19 workbook parser handles legacy bilingual shared strings, namespaces, sparse cells, rel paths and plain URLs", async () => {
  const zip = new JSZip();
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  zip.file(
    "xl/workbook.xml",
    `<x:workbook xmlns:x="${ns}" xmlns:r="${rel}"><x:sheets><x:sheet name="旧实习" sheetId="8" r:id="custom"/><x:sheet name="详细信息" sheetId="9" r:id="detail"/><x:sheet name="说明" sheetId="10" r:id="skip"/></x:sheets></x:workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships><Relationship Id="custom" Type="${rel}/worksheet" Target="/xl/worksheets/legacy.xml"/><Relationship Id="detail" Type="${rel}/worksheet" Target="worksheets/detail.xml"/><Relationship Id="skip" Type="${rel}/worksheet" Target="worksheets/skip.xml"/><Relationship Id="strings" Type="${rel}/sharedStrings" Target="strings.xml"/></Relationships>`,
  );
  const texts = [
    "Job title / 职位",
    "Company / 公司",
    "Status / 投递状态",
    "Apply URL / 投递链接",
    "Record ID / 记录编号",
    "A &amp; B",
    "Offer",
    "foreign",
  ];
  zip.file(
    "xl/strings.xml",
    `<sst>${texts.map((text) => `<si><t>${text}</t></si>`).join("")}<si><r><t>Shared </t></r><r><t>Analyst</t></r></si></sst>`,
  );
  zip.file(
    "xl/worksheets/legacy.xml",
    `<x:worksheet xmlns:x="${ns}" xmlns:r="${rel}"><x:sheetData><x:row r="4">${["A", "B", "C", "D", "G"].map((col, i) => `<x:c r="${col}4" t="s"><x:v>${i}</x:v></x:c>`).join("")}<x:c r="H4" t="inlineStr"><x:is><x:t>发布日期（约）</x:t></x:is></x:c></x:row><x:row r="5"><x:c r="A5" t="s"><x:v>8</x:v></x:c><x:c r="B5" t="s"><x:v>5</x:v></x:c><x:c r="C5" t="s"><x:v>6</x:v></x:c><x:c r="D5" t="inlineStr"><x:is><x:t>打开</x:t></x:is></x:c><x:c r="G5" t="s"><x:v>7</x:v></x:c><x:c r="H5"><x:v>46334</x:v></x:c></x:row></x:sheetData><x:hyperlinks><x:hyperlink ref="D5" r:id="url"/></x:hyperlinks></x:worksheet>`,
  );
  zip.file(
    "xl/worksheets/_rels/legacy.xml.rels",
    `<Relationships><Relationship Id='url' Type='${rel}/hyperlink' Target='https://example.test/a?utm_source=x&amp;z=1' TargetMode='External'/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/detail.xml",
    `<worksheet><sheetData><row r="1">${["记录编号", "职位", "类型"].map((v, i) => `<c r="${"ABC"[i]}1" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row><row r="2">${["foreign", "Shared Analyst", "正式"].map((v, i) => `<c r="${"ABC"[i]}2" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row></sheetData></worksheet>`,
  );
  zip.file(
    "xl/worksheets/skip.xml",
    `<worksheet><sheetData><row r="6"><c t="inlineStr"><is><t>职位</t></is></c><c t="inlineStr"><is><t>投递状态</t></is></c></row></sheetData></worksheet>`,
  );
  const parsed = await readJobsXlsx(await zip.generateAsync({ type: "nodebuffer" }));
  assert.equal(parsed.rows, 1);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].title, "Shared Analyst");
  assert.equal(parsed.records[0].company, "A & B");
  assert.equal(parsed.records[0].status, "offer");
  assert.equal(parsed.records[0].url, "https://example.test/a?z=1");
  assert.equal(parsed.records[0].employmentType, "full_time");
  assert.equal(parsed.records[0].postedAt, "2026-11-08");
  // Old exports stored the URL as visible text; files without hyperlinks still import.
  zip.file(
    "xl/worksheets/legacy.xml",
    (await zip.file("xl/worksheets/legacy.xml").async("string"))
      .replace("<x:t>打开</x:t>", "<x:t>https://example.test/plain</x:t>")
      .replace(/<x:hyperlinks>.*?<\/x:hyperlinks>/, ""),
  );
  assert.equal(
    (await readJobsXlsx(await zip.generateAsync({ type: "nodebuffer" }))).records[0].url,
    "https://example.test/plain",
  );
});

test("R19 import falls back to canonical URLs, tolerates unknown states and counts missing rows", async () => {
  const initial = [job("existing", "applied")];
  const bytes = await jobsToXlsx(
    { jobs: [job("foreign", "interview"), job("no-url"), job("no-title"), job("unknown-state")] },
    { now },
  );
  const zip = await JSZip.loadAsync(bytes);
  // One all sheet is sufficient; omit the repeated shortlist from this fixture.
  zip.file(
    "xl/workbook.xml",
    (await zip.file("xl/workbook.xml").async("string")).replace(
      /<sheet name="投递清单[^>]*\/>/g,
      "",
    ),
  );
  let sheet = await zip.file("xl/worksheets/sheet2.xml").async("string");
  sheet = sheet.replace(/<row\b[^>]*>.*?<\/row>/g, (row) =>
    row.includes(">no-title</t>")
      ? row.replace(/(<c r="A\d+"[^>]*><is><t[^>]*>)[^<]*/, "$1")
      : row.includes(">unknown-state</t>")
        ? row.replace(">新职位</t>", ">稍后再说</t>")
        : row,
  );
  zip.file("xl/worksheets/sheet2.xml", sheet);
  let rels = await zip.file("xl/worksheets/_rels/sheet2.xml.rels").async("string");
  rels = rels
    .replace(
      "https://example.test/jobs/foreign",
      "https://example.test/jobs/existing?utm_source=friend",
    )
    .replace("https://example.test/jobs/no-url", "javascript:alert(1)");
  zip.file("xl/worksheets/_rels/sheet2.xml.rels", rels);
  // A missing-link row must lack the detail fallback as well.
  for (const file of zip.file(/^xl\/worksheets\/sheet\d+\.xml$/))
    if ((await file.async("string")).includes(">链接地址</t>"))
      zip.file(
        file.name,
        (await file.async("string")).replace("https://example.test/jobs/no-url", ""),
      );
  const result = mergeXlsxJobs(
    initial,
    await readJobsXlsx(await zip.generateAsync({ type: "nodebuffer" })),
    (rows) => rows.map((r, i) => ({ ...r, id: `added-${i}` })),
    now,
  );
  assert.deepEqual(result.summary, {
    adoptedRoles: [],
    unreadSheets: [],
    rows: 4,
    jobs: 2,
    updated: 1,
    keptApp: 0,
    added: 1,
    skipped: 2,
  });
  assert.equal(result.jobs[0].status, "interview");
  assert.equal(result.jobs[1].status, "new");
});

test("R19 Excel import is locked during search and conditional link viewing cannot regress status", async (t) => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const { api } = await fixture(t, {
    sourceSessionController: {
      async discover(tasks) {
        entered.resolve();
        await release.promise;
        return {
          jobs: [],
          completedTaskIds: tasks.map((t) => t.id),
          scans: [],
          failedTasks: [],
          unsupportedTaskIds: [],
        };
      },
    },
  });
  await api("active", "", "PUT", {
    jobs: [job("tracked", "applied"), job("unread")],
    approvedRoles: ["Registered Nurse"],
    resume: { redactedPreview: "Nursing graduate." },
    searchPlan: [
      {
        id: "nurse-linkedin",
        sourceId: "sg-linkedin",
        roleTitle: "Registered Nurse",
        market: "SG",
        employmentType: "internship",
        searchUrl: "https://www.linkedin.com/jobs/search/?keywords=nurse",
      },
    ],
  });
  const running = api("active", "/discover", "POST", {});
  try {
    await Promise.race([
      entered.promise,
      running.then((r) => {
        throw new Error(JSON.stringify(r));
      }),
    ]);
    const blocked = await api(
      "active",
      "/import.xlsx",
      "POST",
      await jobsToXlsx({ jobs: [job("incoming")] }),
    );
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /请先暂停搜索/);
    const unchanged = await api("active", "/jobs/tracked/status", "PATCH", {
      status: "viewed",
      onlyIfNew: true,
    });
    assert.equal(unchanged.status, 200);
    assert.equal(unchanged.body.jobs.find((j) => j.id === "tracked").status, "applied");
    const viewed = await api("active", "/jobs/unread/status", "PATCH", {
      status: "viewed",
      onlyIfNew: true,
    });
    assert.equal(viewed.body.jobs.find((j) => j.id === "unread").status, "viewed");
  } finally {
    release.resolve();
    await running;
  }
});

test("R19 invalid xlsx returns a usable Chinese error", async (t) => {
  const { api } = await fixture(t);
  const result = await api("invalid", "/import.xlsx", "POST", Buffer.from("not a zip"));
  assert.equal(result.status, 400);
  assert.match(result.body.error, /无法读取 Excel/);
});

test("R19 plain URL columns, all status aliases, blank IDs and 1904 dates import without duplicate jobs", async () => {
  const zip = await JSZip.loadAsync(await jobsToXlsx({ jobs: [job("alias")] }, { now }));
  let workbook = await zip.file("xl/workbook.xml").async("string");
  // Keep only All, so there is no duplicate row to hide a blank/unrecognized status.
  workbook = workbook.replace(/<sheet (?!name="全部·实习")[^>]*\/>/g, "");
  zip.file("xl/workbook.xml", workbook.replace("<sheets>", '<workbookPr date1904="1"/><sheets>'));
  const part = "xl/worksheets/sheet2.xml";
  let sheet = await zip.file(part).async("string");
  sheet = sheet
    .replace(/<hyperlinks>.*?<\/hyperlinks>/, "")
    .replace(">链接</t>", ">链接地址</t>")
    .replace(">在 LinkedIn 打开</t>", ">https://example.test/jobs/alias?utm_source=friend</t>")
    .replace(/(<c r="H3"[^>]*><is><t[^>]*>)[^<]*/, "$1")
    .replace(/<c r="E3"[^>]*>.*?<\/c>/, '<c r="E3"><v>0</v></c>');
  for (const [label, expected] of [
    ["新职位", "new"],
    ["已查看", "viewed"],
    ["已收藏", "saved"],
    ["已投递", "applied"],
    ["面试中", "interview"],
    ["已获 Offer", "offer"],
    ["Offer", "offer"],
    ["未通过", "rejected"],
    ["constructor", undefined],
    ["", undefined],
  ]) {
    zip.file(part, sheet.replace(">新职位</t>", `>${label}</t>`));
    const parsed = await readJobsXlsx(await zip.generateAsync({ type: "nodebuffer" }));
    assert.equal(parsed.rows, 1);
    assert.equal(parsed.records[0].id, undefined);
    assert.equal(parsed.records[0].status, expected, label);
    assert.equal(parsed.records[0].postedAt, "1904-01-01");
    assert.equal(parsed.records[0].url, "https://example.test/jobs/alias");
    const merged = mergeXlsxJobs([job("alias")], parsed, () => []);
    assert.equal(merged.summary.added, 0);
    assert.equal(merged.jobs[0].status, expected ?? "new");
  }
});

test("R20 #16 URL overrides conflicting ID and different file IDs sharing a canonical link count once", () => {
  const existing = [job("a", "viewed"), job("b", "saved")];
  const result = mergeXlsxJobs(
    existing,
    {
      rows: 4,
      records: [
        { id: "a", title: "Changed", url: existing[1].url, status: "interview", rowCount: 1 },
        {
          id: "foreign-b",
          title: "Same job",
          url: existing[1].url,
          status: "applied",
          rowCount: 1,
        },
        { id: "another-b", title: "Same job", url: existing[1].url, status: "offer", rowCount: 1 },
        { title: "Same job", url: existing[1].url, status: "rejected", rowCount: 1 },
      ],
    },
    () => [],
    now,
  );
  assert.deepEqual(result.summary, {
    adoptedRoles: [],
    unreadSheets: [],
    rows: 4,
    jobs: 1,
    updated: 1,
    keptApp: 0,
    added: 0,
    skipped: 0,
  });
  assert.equal(result.jobs[0].status, "viewed");
  assert.equal(result.jobs[0].title, existing[0].title);
  assert.equal(result.jobs[1].status, "rejected");
});
