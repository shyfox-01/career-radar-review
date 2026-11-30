import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { createAiBudget } from "../src/ai/budget.js";
import { AiCallError } from "../src/ai/errors.js";
import { buildRolePrompt, parseRoleList, suggestRolesWithModel } from "../src/ai/suggest-roles.js";
import { buildSearchPlan } from "../src/domain/jobs.js";
import {
  chineseTitlesFrom,
  localizeRoleTerm,
  matchingTerms,
  mergeRoleSuggestions,
  normalizeRoleTitle,
  refreshRoleSuggestions,
  ROLE_CATALOG,
  suggestRoles,
} from "../src/domain/roles.js";
import { createCareerRadarServer } from "../src/server.js";
import { ROLE_RESUMES, TECH_TITLE } from "./role-resumes.js";

test("excluded catalog titles are filtered before the limit, letting later matches fill it", () => {
  const postingSupport = Object.fromEntries(ROLE_CATALOG.map((role) => [role.id, 1]));
  const first = suggestRoles({ postingSupport });
  const exclude = first.map((role) => `  ${role.title.toUpperCase()}  `);
  const second = suggestRoles({ postingSupport, exclude });
  assert.equal(first.length, 12);
  assert.equal(second.length, 12);
  assert.ok(second.every((role) => !first.some((old) => old.id === role.id)));
  assert.deepEqual(
    suggestRoles({ postingSupport, exclude: ROLE_CATALOG.map((role) => role.title) }),
    [],
  );
});

test("role prompts keep the original form and include all prior searched titles", () => {
  const original = "<resume>\nNurse\n</resume>\n<wishes>\nWants roles like: Ward Nurse\n</wishes>";
  assert.equal(buildRolePrompt("Nurse", { roleInterests: ["Ward Nurse"] }), original);
  assert.equal(buildRolePrompt("Nurse", { roleInterests: ["Ward Nurse"] }, []), original);
  const refreshed = buildRolePrompt("Nurse", { roleInterests: ["Ward Nurse"] }, [
    "Staff Nurse",
    "Clinic Nurse",
  ]);
  assert.ok(
    refreshed.startsWith(
      `${original}\n<already_suggested>\nStaff Nurse\nClinic Nurse\n</already_suggested>\n`,
    ),
  );
  // The request for new titles comes last, where a small model still follows it.
  assert.match(refreshed.split("\n").at(-1), /wants new ones\. Suggest 12 titles that are not/u);
  const prompt = buildRolePrompt(
    "Nurse",
    {},
    Array.from({ length: 65 }, (_, index) => `Role ${index}`),
  );
  assert.equal(
    prompt.split("<already_suggested>\n")[1].split("\n</already_suggested>")[0].split("\n").length,
    65,
  );
});

const roleFixture = (title) => ({
  title,
  score: 25,
  evidence: ["Resume evidence"],
  selected: false,
});

test("refresh fills old slots, preserves kept details, normalizes duplicates and limits to twelve", () => {
  const previous = Array.from({ length: 12 }, (_, index) => roleFixture(`Old ${index}`));
  const candidates = [
    roleFixture("old 0"),
    roleFixture("Seen Before"),
    roleFixture("New 0"),
    roleFixture(" NEW 0 "),
    ...Array.from({ length: 15 }, (_, index) => roleFixture(`New ${index + 1}`)),
  ];
  const snapshot = structuredClone(previous);
  const result = refreshRoleSuggestions(
    previous,
    candidates,
    [" OLD 1 ", "Old 8", "unknown"],
    ["seen before"],
  );
  assert.equal(result.suggestions.length, 12);
  assert.equal(result.addedCount, 10);
  assert.deepEqual(result.suggestions[1], { ...previous[1], selected: true, fresh: false });
  assert.deepEqual(result.suggestions[8], { ...previous[8], selected: true, fresh: false });
  assert.equal(result.suggestions[0].title, "New 0");
  assert.equal(result.suggestions[2].title, "New 1");
  assert.ok(result.suggestions.filter((role) => role.fresh).every((role) => !role.selected));
  assert.equal(new Set(result.suggestions.map((role) => normalizeRoleTitle(role.title))).size, 12);
  assert.deepEqual(previous, snapshot);
});

test("refresh removes unfilled slots, appends overflow to a short list, or replaces the whole batch", () => {
  const previous = ["A", "B", "C", "D"].map(roleFixture);
  const short = refreshRoleSuggestions(previous, [roleFixture("E")], ["B", "D"]);
  assert.deepEqual(
    short.suggestions.map((role) => role.title),
    ["E", "B", "D"],
  );
  assert.equal(short.addedCount, 1);
  const appended = refreshRoleSuggestions(previous.slice(0, 2), ["E", "F", "G"].map(roleFixture), [
    "B",
  ]);
  assert.deepEqual(
    appended.suggestions.map((role) => role.title),
    ["E", "B", "F", "G"],
  );
  const whole = refreshRoleSuggestions(previous, ["E", "F"].map(roleFixture));
  assert.deepEqual(
    whole.suggestions.map((role) => role.title),
    ["E", "F"],
  );
  assert.ok(whole.suggestions.every((role) => role.fresh && !role.selected));
});

test("an exhausted refresh leaves the list, clears fresh badges and keeps the current checks", () => {
  const previous = ["A", "B", "C"].map((title) => ({ ...roleFixture(title), fresh: true }));
  const result = refreshRoleSuggestions(previous, [roleFixture("a")], ["B"]);
  assert.equal(result.exhausted, true);
  assert.equal(result.addedCount, 0);
  assert.deepEqual(
    result.suggestions.map((role) => role.title),
    ["A", "B", "C"],
  );
  assert.deepEqual(
    result.suggestions.map((role) => role.selected),
    [false, true, false],
  );
  assert.ok(result.suggestions.every((role) => !role.fresh));
  const full = Array.from({ length: 12 }, (_, index) => roleFixture(`Role ${index}`));
  assert.equal(
    refreshRoleSuggestions(
      full,
      [roleFixture("New")],
      full.map((role) => role.title),
    ).addedCount,
    0,
  );
});

test("each resume's own field appears in the first three suggestions", () => {
  for (const resume of ROLE_RESUMES) {
    const titles = suggestRoles({ resumeText: resume.text })
      .slice(0, 3)
      .map((role) => role.title);
    assert.ok(
      titles.some((title) => resume.expect.test(title)),
      `${resume.field}: ${titles.join(", ")}`,
    );
  }
});

test("non-technical resumes are not offered software or data jobs", () => {
  for (const resume of ROLE_RESUMES.filter((resume) => !resume.technical)) {
    const wrong = suggestRoles({ resumeText: resume.text }).filter((role) =>
      TECH_TITLE.test(role.title),
    );
    assert.deepEqual(
      wrong.map((role) => role.title),
      [],
      resume.field,
    );
  }
});

test("the first five suggestions avoid unrelated fields", () => {
  for (const resume of ROLE_RESUMES.filter((resume) => resume.avoid)) {
    const wrong = suggestRoles({ resumeText: resume.text })
      .slice(0, 5)
      .filter((role) => resume.avoid.test(role.title));
    assert.deepEqual(
      wrong.map((role) => role.title),
      [],
      resume.field,
    );
  }
});

test("car sales test drives and followed up leads do not suggest executive leadership", () => {
  const roles = suggestRoles({
    resumeText:
      "Car showroom salesperson. Arranged test drives and followed up leads. " +
      "Explained vehicle specifications and financing options to customers. " +
      "Tracked sales in CRM and met monthly revenue targets.",
  }).slice(0, 5);
  assert.ok(roles.some((role) => role.id === "sales_executive"));
  const executive =
    /^(?:General Manager|Chief Executive Officer|Chief Operating Officer|Country Manager|Operations Manager)$/u;
  assert.deepEqual(
    roles.filter((role) => executive.test(role.title)).map((role) => role.title),
    [],
  );
});

test("overlapping phrases and singular/plural hits count as one piece of evidence", () => {
  assert.deepEqual(
    matchingTerms("social media sales", ["social", "media", "sale", "sales", "social media"]),
    ["sales", "social media"],
  );
  assert.deepEqual(matchingTerms("social media", ["media", "social", "social media"], 1), [
    "social media",
  ]);
  assert.deepEqual(matchingTerms("sql and postgresql", ["sql", "postgresql"]), [
    "sql",
    "postgresql",
  ]);
  const role = suggestRoles({ resumeText: "Social Media Executive" }).find(
    (role) => role.id === "social_media_executive",
  );
  assert.equal(role.score, 25);
  assert.deepEqual(role.evidence, ["Resume evidence: social media executive"]);
});

test("engineering degrees identify the corresponding engineering role first", () => {
  for (const [resumeText, id] of [
    ["Mechanical engineering graduate. SolidWorks and AutoCAD.", "mechanical_engineer"],
    ["机械工程专业毕业", "mechanical_engineer"],
    ["Electrical engineering graduate", "electrical_engineer"],
    ["Civil engineering graduate", "civil_engineer"],
  ])
    assert.equal(suggestRoles({ resumeText })[0]?.id, id, resumeText);
});

const MARKETING_RESUME = [
  "Marketing intern at a consumer brand.",
  "Ran the brand's Instagram and TikTok accounts and grew followers by 40%.",
  "Planned the content strategy, wrote copywriting for campaigns and edited short videos.",
  "Supported business development: client proposals, negotiation and key account follow-up.",
  "Contact by email. Raised seed capital for a small shop. Won an excellence award by leveraging referrals.",
].join("\n");

function memoryRepository() {
  let value = {};
  return {
    async load() {
      return structuredClone(value);
    },
    async save(next) {
      value = structuredClone(next);
    },
  };
}

// A model client that answers each call with the next scripted reply.
function scriptedClient(replies) {
  const calls = [];
  return {
    calls,
    client: {
      kind: "api",
      model: "fake-model",
      async complete(request) {
        calls.push(request);
        const next = replies[Math.min(calls.length - 1, replies.length - 1)];
        if (next instanceof Error) throw next;
        return { text: next, usage: { inputTokens: 400, outputTokens: 120 } };
      },
    },
  };
}

const ROLES_REPLY = JSON.stringify({
  roles: [
    { title: "Social Media Executive", zh: "新媒体运营", why: "Ran Instagram and TikTok" },
    { title: "Content Marketing Executive", zh: "内容运营", why: "Content strategy and copy" },
    { title: "Business Development Executive", zh: "商务拓展", why: "Client proposals" },
  ],
});

test("a short keyword counts only as a whole word, never inside another word", () => {
  const ids = suggestRoles({
    resumeText:
      "Contact by email. Raised seed capital. Won an excellence award by leveraging referrals.",
  }).map((role) => role.id);
  for (const id of ["ai_engineer", "backend_engineer", "data_analyst", "technical_product_manager"])
    assert.equal(ids.includes(id), false, id);
});

test("a marketing resume gets marketing and client roles, not engineering or research ones", () => {
  const roles = suggestRoles({ resumeText: MARKETING_RESUME });
  const ids = roles.map((role) => role.id);
  for (const id of [
    "social_media_executive",
    "content_marketing_executive",
    "marketing_executive",
    "business_development_executive",
  ])
    assert.ok(ids.includes(id), id);
  assert.ok(
    roles.every(
      (role) => !["software", "ai_engineering", "research", "data"].includes(role.family),
    ),
    ids.join(", "),
  );
  assert.ok(roles.every((role) => role.source === "catalog" && role.evidence.length));
});

test("a resume the role list does not cover gets no suggestions instead of unrelated ones", () => {
  assert.deepEqual(
    suggestRoles({
      resumeText:
        "Archaeologist: excavation stratigraphy, pottery dating and artefact conservation.",
    }),
    [],
  );
});

test("common occupation names suggest and localize the expanded roles", () => {
  for (const [name, id, zh] of [
    ["Chef", "cook", "厨师"],
    ["Sous chef", "cook", "厨师"],
    ["Pharmacist", "pharmacist", "药剂师"],
    ["Physical therapist", "physiotherapist", "物理治疗师"],
    ["Beauty therapist", "beautician", "美容师"],
    ["Bank Teller", "bank_teller", "银行柜员"],
    ["Insurance Agent", "insurance_agent", "保险代理人"],
    ["Production Operator", "production_operator", "生产操作员"],
    ["Counselor", "counsellor", "心理咨询师"],
    ["Bus Driver", "bus_driver", "客车司机"],
  ]) {
    assert.ok(
      suggestRoles({ resumeText: name })
        .slice(0, 3)
        .some((role) => role.id === id),
      name,
    );
    assert.equal(localizeRoleTerm(name, "CN"), zh, name);
  }
});

test("Chinese keywords are found without spaces between words", () => {
  const ids = suggestRoles({ resumeText: "负责小红书和抖音账号的新媒体运营" }).map(
    (role) => role.id,
  );
  assert.ok(ids.includes("social_media_executive"), ids.join(", "));
});

test("the model's role list keeps plain, short titles once each", () => {
  const roles = parseRoleList(
    "```json\n" +
      JSON.stringify({
        roles: [
          { title: "Marketing Executive", zh: "市场营销专员", why: "Ran campaigns" },
          { title: " marketing executive ", zh: "营销", why: "again" },
          { title: "<b>Bold</b>", zh: "", why: "" },
          {
            title: "A title far too long to go into any search box as it stands here",
            zh: "",
            why: "",
          },
          { title: "Brand Executive", zh: "Brand", why: "Brand work <script>" },
        ],
      }) +
      "\n```",
  );
  assert.deepEqual(roles, [
    { title: "Marketing Executive", zh: "市场营销专员", why: "Ran campaigns" },
    { title: "Brand Executive", zh: "", why: "Brand work script" },
  ]);
  assert.throws(() => parseRoleList("not json"), { code: "ai_bad_output" });
  assert.throws(() => parseRoleList('{"roles":[{"title":"<x>"}]}'), { code: "ai_bad_output" });
});

test("role parsing drops titles containing non-Latin scripts", () => {
  for (const title of [
    "护理助理",
    "Nursing 护理助理",
    "Music Школа Administrator",
    "カフェ Staff",
    "카페 Staff",
    "ممرض Nurse",
    "Νurse",
  ]) {
    assert.throws(
      () => parseRoleList(JSON.stringify({ roles: [{ title, zh: "护理助理" }] })),
      { code: "ai_bad_output" },
      title,
    );
  }
  assert.deepEqual(
    parseRoleList(
      JSON.stringify({
        roles: [
          { title: "护理助理", zh: "护理助理" },
          { title: "Nursing Assistant", zh: "护理助理" },
          { title: "Café Assistant", zh: "咖啡店助理" },
        ],
      }),
    ).map((role) => role.title),
    ["Nursing Assistant", "Café Assistant"],
  );
});

test("role parsing preserves Chinese names and uppercase English abbreviations", () => {
  for (const zh of ["HR专员", "IT支持工程师", "UI设计师", "注册护士", "3D设计师", "HR／行政专员"]) {
    assert.equal(
      parseRoleList(JSON.stringify({ roles: [{ title: "Test Role", zh }] }))[0].zh,
      zh.normalize("NFKC"),
    );
  }
});

test("role parsing clears mixed-script Chinese names without discarding the role", () => {
  for (const zh of [
    "合同administrator",
    "Music Школа Administrator",
    "音乐Школа管理员",
    "学校ШКОЛА管理员",
    "カフェ店员",
    "학교管理员",
    "ممرض护士",
    "HR专员a",
    "Ｈｒ专员",
    "É专员",
    "HR",
    "<注册护士>",
  ]) {
    assert.deepEqual(
      parseRoleList(JSON.stringify({ roles: [{ title: "Test Role", zh, why: "简历支持" }] })),
      [{ title: "Test Role", zh: "", why: "简历支持" }],
      zh,
    );
  }
});

test("mainland searches keep the first identical localized query per source", () => {
  const roleTitles = ["Ward Nurse", "Clinical Nurse", "School Nurse"];
  const plan = buildSearchPlan(
    {
      markets: ["CN", "SG", "HK"],
      roleTitles,
      employmentTypes: ["full_time", "internship"],
      selectedSourceIds: ["cn-liepin", "cn-lagou", "sg-jobstreet", "hk-jobsdb"],
    },
    {
      chineseTitles: chineseTitlesFrom([
        { title: "Ward Nurse", zh: "注册护士" },
        { title: "Clinical Nurse", zh: "注册护士" },
      ]),
    },
  );
  for (const sourceId of ["cn-liepin", "cn-lagou"]) {
    assert.deepEqual(
      plan.filter((task) => task.sourceId === sourceId).map((task) => [task.query, task.roleTitle]),
      [
        ["注册护士 全职", "Ward Nurse"],
        ["注册护士 实习", "Ward Nurse"],
        ["护士 全职", "School Nurse"],
        ["护士 实习", "School Nurse"],
      ],
    );
  }
  for (const sourceId of ["sg-jobstreet", "hk-jobsdb"]) {
    assert.deepEqual(
      plan.filter((task) => task.sourceId === sourceId).map((task) => task.query),
      [
        "Ward Nurse full time",
        "Ward Nurse internship",
        "Clinical Nurse full time",
        "Clinical Nurse internship",
        "School Nurse full time",
        "School Nurse internship",
      ],
    );
  }
});

test("the model sees the resume and the stated wishes, and an unusable answer is asked again once", async () => {
  const budget = createAiBudget({ repository: memoryRepository() });
  const model = scriptedClient(["not json", ROLES_REPLY]);
  const result = await suggestRolesWithModel({
    client: model.client,
    budget,
    providerId: "openai",
    resumeText: MARKETING_RESUME,
    preferences: { roleInterests: ["Brand Marketing"], excludedWork: ["Cold calling"] },
  });
  assert.equal(model.calls.length, 2);
  assert.match(model.calls[0].prompt, /Instagram and TikTok/u);
  assert.match(model.calls[0].prompt, /Wants roles like: Brand Marketing/u);
  assert.match(model.calls[0].prompt, /Does not want: Cold calling/u);
  assert.equal(model.calls[0].schema.required[0], "roles");
  assert.deepEqual(
    result.roles.map((role) => role.title),
    ["Social Media Executive", "Content Marketing Executive", "Business Development Executive"],
  );
  assert.deepEqual(result.usage, { calls: 2, inputTokens: 800, outputTokens: 240 });
  assert.equal((await budget.status()).today.calls, 2, "both calls count toward the limits");

  const stubborn = scriptedClient(["not json"]);
  await assert.rejects(
    suggestRolesWithModel({ client: stubborn.client, budget, providerId: "openai" }),
    { code: "ai_bad_output" },
  );
  assert.equal(stubborn.calls.length, 2);
});

test("a busy service is tried again before the roles are given up", async () => {
  const budget = createAiBudget({ repository: memoryRepository() });
  const model = scriptedClient([new AiCallError("ai_rate_limited", "busy"), ROLES_REPLY]);
  const waits = [];
  const result = await suggestRolesWithModel({
    client: model.client,
    budget,
    providerId: "openai",
    resumeText: MARKETING_RESUME,
    sleep: async (ms) => waits.push(ms),
    random: () => 0,
  });
  assert.equal(model.calls.length, 2);
  assert.deepEqual(waits, [1_000]);
  assert.equal(result.roles.length, 3);
});

test("a refusal is not retried and the role endpoint shows its reason with catalog suggestions", async () => {
  const message = "The model declined this request / 模型拒绝了这次请求";
  const refused = new AiCallError("ai_refused", message);
  const model = scriptedClient([refused, ROLES_REPLY]);
  await assert.rejects(
    suggestRolesWithModel({
      client: model.client,
      budget: createAiBudget({ repository: memoryRepository() }),
      providerId: "claude-cli",
      resumeText: MARKETING_RESUME,
      sleep: async () => assert.fail("refusal must not retry"),
    }),
    { code: "ai_refused", message },
  );
  assert.equal(model.calls.length, 1);
  await withServer({ replies: [refused] }, async ({ api, model: serverModel }) => {
    const workspace = await api("/role-suggestions", "POST", { useAi: true });
    assert.equal(serverModel.calls.length, 1);
    assert.equal(workspace.roleSuggestionInfo.by, "list");
    assert.equal(workspace.roleSuggestionInfo.detail, message);
    assert.ok(workspace.roleSuggestions.length > 0);
    assert.ok(workspace.roleSuggestions.every((role) => role.source === "catalog"));
  });
});

test("the AI's roles come first and the list fills the rest, each title once", () => {
  const merged = mergeRoleSuggestions(
    [
      { title: "Social Media Executive", zh: "新媒体运营", why: "Ran Instagram" },
      { title: "Brand Partnerships Executive", zh: "品牌合作", why: "Brand deals" },
    ],
    suggestRoles({ resumeText: MARKETING_RESUME }),
  );
  assert.deepEqual(
    merged.slice(0, 2).map((role) => [role.title, role.source, role.evidence[0]]),
    [
      ["Social Media Executive", "ai", "AI: Ran Instagram"],
      ["Brand Partnerships Executive", "ai", "AI: Brand deals"],
    ],
  );
  assert.ok(merged[0].score > merged[1].score);
  assert.equal(merged.filter((role) => role.title === "Social Media Executive").length, 1);
  assert.ok(merged.slice(2).every((role) => role.source === "catalog"));
  assert.ok(merged.length <= 12);
});

test("a title the AI gave in Chinese is searched in Chinese on mainland boards", () => {
  const plan = buildSearchPlan(
    {
      markets: ["CN"],
      roleTitles: ["Brand Partnerships Executive"],
      employmentTypes: ["internship"],
    },
    {
      chineseTitles: chineseTitlesFrom([{ title: "Brand Partnerships Executive", zh: "品牌合作" }]),
    },
  );
  assert.ok(plan.length > 0);
  assert.ok(
    plan.every((task) => task.query.startsWith("品牌合作")),
    plan[0].query,
  );
});

// A server whose local model answers role suggestions, or is not running.
async function withServer({ ready = true, reply = ROLES_REPLY, replies = [reply] }, run) {
  const root = await mkdtemp(path.resolve(".career-radar-data", "role-suggestions-"));
  const model = scriptedClient(replies);
  const server = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: {
      id: "ollama",
      name: "Fake local model",
      async detect() {
        return { installed: true };
      },
      async status() {
        return { installed: ready, authenticated: ready, compatible: true, model: "fake:1b" };
      },
      capabilities() {
        return { discovery: true };
      },
      async discover() {
        throw new Error("agent mode is not used");
      },
      async completionClient() {
        return model.client;
      },
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = async (suffix, method, body) => {
    const response = await fetch(`${origin}/api/workspaces/roles${suffix}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  try {
    await api("", "PUT", { resume: { redactedPreview: MARKETING_RESUME } });
    await run({ api, model, origin });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

test("with the AI ready, the suggested roles come from the AI, with the list after them", async () => {
  await withServer({}, async ({ api, model }) => {
    const workspace = await api("/role-suggestions", "POST", { useAi: true });
    assert.equal(model.calls.length, 1);
    assert.match(model.calls[0].prompt, /Instagram and TikTok/u);
    assert.deepEqual(
      workspace.roleSuggestions.slice(0, 3).map((role) => [role.title, role.source]),
      [
        ["Social Media Executive", "ai"],
        ["Content Marketing Executive", "ai"],
        ["Business Development Executive", "ai"],
      ],
    );
    assert.ok(workspace.roleSuggestions.slice(3).every((role) => role.source === "catalog"));
    assert.equal(workspace.roleSuggestionInfo.by, "ai");
    assert.equal(workspace.roleSuggestionInfo.detail, null);
  });
});

test("refresh calls the AI again through the manager and filters previous titles before catalog fill", async () => {
  const postingSupport = Object.fromEntries(ROLE_CATALOG.map((role) => [role.id, 1]));
  const next = JSON.stringify({
    roles: [
      { title: " Social Media Executive ", why: "Already shown" },
      { title: "Brand Partnerships Executive", why: "Brand deals" },
    ],
  });
  await withServer({ replies: [ROLES_REPLY, next] }, async ({ api, model }) => {
    const first = await api("/role-suggestions", "POST", { useAi: true, postingSupport });
    const keep = first.roleSuggestions.slice(0, 2).map((role) => role.title);
    await api("/approved-roles", "PUT", { titles: keep });
    const second = await api("/role-suggestions", "POST", {
      useAi: true,
      refresh: true,
      keep,
      postingSupport,
    });
    assert.equal(model.calls.length, 2);
    assert.match(model.calls[1].prompt, /<already_suggested>\nsocial media executive/u);
    assert.equal(second.roleSuggestions.length, 12);
    assert.deepEqual(
      second.roleSuggestions.slice(0, 2).map((role) => role.title),
      keep,
    );
    assert.ok(second.roleSuggestions.slice(0, 2).every((role) => role.selected && !role.fresh));
    assert.equal(second.roleSuggestions[2].title, "Brand Partnerships Executive");
    assert.equal(second.roleSuggestions[2].source, "ai");
    const shown = new Set(first.roleSuggestionInfo.shown);
    assert.ok(
      second.roleSuggestions
        .slice(2)
        .every(
          (role) => role.fresh && !role.selected && !shown.has(normalizeRoleTitle(role.title)),
        ),
    );
    assert.deepEqual(second.approvedRoles, keep);
    assert.equal(second.roleSuggestionInfo.shown.length, 22);
    const third = await api("/role-suggestions", "POST", {
      refresh: true,
      keep: [],
      postingSupport,
    });
    assert.equal(model.calls.length, 3);
    assert.ok(
      third.roleSuggestions.every(
        (role) => !second.roleSuggestionInfo.shown.includes(normalizeRoleTitle(role.title)),
      ),
    );
    assert.deepEqual(third.approvedRoles, keep, "refresh never approves or removes approved roles");
  });
});

test("a partial API refresh removes unchecked roles, preserves approvals, and can reset its history", async () => {
  const titles = Array.from({ length: 12 }, (_, index) => `Nursing Role ${index}`);
  const reply = (names) =>
    JSON.stringify({ roles: names.map((title) => ({ title, why: "Nursing experience" })) });
  await withServer(
    { replies: [reply(titles), reply(["Care Coordinator", "Health Educator"]), reply(titles)] },
    async ({ api }) => {
      await api("", "PUT", { resume: { redactedPreview: "No catalog evidence" } });
      const first = await api("/role-suggestions", "POST", { useAi: true });
      const keep = titles.slice(0, 2);
      const next = await api("/role-suggestions", "POST", { refresh: true, keep });
      assert.deepEqual(
        next.roleSuggestions.map((role) => role.title),
        [...keep, "Care Coordinator", "Health Educator"],
      );
      assert.equal(next.roleSuggestionInfo.addedCount, 2);
      assert.equal(next.roleSuggestionInfo.exhausted, false);
      assert.equal(next.approvedRoles?.length ?? 0, 0);
      assert.ok(next.roleSuggestions.slice(0, 2).every((role) => role.selected));
      const restarted = await api("/role-suggestions", "POST", { useAi: true });
      assert.deepEqual(restarted.roleSuggestionInfo.shown, first.roleSuggestionInfo.shown);
      assert.ok(restarted.roleSuggestions.every((role) => !role.fresh && !role.selected));
    },
  );
});

test("saving preferences or a resume makes suggestions stale and refresh regenerates with empty history", async () => {
  await withServer({}, async ({ api, model, origin }) => {
    const first = await api("/role-suggestions", "POST", { useAi: true });
    const stale = await api("/preferences", "PUT", { careerNote: "More patient care" });
    assert.equal(stale.roleSuggestionInfo.stale, true);
    const second = await api("/role-suggestions", "POST", {
      useAi: true,
      refresh: true,
      keep: [first.roleSuggestions[0].title],
    });
    assert.equal(second.roleSuggestionInfo.stale, false);
    assert.equal(second.roleSuggestionInfo.refreshed, false);
    assert.ok(second.roleSuggestions.every((role) => !role.selected && !role.fresh));
    assert.doesNotMatch(model.calls[1].prompt, /already_suggested/u);
    const response = await fetch(`${origin}/api/workspaces/roles/resume`, {
      method: "POST",
      headers: { "x-filename": "nurse.txt" },
      body: ROLE_RESUMES[0].text,
    });
    assert.equal(response.status, 200);
    assert.equal((await api("", "GET")).roleSuggestionInfo.stale, true);
    const regenerated = await api("/role-suggestions", "POST", { refresh: true });
    assert.equal(regenerated.roleSuggestionInfo.refreshed, false);
    assert.ok(regenerated.roleSuggestions.some((role) => /nurse/iu.test(role.title)));
  });
});

test("a nurse can generate and refresh offline, exhaust the list, and start again", async () => {
  await withServer({ ready: false }, async ({ api }) => {
    await api("", "PUT", { resume: { redactedPreview: ROLE_RESUMES[0].text } });
    const first = await api("/role-suggestions", "POST", { useAi: true });
    assert.ok(first.roleSuggestions.some((role) => /nurse/iu.test(role.title)));
    assert.ok(first.roleSuggestions.every((role) => !TECH_TITLE.test(role.title)));
    const next = await api("/role-suggestions", "POST", { useAi: true, refresh: true, keep: [] });
    assert.equal(next.roleSuggestionInfo.exhausted, true);
    assert.deepEqual(
      next.roleSuggestions.map((role) => role.title),
      first.roleSuggestions.map((role) => role.title),
    );
    assert.ok(next.roleSuggestionInfo.detail);
    const restarted = await api("/role-suggestions", "POST", {});
    assert.equal(restarted.roleSuggestionInfo.exhausted, false);
    assert.deepEqual(restarted.roleSuggestionInfo.shown, first.roleSuggestionInfo.shown);
  });
});

test("AI failure during refresh falls back to unseen catalog titles with its reason", async () => {
  await withServer(
    { replies: [ROLES_REPLY, new AiCallError("ai_auth_failed", "Disconnected / 连接已断开")] },
    async ({ api }) => {
      const postingSupport = Object.fromEntries(ROLE_CATALOG.map((role) => [role.id, 1]));
      const first = await api("/role-suggestions", "POST", { useAi: true, postingSupport });
      const result = await api("/role-suggestions", "POST", {
        useAi: true,
        refresh: true,
        postingSupport,
      });
      assert.match(result.roleSuggestionInfo.detail, /Disconnected/u);
      assert.equal(result.roleSuggestions.length, 12);
      assert.ok(
        result.roleSuggestions.every(
          (role) =>
            role.source === "catalog" &&
            !first.roleSuggestionInfo.shown.includes(normalizeRoleTitle(role.title)),
        ),
      );
    },
  );
});

test("bounded history stops offering titles at the cap instead of forgetting and repeating", async () => {
  await withServer({}, async ({ api }) => {
    const first = await api("/role-suggestions", "POST", {});
    const shown = [...first.roleSuggestionInfo.shown];
    while (shown.length < 300) shown.push(`previous title ${shown.length}`);
    await api("", "PUT", { ...first, roleSuggestionInfo: { ...first.roleSuggestionInfo, shown } });
    const result = await api("/role-suggestions", "POST", { useAi: true, refresh: true });
    assert.equal(result.roleSuggestionInfo.shown.length, 300);
    assert.equal(result.roleSuggestionInfo.exhausted, true);
    assert.deepEqual(
      result.roleSuggestions.map((role) => role.title),
      first.roleSuggestions.map((role) => role.title),
    );
  });
});

test("without a ready AI, or when it fails, the list answers and says why", async () => {
  await withServer({ ready: false }, async ({ api, model }) => {
    const workspace = await api("/role-suggestions", "POST", { useAi: true });
    assert.equal(model.calls.length, 0);
    assert.ok(workspace.roleSuggestions.length > 0);
    assert.ok(workspace.roleSuggestions.every((role) => role.source === "catalog"));
    assert.equal(workspace.roleSuggestionInfo.by, "list");
    assert.ok(workspace.roleSuggestionInfo.detail);
  });
  await withServer({ reply: "no roles here" }, async ({ api }) => {
    const workspace = await api("/role-suggestions", "POST", { useAi: true });
    assert.equal(workspace.roleSuggestionInfo.by, "list");
    assert.match(workspace.roleSuggestionInfo.detail, /JSON/u);
    assert.ok(workspace.roleSuggestions.some((role) => role.id === "social_media_executive"));
  });
  // Asked without the AI, the AI is not called at all.
  await withServer({}, async ({ api, model }) => {
    const workspace = await api("/role-suggestions", "POST", {});
    assert.equal(model.calls.length, 0);
    assert.equal(workspace.roleSuggestionInfo.by, "list");
    assert.equal(workspace.roleSuggestionInfo.detail, null);
  });
});
