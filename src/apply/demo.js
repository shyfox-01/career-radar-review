import { APPLY_STATES, APPLY_REASONS } from "../../public/apply-view.js";
import { buildReviewList } from "./review-list.js";

const clone = (value) => structuredClone(value);
const selfApplyItem = (app) => ({
  id: `self_apply:${app.id}`,
  type: "self_apply",
  applicationId: app.id,
  status: app.selfApply.status,
  filled: app.selfApply.filled,
  linkedin: app.selfApply.linkedin === true,
  members: [{ applicationId: app.id, org: app.org, title: app.title }],
  waiting: [app.id],
  waitingCount: 1,
});
export function demoApplyState() {
  const applications = Object.keys(APPLY_STATES).map((state, i) => ({
    id: `default:demo-${i}`,
    jobId: `demo-${i}`,
    workspaceId: "default",
    org: ["星河科技", "Shopee", "远山咨询"][i % 3],
    title: i % 2 ? "Business Development Intern" : "数据分析实习生",
    state,
    reason: state === "blocked" ? "needs_adapter" : null,
    answers: [],
    pageNumber: 2,
  }));
  for (const reason of Object.keys(APPLY_REASONS).slice(0, 5))
    applications.push({ ...applications[10], id: `blocked-${reason}`, reason });
  applications.push({ ...applications[5], id: "approval-second", org: "晨光公司" });
  const member = (id = applications[4].id, org = "星河科技") => ({ applicationId: id, org });
  const members = [
    member(),
    member("question-second", "远山咨询"),
    member("question-third", "晨光公司"),
  ];
  for (const m of members.slice(1))
    applications.push({ ...applications[4], id: m.applicationId, org: m.org });
  // A runtime error shows the step it happened in; a skipped login waits for the next batch.
  applications.push({
    ...applications[3],
    id: "runtime-demo",
    org: "晨光公司",
    runtimeIssue: "runtime_unavailable",
    runtimeStep: { name: "fill_field", fieldType: "text", code: "other" },
  });
  applications.push({
    ...applications[4],
    id: "manual-page-demo",
    org: "远山咨询",
    reason: "manual_page",
  });
  // Stopped where neither the rules nor the local model could decide: waits for the person
  // or for a stronger model.
  for (const [id, org] of [
    ["parked-fields-demo", "晨光公司"],
    ["parked-entry-demo", "远山咨询"],
  ])
    applications.push({
      ...applications[4],
      id,
      org,
      state: "waiting_answers",
      reason: "needs_stronger_model",
    });
  applications.push({
    ...applications[2],
    id: "login-skipped-demo",
    org: "远山咨询",
    reason: "login_skipped",
  });
  // "自己去投": the person applies in the program's window; the program filled what it could.
  applications.push({
    ...applications[10],
    id: "self-apply-demo",
    org: "晨光公司",
    reason: "needs_adapter",
    selfApply: { status: "open", filled: 9 },
  });
  const batchSites = [
    { siteKey: "careers.example.com", orgs: ["星河科技"], system: "workday", count: 3 },
    { siteKey: "yuanshan.example.com", orgs: ["远山咨询"], system: "workday", count: 2 },
    { siteKey: "chenguang.example.com", orgs: ["晨光公司"], system: null, count: 1 },
  ].map((site) => ({ ...site, status: "pending" }));
  const todo = [
    {
      id: "resume-review",
      type: "resume_review",
      members: [],
      rows: [
        { key: "name", commonId: "full_name", value: "林小雨", action: "upsert", change: "add" },
        {
          key: "school",
          commonId: "school",
          value: "示例大学",
          repeatIndex: 0,
          action: "upsert",
          change: "add",
        },
        {
          key: "school2",
          commonId: "degree",
          value: "硕士",
          repeatIndex: 1,
          action: "upsert",
          change: "add",
        },
        {
          key: "job",
          commonId: "employer",
          value: "示例研究所",
          repeatIndex: 0,
          action: "upsert",
          change: "add",
        },
        {
          key: "skills",
          commonId: "skills",
          value: ["数据分析", "报告写作"],
          action: "upsert",
          change: "update",
          previousValue: ["数据分析"],
        },
        {
          key: "date",
          commonId: "start_date",
          value: "2027-06-01",
          action: "upsert",
          change: "add",
          applicationType: "internship",
        },
        {
          key: "residency",
          commonId: "residency",
          value: "需自行核对居住身份",
          action: "upsert",
          change: "add",
        },
        {
          key: "old",
          commonId: "certifications",
          value: "旧证书示例",
          action: "remove",
          change: "remove",
        },
      ],
    },
    { id: "login-demo", type: "login", site: "careers.example.com", waitingCount: 3, members },
    // A page the program cannot fill: the person fills it in the window, then continues.
    {
      id: "manual_page:manual-page-demo",
      type: "manual_page",
      applicationId: "manual-page-demo",
      step: "自愿披露",
      fields: [{ question: "Gender" }, { question: "Veteran Status" }],
      members: [member("manual-page-demo", "远山咨询")],
      waiting: ["manual-page-demo"],
      waitingCount: 1,
    },
    {
      id: "parked",
      type: "parked",
      count: 2,
      members: [
        {
          applicationId: "parked-fields-demo",
          org: "晨光公司",
          title: "数据分析实习生",
          kind: "fields",
          questions: ["Mobile contact (incl. country code)", "Current location"],
          modelState: "undecided",
          windowOpen: true,
        },
        {
          applicationId: "parked-entry-demo",
          org: "远山咨询",
          title: "Business Development Intern",
          kind: "entry",
          questions: [],
          modelState: "unavailable",
          windowOpen: true,
        },
      ],
      waiting: ["parked-fields-demo", "parked-entry-demo"],
      waitingCount: 2,
    },
    // The agent stopped at its step cap; one more try is left.
    {
      id: "agent_stop:agent-stop-demo",
      type: "agent_stop",
      applicationId: "agent-stop-demo",
      reason: "budget_limit",
      stop: "budget:steps",
      canRetry: true,
      windowOpen: true,
      members: [member("agent-stop-demo", "青石集团")],
      waiting: ["agent-stop-demo"],
      waitingCount: 1,
    },
  ];
  todo.push(selfApplyItem(applications.at(-1)));
  todo.unshift({
    id: "login_batch",
    type: "login_batch",
    status: "awaiting_start",
    sites: batchSites,
    total: batchSites.length,
    position: null,
    current: null,
    members,
    waitingCount: members.length,
  });
  const fields = [
    ["text", "What is your preferred name?", []],
    ["textarea", "Why are you interested in this role?", []],
    ["select", "Which office do you prefer?", ["Singapore", "Hong Kong"]],
    ["radio", "Can you work without employer sponsorship?", ["Yes", "No"]],
    ["checkboxgroup", "Which work days are available?", ["Monday", "Tuesday", "Wednesday"]],
    ["date", "When can you start this internship?", []],
    ["month", "Expected graduation month", []],
    ["number", "How many hours can you work weekly?", []],
  ];
  fields.forEach(([type, question, options], i) =>
    todo.push({
      id: `question-${i}`,
      type: "question",
      field: { key: `field-${i}`, type, question, options },
      members,
      waitingCount: 3,
      canReuse: i === 0 || i === 5,
      reference: i === 0 ? { company: "晨光公司", value: "小雨" } : null,
      explanation:
        i < 6
          ? {
              explanation_zh:
                i === 3 ? "它在问你能否不靠公司担保就合法工作。" : "按你的实际情况填写这道题。",
              options_guidance: options.map((option) => ({
                option,
                guidance_zh: `当这个选项符合你的情况时选择。`,
              })),
              polarity_note_zh:
                i === 3 ? "注意：问法相反。不需要担保才选 Yes，需要担保则选 No。" : "",
            }
          : null,
      explanationStatus: i === 7 ? "unavailable" : "pending",
      // The local model is off: the card says so instead of a draft.
      ...(i === 7
        ? {
            draft: {
              status: "model_unavailable",
              template: false,
              note: "本机模型未运行，暂无建议",
            },
          }
        : {}),
    }),
  );
  // Drafted answers: from the resume, fitted to the page's options, a type the model proposed
  // (the person can correct what it asks), and a question nothing in the resume answers.
  const drafted = [
    [
      "question-draft-text",
      ["text", "Current company", []],
      {
        status: "suggested",
        typeId: "employer",
        aboutZh: "雇主",
        byRules: true,
        template: true,
        value: "Full-time student",
        answer: "Full-time student",
        evidence: "简历：学校 Singapore Management University（在读）",
      },
    ],
    [
      "question-draft-choice",
      ["radio", "What is your expected graduation year?", ["Summer 2027", "Summer 2028", "Other"]],
      {
        status: "suggested",
        typeId: "expected_graduation",
        aboutZh: "预计毕业日期",
        byRules: true,
        template: true,
        value: "Summer 2027",
        answer: "June 2027",
        evidence: "简历：预计毕业日期 2027 年 6 月",
      },
    ],
    [
      "question-draft-new",
      ["radio", "Do you speak Mandarin?", ["Yes", "No"]],
      {
        status: "suggested",
        typeId: "new",
        proposal: { about: "Speaks Mandarin", aboutZh: "你会不会说普通话", form: "yes_no" },
        byRules: false,
        template: true,
        value: "Yes",
        answer: "Yes",
        evidence: "简历：语言 English, Mandarin",
      },
    ],
    [
      "question-draft-none",
      ["text", "Nursing registration number", []],
      {
        status: "no_evidence",
        typeId: "professional_license",
        template: false,
        note: "无依据",
      },
    ],
  ];
  for (const [id, [type, question, options], draft] of drafted)
    todo.push({
      id,
      type: "question",
      field: { key: id, type, question, options },
      members,
      waitingCount: 3,
      canReuse: false,
      explanation: { explanation_zh: "按你的实际情况填写这道题。", options_guidance: [] },
      draft: { basis: [], ...draft },
    });
  todo.push({
    id: "confirm-demo",
    type: "confirm",
    field: {
      key: "confirm",
      type: "radio",
      question: "Are you able to work without sponsorship?",
      options: ["Yes", "No"],
    },
    members: [member()],
    candidate: { valueType: "boolean", phrasings: [{ text: "无需公司担保即可工作" }] },
    candidateAnswer: false,
    explanation: {
      explanation_zh: "请核对是否与之前的问题意思相同。",
      polarity_note_zh: "这里显示的回答已按当前问法换算。",
    },
  });
  todo.push({
    id: "declaration-demo",
    type: "declaration",
    field: {
      key: "declare",
      question: "I certify that the information provided is true.",
      type: "checkbox",
      options: [],
    },
    members: [member()],
    reference: { company: "晨光公司", value: true },
    explanation: { explanation_zh: "请你亲自核对本次信息是否真实，再作出声明。" },
  });
  for (const app of applications.filter((a) => a.state === "ready_for_approval")) {
    app.answers = Array.from({ length: 23 }, (_, i) => ({
      question: `Application question ${i + 1}`,
      answer: `示例回答 ${i + 1}`,
      source: ["answer_bank", "resume", "person", "website"][i % 4],
    }));
    todo.push({
      id: `approval-${app.id}`,
      type: "approval",
      questionCount: 23,
      answers: app.answers,
      members: [member(app.id, app.org)],
    });
  }
  addDemoReviews(applications, todo);
  return {
    demo: true,
    applications,
    todo,
    runtime: { paused: true, running: false },
    loginPrep: { status: "awaiting_start", resolved: 6, total: 6 },
    resume: { filename: "示例简历.pdf", sha256: "a".repeat(64) },
    loginQueue: [
      {
        siteKey: "careers.example.com",
        applicationIds: members.map((m) => m.applicationId),
        status: "open",
      },
    ],
    answerBank: { factCount: 8 },
  };
}
// Two applications the agent filled as far as it could, each with its review list: red rows to
// answer, yellow ones to look at, and written answers folded away. Their cards are covered by
// the lists, so the page shows each question once.
function addDemoReviews(applications, todo) {
  const base = {
    workspaceId: "default",
    state: "waiting_answers",
    reason: "questions",
    pageNumber: 1,
  };
  const filled = (page, rows) =>
    rows.map(([key, question, answer, source = "answer_bank", type = "text"]) => ({
      id: `${page}:${key}`,
      page,
      fieldKey: key,
      signature: `demo-${key}`,
      question,
      type,
      answer,
      source,
    }));
  const first = {
    ...base,
    id: "review-demo",
    jobId: "review-demo",
    org: "青石资本",
    title: "Summer Analyst 2027",
    answers: [
      ...filled("p1", [
        ["name", "Full name", "林小雨"],
        ["email", "Email", "xiaoyu.lin@example.com"],
        ["phone", "Phone", "+65 9000 0000"],
        ["school", "School or university", "Singapore Management University", "resume"],
        ["major", "Field of study", "Business (Finance)", "resume"],
      ]),
      ...filled("p2", [
        ["auth", "Are you legally authorized to work in Singapore?", "Yes", "answer_bank", "radio"],
        ["visa", "Will you require visa sponsorship?", "No", "answer_bank", "radio"],
        ["source", "How did you hear about us?", "Company website", "website", "select"],
        ["location", "Current location", "Singapore", "window"],
      ]),
    ],
  };
  const second = {
    ...base,
    id: "review-demo-2",
    jobId: "review-demo-2",
    org: "海港银行",
    title: "Internship, Global Markets",
    answers: filled("p1", [
      ["name", "Legal name", "林小雨"],
      ["school", "School or University", "Singapore Management University", "resume"],
    ]),
    // What only the window or the site can settle, in the same checklist.
    handItems: [
      {
        key: "demo-hand-university",
        kind: "window",
        question: "University (start typing, then pick from the list)",
        fieldKey: "uni",
        signature: "demo-uni",
        required: true,
        page: "p2",
      },
      {
        key: "demo-hand-transcript",
        kind: "upload",
        question: "Academic transcript (PDF)",
        fieldKey: "transcript",
        signature: "demo-transcript",
        required: true,
        page: "p2",
      },
      {
        key: "demo-hand-mobile",
        kind: "readback",
        question: "Mobile number",
        fieldKey: "phone",
        signature: "demo-phone-rb",
        written: "+65 9000 0000",
        site: "90000000",
        page: "p1",
      },
      {
        key: "demo-hand-dob",
        kind: "validation",
        question: "Date of birth",
        fieldKey: "dob",
        signature: "demo-dob",
        note: "日期要写成 日/月/年",
        written: "2004-03-09",
        fix: "09/03/2004",
        required: true,
        page: "p1",
      },
    ],
  };
  applications.push(first, second);
  const card = (id, type, field, apps, extra = {}) => ({
    id,
    type,
    field,
    members: apps.map((app) => ({ applicationId: app.id, org: app.org, field })),
    waiting: apps.map((app) => app.id),
    waitingCount: apps.length,
    explanation: null,
    ...extra,
  });
  const cards = [
    card(
      "question-review-relatives",
      "question",
      {
        key: "relatives",
        type: "radio",
        required: true,
        pageIdentity: "p3",
        question: "Do you have any relatives currently employed by 青石资本?",
        options: ["Yes", "No"],
      },
      [first],
      {
        result: { status: "ask", reason: "no_match" },
        explanation: { explanation_zh: "它在问你有没有亲属在这家公司工作。按实际情况选。" },
      },
    ),
    card(
      "declaration:review-demo:certify",
      "declaration",
      {
        key: "certify",
        type: "checkbox",
        required: true,
        pageIdentity: "p3",
        question: "I certify that the information provided is true and complete.",
        options: [],
      },
      [first],
      { result: { status: "user_only", reason: "declaration" } },
    ),
    card(
      "question-review-graduation",
      "question",
      {
        key: "graduation",
        type: "select",
        required: true,
        pageIdentity: "p3",
        question: "Expected graduation date",
        options: ["April 2027", "May 2027", "June 2027", "July 2027"],
      },
      [first],
      {
        result: { status: "ask", reason: "no_match" },
        reference: { company: "ShopBack", value: "Summer 2027", at: "2026-11-21T10:00:00+08:00" },
        draft: {
          status: "suggested",
          typeId: "expected_graduation",
          byRules: true,
          template: false,
          value: "May 2027",
          evidence: "简历里 SMU · BBA · 2023–2027，你在 11-20 确认过",
          basis: [],
        },
      },
    ),
    card(
      "question-review-why",
      "question",
      {
        key: "why",
        type: "textarea",
        required: true,
        pageIdentity: "p3",
        question: "Why are you interested in 青石资本?",
        options: [],
        maxLength: 1500,
      },
      [first],
      {
        result: { status: "ask", reason: "open_question" },
        agentSuggestions: {
          [first.id]: {
            text: "青石资本 focuses on advising high-growth technology and media companies, which matches what I enjoyed most in my corporate-finance coursework and in my internship at a family office, where I built comparable-company models for two deals and wrote the first drafts of the investment memos. I would like to keep learning how a small advisory team supports founders through their first large transaction.",
            basis: [],
          },
        },
      },
    ),
    card(
      "confirm-review-office",
      "confirm",
      {
        key: "office",
        type: "select",
        pageIdentity: "p3",
        question: "Which office location do you prefer?",
        options: ["Singapore", "Hong Kong", "Shanghai"],
      },
      [first, second],
      { result: { status: "confirm", reason: "ai_suggestion" }, candidateAnswer: "Singapore" },
    ),
  ];
  // Only the lists go on the page; in the app the cards they stand for are hidden by them.
  for (const app of [first, second]) todo.push(buildReviewList(app, cards));
}

// What the usage ring shows in the preview: the local model as the floor, Codex as the ceiling.
export function demoWalletStatus(now = Date.now(), { paused = false } = {}) {
  const at = (minutes) => new Date(now - minutes * 60_000).toISOString();
  return {
    available: true,
    wallet: {
      id: "codex-plan",
      name: "Codex 会员",
      unit: "percent",
      allowanceToday: 5,
      dailyAllowance: null,
      usedToday: paused ? 5 : 1.8,
      callsToday: 3,
      remaining: paused ? 0 : 3.2,
      remainingShare: paused ? 0 : 0.64,
      paused,
      pauseReason: paused ? "reserve" : null,
      pauseMessage: null,
      floorOnly: false,
      resetsAt: new Date(now + 3 * 86_400_000).toISOString(),
      estimateOnly: false,
      readingProblem: null,
      weekly: { usedPercent: paused ? 80 : 57, loggedPercent: 55, reserve: 20, line: 80 },
      free: false,
    },
    tiers: {
      floor: {
        label: "本机 · qwen3.5:9b",
        provider: "ollama",
        model: "qwen3.5:9b",
        free: true,
        calls: 42,
        units: 0,
      },
      ceiling: {
        label: "Codex · gpt-6.1-sol · low",
        provider: "codex-cli",
        model: "gpt-6.1-sol",
        effort: "low",
        free: false,
        calls: 3,
        units: 1.8,
      },
    },
    applications: [
      ["海港银行", 0.45, 4],
      ["Graviton", 0.25, 30],
      ["AppLovin", 0.05, 75],
      ["青石资本", 0.65, 110],
      ["Sierra", 0.02, 160],
      ["ShopBack", 0.1, 200],
    ].map(([org, units, minutes]) => ({
      org,
      units,
      unit: "percent",
      calls: { floor: 7, ceiling: units > 0.2 ? 1 : 0 },
      at: at(minutes),
    })),
    applicationsToday: 6,
    averageUnits: 0.3,
    escalations: { count: 4, passed: 3 },
    moreAtThisModel: paused ? 0 : 10,
    savedByLocal: null,
    priced: null,
    canFloorOnly: paused,
    allowPlanFacts: false,
    local: { calls: 42, tokens: 61240 },
  };
}

export function demoTiersView() {
  return {
    tiers: {
      floor: { provider: "ollama", model: "qwen3.5:9b" },
      ceiling: { provider: "codex-cli", model: "gpt-6.1-sol", effort: "low" },
      allowPlanFacts: false,
    },
    custom: false,
    defaults: null,
    candidates: {
      local: ["qwen3.5:9b", "llama3.1:8b"],
      plans: [
        {
          provider: "codex-cli",
          name: "Codex 会员",
          models: [
            { model: "gpt-6-luna", efforts: ["low", "medium"] },
            { model: "gpt-6.1-sol", efforts: ["low", "medium", "high"] },
            { model: "gpt-6-astra", efforts: ["low", "medium", "high"] },
          ],
        },
      ],
      apis: [],
    },
    limits: {},
    wallets: {
      "codex-plan": {
        name: "Codex 会员",
        unit: "percent",
        dailyAllowance: null,
        allowanceToday: 5,
        reserve: 20,
      },
    },
    prices: {},
  };
}

export function demoAnswerBank() {
  const facts = [
    ["full_name", "林小雨", "personal"],
    ["email", "demo@example.com", "personal"],
    ["degree", "硕士", "education"],
    ["employer", "示例研究所", "employment"],
    ["needs_sponsorship", true, "personal"],
    ["start_date", "2027-06-01", "availability"],
    ["expected_salary", { currency: "SGD", monthlyAmount: 1500 }, "personal"],
    ["skills", ["数据分析", "报告写作"], "personal"],
  ].map(([commonId, value, sectionCategory], i) => ({
    id: `demo-fact-${i}`,
    commonId,
    value,
    sectionCategory,
    kind: "fact",
    scope: "global",
    reuse: "global",
    valueType:
      typeof value === "boolean"
        ? "boolean"
        : Array.isArray(value)
          ? "list"
          : typeof value === "object"
            ? "money"
            : "text",
    phrasings: [
      {
        text: [
          "Full name",
          "Email",
          "Degree",
          "Employer",
          "Do you need sponsorship?",
          "Internship start date",
          "Expected monthly salary",
          "Skills",
        ][i],
      },
    ],
    ...(i === 4 ? { market: "SG" } : {}),
    ...(i === 5 ? { applicationType: "internship" } : {}),
    lastUsed: { at: "2026-11-08T08:00:00Z" },
  }));
  return {
    facts,
    references: [
      { kind: "consent", company: "晨光公司", text: "I agree to the privacy notice.", value: true },
    ],
  };
}
export function createDemoApplyController() {
  const state = demoApplyState();
  let bank = demoAnswerBank();
  const find = (id) => {
    const app = state.applications.find((a) => a.id === id);
    if (!app) throw new RangeError("未找到申请");
    return app;
  };
  return {
    state: async () => clone(state),
    getAnswerBank: async () => clone(bank),
    queue: async ({ ids, workspaceId = "default" }) => {
      let added = 0;
      for (const jobId of ids)
        if (!state.applications.some((a) => a.id === `${workspaceId}:${jobId}`)) {
          state.applications.push({
            id: `${workspaceId}:${jobId}`,
            jobId,
            workspaceId,
            title: "示例实习生",
            org: "演示公司",
            state: "queued",
            answers: [],
          });
          added++;
        }
      return { ok: true, added };
    },
    answer: async (id, answer) => {
      const item = state.todo.find((t) => t.id === id);
      if (!item) throw new RangeError("待办已更新");
      if (item.type === "confirm" && answer.same === false) {
        item.type = "question";
        item.canReuse = false;
        return { ok: true, affected: [] };
      }
      const affected = answer.applicationIds ?? item.members.map((m) => m.applicationId);
      item.members = item.members.filter((m) => !affected.includes(m.applicationId));
      item.waitingCount = item.members.length;
      if (!item.members.length) state.todo = state.todo.filter((t) => t !== item);
      return { ok: true, affected, rejected: [], ...(answer.template ? { template: true } : {}) };
    },
    approve: async (ids) => {
      ids.forEach((id) => {
        find(id).state = "approved";
      });
      state.todo = state.todo.filter(
        (t) => t.type !== "approval" || !ids.includes(t.members[0].applicationId),
      );
      return {
        ok: true,
        approved: ids,
        results: ids.map((id) => ({ id, approved: true, state: "approved", reason: null })),
      };
    },
    run: async () => {
      state.runtime = { running: true, paused: false };
      return { ok: true };
    },
    pause: async () => {
      state.runtime = { running: false, paused: true };
      return { ok: true };
    },
    startLogins: async () => {
      const batch = state.todo.find((t) => t.type === "login_batch");
      if (!batch) return { ok: true, sites: 0 };
      state.loginPrep.status = batch.status = "logging_in";
      batch.sites[0].status = "open";
      batch.current = batch.sites[0].siteKey;
      batch.position = 1;
      return { ok: true, sites: batch.sites.length };
    },
    login: async (site, { action }) => {
      // In the preview a batch moves to its next site after "done" or "skip".
      const batch = state.todo.find((t) => t.type === "login_batch");
      if (batch?.status === "logging_in" && ["done", "skip"].includes(action)) {
        const current = batch.sites.find((s) => s.siteKey === site && s.status === "open");
        if (current) current.status = action === "done" ? "done" : "skipped";
        const next = batch.sites.find((s) => s.status === "pending");
        if (next) {
          next.status = "open";
          batch.current = next.siteKey;
          batch.position = batch.sites.filter((s) => s.status !== "pending").length;
        } else {
          state.loginPrep.status = "idle";
          state.todo = state.todo.filter((t) => t !== batch);
        }
        if (action === "skip") return { ok: true };
      }
      if (action === "done") {
        state.todo = state.todo.filter((t) => t.site !== site);
        state.loginQueue = state.loginQueue.filter((q) => q.siteKey !== site);
      }
      if (action === "later") state.loginQueue.reverse();
      return { ok: true };
    },
    withdraw: async (id) => {
      find(id).state = "withdrawn";
      state.todo = state.todo.filter((t) => !t.members.some((m) => m.applicationId === id));
      return { ok: true };
    },
    showWindow: async () => ({ ok: true }),
    // In the preview the list's confirm answers its cards and takes the list away.
    confirmReview: async (id, { digest } = {}) => {
      const review = state.todo.find((t) => t.type === "review" && t.applicationId === id);
      if (!review || review.digest !== digest) throw new RangeError("待办已更新，请重新查看");
      const ids = new Set(review.rows.map((r) => r.todoId).filter(Boolean));
      state.todo = state.todo.filter((t) => t !== review);
      for (const item of state.todo.filter((t) => ids.has(t.id))) {
        item.members = item.members.filter((m) => m.applicationId !== id);
        item.waiting = item.members.map((m) => m.applicationId);
        item.waitingCount = item.members.length;
      }
      state.todo = state.todo.filter((t) => !ids.has(t.id) || t.members.length);
      find(id).state = "filling";
      return { ok: true, results: [], answered: ids.size };
    },
    confirmFormPreview: async () => ({ ok: true }),
    // In the preview 去填写 opens no window: the row just shows that it is being read.
    handFill: async (id, key) => {
      const review = state.todo.find((t) => t.type === "review" && t.applicationId === id);
      if (review) review.watching = key;
      return { ok: true, readable: true };
    },
    undoHand: async () => ({ ok: true }),
    // In the preview a job board's resume check and stop notice change only the shown state.
    board: async (key, { action } = {}) => {
      state.boards ??= {};
      const record = (state.boards[key] ??= {});
      if (action === "confirm") record.resumeConfirmed = true;
      if (action === "dismiss") record.stopped = null;
      return { ok: true };
    },
    // In the preview, "自己去投" pretends to fill 9 fields (none on a LinkedIn Easy Apply job).
    selfApply: async (id, { action = "open" } = {}) => {
      const app = find(id);
      const itemId = `self_apply:${id}`;
      if (action === "open") {
        if (!app.selfApply) {
          const linkedin = app.reason === "easy_apply";
          app.selfApply = { status: "open", filled: linkedin ? 0 : 9, linkedin };
          state.todo.push(selfApplyItem(app));
        }
        return { ok: true, ...clone(app.selfApply) };
      }
      if (!app.selfApply) throw new TypeError("请先点「手动投递」");
      state.todo = state.todo.filter((t) => t.id !== itemId);
      if (action === "submitted") {
        app.state = "submitted";
        app.reason = "self_applied";
        app.selfApply = { ...app.selfApply, status: "submitted" };
      } else delete app.selfApply;
      return { ok: true };
    },
    recordOutcome: async (id, { submitted }) => {
      const app = find(id);
      if (app.state !== "submit_unknown" || typeof submitted !== "boolean")
        throw new TypeError("仅结果未知的申请可核查");
      app.userOutcome = { submitted };
      app.state = submitted ? "submitted" : "failed";
      return { ok: true };
    },
    putAnswerBank: async (facts, deleteIds = []) => {
      bank.facts = bank.facts
        .filter((f) => !deleteIds.includes(f.id) && !facts.some((x) => x.id === f.id))
        .concat(clone(facts));
      return clone(bank);
    },
    resumeFile: async () => {
      state.resume.filename =
        state.resume.filename === "示例简历.pdf" ? "新版示例简历.pdf" : "示例简历.pdf";
      return clone(state.resume);
    },
  };
}

// Early HTTP branch: even unrelated tabs cannot access a real workspace or start AI.
export function demoAppResponse(pathname, method) {
  const status = { id: "ollama", name: "演示", mode: "local", state: "missing", metered: false };
  // The ring and 额度设置 read and "save" made-up numbers; nothing reaches a real wallet.
  if (pathname === "/api/ai/wallet-status" && method === "GET") return demoWalletStatus();
  if (pathname === "/api/ai/tiers" && ["GET", "PUT"].includes(method)) return demoTiersView();
  if (/^\/api\/ai\/wallets\/[^/]+\/resume$/u.test(pathname) && method === "POST")
    return demoWalletStatus();
  if (method !== "GET") return { ok: false, message: "预览模式仅支持申请页面操作" };
  if (pathname === "/api/ai")
    return {
      settings: {
        setupComplete: true,
        provider: "ollama",
        models: {},
        baseUrls: {},
        limits: {},
        ollamaMode: "screen",
      },
      presets: [{ id: "ollama", name: "演示", kind: "ollama", group: "local" }],
      keys: {},
      keysPersist: false,
      status,
      usage: { today: {}, limits: {} },
    };
  if (pathname === "/api/local-model") return status;
  if (["/api/sources", "/api/source-connections"].includes(pathname)) return [];
  if (pathname === "/api/health") return { ok: true, demo: true };
  if (pathname === "/api/workspaces/default")
    return {
      id: "default",
      profile: {},
      preferences: {},
      approvedRoles: [],
      searchPlan: [],
      jobs: [
        {
          id: "preview-new",
          title: "产品实习生",
          company: "演示公司",
          fitLevel: "strong",
          status: "new",
          shortlist: { listed: true, rank: 1, why: [] },
        },
      ],
    };
  return { ok: false, message: "预览模式不读取真实数据" };
}
