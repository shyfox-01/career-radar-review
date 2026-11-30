import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { jobsToXlsx } from "../src/domain/xlsx.js";

const now = "2026-11-08T12:00:00Z";
const job = (id, extra = {}) => ({
  id,
  title: `Analyst ${id}`,
  company: "Example",
  market: "SG",
  employmentType: "internship",
  source: "LinkedIn",
  sourceId: "sg-linkedin",
  status: "new",
  url: `https://example.test/jobs/${id}`,
  ...extra,
});
async function exported(workspace) {
  const zip = await JSZip.loadAsync(await jobsToXlsx(workspace, { now }));
  const sheets = new Map();
  const ids = new Map();
  for (const [, name, id] of (await zip.file("xl/workbook.xml").async("string")).matchAll(
    /<sheet name="([^"]+)" sheetId="(\d+)"/g,
  )) {
    sheets.set(name, await zip.file(`xl/worksheets/sheet${id}.xml`).async("string"));
    ids.set(name, id);
  }
  return { zip, sheets, ids };
}
const rowFor = (sheet, id) =>
  [...sheet.matchAll(/<row\b[^>]*>.*?<\/row>/g)].find(([row]) => row.includes(`>${id}</t>`))?.[0];
const headers = (sheet) =>
  [...sheet.match(/<row r="2"[^>]*>(.*?)<\/row>/)[1].matchAll(/<t[^>]*>(.*?)<\/t>/g)].map(
    (m) => m[1],
  );

test("Excel starts with ranked type-specific application lists and explains points", async () => {
  const { sheets } = await exported({
    jobs: [
      job("two", { shortlist: { listed: true, rank: 2, points: 2, why: ["specific"] } }),
      job("folded", { shortlist: { listed: false, fold: "too_old" } }),
      job("one", {
        shortlist: { listed: true, rank: 1, points: 5, why: ["specific", "preferred_company"] },
      }),
      job("full", { employmentType: "full_time", shortlist: { listed: true, rank: 3, points: 1 } }),
      job("part", { employmentType: "part_time", shortlist: { listed: true, rank: 4, points: 1 } }),
      job("unknown", {
        employmentType: "unknown",
        shortlist: { listed: true, rank: 5, points: 0 },
      }),
    ],
  });
  assert.deepEqual(
    [...sheets.keys()],
    [
      "投递清单·实习",
      "投递清单·全职",
      "投递清单·兼职",
      "投递清单·类型待确认",
      "全部·实习",
      "全部·全职",
      "全部·兼职",
      "待复核",
      "类型待确认",
      "搜索覆盖",
      "详细信息",
    ],
  );
  const list = sheets.get("投递清单·实习");
  assert.ok(list.indexOf(">one</t>") < list.indexOf(">two</t>"));
  assert.doesNotMatch(list, />folded<|>full<|>part<|>unknown</);
  assert.match(list, /关注的公司/);
  assert.match(list, /<v>5<\/v>/);
  assert.deepEqual(headers(list), [
    "排名",
    "职位",
    "公司",
    "链接",
    "状态",
    "发布日期",
    "分数",
    "分数说明",
    "编号",
  ]);
});

test("Excel main sheets have offline notice, two frozen rows, widths, styled links and status dropdown", async () => {
  const { zip, sheets, ids } = await exported({
    jobs: [job("a", { shortlist: { listed: true, rank: 1, points: 5 } })],
  });
  for (const name of ["投递清单·实习", "全部·实习"]) {
    const xml = sheets.get(name);
    const shortlist = name.startsWith("投递");
    assert.match(xml, /<row r="1" ht="22".*?离线副本 · 导出于 2026-11-08 · .*?按链接合并去重）/);
    assert.ok(
      xml.includes(
        `<pane xSplit="${shortlist ? 2 : 1}" ySplit="2" topLeftCell="${shortlist ? "C" : "B"}3"`,
      ),
    );
    assert.ok(xml.includes(`<mergeCell ref="A1:${shortlist ? "H" : "G"}1"/>`));
    assert.ok(xml.includes(`<autoFilter ref="A2:${shortlist ? "I" : "H"}3"/>`));
    assert.ok(xml.includes(`sqref="${shortlist ? "E3:E3" : "D3:D3"}"`));
    assert.match(
      xml,
      /<formula1>"新职位,已查看,已收藏,已投递,面试中,已获 Offer,未通过"<\/formula1>/,
    );
    assert.match(xml, /s="3" t="inlineStr"><is><t[^>]*>在 LinkedIn 打开/);
    assert.match(xml, /s="5" t="inlineStr"><is><t[^>]*>a<\/t>/);
    const widths = [...xml.matchAll(/<col min="\d+" max="\d+" width="(\d+)"/g)].map((m) =>
      Number(m[1]),
    );
    assert.deepEqual(
      widths,
      shortlist ? [6, 60, 26, 15, 10, 11, 6, 46, 12] : [60, 26, 15, 10, 11, 9, 10, 12],
    );
    const rels = await zip
      .file(`xl/worksheets/_rels/sheet${ids.get(name)}.xml.rels`)
      .async("string");
    assert.match(rels, /Target="https:\/\/example.test\/jobs\/a"/);
  }
  const styles = await zip.file("xl/styles.xml").async("string");
  assert.match(styles, /<u\/><sz val="10"\/><color rgb="FF0563C1"\/>/);
  assert.match(styles, /<fgColor rgb="FFF8FAFC"/);
  assert.match(styles, /<sz val="9"\/><color rgb="FF6B7280"/);
  const formats = [
    ...styles.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/)[1].matchAll(/<xf\b.*?<\/xf>/g),
  ].map((m) => m[0]);
  assert.match(formats[3], /fontId="2"/);
  assert.doesNotMatch(formats[0], /wrapText/);
  assert.doesNotMatch(styles, /wrapText="1"/);
  // Excel paints a conditional solid fill black unless its colour is in bgColor.
  const differentialFills = [
    ...styles.match(/<dxfs[^>]*>(.*?)<\/dxfs>/)[1].matchAll(/<patternFill\b.*?<\/patternFill>/g),
  ].map((m) => m[0]);
  assert.ok(differentialFills.length >= 7);
  for (const fill of differentialFills) assert.match(fill, /<bgColor rgb="FF[0-9A-F]{6}"\/>/);
});

test("Excel separates markets only when multiple markets are exported", async () => {
  const listed = { listed: true, rank: 1, points: 2 };
  const single = await exported({ jobs: [job("sg", { shortlist: listed })] });
  assert.ok([...single.sheets.keys()].every((name) => !name.includes("新加坡")));
  assert.ok(!headers(single.sheets.get("投递清单·实习")).includes("地点"));
  const multi = await exported({
    jobs: [job("sg", { shortlist: listed }), job("hk", { market: "HK", shortlist: listed })],
  });
  assert.ok(multi.sheets.has("投递清单·新加坡·实习"));
  assert.ok(multi.sheets.has("全部·香港·实习"));
  for (const [name, xml] of multi.sheets) {
    assert.ok(name.length <= 31);
    assert.doesNotMatch(name, /[\[\]:*?/\\]/);
    if (name.startsWith("全部") || name.startsWith("投递"))
      assert.ok(!headers(xml).includes("地点"));
  }
  assert.doesNotMatch(multi.sheets.get("全部·新加坡·实习"), />hk<\/t>/);
});

test("Excel assigns every recommended job to exactly one type tab and keeps diagnostic evidence in details", async () => {
  const jobs = [
    job("listed-intern", { targetEmploymentType: "full_time" }),
    job("listed-full", { employmentType: "full_time" }),
    job("listed-part", { employmentType: "part_time" }),
    job("title-part", {
      title: "Assistant Part-Time",
      employmentType: "unknown",
      targetEmploymentType: "full_time",
    }),
    job("searched-full", { employmentType: "unknown", sourceTaskId: "full" }),
    job("searched-intern", { employmentType: "unknown", targetEmploymentType: "internship" }),
    job("mixed-tasks", { employmentType: "unknown", sourceTaskIds: ["full", "intern"] }),
    job("mixed-merged", {
      employmentType: "unknown",
      targetEmploymentTypes: ["full_time", "internship"],
    }),
    job("manual", { employmentType: "unknown" }),
    job("review", { reviewStatus: "needs_review", reviewReasons: ["critical_field_missing"] }),
  ];
  const { sheets } = await exported({
    jobs,
    searchPlan: [
      { id: "full", employmentType: "full_time" },
      { id: "intern", employmentType: "internship" },
    ],
  });
  const expected = [
    "全部·实习",
    "全部·全职",
    "全部·兼职",
    "全部·兼职",
    "全部·全职",
    "全部·实习",
    "类型待确认",
    "类型待确认",
    "类型待确认",
    "待复核",
  ];
  jobs.forEach((job, i) =>
    assert.deepEqual(
      [...sheets]
        .filter(([name, xml]) => name !== "详细信息" && rowFor(xml, job.id))
        .map(([name]) => name),
      [expected[i]],
    ),
  );
  const details = sheets.get("详细信息");
  assert.match(rowFor(details, "searched-full"), /仅依据搜索条件，请自行确认/);
  assert.match(rowFor(details, "listed-part"), /招聘信息标注/);
  assert.match(rowFor(details, "title-part"), />兼职<\/t>/);
  assert.match(rowFor(details, "mixed-tasks"), /实习和全职搜索中都有该职位，请自行确认/);
  assert.match(rowFor(details, "manual"), />未标注<\/t>/);
  assert.match(sheets.get("待复核"), /关键职位字段无法读取/);
  const empty = await exported({ jobs: [] });
  assert.deepEqual(
    [...empty.sheets.keys()],
    ["全部·实习", "全部·全职", "待复核", "类型待确认", "搜索覆盖", "详细信息"],
  );
});

test("Excel uses Chinese labels and keeps all fit levels, raw fields and AI evidence", async () => {
  const { sheets } = await exported({
    jobs: [
      job("a", {
        fitLevel: "strong",
        verification: "source_checked",
        fitReasons: ["title_role_evidence"],
        dataWarnings: ["source_company_normalized"],
        rawCompany: "Exampleexample.test",
        matchReasons: ["具备所需技能"],
        missingRequirements: ["经验需要确认"],
      }),
      job("b", { fitLevel: "broad", fitReasons: ["limited_role_evidence"] }),
      job("c", { fitLevel: "adjacent", fitReasons: ["description_skill_evidence"] }),
    ],
    sourceCheckpoints: { one: { pagesRead: 2, uniqueJobs: 40, stopReason: "page_limit" } },
  });
  for (const xml of sheets.values())
    assert.doesNotMatch(
      xml,
      />[^<]*(?:\bnew\b|\binternship\b|full_time|source_checked|\bstrong\b|\badjacent\b|\bbroad\b|source_company_normalized|page_limit)[^<]*<\/t>/,
    );
  assert.match(sheets.get("全部·实习"), /强匹配/);
  assert.match(sheets.get("全部·实习"), /较匹配/);
  assert.match(sheets.get("全部·实习"), /可尝试/);
  assert.doesNotMatch(sheets.get("待复核"), />Analyst [abc]</);
  const details = sheets.get("详细信息");
  for (const text of [
    "AI 匹配理由",
    "AI 欠缺条件",
    "具备所需技能",
    "经验需要确认",
    "Exampleexample.test",
    "公司名已按网站原文整理",
    "来源已核验",
  ])
    assert.ok(details.includes(text), text);
  assert.match(details, /<autoFilter ref="A2:T5"/);
  assert.doesNotMatch(details, /<hyperlinks>/);
  assert.match(sheets.get("搜索覆盖"), /达到本批上限，可继续/);
  assert.match(sheets.get("搜索覆盖"), /未完成或未核实/);
});

test("Excel all mode orders fit, score and posting age and derives stable dates", async () => {
  const { sheets } = await exported({
    jobs: [
      job("low", { fitLevel: "broad", shortlistPoints: 99 }),
      job("older", {
        fitLevel: "strong",
        shortlistPoints: 3,
        postedText: "3 days ago",
        postedTextAt: "2026-11-06T12:00:00Z",
      }),
      job("fresh", { fitLevel: "strong", shortlistPoints: 3, postedAt: "2026-11-07" }),
      job("high", { fitLevel: "strong", shortlistPoints: 5 }),
    ],
  });
  const xml = sheets.get("全部·实习");
  const positions = ["high", "fresh", "older", "low"].map((id) => xml.indexOf(`>${id}</t>`));
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
  );
  assert.match(rowFor(xml, "older"), />2026-11-03<\/t>/);
  assert.match(rowFor(xml, "fresh"), />2026-11-07<\/t>/);
  assert.match(rowFor(xml, "high"), /r="E3"[^>]*><is><t[^>]*><\/t>/);
});

test("Excel formula prefixes stay inline literals and unsafe links are not hyperlinks", async () => {
  const { zip, sheets, ids } = await exported({
    jobs: ['=HYPERLINK("evil")', "+cmd", "-cmd", "@cmd"].map((title, i) =>
      job(`x${i}`, {
        title,
        company: "A & B",
        source: "",
        sourceId: "",
        url: i ? `https://example.test/${i}` : "javascript:alert(1)",
      }),
    ),
  });
  const xml = sheets.get("全部·实习");
  assert.match(xml, /=HYPERLINK\(&quot;evil&quot;\)/);
  assert.match(xml, /A &amp; B/);
  assert.match(xml, />打开<\/t>/);
  assert.doesNotMatch(xml, /<f[ >]/);
  const rels = await zip
    .file(`xl/worksheets/_rels/sheet${ids.get("全部·实习")}.xml.rels`)
    .async("string");
  assert.doesNotMatch(rels, /javascript:/);
});

test("R20 #1 #8 #19 link labels follow catalog names and only usable bounded URLs get styling", async () => {
  const urls = [
    "",
    "javascript:alert(1)",
    "https://user:pass@example.test/a",
    "https://example.test/" + "a".repeat(2100),
    "https://example.test/" + "中".repeat(240),
  ];
  const { sheets, zip, ids } = await exported({
    jobs: [
      ...urls.map((url, i) => job(`bad${i}`, { url })),
      job("catalog"),
      job("manual", { sourceId: "", source: "手动添加" }),
      job("unknown", { sourceId: "missing", source: "Unlisted Site" }),
      job("boundary", { url: "https://example.test/".padEnd(2079, "a") }),
    ],
  });
  const sheet = sheets.get("全部·实习");
  for (let i = 0; i < urls.length; i++) {
    assert.match(rowFor(sheet, `bad${i}`), /s="0"[^>]*><is><t[^>]*>无可用链接/);
    assert.doesNotMatch(rowFor(sheet, `bad${i}`), /s="3"/);
  }
  assert.match(rowFor(sheet, "catalog"), />在 LinkedIn 打开</);
  for (const id of ["manual", "unknown"]) assert.match(rowFor(sheet, id), />打开</);
  assert.match(rowFor(sheet, "boundary"), /s="3"/);
  const rels = await zip
    .file(`xl/worksheets/_rels/sheet${ids.get("全部·实习")}.xml.rels`)
    .async("string");
  assert.equal([...rels.matchAll(/<Relationship /g)].length, 4);
  assert.ok(sheets.get("详细信息").includes(urls[3]));
});

test("R20 #2 #7 export and estimated posting dates use local UTC+8 calendar at 07:30", async () => {
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    const morning = "2026-11-09T07:30:00+08:00";
    const zip = await JSZip.loadAsync(
      await jobsToXlsx(
        { jobs: [job("morning", { postedText: "1 day ago", postedTextAt: morning })] },
        { now: morning },
      ),
    );
    const sheet = await zip.file("xl/worksheets/sheet1.xml").async("string");
    assert.match(sheet, /导出于 2026-11-09/);
    assert.match(rowFor(sheet, "morning"), />2026-11-08</);
    const exactZip = await JSZip.loadAsync(
      await jobsToXlsx(
        {
          jobs: [
            job("exact", { postedAt: "2026-11-05T18:00:00+08:00" }),
            job("absolute-text", { postedText: "2026年11月5日" }),
            job("midnight", { postedText: "today", postedTextAt: "2026-11-08T23:30:00+08:00" }),
            job("today", { postedText: "today", postedTextAt: "2026-11-09T07:00:00+08:00" }),
          ],
        },
        { now: morning },
      ),
    );
    const exactSheet = await exactZip.file("xl/worksheets/sheet1.xml").async("string");
    assert.match(rowFor(exactSheet, "exact"), />2026-11-05</);
    assert.match(rowFor(exactSheet, "absolute-text"), />2026-11-05</);
    assert.match(rowFor(exactSheet, "midnight"), />2026-11-08</);
    assert.match(rowFor(exactSheet, "today"), />2026-11-09</);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("R20 #6 #20 market inference respects precedence and unknown codes never duplicate sheets", async () => {
  const single = await exported({
    jobs: [
      job("sg"),
      job("manual", { market: undefined, sourceId: undefined }),
      job("bad", { market: "MY", sourceId: undefined }),
    ],
  });
  assert.ok(single.sheets.has("全部·实习"));
  assert.match(single.sheets.get("全部·实习"), />manual</);
  const multi = await exported({
    jobs: [
      job("explicit", { market: "CN", sourceId: "hk-linkedin" }),
      job("source", { market: undefined, sourceId: "hk-linkedin", sourceTaskId: "sg" }),
      job("task", { market: undefined, sourceId: undefined, source: "manual", sourceTaskId: "sg" }),
      job("unknown1", { market: "MY", sourceId: undefined }),
      job("unknown2", { market: "US", sourceId: undefined }),
    ],
    searchPlan: [
      { id: "sg", market: "SG" },
      { id: "hk", market: "HK" },
    ],
  });
  assert.match(multi.sheets.get("全部·大陆·实习"), />explicit</);
  assert.match(multi.sheets.get("全部·香港·实习"), />source</);
  assert.match(multi.sheets.get("全部·新加坡·实习"), />task</);
  assert.match(multi.sheets.get("全部·地区待确认·实习"), />unknown1<.*>unknown2</);
  const workbook = await multi.zip.file("xl/workbook.xml").async("string");
  assert.equal([...workbook.matchAll(/<sheet /g)].length, multi.sheets.size);
});

test("R20 #9 multi-market search coverage labels retain task region in a single-job-market export", async () => {
  const { sheets } = await exported({
    jobs: [job("sg")],
    searchPlan: [
      {
        id: "sg",
        sourceId: "sg-linkedin",
        market: "SG",
        roleTitle: "Data Analyst",
        employmentType: "internship",
      },
      {
        id: "hk",
        sourceId: "hk-linkedin",
        market: "HK",
        roleTitle: "Data Analyst",
        employmentType: "internship",
      },
    ],
  });
  assert.match(sheets.get("搜索覆盖"), /LinkedIn · 香港 · Data Analyst · 实习/);
  assert.match(sheets.get("搜索覆盖"), /LinkedIn · 新加坡 · Data Analyst · 实习/);
});

test("R20 #11 export strips XML forbidden codepoints and lone surrogates while retaining supplementary characters", async () => {
  const { sheets } = await exported({
    jobs: [
      job("xml", { title: "A\u0000\u000b\ufffe\uffff\ud800B\udfff😀\t\n\r" }),
      job("cut", { title: "x".repeat(32766) + "😀" }),
    ],
  });
  for (const sheet of sheets.values()) {
    assert.doesNotMatch(
      sheet,
      /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u,
    );
    assert.doesNotMatch(sheet, /\ufffd/);
  }
  assert.match(sheets.get("全部·实习"), /AB😀/);
});

test("R20 #18 export label tables never resolve prototype properties", async () => {
  const { sheets } = await exported({
    jobs: [
      job("prototype", {
        status: "__proto__",
        displayType: "constructor",
        fitLevel: "toString",
        fitReasons: ["__proto__", "constructor"],
        reviewStatus: "needs_review",
      }),
    ],
  });
  const details = sheets.get("详细信息");
  assert.match(details, />未标注</);
  assert.match(details, />待确认；待确认</);
  for (const xml of sheets.values()) assert.doesNotMatch(xml, /function |\[object Object\]/);
  assert.match(sheets.get("待复核"), />新职位</);
});

test("Excel shows each job's city and pay next to its place, as the list does", async () => {
  const { sheets } = await exported({
    jobs: [
      job("sh", { market: "CN", location: "上海-浦东新区", salary: "15-25K·13薪", source: "" }),
      job("ks", { market: "CN", location: "昆山", salary: "面议", source: "" }),
      job("remote", { market: "CN", location: "全国", salary: "", source: "" }),
      job("odd", { market: "CN", location: "某开发区", salary: "\uE031-\uE032K", source: "" }),
      job("sg", { location: "Central, Singapore", salary: "$3,200 – $4,800 per month" }),
    ],
  });
  for (const [name, xml] of sheets) {
    if (!name.includes("详细信息") && !name.startsWith("类型待确认") && !name.startsWith("待复核"))
      continue;
    const header = headers(xml);
    assert.deepEqual(header.slice(header.indexOf("地点"), header.indexOf("地点") + 3), [
      "地点",
      "城市",
      "工资",
    ]);
  }
  const details = [...sheets].filter(([name]) => name.includes("详细信息"));
  const cells = (id) => {
    for (const [, xml] of details) {
      const row = rowFor(xml, id);
      if (!row) continue;
      const header = headers(xml);
      const values = [...row.matchAll(/<t[^>]*>(.*?)<\/t>/g)].map((m) => m[1]);
      const at = header.indexOf("城市");
      return values.slice(at, at + 2);
    }
  };
  assert.deepEqual(cells("sh"), ["上海", "15-25K·13薪"]);
  assert.deepEqual(cells("ks"), ["苏州", "面议"]);
  assert.deepEqual(cells("remote"), ["全国", ""]);
  // An unread place is marked, and pay drawn in a site's private font is left out.
  assert.deepEqual(cells("odd"), ["城市未识别", ""]);
  assert.deepEqual(cells("sg"), ["Central, Singapore", "$3,200 – $4,800 per month"]);
});
