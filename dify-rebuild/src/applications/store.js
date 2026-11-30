import { createHash, randomUUID } from "node:crypto";
import { recognizedFields } from "./fields.js";
import { fixtureFor } from "./fixtures.js";
import { commonQuestion, USER_ONLY_KINDS } from "./rules.js";

const attachments = ["模拟简历 A", "模拟简历 B"];
const professionalPrompt =
  /\b(?:experience|project|projects|skills|research|career goals|motivation)\b|经历|经验|项目|技能|研究|职业目标|动机/iu;
export class ApplicationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const humanOnly = (field) =>
  field.thirdParty || field.type === "file" || USER_ONLY_KINDS.includes(field.kind);
export function choices(field) {
  if (field.type === "file") return attachments;
  if (["checkbox", "consent"].includes(field.type)) return ["是", "否"];
  return field.options;
}

function validAnswer(field, answer) {
  if (typeof answer !== "string" || !answer.trim() || answer.length > (field.maxLength ?? 2000))
    return false;
  const options = choices(field);
  if (options.length) {
    return (
      options.includes(answer) && !(field.required && field.type === "checkbox" && answer !== "是")
    );
  }
  if (["select", "radio"].includes(field.type)) return false;
  if (field.type === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(answer);
  if (field.type === "date") {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(answer)) return false;
    const date = new Date(`${answer}T00:00:00.000Z`);
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === answer;
  }
  if (field.type === "month") return /^\d{4}-(0[1-9]|1[0-2])$/u.test(answer);
  if (field.type === "number")
    return (
      /^-?\d+(?:\.\d+)?$/u.test(answer) &&
      Number.isFinite(Number(answer)) &&
      (!field.min || Number(answer) >= Number(field.min)) &&
      (!field.max || Number(answer) <= Number(field.max))
    );
  return true;
}

export const unanswered = (application) =>
  application.fields.filter((field) => !application.answers[field.key]);
export function reviewToken(application) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        application.id,
        application.revision,
        application.fields.map(({ signature, key }) => [
          key,
          signature,
          application.answers[key] ?? null,
        ]),
      ]),
    )
    .digest("hex");
}

export function createApplicationStore(db, workspace) {
  db.exec(`CREATE TABLE IF NOT EXISTS simulated_applications (
    workspace TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY(workspace,id)
  )`);
  const select = db.prepare(
    "SELECT revision, state FROM simulated_applications WHERE workspace=? AND id=?",
  );
  const unpack = (record) => record && { ...JSON.parse(record.state), revision: record.revision };
  const get = (id) => unpack(select.get(workspace, id));
  const list = () =>
    db
      .prepare("SELECT revision,state FROM simulated_applications WHERE workspace=? ORDER BY rowid")
      .all(workspace)
      .map(unpack);
  function requireCurrent(id, revision) {
    const app = get(id);
    if (!app) throw new ApplicationError("这份模拟申请不存在。", 404);
    if (String(app.revision) !== String(revision))
      throw new ApplicationError("这份申请已更新，请重新打开审阅。", 409);
    return app;
  }
  function write(application, state) {
    const { revision, ...payload } = state;
    const result = db
      .prepare(
        `UPDATE simulated_applications SET revision=revision+1,state=?
      WHERE workspace=? AND id=? AND revision=?`,
      )
      .run(JSON.stringify(payload), workspace, application.id, application.revision);
    if (!result.changes) throw new ApplicationError("这份申请已更新，请重新打开审阅。", 409);
    return get(application.id);
  }
  return {
    get,
    list,
    create(id, snapshot) {
      const fixture = fixtureFor(id);
      if (!fixture) throw new ApplicationError("这份模拟表单不存在。", 404);
      const current = get(id);
      if (current) return current;
      const fields = recognizedFields(snapshot);
      const state = {
        id,
        title: fixture.title,
        company: fixture.company,
        fields,
        drafts: {},
        answers: {},
        confirmed: null,
        draftRun: null,
      };
      db.prepare("INSERT OR IGNORE INTO simulated_applications VALUES (?, ?, 1, ?)").run(
        workspace,
        id,
        JSON.stringify(state),
      );
      return get(id);
    },
    async draft(id, revision, run) {
      const current = requireCurrent(id, revision);
      if (current.confirmed) throw new ApplicationError("请先重新打开这份已确认的申请。", 409);
      const result = await prepareDrafts(current, workspace, run);
      // A late model response must not overwrite an intervening human edit.
      return write(current, { ...current, drafts: result.drafts, draftRun: result.status });
    },
    save(id, revision, form) {
      const current = requireCurrent(id, revision);
      if (current.confirmed) throw new ApplicationError("请先重新打开这份已确认的申请。", 409);
      const answers = { ...current.answers };
      for (const field of current.fields) {
        const action = form.get(`action-${field.key}`);
        if (action === null || action === "unchanged") continue;
        if (action === "clear") {
          delete answers[field.key];
        } else if (action === "skip" && !field.required) {
          answers[field.key] = { mode: "skip" };
        } else if (action === "answer" || action === "draft") {
          const isDraft = action === "draft";
          const draft = current.drafts[field.key];
          const value = isDraft ? draft?.text : form.get(`value-${field.key}`)?.trim();
          if ((isDraft && humanOnly(field)) || !validAnswer(field, value)) {
            throw new ApplicationError(`请核对字段“${field.question}”的答案。`);
          }
          answers[field.key] = isDraft
            ? { mode: "draft", value, evidence: draft.evidence }
            : { mode: "human", value };
        } else {
          throw new ApplicationError(`字段“${field.question}”需要有效的处理方式。`);
        }
      }
      return write(current, { ...current, answers });
    },
    confirm(id, revision, token, reviewed) {
      const current = requireCurrent(id, revision);
      if (current.confirmed) throw new ApplicationError("这份模拟申请已确认。", 409);
      if (reviewed !== "yes" || token !== reviewToken(current) || unanswered(current).length) {
        throw new ApplicationError("请先处理所有字段，再审阅并确认本份申请。", 409);
      }
      return write(current, { ...current, confirmed: { at: new Date().toISOString(), token } });
    },
    reopen(id, revision) {
      const current = requireCurrent(id, revision);
      if (!current.confirmed) return current;
      return write(current, { ...current, confirmed: null });
    },
  };
}

async function prepareDrafts(application, workspace, run) {
  const fixture = fixtureFor(application.id);
  const drafts = {};
  const questions = [];
  for (const field of application.fields) {
    if (humanOnly(field) || application.answers[field.key]) continue;
    const type = commonQuestion(field.question, field)?.common.id;
    const exact = fixture.facts[type];
    if (exact && validAnswer(field, exact)) {
      drafts[field.key] = { text: exact, evidence: ["模拟候选人的已确认资料"] };
    } else if (
      field.kind === "open" &&
      field.type === "textarea" &&
      professionalPrompt.test(field.question)
    ) {
      questions.push({ id: field.key, question: field.question });
    }
  }
  if (!questions.length || !run)
    return { drafts, status: questions.length ? "local_only" : "complete" };
  const inputs = {
    schema_version: "1",
    workspace_ref: workspace,
    request_id: randomUUID(),
    questions_json: JSON.stringify(questions),
    facts_json: JSON.stringify(fixture.evidence.map(([id, text]) => ({ id, text }))),
  };
  const facts = new Map(fixture.evidence);
  try {
    const result = await run(inputs);
    for (const key of ["schema_version", "workspace_ref", "request_id"]) {
      if (result[key] !== inputs[key]) throw new Error("Unexpected workflow response");
    }
    const selections = JSON.parse(result.selections_json)?.picks;
    if (!Array.isArray(selections) || selections.length > questions.length)
      throw new Error("Unexpected workflow response");
    const fields = new Map(
      application.fields
        .filter(({ key }) => questions.some(({ id }) => id === key))
        .map((field) => [field.key, field]),
    );
    const chosen = {};
    for (const pick of selections) {
      const field = fields.get(pick?.id);
      if (
        !field ||
        !Array.isArray(pick.facts) ||
        pick.facts.length > 2 ||
        new Set(pick.facts).size !== pick.facts.length ||
        pick.facts.some((id) => !facts.has(id))
      ) {
        throw new Error("Invalid workflow evidence");
      }
      fields.delete(pick.id);
      const evidence = pick.facts.map((id) => facts.get(id));
      const text = evidence.join(field.question.match(/\p{Script=Han}/u) ? "" : " ");
      if (validAnswer(field, text)) chosen[field.key] = { text, evidence };
    }
    return { drafts: { ...drafts, ...chosen }, status: "complete" };
  } catch {
    return { drafts, status: "workflow_failed" };
  }
}
