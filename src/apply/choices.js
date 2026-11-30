// The model layer of the application helper: when the fixed rules cannot settle something,
// the program turns it into a numbered multiple-choice question for the person's own local
// model, then checks the answer in code before anything is clicked or filled. Three kinds of
// question: which control starts the application, which answer-bank item a field asks for,
// and which option means exactly the saved answer. The model never sees a page, never acts,
// and a rejected or missing answer counts as "cannot decide".
//
// Prompts follow the measurement in agent-notes/model-choice/spike-page-choice/run.mjs.
// The action memory below borrows Stagehand's idea (MIT) of reusing a decision that worked;
// no code is copied.
import { createHash } from "node:crypto";
import { COMMON_QUESTIONS } from "./common-questions.js";
import { normalizeQuestion, resolutionSignature } from "./field.js";
import { USER_ONLY_KINDS, classifyQuestion } from "./question-kinds.js";
import {
  applyLike,
  appliedList,
  directSendCaption,
  foldCaption,
  jobBoard,
  ownSiteCaption,
} from "./page/platforms.js";
import { readModelJson } from "../ai/model-json.js";
import { foldAccents as fold, wordSet } from "../../public/text-fold.js";

const COMMON_IDS = COMMON_QUESTIONS.map((c) => c.id);
const commonById = (id) => COMMON_QUESTIONS.find((c) => c.id === id) ?? null;
const MAX_CONTROLS = 60;
const MAX_OPTIONS = 40;
const cut = (value, length) =>
  String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, length);

// --- Prompts -----------------------------------------------------------------------------

export function entryPrompt({ host = "", controls = [] }) {
  return [
    "You help a job applicant on a company's job page. Below is every clickable control on the page, numbered.",
    "Which ONE control starts the job application (it opens the application form)?",
    "Never choose sign-in, cookie, share, search or navigation controls. If none starts the application, answer 0.",
    `Site: ${cut(host, 120)}`,
    ...controls
      .slice(0, MAX_CONTROLS)
      .map((c, i) => `${i + 1}. ${cut(c.text, 80)}${c.inDialog ? " (inside a pop-up)" : ""}`),
    'Reply with JSON only: {"choice": <number>}',
  ].join("\n");
}

export function fieldPrompt({ question, type, options = [] }) {
  return [
    "You help fill a job application form from the applicant's saved answers.",
    "Which saved-answer item does this form field ask for? Choose exactly one item name from the list.",
    'Use "user_only" for declarations, confirmations, consents (including consent to recording or contact) and voluntary self-identification (gender, race/ethnicity, disability, veteran): the applicant answers those personally.',
    'Use "none" if no item fits (for example an essay question or an unusual question).',
    `Items: ${COMMON_IDS.join(", ")}, user_only, none`,
    `Field question: ${cut(question, 400)}`,
    `Field type: ${type}${
      options.length
        ? `; options: ${options
            .slice(0, 10)
            .map((o) => cut(o, 80))
            .join(" | ")}`
        : ""
    }`,
    'Reply with JSON only: {"item": "<item name>"}',
  ].join("\n");
}

export function optionPrompt({ value, options = [] }) {
  return [
    "You help fill a job application form. The applicant's saved answer and the field's options are below.",
    "Choose the option that means exactly the same as the saved answer. Do not choose a merely similar or broader option, and never guess.",
    "If no option means the same, answer 0.",
    `Saved answer: ${cut(value, 200)}`,
    ...options.slice(0, MAX_OPTIONS).map((o, i) => `${i + 1}. ${cut(o, 120)}`),
    'Reply with JSON only: {"choice": <number>}',
  ].join("\n");
}

export const CHOICE_SCHEMAS = Object.freeze({
  entry: {
    type: "object",
    properties: { choice: { type: "integer" } },
    required: ["choice"],
    additionalProperties: false,
  },
  option: {
    type: "object",
    properties: { choice: { type: "integer" } },
    required: ["choice"],
    additionalProperties: false,
  },
  field: {
    type: "object",
    properties: { item: { type: "string" } },
    required: ["item"],
    additionalProperties: false,
  },
});

// A reply's number (0 = none) or item name, or null when it cannot be read.
export function parseChoice(kind, text, count = 0) {
  let reply;
  try {
    reply = readModelJson(text);
  } catch {
    return null;
  }
  if (!reply || typeof reply !== "object") return null;
  if (kind === "field") {
    const item = String(reply.item ?? "").trim();
    return [...COMMON_IDS, "user_only", "none"].includes(item) ? item : null;
  }
  // A number, or a number written as text: true, "yes" or "2a" is not a choice.
  const raw = reply.choice;
  const choice =
    typeof raw === "number" || (typeof raw === "string" && /^\s*\d+\s*$/u.test(raw))
      ? Number(raw)
      : NaN;
  return Number.isInteger(choice) && choice >= 0 && choice <= count ? choice : null;
}

// --- Program checks (spec 2.2) ----------------------------------------------------------

// Sign-in, sharing, search, cookie choices, navigation and anything that submits or leaves.
// Entries that send a stored profile at once (one-click, Easy Apply, 一键, and on a job board
// 投递 or 立即沟通) are named once, in the page logic's directSendCaption, which the page itself
// uses too. 我的投递 and 投递记录 are a list of one's applications, not a way in.
const NEVER_ENTRY =
  /\b(?:last application|apply (?:with|using|via|through)|sign[ -]?(?:in|up|on|out)|log[ -]?(?:in|on|out)|register|create (?:an )?account|account|share|facebook|linkedin|twitter|instagram|youtube|whatsapp|wechat|weibo|e-?mail|search|find jobs?|cookies?|privacy|consent|accept|reject|decline|refer|referral|save|saved|bookmark|alert|subscribe|follow|submit|send|complete|finish|finali[sz]e|confirm|done|withdraw|menu|home|back|previous|next|language|similar|status|track|other jobs|view all|careers? site|talent (?:community|network)|indeed|google|apple)\b|登录|登入|注册|账户|帐户|分享|搜索|检索|cookie|隐私|接受|同意|拒绝|推荐|收藏|订阅|提交|递交|发送|完成|确认|撤回|返回|主页|首页|语言|菜单|相似/iu;

// Whether a control may be clicked as the way into an application. board: whether the page is
// on a job board, where every 投递 sends at once; unknown counts as one.
export function entryAllowed(text, { board = true } = {}) {
  const words = fold(foldCaption(text));
  return (
    Boolean(words) &&
    words.length <= 80 &&
    applyLike(words) &&
    !directSendCaption(words, { board }) &&
    !appliedList(words) &&
    !(board && /投递/u.test(words) && !ownSiteCaption(words)) &&
    !/(?:取消|撤销|撤回|成功|记录|进度|状态)/u.test(words) &&
    !NEVER_ENTRY.test(words)
  );
}
// Whether a page address is on a job board (an unreadable one counts as one).
export function boardPage(url) {
  try {
    return jobBoard(new URL(url).hostname);
  } catch {
    return true;
  }
}

const NEGATED =
  /\b(?:not|never|without|unable|ineligible|no longer|don't|do not|won't|cannot|can't)\b|无需|不需要|不需|没有|无法|不能|毋须|毋須|未/iu;
const CURRENT = /\b(?:current|currently|present|presently|now)\b|目前|当前|現在|现在|现居/iu;
const PERSONAL_WORDS =
  /\b(?:consent|agree|acknowledge|certify|declare|attest|undertake|terms|privacy|signature|sign here|gender|sex|race|ethnic\w*|hispanic|latino|disabilit\w*|veteran|pronouns?|sexual orientation|religion)\b|同意|声明|聲明|确认|確認|承诺|签名|隐私|性别|种族|民族|残障|残疾|退伍|宗教/iu;

// What a field's model answer may stand for: an answer-bank item, "user_only" (the person
// answers it), or null (cannot decide). A declaration, consent or voluntary disclosure is the
// person's whatever the model said.
export function fieldAllowed(item, field = {}) {
  if (item == null) return null;
  if (
    USER_ONLY_KINDS.includes(String(field.sectionType ?? "")) ||
    USER_ONLY_KINDS.includes(classifyQuestion(field)) ||
    PERSONAL_WORDS.test(fold(field.question))
  )
    return "user_only";
  if (item === "user_only" || item === "none") return item;
  const common = commonById(item);
  if (!common) return null;
  if (USER_ONLY_KINDS.includes(common.kind)) return "user_only";
  // An essay or open question is never filled from a stored fact.
  if (classifyQuestion(field) === "open") return "none";
  // A wish (where one wants to work, when one can start) never answers what is true now.
  if (common.kind === "preference" && CURRENT.test(fold(field.question))) return null;
  // "Do you NOT need sponsorship?" would need the opposite answer; the program cannot tell.
  if (common.valueType === "boolean" && NEGATED.test(fold(field.question))) return null;
  // A yes/no, a status from a fixed list or a date only goes where that kind of answer is asked.
  if (!answerFits(common, field)) return null;
  return item;
}

// --- Answer kind against field kind -----------------------------------------------------

const ANSWER_KIND = {
  boolean: "yes_no",
  choice: "choice",
  date: "date",
  number: "number",
  money: "number",
  list: "list",
  text: "text",
};
const FREE_TEXT = new Set(["text", "textarea"]);
const OPTION_FIELDS = new Set(["select", "combobox", "radio", "checkboxgroup"]);
// A question a person answers with yes or no: it opens with an auxiliary verb, or says so.
const YES_NO_QUESTION =
  /^(?:do|does|did|are|is|was|were|have|has|had|will|would|can|could|may|might|shall|should|must)\b|\b(?:yes\/no|yes or no|y\/n|confirm whether)\b|是否|能否|可否|有没有|有沒有|是不是|愿不愿|願不願|可不可以|会不会|會不會|[吗嗎][?？]?$/iu;
const YES_NO_OPTION =
  /^(?:yes|no|y|n|true|false|是|否|有|无|無|没有|沒有|会|會|不会|不會|愿意|願意|不愿意|不願意)$/iu;
const DATE_WORDS =
  /\b(?:dates?|when|years?|months?|days?|time|start(?:ing)?|availab\w*|graduat\w*|dob|birthday|born|completion|completed|period|yyyy|mm\/yyyy|mm\/yy|dd\/mm(?:\/yyyy)?|mm\/dd(?:\/yyyy)?)\b|日期|时间|時間|何时|何時|年份|月份|出生|毕业|畢業|入学|入學|到岗|到崗|入职|入職|离职|離職/iu;
// A short question ending in "?" is a yes/no one only with such a word, and never when it asks
// which, what or for one's current or previous something.
const WH_START =
  /^(?:what|which|who|whom|whose|where|when|why|how|name|list|describe|explain|tell|please|current|previous|your)\b/iu;
const YES_NO_CUE =
  /\b(?:willing(?:ness)?|open|able|required?|requires|need(?:ed|s)?|eligible|authori[sz]ed|entitled|comfortable|happy|prepared|ok|okay|available|interested)\b|愿意|願意|需要|可以|接受|能否/iu;
// Such a short question asks for something else than yes or no when it has a question word
// anywhere ("If willing to relocate, preferred city?", "您需要多长时间才能到岗？") or names a
// kind of thing ("需要的签证类型？", "Driving licence class required?"), and when it is long.
// "If" and "when" alone only set a condition ("Willing to relocate if required?"); they ask
// for something else when a question word or a kind of thing follows, which these find
// anyway, and a closing "when?" asks for a time. 何 counts only as a question word (何时,
// 如何), not inside 任何.
const WH_ANYWHERE =
  /\b(?:what|which|who|whom|whose|where|why|how|preferred)\b|\bwhen\s*[?？]$|什么|甚麼|哪|多少|多久|多长|多長|几|幾|怎样|怎樣|怎么|怎麼|如何|何时|何時|何地|何种|何種|为何|為何/iu;
// A closing condition that only says when the yes would apply.
const CONDITION_TAIL = /[\s,，]*\b(?:if|when)\s+(?:required|needed|necessary)\s*(?=[?？]$)/iu;
const ASKS_FOR_KIND =
  /\b(?:type|kind|class|category|level|grade|name|amount|frequency|duration|percentage)\b|类型|類型|种类|種類|类别|類別|名称|名稱|级别|級別|等级|等級|方式|频率|頻率|程度/iu;
const shortQuestion = (value) =>
  (value.match(/\p{Script=Han}/gu) ?? []).length <= 12 &&
  value
    .replace(/\p{Script=Han}+/gu, " ")
    .split(/\s+/u)
    .filter(Boolean).length <= 8;
// "From" and "To" ask for a date in a school or job record.
const RECORD_DATE_WORDS = /^(?:from|to|start|end)(?: date)?\s*(?:\([^)]*\))?\s*[:：]?$/iu;
// A question's own words: a leading number or bullet ("1.", "Q3.", "*") and a "Label:" heading
// before the question itself are not part of it.
function questionProper(question) {
  const text = question.replace(/^(?:q?\d+[.)、:：]?|[*＊✱•-])\s*/iu, "");
  const labelled = text.match(/^[^:：?？]{1,60}[:：]\s*(\S.*)$/u);
  return labelled ? labelled[1] : text;
}
// Words that say nothing about what is asked for, the yes/no words among them ("Willing to
// work overtime?" is not about relocation because relocation's question says "willing").
const TOPIC_STOP = new Set(
  "the and for you your are have has had with what which how who this that from any all our can will would please current currently present now preferred status type level number details information info willing willingness able require required requires need needed needs comfortable happy prepared okay open interested 身份 信息 类型 類型 状态 狀態 情况 情況 愿意 願意 需要 可以 能否 是否 接受".split(
    " ",
  ),
);
// Three letters or more, digits included; no single Chinese character.
const topicWords = (value) =>
  wordSet(value, {
    stop: TOPIC_STOP,
    min: 3,
    shortDigits: false,
    hanSingle: false,
    stopPairs: true,
  });
// "resident" and "residency", "country" and "countries" name the same thing.
const sameWord = (a, b) =>
  a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));
// Whether the field's question names what the item is about, in any of the item's phrasings.
function asksAbout(common, question) {
  const asked = [...topicWords(question)];
  return common.phrasings.some((p) =>
    [...topicWords(p.text)].some((word) => asked.some((other) => sameWord(word, other))),
  );
}
// Options a form shows for a yes/no question; placeholders and "Other" do not count.
const realOptions = (field) =>
  (field.options ?? []).map((o) => fold(o)).filter((o) => o && !OTHER_OPTION.test(o));

// Whether an item's kind of answer can go into this field. A free-text box takes a yes/no only
// when its question is a yes/no question, and a status from a fixed list or a date only when
// its question names that very thing; a single checkbox takes only a yes/no; a date field only
// a date; a menu of yes and no only a yes/no, and a menu without yes or no never takes a
// yes/no unless its question is one.
export function answerFits(common, field) {
  const kind = ANSWER_KIND[common.valueType] ?? "text";
  const type = String(field.type ?? "text");
  const question = fold(field.question);
  if (type === "file" || type === "consent") return false;
  if (type === "checkbox") return kind === "yes_no";
  if (type === "date" || type === "month") return kind === "date";
  if (["email", "tel", "number"].includes(type)) return !["yes_no", "date", "list"].includes(kind);
  const proper = questionProper(question);
  // A yes/no question by its form, or a short one ending in "?" that names this very thing
  // with a yes/no word ("Willing to relocate?", "Visa sponsorship required?").
  const plain = proper.replace(CONDITION_TAIL, "");
  const yesNoQuestion =
    YES_NO_QUESTION.test(proper) ||
    (/[?？]$/u.test(plain) &&
      shortQuestion(plain) &&
      !WH_START.test(plain) &&
      !WH_ANYWHERE.test(plain) &&
      !ASKS_FOR_KIND.test(plain) &&
      YES_NO_CUE.test(plain) &&
      asksAbout(common, plain));
  if (FREE_TEXT.has(type)) {
    if (kind === "yes_no") return yesNoQuestion;
    if (kind === "choice") return asksAbout(common, question);
    if (kind === "date")
      return (
        DATE_WORDS.test(question) ||
        asksAbout(common, question) ||
        (["education", "employment"].includes(field.sectionType) && RECORD_DATE_WORDS.test(proper))
      );
    return true;
  }
  if (OPTION_FIELDS.has(type)) {
    const options = realOptions(field);
    if (!options.length) return true;
    const yesNo = options.every((o) => YES_NO_OPTION.test(o));
    if (yesNo) return kind === "yes_no";
    if (kind === "yes_no") return options.some((o) => YES_NO_OPTION.test(o)) || yesNoQuestion;
    return true;
  }
  return true;
}

const GENERIC = new Set(
  "a an the of and or in at for to with on by from de la le des du da di van von y e et und university universiti universitas college school institute institution academy national international state city faculty department degree level status option type yes no other others".split(
    " ",
  ),
);
const OTHER_OPTION =
  /^(?:other|others|other \(.*\)|other:?.*|something else|none of (?:the|these) (?:above|options)|not listed|prefer not to (?:say|answer|disclose)|n\/?a|not applicable|select|select one|select\.\.\.|choose|please select|--+)$|^(?:其他|其它|以上都不是|不愿透露|请选择|无)$/iu;
// "Other", "N/A", "Prefer not to say" and placeholders: options that stand for no answer.
export const otherOption = (text) => OTHER_OPTION.test(fold(text));
// Letters-or-digits words, diacritics and case ignored; a single letter is not a word.
const wordsOf = (value) =>
  fold(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 || /\d/u.test(word));
// Words that carry meaning. A run of Chinese characters also gives its two-character pieces,
// so "新加坡" meets "新加坡共和国".
export const meaningful = (value) => wordSet(value, { stop: GENERIC });

// Whether an option a model picked may be chosen for a saved answer: never "Other", never a
// placeholder, and it must share a meaningful word with the answer, unless the answer is a
// dialling code and the option is exactly that country's form, like "Singapore (+65)" for
// "+65". A one-word option that names only part of a longer answer ("Business" for "Business
// Analytics") is broader than the answer, and is refused too.
export function optionAllowed(value, option) {
  const answer = typeof value === "boolean" ? (value ? "Yes" : "No") : String(value ?? "");
  const text = String(option ?? "").trim();
  if (!text || OTHER_OPTION.test(fold(text))) return false;
  const code = answer.trim().match(/^\+(\d{1,4})$/u);
  if (code) return new RegExp(`^[^()+]*\\(\\+${code[1]}\\)$`, "u").test(text);
  if (fold(text) === fold(answer)) return true;
  const mine = meaningful(answer);
  const shared = [...meaningful(text)].filter((word) => mine.has(word));
  if (!shared.length) return false;
  if (wordsOf(text).length === 1 && wordsOf(answer).length > 1 && !/\d/u.test(shared[0]))
    return false;
  return true;
}

// --- The chooser ------------------------------------------------------------------------

// Errors that mean there is no model to ask right now, as opposed to a bad answer.
const UNAVAILABLE = new Set([
  "local_model_unavailable",
  "local_model_unreachable",
  "ai_not_local",
  "ai_not_set",
  "ai_stopped",
  "ai_limit_reached",
  "ai_auth_failed",
  "ai_cli_missing",
  "ai_quota_exhausted",
  // Ollama answered with an HTTP error (out of memory, a model still being pulled, a server
  // fault): the model gave no answer at all, which is not its "cannot decide".
  "local_model_failed",
]);

const LATE = new Set(["choice_timeout", "local_model_timeout"]);
const lateOf = (reply) => (reply.late ? { late: true } : {});

const withTimeout = (promise, ms) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("The model did not answer in time");
        error.code = "choice_timeout";
        reject(error);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

// One question to the model: its reply text, or { code } when there is none. No answer in
// time means the model is not answering now (busy, still loading, stuck); that is asked again
// on a later run and is not the model's "cannot decide".
export async function askModel(ask, { kind, prompt, schema, timeoutMs, maxOutputTokens }) {
  try {
    const text = await withTimeout(
      Promise.resolve().then(() =>
        ask({
          kind,
          prompt,
          schema,
          timeoutMs,
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
        }),
      ),
      timeoutMs,
    );
    return { text };
  } catch (error) {
    if (LATE.has(error?.code)) return { code: "model_unavailable", late: true };
    return { code: UNAVAILABLE.has(error?.code) ? "model_unavailable" : "no_answer" };
  }
}

// ask({ kind, prompt, schema, timeoutMs }) returns the model's reply text; it throws when no
// model can be asked. identity() names the person's model choice (connection and model), so
// a change of model can be noticed. Every answer goes through the checks above; one attempt,
// no retries.
export function createModelChooser({ ask, identity = async () => null, timeoutMs = 30_000 }) {
  async function call(kind, prompt, count) {
    const reply = await askModel(ask, { kind, prompt, schema: CHOICE_SCHEMAS[kind], timeoutMs });
    if (reply.code) return reply;
    const text = reply.text;
    const parsed = parseChoice(kind, text, count);
    return parsed === null ? { code: "no_answer" } : { parsed };
  }
  return {
    identity: async () => {
      try {
        return (await identity()) ?? null;
      } catch {
        return null;
      }
    },
    async entry({ host, controls }) {
      const list = (controls ?? []).slice(0, MAX_CONTROLS);
      if (!list.length) return { ok: false, code: "none" };
      const reply = await call("entry", entryPrompt({ host, controls: list }), list.length);
      if (reply.code) return { ok: false, code: reply.code, ...lateOf(reply) };
      if (reply.parsed === 0) return { ok: false, code: "none" };
      const control = list[reply.parsed - 1];
      // A pick that sends a stored profile at once is the person's (自己去投), not a model's
      // mistake another model could fix.
      const board = host ? jobBoard(host) : true;
      if (directSendCaption(control.text, { board })) return { ok: false, code: "direct" };
      if (!entryAllowed(control.text, { board })) return { ok: false, code: "rejected" };
      return { ok: true, text: control.text, index: reply.parsed };
    },
    async field(field) {
      const options = (field.options ?? []).map(String);
      const reply = await call(
        "field",
        fieldPrompt({ question: field.question, type: field.type, options }),
      );
      if (reply.code) return { ok: false, code: reply.code, ...lateOf(reply) };
      const item = fieldAllowed(reply.parsed, field);
      if (item === null) return { ok: false, code: "rejected" };
      if (item === "none") return { ok: false, code: "none" };
      if (item === "user_only") return { ok: true, item, code: "user_only" };
      return { ok: true, item };
    },
    async option({ value, options }) {
      const list = (options ?? []).map(String).slice(0, MAX_OPTIONS);
      if (!list.length) return { ok: false, code: "none" };
      const reply = await call("option", optionPrompt({ value, options: list }), list.length);
      if (reply.code) return { ok: false, code: reply.code, ...lateOf(reply) };
      if (reply.parsed === 0) return { ok: false, code: "none" };
      const option = list[reply.parsed - 1];
      if (!optionAllowed(value, option)) return { ok: false, code: "rejected" };
      return { ok: true, option, index: reply.parsed };
    },
  };
}

// --- What the runner keeps per application ----------------------------------------------

export const valueHash = (value) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null))
    .digest("hex")
    .slice(0, 32);

// The rules' extra context for one field from this application's model decisions: the
// answer-bank item a field asks for, and the option a saved answer stands for.
export function choiceContext(app, field) {
  const signature = resolutionSignature(field);
  const own = (app?.choices ?? []).filter(
    (c) => c.fieldKey === field.key && c.signature === signature,
  );
  const hint = own.find((c) => c.kind === "field" && c.commonId);
  const picks = own.filter((c) => c.kind === "option" && c.option);
  // The model took it for a declaration or disclosure: the person answers it, never the bank.
  const personal = own.some((c) => c.kind === "field" && c.code === "user_only");
  return {
    ...(hint ? { commonHint: hint.commonId } : {}),
    // The school or job record the agent's mapping named; the matcher checks it again.
    ...(hint?.factId ? { recordFact: hint.factId } : {}),
    ...(personal ? { kindGuess: "declaration" } : {}),
    ...(picks.length
      ? {
          pickOption: (value, options) =>
            picks.find((c) => c.valueHash === valueHash(value) && options.includes(c.option))
              ?.option,
        }
      : {}),
  };
}

// --- Action memory (no values) ----------------------------------------------------------

const MEMORY_LIMIT = 300;
export const memoryKey = ({ kind, place, step, question = "", type = "" }) =>
  JSON.stringify([kind, fold(place), normalizeQuestion(step), normalizeQuestion(question), type]);

// A decision confirmed on the page: a field's answer-bank item after its value was read back,
// or the text of the control that opened the application form.
export function rememberChoice(memory = [], entry, at) {
  const key = memoryKey(entry);
  const kept = memory.filter((m) => m.key !== key);
  kept.push({ key, kind: entry.kind, answer: entry.answer, at });
  return kept.slice(-MEMORY_LIMIT);
}

export function recallChoice(memory = [], entry) {
  const key = memoryKey(entry);
  return memory.find((m) => m.key === key)?.answer ?? null;
}
