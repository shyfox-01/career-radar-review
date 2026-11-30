import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  MAX_SCROLL_ROUNDS,
  createPortalAdapter,
  normalizeSeekCompany,
  portalSnapshotScript,
  splitTitleLocation,
} from "../src/sources/adapters/portal.js";
import { PORTAL_PROFILES } from "../src/sources/adapters/portal-profiles.js";
import { getSourceById } from "../src/sources/catalog.js";
test("every configured snapshot is valid JavaScript", () => {
  for (const p of Object.values(PORTAL_PROFILES))
    assert.doesNotThrow(() => new Function(`return ${portalSnapshotScript(p)}`));
});

test("SEEK company cleanup preserves raw evidence and removes proven display pollution", () => {
  assert.deepEqual(normalizeSeekCompany("NTUC Healthhyperscal.com"), {
    company: "NTUC Health",
    rawCompany: "NTUC Healthhyperscal.com",
    warning: "source_company_normalized",
  });
  assert.deepEqual(normalizeSeekCompany("Strides Digitalstridesdigital.com.sg"), {
    company: "Strides Digital",
    rawCompany: "Strides Digitalstridesdigital.com.sg",
    warning: "source_company_normalized",
  });
  assert.deepEqual(normalizeSeekCompany("Dun & Bradstreet Singapore Pte Ltddnb.com.sg"), {
    company: "Dun & Bradstreet Singapore Pte Ltd",
    rawCompany: "Dun & Bradstreet Singapore Pte Ltddnb.com.sg",
    warning: "source_company_normalized",
  });
  assert.deepEqual(
    normalizeSeekCompany("Pierre Fabre Singapore Pte Ltd pierre-fabrepierre-fabre.com"),
    {
      company: "Pierre Fabre Singapore Pte Ltd",
      rawCompany: "Pierre Fabre Singapore Pte Ltd pierre-fabrepierre-fabre.com",
      warning: "source_company_normalized",
    },
  );
  assert.deepEqual(normalizeSeekCompany("Internship"), {
    company: "",
    rawCompany: "Internship",
    warning: "source_company_unresolved",
  });
  const cssName = "Singapore, SG #job-location.job-location-inline { display: inline; }";
  assert.deepEqual(normalizeSeekCompany(cssName), {
    company: "",
    rawCompany: cssName,
    warning: "source_company_unresolved",
  });
  assert.deepEqual(normalizeSeekCompany("Phillip Securities Pte Ltd"), {
    company: "Phillip Securities Pte Ltd",
    rawCompany: "Phillip Securities Pte Ltd",
    warning: null,
  });
});

test("JobStreet snapshot captures the visible summary and classifications", () => {
  const element = (text, href = "") => ({
    textContent: text,
    innerText: text,
    href,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const values = {
    'a[data-automation="jobTitle"], a[href*="/job/"]': element(
      "Data Analytics Intern",
      "https://sg.jobstreet.com/job/123",
    ),
    '[data-automation="jobTitle"], h3': element("Data Analytics Intern"),
    '[data-automation="jobCompany"], [data-automation="jobAdvertiser"]': element("Example Pte Ltd"),
    '[data-automation="jobLocation"]': element("Singapore"),
    '[data-automation="jobShortDescription"]': element(
      "Build SQL pipelines and analytics dashboards.",
    ),
    '[data-automation="jobClassification"]': element("(Information & Communication Technology)"),
    '[data-automation="jobSubClassification"]': element("Business/Systems Analysts"),
  };
  const card = {
    matches: () => false,
    closest: () => null,
    querySelector: (s) => values[s] ?? null,
    querySelectorAll: () => [],
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: (s) => (s === PORTAL_PROFILES["sg-jobstreet"].card ? [card] : []),
  };
  const context = {
    document,
    location: {
      href: "https://sg.jobstreet.com/data-analyst-jobs",
      pathname: "/data-analyst-jobs",
    },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(
    portalSnapshotScript(PORTAL_PROFILES["sg-jobstreet"]),
    context,
  );
  assert.equal(snapshot.cards[0].description, "Build SQL pipelines and analytics dashboards.");
  assert.equal(snapshot.cards[0].classification, "(Information & Communication Technology)");
  assert.equal(snapshot.cards[0].subClassification, "Business/Systems Analysts");
});

test("JobStreet snapshot reads the result count the page writes for a person", () => {
  const node = (value, parent) => ({ nodeValue: value, parentElement: parent });
  const count = { textContent: "145 jobs", parentElement: null };
  const card = {
    textContent: "WORK, TRAVEL, GROW! New jobs for you every week",
    parentElement: null,
  };
  const texts = [
    node("Travel Consultant full time", { textContent: "Travel Consultant full time" }),
    node("New jobs", card),
    node("145", count),
    node(" jobs", count),
  ];
  const snapshotWith = (nodes) => {
    let index = 0;
    const document = {
      body: {},
      querySelector: () => null,
      querySelectorAll: () => [],
      createTreeWalker: () => ({ nextNode: () => nodes[index++] ?? null }),
    };
    return vm.runInNewContext(portalSnapshotScript(PORTAL_PROFILES["sg-jobstreet"]), {
      document,
      location: { href: "https://sg.jobstreet.com/x-jobs?page=5", pathname: "/x-jobs" },
      innerWidth: 1200,
      innerHeight: 800,
      URL,
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    });
  };
  assert.equal(snapshotWith(texts).total, 145);
  const thousands = { textContent: "1,204 jobs", parentElement: null };
  assert.equal(snapshotWith([node("1,204 jobs", thousands)]).total, 1204);
  // A heading or card that merely mentions jobs is not a count.
  assert.equal(snapshotWith(texts.slice(0, 2)).total, null);
});

test("JobStreet's last page is the one where the stated count has been read", async () => {
  const source = getSourceById("sg-jobstreet");
  const plain = [["a", "b"], ["c", "d"], ["e"]];
  const run = async ({ total, nextOnLast = false, pages = plain }) => {
    const adapter = createPortalAdapter("sg-jobstreet", { pause: async () => {} });
    let page = 0;
    const driver = {
      navigate: async (url) => {
        page = Number(new URL(url).searchParams.get("page") ?? 1) - 1;
      },
      waitForReady: async () => {},
      snapshot: async () => ({
        url: `https://sg.jobstreet.com/travel-jobs?page=${page + 1}`,
        cards: pages[page].map((id) => ({
          title: `Travel Consultant ${id}`,
          company: "Example Travel",
          url: `https://sg.jobstreet.com/job/${id}`,
        })),
        total,
        nextUrl:
          page < pages.length - 1 || nextOnLast
            ? `https://sg.jobstreet.com/travel-jobs?page=${page + 2}`
            : null,
      }),
    };
    const task = {
      id: "travel",
      sourceId: source.id,
      searchUrl: "https://sg.jobstreet.com/travel-jobs",
      market: "SG",
      employmentType: "full_time",
    };
    return adapter.discover({ source, task, driver, maxPages: 3 });
  };
  const counted = await run({ total: 5 });
  assert.equal(counted.scan.complete, true);
  assert.equal(counted.scan.stopReason, "last_page");
  assert.equal(counted.jobs.length, 5);
  // Fewer read than the site states: the end is not confirmed, the search can resume.
  const short = await run({ total: 6 });
  assert.equal(short.scan.complete, false);
  assert.equal(short.scan.stopReason, "pagination_unavailable");
  // Without a count nothing changes.
  const uncounted = await run({ total: null });
  assert.equal(uncounted.scan.stopReason, "pagination_unavailable");
  // A promoted job shown again on a later page fills a counted slot: 6 slots, 5 jobs.
  const promoted = await run({
    total: 6,
    pages: [
      ["a", "b"],
      ["c", "d"],
      ["e", "a"],
    ],
  });
  assert.equal(promoted.scan.stopReason, "last_page");
  assert.equal(promoted.jobs.length, 5);
  // A working next link is followed even when the count is already reached.
  const linked = await run({ total: 5, nextOnLast: true });
  assert.equal(linked.scan.complete, false);
  assert.equal(linked.scan.stopReason, "page_limit");
});

test("Liepin snapshot reads its current camelCase job cards", () => {
  const p = PORTAL_PROFILES["cn-liepin"];
  const element = (text, href = "") => ({
    textContent: text,
    innerText: text,
    href,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const values = {
    [p.link]: element("信贷数据分析岗", "https://www.liepin.com/job/1983911885.shtml"),
    [p.title]: element("信贷数据分析岗"),
    [p.company]: element("示例银行股份有限公司"),
    [p.location]: element("深圳"),
  };
  const card = {
    matches: () => false,
    closest: () => null,
    querySelector: (s) => values[s] ?? null,
    querySelectorAll: () => [],
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: (s) => (s === p.card ? [card] : []),
  };
  const context = {
    document,
    location: { href: "https://www.liepin.com/zhaopin/?key=x", pathname: "/zhaopin/" },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(portalSnapshotScript(p), context);
  assert.match(p.card, /\.jobCardPcContainer/);
  assert.deepEqual(
    [snapshot.cards[0].title, snapshot.cards[0].company, snapshot.cards[0].location],
    ["信贷数据分析岗", "示例银行股份有限公司", "深圳"],
  );
});

test("Indeed page-two sign-in redirect is reported as a login gate the window can reach", () => {
  const document = { querySelector: () => null, querySelectorAll: () => [] };
  const context = {
    document,
    location: {
      href: "https://secure.indeed.com/auth?co=SG&branding=page-two-signin",
      pathname: "/auth",
    },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(portalSnapshotScript(PORTAL_PROFILES["sg-indeed"]), context);
  assert.equal(snapshot.login, true);
  assert.ok(createPortalAdapter("sg-indeed").navigationHosts.includes("secure.indeed.com"));
  assert.ok(createPortalAdapter("hk-indeed").navigationHosts.includes("secure.indeed.com"));
  assert.ok(!createPortalAdapter("sg-jobstreet").navigationHosts.includes("secure.indeed.com"));
});

test("an offscreen transparent captcha remnant is not an active challenge", () => {
  const body = {
    tagName: "BODY",
    parentElement: null,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1200,
      bottom: 800,
      width: 1200,
      height: 800,
    }),
  };
  const wrapper = {
    tagName: "DIV",
    id: "tcaptcha_transform_dy",
    className: "",
    parentElement: body,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      x: 0,
      y: -1000000,
      left: 0,
      top: -1000000,
      right: 300,
      bottom: -999850,
      width: 300,
      height: 150,
    }),
  };
  const iframe = {
    tagName: "IFRAME",
    id: "tcaptcha_iframe_dy",
    className: "",
    parentElement: wrapper,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      x: 0,
      y: -1000000,
      left: 0,
      top: -1000000,
      right: 300,
      bottom: -999850,
      width: 300,
      height: 150,
    }),
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => (selector.includes('iframe[src*="captcha"]') ? [iframe] : []),
  };
  const context = {
    document,
    location: { href: "https://www.shixiseng.com/interns", pathname: "/interns" },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: (element) => ({
      display: "block",
      visibility: "visible",
      opacity: element === wrapper ? "0" : "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(
    portalSnapshotScript(PORTAL_PROFILES["cn-shixiseng"]),
    context,
  );
  assert.equal(snapshot.challenge, false);
});

test("Shixiseng snapshot reads the company from its current public job card", () => {
  const element = (text, href = "") => ({
    textContent: text,
    innerText: text,
    href,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const title = element("数据分析", "https://www.shixiseng.com/intern/inn_public");
  const company = element("示例公司", "javascript:;");
  const city = element("北京");
  const next = {
    disabled: false,
    getAttribute: (name) => (name === "aria-disabled" ? null : name === "href" ? null : null),
    closest: () => null,
  };
  const card = {
    matches: () => false,
    closest: () => null,
    querySelector: (selector) =>
      selector === 'a[href*="/intern/"]' || selector === ".title, .intern-name"
        ? title
        : selector === "a.title.ellipsis:not(.font)"
          ? company
          : selector === ".city, .city-name"
            ? city
            : null,
    querySelectorAll: () => [],
  };
  const document = {
    querySelector: (selector) => (selector.includes(".btn-next") ? next : null),
    querySelectorAll: (selector) => (selector === ".intern-wrap, .intern-detail" ? [card] : []),
  };
  const context = {
    document,
    location: { href: "https://www.shixiseng.com/interns", pathname: "/interns" },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(
    portalSnapshotScript(PORTAL_PROFILES["cn-shixiseng"]),
    context,
  );
  assert.equal(snapshot.cards.length, 1);
  assert.equal(snapshot.cards[0].company, "示例公司");
  assert.equal(snapshot.nextButton, true);
});

test("Zhaopin snapshot reads the public title and URL from its current Vue job card", () => {
  const company = { textContent: "示例药业" };
  const location = { textContent: "北京 海淀" };
  const card = {
    __vueParentComponent: {
      props: {
        job: {
          name: "数据分析师",
          companyName: "示例药业",
          workCity: "北京",
          positionURL: "http://www.zhaopin.com/jobdetail/CC123J1.htm",
        },
      },
    },
    matches: () => false,
    closest: () => null,
    querySelector: (selector) =>
      selector.includes("job-card__title")
        ? { textContent: "" }
        : selector.includes("job-card__company-name")
          ? company
          : selector.includes("job-card__location")
            ? location
            : null,
    querySelectorAll: () => [],
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => (selector === ".job-card" ? [card] : []),
  };
  const context = {
    document,
    location: { href: "https://www.zhaopin.com/jobs", pathname: "/jobs" },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(portalSnapshotScript(PORTAL_PROFILES["cn-zhaopin"]), context);
  assert.equal(snapshot.cards.length, 1);
  assert.equal(snapshot.cards[0].title, "数据分析师");
  assert.equal(snapshot.cards[0].url, "https://www.zhaopin.com/jobdetail/CC123J1.htm");
});

test("Lagou snapshot maps its current React result data onto the visible job card", () => {
  const card = {
    matches: () => false,
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  card.__reactInternalInstance$test = {
    memoizedProps: {
      content: {
        positionResult: {
          result: [
            {
              positionId: 11142767,
              positionName: "高级数据分析师",
              companyShortName: "示例科技",
              city: "上海",
              jobNature: "全职",
            },
          ],
        },
      },
    },
    return: null,
  };
  const document = {
    querySelector: (selector) => (selector.includes('[class*="item__"]') ? card : null),
    querySelectorAll: (selector) => (selector.includes('[class*="item__"]') ? [card] : []),
  };
  const context = {
    document,
    location: { href: "https://www.lagou.com/wn/jobs?kd=data", pathname: "/wn/jobs" },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  };
  const snapshot = vm.runInNewContext(portalSnapshotScript(PORTAL_PROFILES["cn-lagou"]), context);
  assert.equal(snapshot.cards.length, 1);
  assert.equal(snapshot.cards[0].title, "高级数据分析师");
  assert.equal(snapshot.cards[0].company, "示例科技");
  assert.equal(snapshot.cards[0].url, "https://www.lagou.com/wn/jobs/11142767.html");
});
test("a source can read publicly visible cards without pretending the user authenticated", async () => {
  const adapter = createPortalAdapter("sg-jobstreet");
  const source = getSourceById("sg-jobstreet");
  const result = await adapter.probe({
    source,
    driver: {
      navigate: async () => {},
      waitForReady: async () => {},
      snapshot: async () => ({
        cards: [{ title: "Analyst", company: "Example", url: "https://sg.jobstreet.com/job/123" }],
        challenge: false,
        login: false,
        endConfirmed: true,
      }),
    },
  });
  assert.equal(result.authentication, "not_required");
  assert.equal(result.extraction, "ready");
});
test("captcha and missing card fields never count as a successful connection", async () => {
  const adapter = createPortalAdapter("cn-zhipin", { pause: async () => {} });
  const source = getSourceById("cn-zhipin");
  const driver = {
    navigate: async () => {},
    waitForReady: async () => {},
    snapshot: async () => ({ cards: [], challenge: true }),
  };
  assert.equal((await adapter.probe({ source, driver })).authentication, "challenge");
  driver.snapshot = async () => ({ cards: [], login: true });
  assert.equal((await adapter.probe({ source, driver })).authentication, "signed_out");
});
test("button pagination waits for changed cards and resumes the saved page", async () => {
  const source = getSourceById("cn-zhipin"),
    adapter = createPortalAdapter("cn-zhipin", { pause: async () => {} });
  let page = 1,
    clicks = 0;
  const snapshot = () => ({
    cards: [
      {
        title: `Analyst ${page}`,
        company: "Example",
        url: `https://www.zhipin.com/job_detail/${page}.html`,
      },
    ],
    nextButton: page < 3,
    endConfirmed: page === 3,
  });
  const driver = {
    navigate: async () => {
      page = 1;
    },
    waitForReady: async () => {},
    snapshot: async () => snapshot(),
    act: async (script) => {
      if (script.includes("b.click()")) {
        page++;
        clicks++;
        return true;
      }
      return { atEnd: true };
    },
  };
  const task = {
    id: "one",
    sourceId: source.id,
    searchUrl: source.searchUrl("数据分析"),
    market: "CN",
    employmentType: "full_time",
  };
  const first = await adapter.discover({ source, task, driver, maxPages: 1 });
  assert.equal(first.scan.complete, false);
  assert.match(first.scan.nextUrl, /#career-radar-page=2$/);
  const second = await adapter.discover({
    source,
    task: { ...task, resumeUrl: first.scan.nextUrl },
    driver,
    maxPages: 5,
  });
  assert.equal(second.scan.complete, true);
  assert.deepEqual(
    second.jobs.map((j) => j.title),
    ["Analyst 2", "Analyst 3"],
  );
  assert.equal(clicks, 2);
});
test("iES submits the requested keyword and retains an employer-unnamed public listing", async () => {
  const source = getSourceById("hk-ies"),
    adapter = createPortalAdapter("hk-ies", { pause: async () => {} });
  let submitted = false;
  const navigations = [];
  const driver = {
    navigate: async (url) => {
      navigations.push(url);
    },
    waitForReady: async () => {},
    act: async (script) => {
      if (script.includes("requestSubmit")) {
        assert.ok(script.includes("Data Analyst"));
        submitted = true;
        return true;
      }
      if (script.includes("joblist"))
        return "https://www2.jobs.gov.hk/0/en/jobseeker/jobsearch/joblist/?direct=False";
      return { atEnd: true };
    },
    snapshot: async () => ({
      url: "https://www2.jobs.gov.hk/0/en/jobseeker/jobsearch/joblist/",
      cards: submitted
        ? [
            {
              title: "Data Analyst",
              company: "",
              url: "https://www2.jobs.gov.hk/0/en/jobseeker/jobCard/?order=public-id",
            },
          ]
        : [],
      endConfirmed: true,
    }),
  };
  const result = await adapter.discover({
    source,
    driver,
    task: {
      id: "ies",
      sourceId: "hk-ies",
      query: "Data Analyst",
      searchUrl: source.searchUrl("Data Analyst"),
      market: "HK",
    },
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].company, "");
  assert.equal(result.scan.complete, true);
  assert.equal(
    navigations.at(-1),
    "https://www2.jobs.gov.hk/0/en/jobseeker/jobsearch/joblist/?direct=False",
  );
});
test("infinite-scroll continuation reuses the same loaded query instead of restarting at its first cards", async () => {
  const source = getSourceById("cn-zhipin"),
    adapter = createPortalAdapter("cn-zhipin", { pause: async () => {} }),
    url = source.searchUrl("数据分析");
  const feedLength = MAX_SCROLL_ROUNDS + 10;
  let scroll = 0,
    navigations = 0;
  const driver = {
    navigate: async () => {
      scroll = 0;
      navigations++;
    },
    waitForReady: async () => {},
    snapshot: async () => ({
      url,
      cards: [
        {
          title: `Analyst ${scroll}`,
          company: "Synthetic",
          url: `https://www.zhipin.com/job_detail/${scroll}.html`,
        },
      ],
      endConfirmed: scroll >= feedLength,
    }),
    act: async () => {
      if (scroll < feedLength) scroll++;
      return { atEnd: scroll >= feedLength };
    },
  };
  const task = { id: "scroll", sourceId: source.id, searchUrl: url, market: "CN" };
  const first = await adapter.discover({ driver, source, task });
  assert.equal(first.scan.stopReason, "scroll_limit");
  assert.equal(first.scan.complete, false);
  const second = await adapter.discover({
    driver,
    source,
    task: { ...task, resumeUrl: first.scan.nextUrl },
  });
  assert.equal(navigations, 1);
  assert.equal(second.scan.complete, true);
  assert.ok(second.jobs.some((j) => j.title === `Analyst ${feedLength}`));
});
test("a feed that appends its next batch a few rounds after reaching the end is still read", async () => {
  const source = getSourceById("cn-zhaopin"),
    adapter = createPortalAdapter("cn-zhaopin", { pause: async () => {} }),
    url = source.searchUrl("数据分析");
  let rounds = 0;
  // The second batch appears five rounds after the first scroll reached the end.
  const cards = () =>
    Array.from({ length: rounds >= 5 ? 40 : 20 }, (_, n) => ({
      title: `Analyst ${n}`,
      company: "Synthetic",
      url: `https://www.zhaopin.com/jobdetail/${n}.htm`,
    }));
  const driver = {
    navigate: async () => {},
    waitForReady: async () => {},
    snapshot: async () => ({ url, cards: cards() }),
    act: async () => {
      rounds++;
      return { atEnd: true };
    },
  };
  const result = await adapter.discover({
    driver,
    source,
    task: { id: "late-batch", sourceId: source.id, searchUrl: url, market: "CN" },
    maxPages: 1,
  });
  assert.equal(result.jobs.length, 40);
});
test("public tracking parameters do not turn one job into duplicates on refresh", async () => {
  for (const sourceId of ["cn-nowcoder", "cn-liepin"]) {
    const source = getSourceById(sourceId),
      adapter = createPortalAdapter(sourceId, { pause: async () => {} });
    const base =
      sourceId === "cn-nowcoder"
        ? "https://www.nowcoder.com/jobs/detail/123"
        : "https://www.liepin.com/job/123.shtml";
    const driver = {
      navigate: async () => {},
      waitForReady: async () => {},
      snapshot: async () => ({
        url: source.searchUrl("Data"),
        cards: [1, 2].map((n) => ({
          title: "Data Analyst",
          company: "Synthetic",
          url: `${base}?logid=run${n}&pgRef=page${n}`,
        })),
        endConfirmed: true,
      }),
    };
    const result = await adapter.discover({
      driver,
      source,
      task: { id: sourceId, sourceId, searchUrl: source.searchUrl("Data") },
    });
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].url, base);
  }
});
test("iES last-page link takes precedence over a decorative next-page link", async () => {
  const source = getSourceById("hk-ies"),
    adapter = createPortalAdapter("hk-ies", { pause: async () => {} });
  const list = "https://www1.jobs.gov.hk/0/en/jobseeker/jobsearch/joblist/";
  const driver = {
    navigate: async () => {},
    waitForReady: async () => {},
    act: async (script) =>
      script.includes("requestSubmit") ? true : script.includes("joblist") ? list : { atEnd: true },
    snapshot: async () => ({
      url: list,
      cards: [
        {
          title: "Analyst",
          company: "",
          url: "https://www1.jobs.gov.hk/0/en/jobseeker/jobCard/?order=id",
        },
      ],
      nextButton: true,
      lastPageUrl: list + "?page=1",
      endConfirmed: false,
    }),
  };
  const result = await adapter.discover({
    driver,
    source,
    task: {
      id: "ies",
      sourceId: "hk-ies",
      query: "Data Analyst",
      searchUrl: source.searchUrl("Data Analyst"),
    },
  });
  assert.equal(result.scan.complete, true);
  assert.equal(result.scan.pagesRead, 1);
  assert.equal(result.scan.nextUrl, null);
});
test("a saved URL cannot reuse an unrelated browser page with extra pagination parameters", async () => {
  const source = getSourceById("cn-zhipin"),
    adapter = createPortalAdapter("cn-zhipin", { pause: async () => {} }),
    url = source.searchUrl("Analyst");
  let actual = url + "&page=7",
    navigations = 0;
  const driver = {
    navigate: async (target) => {
      actual = target;
      navigations++;
    },
    waitForReady: async () => {},
    snapshot: async () => ({
      url: actual,
      cards: [
        {
          title: actual.includes("page=7") ? "Skipped ahead" : "First result",
          company: "Synthetic",
          url: "https://www.zhipin.com/job_detail/123.html",
        },
      ],
      endConfirmed: true,
    }),
    act: async () => ({ atEnd: true }),
  };
  const result = await adapter.discover({
    driver,
    source,
    task: { id: "unowned", sourceId: source.id, searchUrl: url, resumeUrl: url },
  });
  assert.equal(navigations, 1);
  assert.equal(result.jobs[0].title, "First result");
});

test("an owned scroll checkpoint is rejected after the browser changes page or the task changes", async () => {
  for (const changed of ["page", "task"]) {
    const source = getSourceById("cn-zhipin"),
      adapter = createPortalAdapter("cn-zhipin", { pause: async () => {} }),
      url = source.searchUrl("Analyst");
    let actual = url,
      scroll = 0,
      navigations = 0;
    const driver = {
      navigate: async (target) => {
        actual = target;
        scroll = 0;
        navigations++;
      },
      waitForReady: async () => {},
      snapshot: async () => ({
        url: actual,
        cards: [
          {
            title: `Analyst ${scroll}`,
            company: "Synthetic",
            url: `https://www.zhipin.com/job_detail/${scroll}.html`,
          },
        ],
      }),
      act: async () => {
        scroll++;
        return { atEnd: false };
      },
    };
    const task = { id: "owner", sourceId: source.id, searchUrl: url };
    const first = await adapter.discover({ driver, source, task });
    if (changed === "page") actual = url + "&page=7";
    await adapter.discover({
      driver,
      source,
      task: { ...task, id: changed === "task" ? "other" : task.id, resumeUrl: first.scan.nextUrl },
    });
    assert.equal(navigations, 2, changed);
  }
});

test("a listing that states its location inside the title is read out, not left blank", () => {
  const cases = [
    ["数据分析师[北京·朝阳门]", "数据分析师", "北京·朝阳门"],
    [
      "高级数据分析师-国际化音乐-上海[上海·闵行区]",
      "高级数据分析师-国际化音乐-上海",
      "上海·闵行区",
    ],
    [
      "用户增长数据分析师（消费信贷） (MJ002572)[北京·望京]",
      "用户增长数据分析师（消费信贷） (MJ002572)",
      "北京·望京",
    ],
  ];
  for (const [raw, title, location] of cases) {
    const parsed = splitTitleLocation(raw);
    assert.equal(parsed.title, title);
    assert.equal(parsed.location, location);
  }
  // A title with no bracketed suffix keeps its own text and reports no location.
  assert.deepEqual(splitTitleLocation("Data Analyst"), { title: "Data Analyst", location: "" });
  assert.deepEqual(splitTitleLocation("Data Analyst (Remote)"), {
    title: "Data Analyst (Remote)",
    location: "",
  });
});

function payCardSnapshot(fixture) {
  const p = PORTAL_PROFILES[fixture.sourceId];
  const element = (value, href = "") => ({
    textContent: value,
    innerText: value,
    href,
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const found = {};
  for (const [field, value] of Object.entries(fixture.fields ?? {})) {
    found[p[field]] = Array.isArray(value) ? element(value[0], value[1]) : element(value);
  }
  const card = {
    innerText: fixture.text,
    matches: () => false,
    closest: () => null,
    querySelector: (s) => found[s] ?? null,
    querySelectorAll: (s) => (found[s] ? [found[s]] : []),
  };
  if (fixture.lagou)
    card.__reactInternalInstance$test = {
      memoizedProps: { content: { positionResult: { result: [fixture.lagou] } } },
      return: null,
    };
  const document = {
    querySelector: (s) => (s === p.card ? card : null),
    querySelectorAll: (s) => (s === p.card ? [card] : []),
  };
  return vm.runInNewContext(portalSnapshotScript(p), {
    document,
    location: { href: "https://example.test/search", pathname: "/search" },
    innerWidth: 1200,
    innerHeight: 800,
    URL,
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
    }),
  });
}

test("each site's card keeps its pay text as shown, apart from the other fields", async () => {
  const { PAY_CARDS } = await import("./fixtures/sources/pay-cards.js");
  const { topMonthlyPay } = await import("../src/domain/salary.js");
  for (const fixture of PAY_CARDS) {
    const [card] = payCardSnapshot(fixture).cards;
    assert.ok(card, fixture.name);
    assert.equal(card.salary, fixture.expect.salary, fixture.name);
    if ("top" in fixture.expect)
      assert.equal(
        topMonthlyPay(card.salary, fixture.sourceId.slice(0, 2).toUpperCase()),
        fixture.expect.top,
        fixture.name,
      );
    if (fixture.expect.location !== undefined)
      assert.equal(card.location, fixture.expect.location, fixture.name);
    assert.equal(card.title, fixture.expect.title ?? fixture.fields.title, fixture.name);
    if (card.salary)
      for (const field of ["company", "location"])
        assert.ok(!card[field].includes(card.salary), `${fixture.name}: ${field}`);
  }
});

test("pay-looking text is told apart from experience, company size and dates", async () => {
  const { findPayText } = await import("../src/sources/adapters/pay-text.js");
  const shown = [
    "15-25K·13薪",
    "22-40k·13薪",
    "1.5-3万·14薪",
    "5000-10000元·13薪",
    "200-250元/天",
    "200-250/天",
    "30k-60k·15薪",
    "8千-1.2万",
    "年薪20-30万",
    "面议",
    "薪资面议",
    "$3,200 – $4,800 per month",
    "SGD 3000–4500 Monthly",
    "HK$18,000 - HK$25,000 per month",
    "S$5K/month - S$7K/month",
    "$4,000 - $6,000 a month",
    // No upper limit: the open end is kept so the parser sees it.
    "1万以上",
    "12K以上",
    "8K起",
    "月薪8000起",
    "底薪4000+提成",
    "4-6K+提成",
    "4000+提成",
    "保底6000+提成上不封顶",
    "From $4,000",
    "$4,000+",
    "$4,000 and above",
    "Starting at $3,000 per month",
    "$3,000 + commission",
    // Another currency keeps its mark.
    "A$4,000 - A$5,500 per month",
    "NT$40,000 - 50,000",
    "RM 3,000 – RM 4,500 per month",
    "£3,500 per month",
    "EUR 3,800 per month",
    "MYR 4,000 - 5,000 Monthly",
    // A space before the unit.
    "15K - 25 K",
    "1.5-2w",
  ];
  for (const value of shown) assert.equal(findPayText(`示例 ${value} 上海`), value);
  // A bonus or extra months after the pay are not part of it.
  assert.equal(
    findPayText("$5,500 - $7,000 per month + annual bonus"),
    "$5,500 - $7,000 per month",
  );
  assert.equal(findPayText("15-25K+13薪"), "15-25K");
  for (const value of [
    "100-499人",
    "5年以上 本科",
    "3-5 weeks",
    "3-5年 本科",
    "4天/周 6个月",
    "2026-11-25",
    "北京 海淀区",
    "2K Games",
    "",
  ])
    assert.equal(findPayText(value), "", value);
  assert.equal(findPayText(`工资 ${"1".repeat(80)}元`).length, 60);
});

test("the job record carries the card's pay text, or an empty one", async () => {
  const source = getSourceById("cn-liepin"),
    adapter = createPortalAdapter("cn-liepin", { pause: async () => {} });
  const driver = {
    navigate: async () => {},
    waitForReady: async () => {},
    snapshot: async () => ({
      url: "https://www.liepin.com/zhaopin/?key=x",
      cards: [
        {
          title: "数据分析师",
          company: "示例科技",
          location: "上海-浦东新区",
          salary: "22-40k·13薪",
          url: "https://www.liepin.com/job/1.shtml",
        },
        {
          title: "护士",
          company: "示例医院",
          location: "杭州",
          url: "https://www.liepin.com/job/2.shtml",
        },
      ],
      endConfirmed: true,
    }),
  };
  const task = {
    id: "pay",
    sourceId: source.id,
    searchUrl: source.searchUrl("数据分析"),
    market: "CN",
    employmentType: "full_time",
  };
  const { jobs } = await adapter.discover({ source, task, driver, maxPages: 1 });
  assert.deepEqual(
    jobs.map((job) => [job.title, job.location, job.salary]),
    [
      ["数据分析师", "上海-浦东新区", "22-40k·13薪"],
      ["护士", "杭州", ""],
    ],
  );
});

test("the card reader keeps 1万5, 8千-1万2 and 萬 whole", async () => {
  const { findPayText } = await import("../src/sources/adapters/pay-text.js");
  assert.equal(findPayText("店长\n1万-1万5"), "1万-1万5");
  assert.equal(findPayText("8千-1万2 五险一金"), "8千-1万2");
  assert.equal(findPayText("HK$ 2.5萬 - 3萬 per month"), "HK$ 2.5萬 - 3萬 per month");
});
