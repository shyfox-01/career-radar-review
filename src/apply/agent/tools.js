// The agent's tools on one page of an application. The agent drives the page with them and
// judges every field itself, boundaries included; the program keeps only hard lines, inside
// the tools:
// - there is no tool that sends an application, and none presses anything but the page's own
//   forward button (which the rules then press) or an entry link the GET-link policy allows;
// - a password field is never written; declarations, consents, voluntary and sensitive
//   questions are the person's, and the tools refuse those they recognise as a backstop;
// - fill and choose-with-ref write a value the program takes from the person's library (saved
//   facts, approved company answers, templates) by its id, fitted and read back;
// - text the agent writes itself (write_text, a choose without a library id) may go on the page
//   and is marked as the agent's in the review list with what it stands on; it enters the
//   library only when the person approves it there;
// - longer drafts the person should see first (propose_answer) go to the review list only.
// Every refusal says why and what to do instead, and never stops the application.
import { createHash } from "node:crypto";
import { COMMON_QUESTIONS } from "../common-questions.js";
import { fieldAllowed } from "../choices.js";
import { answerText, fitOptionAllowed, fitWithoutModel } from "../drafts.js";
import { resolutionSignature, sectionCategory } from "../field.js";
import { normalizeOrg } from "../answer-bank.js";
import { perJobQuestion } from "../question-kinds.js";
import { currentRefusal, shapeRefusal } from "./checks.js";
import {
  SELF_FACTS,
  fitDate,
  fitPhone,
  idValue,
  inSection,
  personLine,
  refereeField,
  sectionKind,
  selfValue,
} from "./lines.js";

export const TOOL_NAMES = Object.freeze([
  "read_page",
  "query_memory",
  "get_resume",
  "get_job",
  "fill",
  "choose",
  "write_text",
  "propose_answer",
  "leave_to_person",
  "fill_many",
  "add_entry",
  "open_entry",
  "suggest_entry",
  "press_control",
  "go_back",
  "close_dialog",
  "wait_page",
  "next",
  "finish",
]);
// On a page with no form, the agent finds its own way to the application form with these;
// on a form, all but these.
export const ENTRY_TOOLS = Object.freeze([
  "read_page",
  "suggest_entry",
  "open_entry",
  "press_control",
  "go_back",
  "close_dialog",
  "wait_page",
  "finish",
]);
const ENTRY_ONLY = new Set(ENTRY_TOOLS.filter((name) => !["read_page", "finish"].includes(name)));
export const FORM_TOOLS = Object.freeze(TOOL_NAMES.filter((name) => !ENTRY_ONLY.has(name)));
// The main agent's extra tool when section helpers are switched on (session.js).
export const SECTION_HELPER_TOOL = "fill_section";
// A section helper's own session sees one section and writes only there.
export const SECTION_TOOLS = Object.freeze([
  "read_page",
  "query_memory",
  "get_resume",
  "fill",
  "choose",
  "write_text",
  "fill_many",
  "add_entry",
  "leave_to_person",
  "finish",
]);
// At most this many items in one fill_many call, and blocks added to one section on a page.
export const FILL_MANY_MAX = 25;
export const ADDS_PER_SECTION = 8;

const CONTACT = new Set(["email", "phone", "address", "address_line2", "postal_code"]);
const OPTION_TYPES = new Set(["select", "radio", "combobox", "checkboxgroup"]);
const TEXT_TYPES = new Set(["text", "textarea", "number", "date", "month", "url", "combobox"]);
const commonById = new Map(COMMON_QUESTIONS.map((c) => [c.id, c]));
const keyOf = (field) => `${field.key}\u0000${resolutionSignature(field)}`;
// Ids in letters only: one sent to a plan model must never look like a phone number, which
// the contact filter would cut out of the tools' results.
const short = (value) =>
  createHash("sha256")
    .update(String(value))
    .digest("hex")
    .slice(0, 10)
    .replace(/[0-9a-f]/gu, (c) => "abcdefghijklmnop"[parseInt(c, 16)]);
// Longer than this, an answer is a draft for the person to see first (propose_answer).
export const WRITE_TEXT_MAX = 400;
const HIDDEN = "[saved and hidden; fill writes it]";

const FIELD = { type: "integer", description: "Field number from read_page (#N)." };
const BASIS = {
  type: "string",
  description:
    "What the text stands on: ids from query_memory, get_resume or get_job, and a few words (for example 'm: f_ab12 school name; the page asks for it after Other').",
};
const object = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export function toolSpecs({ entry = false, sections = false } = {}) {
  const read = {
    name: "read_page",
    description:
      "Read the page: every field with its number, type, whether it is required, its section, its current value or state and its visible options (menus, radio groups and open search menus); the buttons; any error messages. Call it first, and again after a choice that may show new fields.",
    inputSchema: object({}),
  };
  const finish = {
    name: "finish",
    description:
      "End your work on this page. Call it when every open field is filled, proposed or left to the person (on an entry page, after open_entry). The program then checks the page itself; nothing is ever sent.",
    inputSchema: object(
      { summary: { type: "string", description: "One or two sentences on what you did." } },
      ["summary"],
    ),
  };
  const button = object({ button: { type: "integer", description: "Button number (B#)." } }, [
    "button",
  ]);
  if (entry)
    return [
      read,
      {
        name: "suggest_entry",
        description:
          "Ask the program's rules which control on this page starts the application (a single Apply, Apply manually or Autofill with resume, or the control chosen here before). Take it or not.",
        inputSchema: object({}),
      },
      {
        name: "open_entry",
        description:
          "Follow one of the page's controls (B numbers from read_page) that is a link: the program loads its address, on this site or another one on the way to the application. Use it for an Apply or Apply on company site link.",
        inputSchema: button,
      },
      {
        name: "press_control",
        description:
          "Press one of the page's controls (B#) that is not a link: a tab, View job, Apply, Continue to application, I'm interested. The program refuses any control that sends anything (a stored profile, a resume, a form) and holds back what the page tries to send meanwhile; read_page again after it.",
        inputSchema: button,
      },
      {
        name: "go_back",
        description: "Go back one page in this window, after a control led somewhere useless.",
        inputSchema: object({}),
      },
      {
        name: "close_dialog",
        description:
          "Close a dialog drawn over the page (a newsletter, job alert or 'stay signed in' box) with its own close or cancel control. Sign-in dialogs and cookie notices are the program's.",
        inputSchema: object({}),
      },
      {
        name: "wait_page",
        description: "Wait a few seconds for a page still drawing its buttons, then read_page.",
        inputSchema: object({}),
      },
      finish,
    ];
  const form = [
    read,
    {
      name: "query_memory",
      description:
        "Search the person's library: saved facts (name, contact, schools and jobs with their dates and whether current, location, links...), answers they approved for this company, and their templates. Each entry has an id to use with fill, choose or as a basis. With no query it lists everything. Says plainly when nothing matches.",
      inputSchema: object({
        query: { type: "string", description: "Words to look for, or empty for all." },
      }),
    },
    {
      name: "get_resume",
      description:
        "Read the person's resume in sections (ids r_...). Resume text can be the basis of write_text or propose_answer; fill takes only library ids.",
      inputSchema: object({
        query: { type: "string", description: "Words to look for, or empty for all." },
      }),
    },
    {
      name: "get_job",
      description: "Read the job description kept for this application (ids j_...).",
      inputSchema: object({}),
    },
    {
      name: "fill",
      description:
        "Fill a field with a library entry. You give only its id; the program takes the value, checks it fits the field, fits it (text, date, number, or the one option that says the same), writes it and reads it back.",
      inputSchema: object(
        { field: FIELD, ref: { type: "string", description: "Library id from query_memory." } },
        ["field", "ref"],
      ),
    },
    {
      name: "choose",
      description:
        "Pick one visible option of a menu, radio group or checkbox group, 'Other' included. With a library id (ref) the program checks the option says the same as that entry. Without one it is your own choice: give its basis; it is shown to the person for approval.",
      inputSchema: object(
        {
          field: FIELD,
          option: {
            type: ["integer", "string"],
            description: "Option number from read_page (1-based), or the option's exact words.",
          },
          ref: { type: "string", description: "Library id the option stands for (optional)." },
          basis: BASIS,
        },
        ["field", "option"],
      ),
    },
    {
      name: "write_text",
      description: `Write a short text of your own into a text field (for example the school's name in the box that appears after choosing Other, or a library answer adapted to this company and question). It goes on the page and into the review list marked as yours, with its basis; it enters the library only if the person approves it. Up to ${WRITE_TEXT_MAX} characters; longer drafts go to propose_answer.`,
      inputSchema: object(
        {
          field: FIELD,
          text: { type: "string", description: "The text to write." },
          basis: BASIS,
        },
        ["field", "text", "basis"],
      ),
    },
    {
      name: "propose_answer",
      description:
        "Suggest an answer the person should see before anything is written (a long answer, an essay, a judgement you are unsure of). It goes to the review list; nothing goes on the page. For a menu, the text is one option's words.",
      inputSchema: object(
        {
          field: FIELD,
          text: { type: "string", description: "The suggested answer." },
          refs: {
            type: "array",
            items: { type: "string" },
            description: "Ids it stands on (library, resume or job; may be empty).",
          },
        },
        ["field", "text", "refs"],
      ),
    },
    {
      name: "leave_to_person",
      description:
        "Leave fields to the person: their own choice or knowledge, nothing in the library or resume answers it, a declaration, consent or voluntary question, or a field a tool refused. Give one field, or several at once in fields.",
      inputSchema: object(
        {
          field: FIELD,
          fields: {
            type: "array",
            items: { type: "integer" },
            description: "Several field numbers at once (instead of field).",
          },
          why: { type: "string", description: "A few words." },
        },
        ["why"],
      ),
    },
    {
      name: "fill_many",
      description: `Do several fields in one call, up to ${FILL_MANY_MAX}. Each item is one of: {field, ref} (fill from the library), {field, option, ref?, basis?} (choose an option), {field, text, basis} (write_text). Each item gets exactly the checks and read-back of its own tool, and the result says per item what happened; refused items are not written.`,
      inputSchema: object(
        {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                field: FIELD,
                ref: { type: "string", description: "Library id (fill, or choose with ref)." },
                option: {
                  type: ["integer", "string"],
                  description: "Option number or its exact words (choose).",
                },
                text: { type: "string", description: "Text to write (write_text)." },
                basis: BASIS,
              },
              required: ["field"],
              additionalProperties: false,
            },
          },
        },
        ["items"],
      ),
    },
    {
      name: "add_entry",
      description:
        "Add one more block to a repeating section (another job, school, language, certificate) with the page's own Add control (A# from read_page). Add a block for each library record the section asks for that has no block yet, then fill the new block's fields. The result lists the page again with the new fields.",
      inputSchema: object(
        { button: { type: "integer", description: "Add control number (A#)." } },
        ["button"],
      ),
    },
    {
      name: "fill_section",
      description:
        "Hand one repeating section (work history, education, languages, certificates) to a helper that sees only that section's fields and Add control and the matching library records, adds the blocks it needs and fills them, then reports. Use it for each repeating section instead of filling those blocks yourself.",
      inputSchema: object(
        {
          section: {
            type: "string",
            description:
              "The section's name as read_page shows it (an Add control's section, or a field's section).",
          },
        },
        ["section"],
      ),
    },
    {
      name: "next",
      description:
        "Ask the program to go to the next page with the page's forward button (B# from read_page). The program presses it itself, only if it is the page's single forward button and every field checks out. Nothing is ever sent.",
      inputSchema: object({ button: { type: "integer", description: "Button number (B#)." } }, [
        "button",
      ]),
    },
    finish,
  ];
  return sections ? form : form.filter((spec) => spec.name !== SECTION_HELPER_TOOL);
}

const words = (value) =>
  new Set(
    String(value ?? "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 2),
  );

// ctx (from the runner, one page): {
//   app, entry: [{ text }] | null, tier,
//   observe(): { buttons, errors, url } after reading the page again (app.fields refreshed),
//   live(): Map fieldKey → value read from the window now,
//   expectedFor(field), personOnly(field) → reason words | null, needsWindow(field),
//   write(field, value) → { code: "ok" | "window" | "failed" },
//   bank(), templates(), today, resume(query), job(),
//   propose(field, { text, refs }), forward(text), openEntry(text),
//   step() → stop reason | null (the application's backstop, counted per call),
//   log(tool, code)
// }
const foldWords = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#.]+/gu, " ")
    .trim();
const PERSON_NUMBER =
  /\b(?:salary|compensation|remuneration|pay(?: expectation)?|package|ctc|wages?|stipend|(?:hourly|daily|monthly|annual|expected|day) rate|rate of pay)\b|\b(?:start(?:ing)? date|commenc(?:e|ement|ing)|available (?:to|from) (?:start|join)|availability (?:to|for) (?:start|join)|earliest (?:start|date|availability)|(?:when|how soon) (?:can|could|would|will) you (?:start|join|commence|begin)|notice period|availability date|date available)\b|薪资|薪水|薪酬|工资|待遇|月薪|年薪|时薪|日薪|津贴|入职|到岗|可开始|通知期/iu;
// A question about a number only the person can give.
const personNumber = (field) =>
  PERSON_NUMBER.test(`${field.question ?? ""} ${field.hint ?? ""}`) &&
  !/\b(?:graduat\w*|completion|expected to finish)\b|毕业/iu.test(field.question ?? "");
const LINKISH =
  /\b(?:url|link|linkedin|github|gitlab|portfolio|website|homepage|blog|behance|dribbble)\b|网址|链接|主页|作品集/iu;
// A link the agent would write: a web address in the value, or text into a box that asks for
// a link. A choice among the page's own options ("LinkedIn" for how one heard) is not one.
const linkLike = (field, value) =>
  /https?:\/\/|www\.|linkedin\.com\/|github\.com\//iu.test(
    Array.isArray(value) ? value.join(" ") : String(value ?? ""),
  ) ||
  (["text", "url", "textarea"].includes(field.type) &&
    (field.type === "url" || LINKISH.test(field.question ?? "")));

export function createPageTools(ctx) {
  const { app } = ctx;
  const entry = Array.isArray(ctx.entry);
  // Read afresh: moving the application to another state gives it a new copy of this record.
  const work = () => (app.agentWork ??= { left: [], proposed: [], done: [] });
  const ended = { value: null, summary: null, done: false };
  let fieldsView = [];
  const numberOf = new Map();
  let buttons = [];
  let adds = [];
  const known = new Set();
  const org = normalizeOrg(app.org ?? "");

  // ---- The library: what the person approved, and only that ---------------------------
  function library() {
    const bank = ctx.bank();
    const facts = (bank.facts ?? []).filter((f) => f.confirmedAt);
    const entries = [];
    for (const fact of facts) {
      const scope = fact.scope;
      if (scope && typeof scope === "object" && scope.org && normalizeOrg(scope.org) !== org)
        continue;
      // An answer about one job (which position, its code) is never a fact for another.
      if (
        !fact.commonId &&
        (fact.phrasings ?? []).length &&
        fact.phrasings.every((p) => perJobQuestion(p?.text ?? p))
      )
        continue;
      entries.push({ id: `f_${short(`fact:${fact.id}`)}`, kind: "fact", fact });
    }
    for (const [i, ref] of (bank.references ?? []).entries())
      if (
        ref.org === org &&
        ref.value !== undefined &&
        ref.value !== null &&
        !perJobQuestion(ref.text)
      )
        entries.push({ id: `c_${short(`ref:${i}:${ref.text}:${ref.at}`)}`, kind: "answer", ref });
    for (const t of ctx.templates?.() ?? [])
      entries.push({
        id: `t_${short(`tpl:${t.typeId}:${t.answer}`)}`,
        kind: "template",
        template: t,
      });
    return { entries, facts };
  }
  const recordLabel = (fact, facts) => {
    const section = sectionCategory(fact);
    if (!["education", "employment"].includes(section)) return "";
    const same = facts.filter(
      (f) =>
        sectionCategory(f) === section && (f.repeatIndex ?? null) === (fact.repeatIndex ?? null),
    );
    const count = new Set(
      facts.filter((f) => sectionCategory(f) === section).map((f) => f.repeatIndex ?? 0),
    ).size;
    const date = (id) => {
      const f = same.find((x) => x.commonId === id);
      return f ? answerText(f) : null;
    };
    let period;
    if (section === "employment") {
      const to = date("employment_end");
      const from = date("employment_start");
      // How long, and what kind of job its own words say: a count of full-time years leaves
      // out internships and part-time work.
      const months = (a, b) => {
        const [ya, ma] = String(a ?? "")
          .split("-")
          .map(Number);
        const [yb, mb] = String(b ?? "")
          .split("-")
          .map(Number);
        return ya && yb ? (yb - ya) * 12 + ((mb || 1) - (ma || 1)) + 1 : null;
      };
      const raw = (id) => String(same.find((x) => x.commonId === id)?.value ?? "");
      const length = months(
        raw("employment_start"),
        to ? raw("employment_end") : String(ctx.today ?? "").slice(0, 7),
      );
      const words = `${date("job_title") ?? ""} ${date("employer") ?? ""} ${date("employment_type") ?? ""}`;
      const kind = /\bintern(?:ship)?\b|\btrainee\b|\battachment\b|实习/iu.test(words)
        ? "internship"
        : /\bpart[-\s]?time\b|\bcasual\b|\bfreelance\b|兼职/iu.test(words)
          ? "part-time"
          : null;
      period = `${
        to ? `, ${from ?? "?"} to ${to} (ended)` : `, since ${from ?? "?"} (current, no end date)`
      }${length ? `, about ${length} months` : ""}${kind ? `, ${kind} (not full-time work)` : ""}`;
    } else {
      const grad = date("graduation");
      const expected = date("expected_graduation");
      period = expected
        ? `, expected to graduate ${expected} (still studying)`
        : grad
          ? `, graduated ${grad}`
          : "";
    }
    return ` · ${section} record ${(fact.repeatIndex ?? 0) + 1} of ${count}${period}`;
  };
  const entryLine = (item, facts) => {
    known.add(item.id);
    if (item.kind === "fact") {
      const f = item.fact;
      const value = CONTACT.has(f.commonId) ? HIDDEN : (answerText(f) ?? JSON.stringify(f.value));
      const market =
        f.scope && typeof f.scope === "object" && f.scope.market ? ` · for ${f.scope.market}` : "";
      return `${item.id} · saved fact ${f.commonId ?? f.phrasings?.[0]?.text ?? "fact"} · ${value}${recordLabel(f, facts)}${market}`;
    }
    if (item.kind === "answer")
      return `${item.id} · answer approved for this company · to ${JSON.stringify(String(item.ref.text).slice(0, 120))} · ${JSON.stringify(String(Array.isArray(item.ref.value) ? item.ref.value.join(", ") : item.ref.value).slice(0, 300))}`;
    return `${item.id} · template for ${item.template.typeId} questions · ${JSON.stringify(String(item.template.answer).slice(0, 300))}`;
  };
  const entryWords = (item) =>
    item.kind === "fact"
      ? `${item.fact.commonId ?? ""} ${(item.fact.phrasings ?? []).map((p) => p?.text ?? p).join(" ")} ${
          commonById
            .get(item.fact.commonId)
            ?.phrasings?.map((p) => p.text)
            .join(" ") ?? ""
        } ${CONTACT.has(item.fact.commonId) ? "" : (answerText(item.fact) ?? "")} ${sectionCategory(item.fact) ?? ""}`.replace(
          /_/gu,
          " ",
        )
      : item.kind === "answer"
        ? `${item.ref.text} ${item.ref.value}`
        : `${item.template.typeId} ${item.template.answer}`.replace(/_/gu, " ");
  const findEntry = (id) => library().entries.find((e) => e.id === String(id ?? ""));

  // ---- The page as the agent sees it ---------------------------------------------------
  const agentFill = (field) =>
    (app.agentFills ?? []).find(
      (r) => r.fieldKey === field.key && r.signature === resolutionSignature(field),
    );
  const emptyValue = (value) =>
    value === "" || value == null || value === false || (Array.isArray(value) && !value.length);
  const shownValue = (field, value) =>
    field.type === "password"
      ? "[hidden]"
      : /e-?mail|phone|mobile|address|postal|zip/iu.test(field.question ?? "")
        ? "[on file]"
        : JSON.stringify(value);

  async function readPage() {
    const view = await ctx.observe();
    const live = (await ctx.live?.().catch?.(() => null)) ?? null;
    buttons = view.buttons ?? [];
    adds = view.adds ?? [];
    // A section helper sees only its own section's fields and Add controls.
    fieldsView = (app.fields ?? []).filter((field) => !ctx.only || ctx.only.field(field));
    if (ctx.only) adds = adds.filter((a) => ctx.only.add(a));
    // A field keeps its number for the whole session: blocks added in the middle of the
    // page get the next numbers, and nothing the agent read before moves.
    for (const field of fieldsView)
      if (!numberOf.has(keyOf(field))) numberOf.set(keyOf(field), numberOf.size + 1);
    const open = [];
    const lines = fieldsView.map((field) => {
      const no = numberOf.get(keyOf(field));
      const value = live?.has?.(field.key) ? live.get(field.key) : field.value;
      const filled = !emptyValue(value);
      const k = keyOf(field);
      const why = ctx.personOnly(field);
      const mine = agentFill(field);
      const result = ctx.expectedFor(field);
      let state;
      if (field.type === "file")
        state = filled
          ? "file attached"
          : "file upload (the program attaches the resume; other files are the person's)";
      else if (why) state = `the person's own (${why}); never filled by the program`;
      else if (mine) state = `filled by you: ${shownValue(field, value)}`;
      else if (work().proposed.includes(k)) state = "your suggestion waits for the person";
      else if (work().left.includes(k)) state = "left to the person";
      else if (field.windowOnly || ctx.needsWindow(field))
        state = "the person fills this one in the window";
      else if (result.status === "fill")
        state = filled
          ? `filled by the program from the library: ${shownValue(field, value)} (change it only if it is wrong)`
          : "the program fills this from the library after you finish";
      else {
        state = filled ? `has a value the site put there: ${shownValue(field, value)}` : "empty";
        open.push(`#${no}`);
      }
      const opts = (field.options ?? []).map(String);
      const options = OPTION_TYPES.has(field.type)
        ? opts.length
          ? ` · options: ${opts.map((o, j) => `${j + 1}) ${o}`).join(" | ")}`
          : " · options: none visible (the menu shows them only while a person types)"
        : "";
      const kind = field.sectionType || field.sectionCategory;
      const block = Number.isInteger(field.repeatIndex) ? ` block ${field.repeatIndex + 1}` : "";
      const title = field.context || field.heading;
      const heading = title ? ` "${String(title).slice(0, 60)}"` : "";
      const section = kind || title ? ` · section: ${kind ?? ""}${block}${heading}` : "";
      const helpText = field.help || field.hint;
      const hint = helpText ? ` · hint: ${JSON.stringify(String(helpText).slice(0, 120))}` : "";
      return `#${no} [${field.type}${field.required ? ", required" : ""}] ${JSON.stringify(field.question ?? "")}${section}${hint} · ${state}${options}`;
    });
    const KINDS = {
      next: "forward button",
      entry: "looks like a way in",
      sends: "sends at once; never pressed",
      maybe: "its words often mean sending; a press is held all the same",
      dialog: "in a dialog",
    };
    const buttonLines = buttons.map(
      (b) =>
        `B${b.no} ${JSON.stringify(b.text)} (${KINDS[b.kind] ?? (entry ? "control" : "entry control")})`,
    );
    // Per Add control: how many records of its kind the library holds and how many blocks the
    // page shows (or were added here), so a section still short of blocks is open work.
    const { facts } = library();
    const addLines = adds.map((a) => {
      const name = `${a.section ?? ""} ${a.text}`;
      const kind = sectionKind(name);
      const records =
        kind === "employment" || kind === "education"
          ? new Set(facts.filter((f) => sectionCategory(f) === kind).map((f) => f.repeatIndex ?? 0))
              .size
          : kind === "languages" || kind === "certifications"
            ? facts
                .filter((f) => f.commonId === kind && Array.isArray(f.value))
                .reduce((n, f) => n + f.value.length, 0)
            : null;
      const blocks = new Set(
        fieldsView
          .filter((f) => inSection(name, f))
          .map((f) => (Number.isInteger(f.repeatIndex) ? f.repeatIndex : `${f.question}`)),
      );
      const shown = Math.max(
        [...blocks].some((b) => typeof b === "number")
          ? [...blocks].filter((b) => typeof b === "number").length
          : blocks.size
            ? 1
            : 0,
        (work().added ?? {})[`${a.section ?? ""}\u0000${a.text}`] ?? 0,
      );
      if (records && records > shown) open.push(`A${a.no} (add ${records - shown} more)`);
      return `A${a.no} ${JSON.stringify(a.text)}${a.section ? ` (section: ${JSON.stringify(a.section)})` : ""}${records == null ? "" : ` · library records: ${records} · blocks on the page: ${shown}`}`;
    });
    const errors = (view.errors ?? []).map(
      (e, i) => `E${i + 1} ${String(e.text ?? e).slice(0, 160)}`,
    );
    return [
      `Page: ${String(view.url ?? "").replace(/[?#].*$/u, "")} · ${app.title ?? ""} at ${app.org ?? ""}`,
      entry
        ? "This page has no form fields; it may have a way into the application form."
        : `Fields (${fieldsView.length}):`,
      ...(entry && view.sites?.length > 1
        ? [`Sites passed through: ${view.sites.join(" → ")} (at most 4)`]
        : []),
      ...(entry && view.dialog ? ["A dialog is drawn over the page."] : []),
      ...(entry
        ? [
            "Anything the page tries to send while you look for the way in is held by the program; a press that made it try is reported as sending at once.",
          ]
        : []),
      ...(entry && view.hints?.length
        ? [
            `Seen before on this site (a hint only; another job here may differ): ${view.hints
              .map((h) => `${JSON.stringify(h.text)} → ${h.outcome}`)
              .join(" | ")}`,
          ]
        : []),
      ...(entry && view.text ? [`Page text: ${String(view.text).slice(0, 900)}`] : []),
      ...lines,
      `Buttons: ${buttonLines.length ? buttonLines.join(" | ") : "none the program recognises"}`,
      ...(addLines.length
        ? [
            `Add controls (one more block each, with add_entry): ${addLines.join(" | ")}. Records already on the page are the blocks above; add one for each library record a section asks for that has none.`,
          ]
        : []),
      ...(errors.length ? [`Errors on the page: ${errors.join(" | ")}`] : []),
      entry ? "" : `Open fields still to handle: ${open.length ? open.join(", ") : "none"}`,
    ]
      .filter((line) => line !== "")
      .join("\n");
  }
  // An entry page step's result, in the agent's words: the form came up (the program goes on),
  // the application moved elsewhere (sign-in, closed, possibly sent: the program's), the page
  // changed (read again), or the step was refused (why).
  async function movedOn(done) {
    return { code: "ok", text: `${done}. The page now:\n${await readPage()}` };
  }
  async function entryStep(result, done) {
    if (result?.code === "advanced") {
      ended.value = "entry";
      return { code: "opened", text: `${done}; the application form is open. Call finish now.` };
    }
    if (result?.code === "handled") {
      ended.value = "handled";
      return { code: "opened", text: `${done}: ${result.why} Call finish now.` };
    }
    if (result?.code === "moved") return movedOn(done);
    const refused = `Not done: ${result?.why ?? "the program could not do that here"}. Try another way, or finish.`;
    // The page was opened again after a held send: its buttons are read afresh.
    if (result?.reloaded)
      return { code: "refused", text: `${refused}\nThe page now:\n${await readPage()}` };
    return { code: "refused", text: refused };
  }
  const fieldAt = (no) => fieldsView.find((f) => numberOf.get(keyOf(f)) === Number(no)) ?? null;
  const numberAt = (field) => numberOf.get(keyOf(field));
  const noField = (no) =>
    `No field #${no} on the page now. Call read_page for the fields' numbers.`;

  // The checks every act on a field shares; a string says why it is refused.
  function actRefusal(field, no) {
    if (!field) return noField(no);
    if (field.type === "password" || /\bpass(?:word|code)\b|密码/iu.test(field.question ?? ""))
      return `#${no} is a password field: the program never writes passwords. Use leave_to_person.`;
    if (field.type === "file")
      return `#${no} is a file upload; the program attaches the resume itself and leaves other files to the person. Use leave_to_person.`;
    const line = personLine(field);
    if (line)
      return `#${no} is ${line.words}: only the person fills it, so the program refuses to write anything there. Use leave_to_person.`;
    const why = ctx.personOnly(field);
    if (why)
      return `#${no} is ${why}: only the person answers it, so the program refuses to fill it. Use leave_to_person.`;
    if (field.windowOnly || ctx.needsWindow(field))
      return `#${no} is one the person fills in the window (a search box or a control the program cannot set). Use leave_to_person.`;
    return null;
  }
  const kindRefusal = (fact, field, no) => {
    const common = commonById.get(fact.commonId);
    if (!common) return null;
    const allowed = fieldAllowed(fact.commonId, field);
    if (allowed === fact.commonId) return null;
    if (allowed === "user_only")
      return `#${no} is the person's own question; the program refuses to fill it. Use leave_to_person.`;
    return `The saved ${fact.commonId} (a ${common.valueType} fact) does not fit #${no} (${field.type}, ${JSON.stringify(field.question)}): its kind of answer differs (a yes/no field takes only a yes/no fact, a date field only a date, an open question no stored fact). If the answer follows from it, write it with write_text (basis ${fact.commonId}) or propose_answer; otherwise leave_to_person.`;
  };
  const valueOf = (item) =>
    item.kind === "fact"
      ? answerText(item.fact)
      : item.kind === "answer"
        ? Array.isArray(item.ref.value)
          ? item.ref.value
          : typeof item.ref.value === "boolean"
            ? item.ref.value
              ? "Yes"
              : "No"
            : String(item.ref.value)
        : String(item.template.answer);
  const formOf = (item) => {
    const type = item.kind === "fact" ? commonById.get(item.fact.commonId)?.valueType : null;
    return type === "date" ? "date" : type === "boolean" ? "yes_no" : null;
  };
  // The library entry's own checks against this field: kind, shape and "current".
  function libraryRefusal(item, field, no) {
    if (item.kind !== "fact") return null;
    const { facts } = library();
    return (
      kindRefusal(item.fact, field, no) ??
      shapeRefusal(field, item.fact, answerText(item.fact) ?? "") ??
      currentRefusal(field, item.fact, facts, { today: ctx.today })
    );
  }

  async function write(field, no, value, record) {
    // A checkbox holds a yes or a no, never a text (a skills list in each skill's box).
    if (field.type === "checkbox" && typeof value !== "boolean")
      return {
        code: "refused",
        text: `#${no} is a single checkbox: it takes yes or no only. Use choose with Yes/No, or fill with a saved list that names its item.`,
      };
    if (record.how !== "library") {
      // Numbers only the person knows (salary, start date, notice) come from the library or
      // from the person: the program refuses to estimate them (decision 1).
      if (personNumber(field))
        return {
          code: "refused",
          text: `#${no} asks for a salary, a start date or a notice period: only a saved answer from the library may go there, never an estimate. Use fill with its library id if query_memory has one, else leave_to_person.`,
        };
      // A link is written only from the library: one the agent made up leads nowhere.
      if (linkLike(field, value))
        return {
          code: "refused",
          text: `#${no} takes a link: only a link saved in the library may go there. Use fill with the saved LinkedIn or portfolio id, or leave_to_person.`,
        };
    }
    // Hard lines on the value itself, whichever tool brought it.
    if (idValue(value))
      return {
        code: "refused",
        text: `That value looks like an NRIC/FIN or ID number; the program never types one into any field. Use leave_to_person for #${no}.`,
      };
    if (
      refereeField(field) &&
      (SELF_FACTS.has(record.commonId) || selfValue(value, ctx.bank().facts ?? []))
    )
      return {
        code: "refused",
        text: `#${no} is about a referee; the person's own name or contact details never go there. Use a referee's details from the resume (write_text with its r_ id) if the resume names one for this block, else leave_to_person.`,
      };
    const written = await ctx.write(field, value);
    if (written.code === "ok") {
      // An answer the person gave once and the library keeps only to offer (decision 2): on
      // the page, but yellow in the list until the person takes it with 用这个.
      const fact = record.factId
        ? (ctx.bank().facts ?? []).find((f) => f.id === record.factId)
        : null;
      const offered =
        record.how === "library" && fact?.source === "user" && (fact.reuse ?? "never") === "never";
      app.agentFills = [
        ...(app.agentFills ?? []).filter(
          (r) => !(r.fieldKey === field.key && r.signature === resolutionSignature(field)),
        ),
        {
          fieldKey: field.key,
          signature: resolutionSignature(field),
          question: String(field.question ?? "").slice(0, 300),
          value,
          approved: record.how === "library",
          ...(offered ? { offered: true } : {}),
          ...record,
        },
      ];
      work().left = work().left.filter((k) => k !== keyOf(field));
      if (!work().done.includes(keyOf(field))) work().done.push(keyOf(field));
      const hidden = record.commonId && CONTACT.has(record.commonId);
      if (written.site !== undefined)
        return {
          code: "ok",
          text: `Wrote #${no}; the site keeps it in its own form${hidden ? "" : ` (${JSON.stringify(String(written.site).slice(0, 60))})`}. The person sees both in the review list and decides; do not write it again. Go on with the other fields.`,
        };
      return {
        code: "ok",
        text: `Wrote #${no}${hidden ? "" : ` = ${JSON.stringify(value)}`}; read back from the page: it holds that value.${record.how === "library" ? "" : " It is marked as yours in the review list until the person approves it."}`,
      };
    }
    if (written.code === "not_kept") {
      const view = await ctx.observe().catch(() => ({ errors: [] }));
      const errors = (view.errors ?? []).map((e) => String(e.text ?? e).slice(0, 120));
      return {
        code: "not_kept",
        text: `The site cleared #${no} a moment after it was written: it did not keep ${JSON.stringify(String(Array.isArray(value) ? value.join(", ") : value).slice(0, 60))}.${errors.length ? ` The page now says: ${errors.join(" | ")}.` : ""}${field.help || field.hint ? ` The field's hint: ${JSON.stringify(String(field.help || field.hint).slice(0, 120))}.` : ""} If the page wants another form (a month as YYYY-MM, a date as YYYY-MM-DD, digits only), write it once more in that form with write_text; a search box that keeps only a picked suggestion is the person's (leave_to_person).`,
      };
    }
    if (!work().left.includes(keyOf(field))) work().left.push(keyOf(field));
    if (written.code === "window")
      return {
        code: "window",
        text: `The site did not keep the value in #${no}; it is left for the person to fill in the window. Go on with the other fields.`,
      };
    // A search menu that offered other words for what was typed: the agent may pick one.
    if (Array.isArray(written.offered) && written.offered.length) {
      offeredBy.set(keyOf(field), written.offered);
      return {
        code: "readback_failed",
        text: `#${no} keeps only a picked suggestion, and none is exactly ${JSON.stringify(String(value).slice(0, 60))}. For what was typed it offered: ${written.offered.map((o) => JSON.stringify(o)).join(" | ")}. If one of them is the answer, call choose with option set to its exact words (and its basis); if the list has "Other" and the answer is missing, choose Other; else leave_to_person.`,
      };
    }
    return {
      code: "readback_failed",
      text: `The page did not keep the value in #${no} (read back differs); it is left to the person. Go on with the other fields.`,
    };
  }
  // What a search menu offered when the agent typed into it, per field.
  const offeredBy = new Map();
  const pickOption = (field, option) => {
    const options = (field.options ?? []).map(String);
    if (Number.isInteger(option)) return options[option - 1] ?? null;
    const asked = String(option ?? "")
      .trim()
      .toLowerCase();
    return options.find((o) => o.trim().toLowerCase() === asked) ?? null;
  };
  const optionList = (field) => (field.options ?? []).map((o, j) => `${j + 1}) ${o}`).join(" | ");
  const basisIds = (basis) =>
    [...String(basis ?? "").matchAll(/\b[fctrj]_[0-9a-z]{2,12}\b/gu)].map((m) => m[0]);
  const unknownIds = (ids) => ids.filter((id) => !known.has(id) && !findEntry(id));

  const handlers = {
    async read_page() {
      return { code: "ok", text: await readPage() };
    },
    async query_memory({ query = "" } = {}) {
      const { entries, facts } = library();
      const asked = words(String(query ?? "").slice(0, 120));
      const hits = asked.size
        ? entries
            .map((item) => ({
              item,
              score: [...words(entryWords(item))].filter((w) => asked.has(w)).length,
            }))
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score)
            .map((x) => x.item)
        : entries;
      if (!hits.length) {
        const kinds = [
          ...new Set(entries.map((e) => (e.kind === "fact" ? e.fact.commonId : e.kind))),
        ];
        return {
          code: "none",
          text: `Nothing in the library matches ${JSON.stringify(String(query))}. It holds: ${kinds.join(", ") || "nothing yet"}. Call query_memory with no query to see it all; if nothing answers the field, answer from the resume with write_text or propose_answer, or leave it to the person.`,
        };
      }
      const lines = hits.slice(0, 80).map((item) => entryLine(item, facts));
      return {
        code: "ok",
        text: `${asked.size ? `Library entries matching ${JSON.stringify(String(query))}` : "The whole library"} (${lines.length}):\n${lines.join("\n")}\nContact values are saved and hidden from you; fill writes them.`,
      };
    },
    async get_resume({ query = "" } = {}) {
      const lines = (await ctx.resume(String(query ?? "").slice(0, 120))) ?? [];
      for (const l of lines) known.add(l.id);
      return lines.length
        ? { code: "ok", text: lines.map((l) => l.line).join("\n") }
        : { code: "none", text: `No resume section matches ${JSON.stringify(String(query))}.` };
    },
    async get_job() {
      const lines = (await ctx.job()) ?? [];
      for (const l of lines) known.add(l.id);
      return lines.length
        ? { code: "ok", text: lines.map((l) => l.line).join("\n") }
        : { code: "none", text: "No job description is kept for this application." };
    },
    async fill({ field: no, ref } = {}) {
      const field = fieldAt(no);
      const refusal = actRefusal(field, no);
      if (refusal) return { code: "refused", text: refusal };
      const item = findEntry(ref);
      if (!item)
        return {
          code: "refused",
          text: `No library entry has the id ${JSON.stringify(ref)}. Ids come from query_memory (f_, c_ or t_); resume and job ids are a basis for write_text, not for fill.`,
        };
      const checked = libraryRefusal(item, field, no);
      if (checked) return { code: "refused", text: checked };
      if (OPTION_TYPES.has(field.type) && !(field.options ?? []).length)
        return {
          code: "refused",
          text: `#${no} shows no options, so nothing picked could be checked. Use write_text if it takes typed text, or leave_to_person.`,
        };
      // A saved list goes into boxes to tick as its items, never as one line of text.
      let value =
        item.kind === "fact" &&
        Array.isArray(item.fact.value) &&
        ["checkbox", "checkboxgroup", "multiselect"].includes(field.type)
          ? [...item.fact.value]
          : valueOf(item);
      if (value == null)
        return { code: "refused", text: `That library entry has no plain value to write.` };
      if (item.kind === "fact" && item.fact.commonId === "phone") {
        let phone = fitPhone(field, value, ctx.pageFields?.() ?? fieldsView);
        // The code control may have been set since the page was last read.
        if (phone?.codeDiffers && ctx.pageFields) {
          await ctx.observe();
          phone = fitPhone(field, value, ctx.pageFields());
        }
        if (phone?.codeDiffers) {
          const control = fieldsView.find((f) => f !== field && /code|区号/iu.test(f.question));
          const code = control ? numberAt(control) - 1 : -1;
          return {
            code: "refused",
            text: `#${no} sits next to its own country-code control${code >= 0 ? ` (#${code + 1})` : ""}, which does not show +${phone.code} yet. Choose +${phone.code} there first, then fill #${no} again; it takes the local number.`,
          };
        }
        if (phone) value = phone.value;
      }
      const record = {
        how: "library",
        refs: [item.id],
        commonId: item.kind === "fact" ? item.fact.commonId : null,
        factId: item.kind === "fact" ? item.fact.id : null,
      };
      if (Array.isArray(value) || typeof value === "boolean") {
        if (field.type === "checkbox" && typeof value === "boolean")
          return write(field, no, value, record);
        // A saved list (skills, languages) and one checkbox per item: this box is ticked when
        // the list names its item, never filled with the whole list.
        if (field.type === "checkbox" && Array.isArray(value)) {
          const item = foldWords(field.question);
          const named = value.some((v) => {
            const one = foldWords(v);
            return one && (one === item || item.split(" ").join(" ").includes(one));
          });
          return write(field, no, named, record);
        }
        if (field.type === "checkboxgroup" && Array.isArray(value)) {
          const options = (field.options ?? []).map(String);
          const picked = value.map((v) =>
            options.find((o) => fitOptionAllowed(String(v), o, options)),
          );
          if (picked.every(Boolean)) return write(field, no, picked, record);
        }
      }
      const text = Array.isArray(value) ? value.join(", ") : String(value);
      // A saved date goes into a text box in the form its label spells out (DD/MM/YYYY).
      const spelled =
        item.kind === "fact" && formOf(item) === "date" ? fitDate(field, item.fact.value) : null;
      const fitted = spelled
        ? { ok: true, value: spelled }
        : fitWithoutModel(field, text, formOf(item));
      if (fitted?.ok) {
        const out = await write(field, no, fitted.value, record);
        // A saved date in words ("May 2027") that the box did not keep goes in once more in
        // its machine form (2027-05), which date boxes take most often.
        const raw = item.kind === "fact" ? String(item.fact.value ?? "") : "";
        if (
          out.code === "not_kept" &&
          formOf(item) === "date" &&
          /^\d{4}-\d{2}(?:-\d{2})?$/u.test(raw) &&
          raw !== fitted.value
        ) {
          const again = await write(field, no, raw, record);
          if (again.code === "ok") return again;
        }
        return out;
      }
      if (OPTION_TYPES.has(field.type)) {
        const options = (field.options ?? []).map(String);
        const fits = options.filter((o) => fitOptionAllowed(text, o, options));
        if (fits.length === 1)
          return write(field, no, field.type === "checkboxgroup" ? [fits[0]] : fits[0], record);
        const shown =
          item.kind === "fact" && CONTACT.has(item.fact.commonId) ? HIDDEN : JSON.stringify(text);
        if (fits.length > 1)
          return {
            code: "refused",
            text: `Several options of #${no} could mean ${shown}: ${fits.join(" | ")}. Use choose with the one you mean and ref ${item.id}.`,
          };
        return {
          code: "refused",
          text: `No option of #${no} says the same as ${shown} (options: ${optionList(field)}). If one option means exactly this, call choose with it and ref ${item.id}; if the right answer is "Other" plus a box, choose Other (your own choice, with a basis) and then write_text into the box; otherwise leave_to_person.`,
        };
      }
      return {
        code: "refused",
        text: `${JSON.stringify(text.slice(0, 80))} cannot go into #${no} as it is (${fitted?.reason ?? fitted?.code ?? "its form differs"}: a date field needs a full day, a number field only digits). Write it in the form the field wants with write_text (basis ${item.id}), or leave_to_person.`,
      };
    },
    async choose({ field: no, option, ref, basis } = {}) {
      const field = fieldAt(no);
      const refusal = actRefusal(field, no);
      if (refusal) return { code: "refused", text: refusal };
      // A lone checkbox ("I currently work here"): ticked or not, as the agent's own choice.
      if (field.type === "checkbox" && (ref == null || ref === "")) {
        const word = String(option ?? "")
          .trim()
          .toLowerCase();
        const on = /^(?:yes|true|1|tick|ticked|checked|on)$/u.test(word)
          ? true
          : /^(?:no|false|0|untick|unticked|unchecked|off)$/u.test(word)
            ? false
            : null;
        const why = String(basis ?? "").trim();
        if (on === null || !why)
          return {
            code: "refused",
            text: `#${no} is a checkbox: give option "yes" (tick) or "no", and the basis it stands on.`,
          };
        const unknown = unknownIds(basisIds(why));
        if (unknown.length)
          return {
            code: "refused",
            text: `Unknown ids in the basis: ${unknown.join(", ")}. Cite only ids the tools showed you.`,
          };
        return write(field, no, on, {
          how: "choice",
          refs: basisIds(why),
          basis: why.slice(0, 300),
        });
      }
      if (!OPTION_TYPES.has(field.type))
        return {
          code: "refused",
          text: `#${no} is a ${field.type} field, not a menu; use fill or write_text.`,
        };
      // A search menu shows its options only for typed words: its option is given by its
      // words, and the program types them and picks only that exact suggestion.
      const typed =
        field.type === "combobox" &&
        !(field.options ?? []).length &&
        typeof option === "string" &&
        option.trim()
          ? option.trim()
          : null;
      if (!(field.options ?? []).length && !typed)
        return {
          code: "refused",
          text: `#${no} shows no options, so nothing picked could be checked. For a search menu, give the option by its words (option: "..."); otherwise use write_text if it takes typed text, or leave_to_person.`,
        };
      const picked = typed ?? pickOption(field, option);
      if (picked == null)
        return {
          code: "refused",
          text: `#${no} has no option ${JSON.stringify(option)}; its options are ${optionList(field)}.`,
        };
      const value = field.type === "checkboxgroup" ? [picked] : picked;
      if (ref != null && ref !== "") {
        const item = findEntry(ref);
        if (!item)
          return {
            code: "refused",
            text: `No library entry has the id ${JSON.stringify(ref)}. Use an id from query_memory, or choose without ref and give your basis.`,
          };
        const checked = libraryRefusal(item, field, no);
        if (checked) return { code: "refused", text: checked };
        const text = String(
          Array.isArray(valueOf(item)) ? valueOf(item).join(", ") : valueOf(item),
        );
        const options = typed
          ? (offeredBy.get(keyOf(field)) ?? [picked])
          : (field.options ?? []).map(String);
        if (!fitOptionAllowed(text, picked, options))
          return {
            code: "refused",
            text: `Option ${JSON.stringify(picked)} does not say the same as ${item.kind === "fact" && CONTACT.has(item.fact.commonId) ? HIDDEN : JSON.stringify(text)}: the program takes an option for a library entry only when it says nothing the entry does not (not a broader category, not another year or month). If you judge it is still the right answer, choose it without ref and give your basis; it goes to the person for approval.`,
          };
        return write(field, no, value, {
          how: "library",
          refs: [item.id],
          commonId: item.kind === "fact" ? item.fact.commonId : null,
          factId: item.kind === "fact" ? item.fact.id : null,
        });
      }
      const why = String(basis ?? "").trim();
      if (!why)
        return {
          code: "refused",
          text: `A choice of your own needs its basis (the library, resume or job ids it stands on and a few words), so the person can check it. Call choose again with basis, or with ref for a library entry.`,
        };
      const unknown = unknownIds(basisIds(why));
      if (unknown.length)
        return {
          code: "refused",
          text: `Unknown ids in the basis: ${unknown.join(", ")}. Cite only ids the tools showed you.`,
        };
      // A year picked from a long list by its number is easy to miscount: the option must be
      // a year the basis names, when the basis names years.
      const year = String(picked).trim();
      const named = why.match(/\b(?:19|20)\d{2}\b/gu) ?? [];
      if (/^(?:19|20)\d{2}$/u.test(year) && named.length && !named.includes(year))
        return {
          code: "refused",
          text: `Option ${JSON.stringify(option)} of #${no} is ${year}, but your basis names ${[...new Set(named)].join(", ")}. Give the option by its words (option: "${named[0]}") or its right number.`,
        };
      return write(field, no, value, {
        how: "choice",
        refs: basisIds(why),
        basis: why.slice(0, 300),
      });
    },
    async write_text({ field: no, text, basis } = {}) {
      const field = fieldAt(no);
      const refusal = actRefusal(field, no);
      if (refusal) return { code: "refused", text: refusal };
      if (
        !TEXT_TYPES.has(field.type) ||
        (field.type === "combobox" && (field.options ?? []).length)
      )
        return {
          code: "refused",
          text: OPTION_TYPES.has(field.type)
            ? `#${no} is a menu (${field.type}); pick one of its options with choose.`
            : `#${no} is a ${field.type} field; write_text takes text fields only.`,
        };
      const answer = String(text ?? "").trim();
      if (!answer) return { code: "refused", text: "write_text needs the text." };
      if (answer.length > WRITE_TEXT_MAX)
        return {
          code: "refused",
          text: `That text is ${answer.length} characters; longer than ${WRITE_TEXT_MAX}, it is a draft the person should see first. Use propose_answer.`,
        };
      if (field.maxLength != null && answer.length > field.maxLength)
        return {
          code: "refused",
          text: `#${no} takes at most ${field.maxLength} characters; shorten the text.`,
        };
      const why = String(basis ?? "").trim();
      if (!why)
        return {
          code: "refused",
          text: "write_text needs its basis (the ids it stands on and a few words), so the person can check it.",
        };
      const unknown = unknownIds(basisIds(why));
      if (unknown.length)
        return {
          code: "refused",
          text: `Unknown ids in the basis: ${unknown.join(", ")}. Cite only ids the tools showed you.`,
        };
      const shape = shapeRefusal(field, null, answer);
      if (shape) return { code: "refused", text: shape };
      const fitted = fitWithoutModel(field, answer, null);
      if (!fitted?.ok)
        return {
          code: "refused",
          text: `#${no} (${field.type}) cannot take ${JSON.stringify(answer.slice(0, 60))} as it is (${fitted?.reason ?? fitted?.code ?? "its form differs"}): a date needs YYYY-MM-DD, a month YYYY-MM, a number only digits.`,
        };
      return write(field, no, fitted.value, {
        how: basisIds(why).some((id) => /^[ct]_/u.test(id)) ? "adapted" : "text",
        refs: basisIds(why),
        basis: why.slice(0, 300),
      });
    },
    async propose_answer({ field: no, text, refs = [] } = {}) {
      const field = fieldAt(no);
      if (!field) return { code: "refused", text: noField(no) };
      const refusal = actRefusal(field, no);
      if (refusal)
        return { code: "refused", text: refusal.replace("fill it", "suggest anything for it") };
      const answer = String(text ?? "").trim();
      if (!answer) return { code: "refused", text: "A suggestion needs its text." };
      if (answer.length > 3000)
        return { code: "refused", text: "Keep a suggestion under 3000 characters." };
      const options = (field.options ?? []).map(String);
      if (
        OPTION_TYPES.has(field.type) &&
        options.length &&
        !options.some((o) => o.trim().toLowerCase() === answer.toLowerCase())
      )
        return {
          code: "refused",
          text: `For a menu the suggestion is one option's words: ${optionList(field)}.`,
        };
      const ids = (Array.isArray(refs) ? refs : []).map(String);
      const unknown = unknownIds(ids);
      if (unknown.length)
        return {
          code: "refused",
          text: `Unknown ids ${unknown.join(", ")}: cite only ids the tools showed you (or none).`,
        };
      ctx.propose(field, { text: answer, refs: ids });
      if (!work().proposed.includes(keyOf(field))) work().proposed.push(keyOf(field));
      if (!work().done.includes(keyOf(field))) work().done.push(keyOf(field));
      return {
        code: "proposed",
        text: `Saved your suggestion for #${no} to the person's review list${ids.length ? ` (citing ${ids.join(", ")})` : " (no ids cited: shown as having no basis)"}. Nothing was written on the page.`,
      };
    },
    async leave_to_person({ field: one, fields: many } = {}) {
      const numbers = [
        ...(Array.isArray(many) ? many : []),
        ...(one != null && one !== "" ? [one] : []),
      ].slice(0, 200);
      if (!numbers.length)
        return { code: "refused", text: "Give the field number (field) or several (fields)." };
      const left = [];
      const missing = [];
      const cleared = [];
      const kept = [];
      for (const no of numbers) {
        const field = fieldAt(no);
        if (!field) {
          missing.push(no);
          continue;
        }
        // A value the agent wrote there itself is taken back first (a slip it noticed).
        if (agentFill(field)) {
          const empty = TEXT_TYPES.has(field.type) && field.type !== "combobox" ? "" : null;
          const back =
            field.type === "checkbox"
              ? await ctx.write(field, false)
              : empty !== null
                ? await ctx.write(field, empty)
                : { code: "kept" };
          app.agentFills = (app.agentFills ?? []).filter(
            (r) => !(r.fieldKey === field.key && r.signature === resolutionSignature(field)),
          );
          (back.code === "ok" ? cleared : kept).push(`#${no}`);
        }
        if (!work().left.includes(keyOf(field))) work().left.push(keyOf(field));
        if (!work().done.includes(keyOf(field))) work().done.push(keyOf(field));
        left.push(`#${no}`);
      }
      if (!left.length) return { code: "refused", text: noField(missing[0]) };
      return {
        code: "left",
        text: `Left ${left.join(", ")} to the person.${cleared.length ? ` What you wrote in ${cleared.join(", ")} was cleared.` : ""}${kept.length ? ` ${kept.join(", ")} still shows what you chose; the person changes it in the window.` : ""}${missing.length ? ` No field ${missing.map((n) => `#${n}`).join(", ")}.` : ""}`,
      };
    },
    async fill_many({ items } = {}) {
      if (!Array.isArray(items) || !items.length)
        return {
          code: "refused",
          text: "fill_many needs items: [{field, ref} | {field, option, ref?, basis?} | {field, text, basis}].",
        };
      if (items.length > FILL_MANY_MAX)
        return {
          code: "refused",
          text: `At most ${FILL_MANY_MAX} items in one call; split them.`,
        };
      const lines = [];
      const codes = new Set();
      for (const item of items) {
        const args = item && typeof item === "object" ? item : {};
        const tool =
          args.text != null && args.text !== ""
            ? "write_text"
            : args.option != null && args.option !== ""
              ? "choose"
              : "fill";
        let out;
        try {
          out = await handlers[tool](args);
        } catch (error) {
          out = {
            code: "error",
            text: `That item failed: ${String(error?.message ?? error).slice(0, 120)}.`,
          };
        }
        codes.add(out.code);
        lines.push(
          `#${args.field} (${tool}): ${out.code === "ok" ? "" : `${out.code}: `}${out.text}`,
        );
      }
      return {
        code: codes.size === 1 ? [...codes][0] : "several",
        text: lines.join("\n"),
      };
    },
    async add_entry({ button } = {}) {
      const target = adds.find((a) => a.no === Number(button));
      if (!target)
        return {
          code: "refused",
          text: `No Add control A${button}. ${adds.length ? `Add controls here: ${adds.map((a) => `A${a.no} ${JSON.stringify(a.text)}`).join(" | ")}.` : "This page shows none."}`,
        };
      const added = (work().added ??= {});
      const key = `${target.section ?? ""}\u0000${target.text}`;
      if ((added[key] ?? 0) >= ADDS_PER_SECTION)
        return {
          code: "refused",
          text: `${ADDS_PER_SECTION} blocks were added to this section already on this page; the program adds no more. Fill the blocks there, or leave_to_person.`,
        };
      const beforeAll = new Set((app.fields ?? []).map((f) => f.key));
      const result = await ctx.addEntry?.(target.no);
      if (result?.code !== "ok")
        return {
          code: "refused",
          text:
            result?.code === "page_changed"
              ? `Pressing ${JSON.stringify(target.text)} left the page; nothing more is added. Call read_page.`
              : `${JSON.stringify(target.text)} could not be pressed safely (it may send the form or open another page), so nothing was added. Leave this section to the person.`,
        };
      added[key] = (added[key] ?? 0) + 1;
      const before = new Set(fieldsView.map((f) => keyOf(f)));
      const page = await readPage();
      // The fields this press brought belong to its section, whatever their headings say.
      const brought = (work().brought ??= {});
      brought[target.section || target.text] = [
        ...(brought[target.section || target.text] ?? []),
        ...(app.fields ?? []).map((f) => f.key).filter((k) => !beforeAll.has(k)),
      ].slice(-200);
      const fresh = fieldsView
        .map((f) => (before.has(keyOf(f)) ? null : `#${numberAt(f)}`))
        .filter(Boolean);
      return {
        code: "ok",
        text: `Added a block with ${JSON.stringify(target.text)}${target.section ? ` (${target.section})` : ""}; new fields: ${fresh.join(", ") || "none seen yet (call read_page again)"}.\n${page}`,
      };
    },
    async fill_section({ section } = {}) {
      if (!ctx.section)
        return {
          code: "unknown_tool",
          text: "There is no section helper here; fill the section yourself.",
        };
      const name = String(section ?? "").trim();
      if (!name) return { code: "refused", text: "Name the section as read_page shows it." };
      const result = await ctx.section(name);
      return {
        code: result?.code ?? "error",
        text: result?.text ?? "The section helper did not report.",
      };
    },
    async open_entry({ button } = {}) {
      if (!entry)
        return { code: "refused", text: "This page is a form; there is no entry control to open." };
      const target = buttons.find((b) => b.no === Number(button));
      if (!target)
        return {
          code: "refused",
          text: `No button B${button}. Entry controls here: ${buttons.map((b) => `B${b.no} ${JSON.stringify(b.text)}`).join(" | ") || "none"}.`,
        };
      const result = await ctx.openEntry(target.text);
      if (result.code === "advanced") {
        ended.value = "entry";
        return {
          code: "opened",
          text: `Opened ${JSON.stringify(target.text)}; the program goes on with the form. Call finish now.`,
        };
      }
      if (result.code === "handled") {
        ended.value = "handled";
        return {
          code: "opened",
          text: `${JSON.stringify(target.text)} was followed: ${result.why} Call finish now.`,
        };
      }
      if (result.code === "moved") return movedOn(`Opened ${JSON.stringify(target.text)}`);
      const refusedText = `${JSON.stringify(target.text)} was not opened: ${result.why ?? "it is not a link into an application"}. Try another entry control, or finish.`;
      if (result.reloaded)
        return { code: "refused", text: `${refusedText}\nThe page now:\n${await readPage()}` };
      return { code: "refused", text: refusedText };
    },
    async suggest_entry() {
      if (!entry) return { code: "refused", text: "This page is a form already." };
      const pick = (await ctx.suggestEntry?.()) ?? null;
      const target = pick ? buttons.find((b) => b.text === pick.text) : null;
      return {
        code: "ok",
        text: target
          ? `The rules would start with B${target.no} ${JSON.stringify(target.text)} (${pick.why}). Use open_entry for a link or press_control otherwise.`
          : "The rules see no single way in on this page; look at the buttons yourself.",
      };
    },
    async press_control({ button } = {}) {
      if (!entry) return { code: "refused", text: "On a form, use next for the forward button." };
      const target = buttons.find((b) => b.no === Number(button));
      if (!target)
        return { code: "refused", text: `No button B${button}. Call read_page for the buttons.` };
      if (target.kind === "sends")
        return {
          code: "refused",
          text: `${JSON.stringify(target.text)} sends at once; the program never presses it. The person decides on it.`,
        };
      return entryStep(
        await ctx.pressControl(target.text),
        `Pressed ${JSON.stringify(target.text)}`,
      );
    },
    async go_back() {
      if (!entry) return { code: "refused", text: "On a form the program keeps the page." };
      return entryStep(await ctx.goBack(), "Went back one page");
    },
    async close_dialog() {
      if (!entry) return { code: "refused", text: "On a form the program keeps the page." };
      return entryStep(await ctx.closeDialog(), "Closed the dialog");
    },
    async wait_page() {
      if (!entry) return { code: "refused", text: "On a form, call read_page." };
      await ctx.waitPage();
      return movedOn("Waited for the page");
    },
    async next({ button } = {}) {
      const target = buttons.find((b) => b.no === Number(button));
      if (!target)
        return { code: "refused", text: `No button B${button}. Call read_page for the buttons.` };
      const result = await ctx.forward(target.text);
      if (result.code !== "ok")
        return {
          code: "refused",
          text: `${JSON.stringify(target.text)} is not the page's single forward button, so the program will not press it. Call finish when you are done with the fields.`,
        };
      ended.value = "forward";
      return {
        code: "ok",
        text: `The program will check every field and press ${JSON.stringify(target.text)} itself. Call finish now.`,
      };
    },
    async finish({ summary = "" } = {}) {
      ended.summary = String(summary).slice(0, 400);
      ended.value ??= "finish";
      return {
        code: "ok",
        text: "Finished. The program takes the page from here; nothing more to do.",
      };
    },
  };
  const allowed = entry
    ? ENTRY_TOOLS
    : ctx.only
      ? SECTION_TOOLS
      : ctx.section
        ? [...FORM_TOOLS, SECTION_HELPER_TOOL]
        : FORM_TOOLS;

  return {
    entry,
    ended,
    specs: () =>
      toolSpecs({ entry, sections: Boolean(ctx.section) }).filter((spec) =>
        allowed.includes(spec.name),
      ),
    names: () => [...allowed],
    async call(name, args = {}) {
      let out;
      if (ended.done)
        out = { code: "ended", text: "This page's session has ended. Stop calling tools." };
      // The form is open, or the program took the application over (a sign-in, a closed job,
      // a page that may show it sent): nothing more happens on this page but finish.
      else if (entry && ["entry", "handled"].includes(ended.value) && name !== "finish")
        out = { code: "ended", text: "Nothing more to do on this page. Call finish now." };
      else if (!allowed.includes(name))
        out = {
          code: "unknown_tool",
          text: `There is no tool ${JSON.stringify(String(name))}. The tools are: ${allowed.join(", ")}. The program never sends an application: the person does that after approving it.`,
        };
      else {
        const stop = ctx.step?.() ?? null;
        if (stop) {
          ended.value ??= "backstop";
          ended.stop = stop;
          out = {
            code: "backstop",
            text: "This application's backstop was reached (tool calls, minutes or spending). Stop now; the program leaves the rest to the person.",
          };
        } else
          try {
            if (!fieldsView.length && !buttons.length && name !== "read_page" && name !== "finish")
              await readPage();
            out = await handlers[name](args && typeof args === "object" ? args : {});
          } catch (error) {
            out = {
              code: "error",
              text: `The tool failed: ${String(error?.message ?? error).slice(0, 200)}. Go on with the other fields.`,
            };
          }
      }
      ctx.log?.(String(name).slice(0, 40), out.code);
      if ((name === "finish" && out.code === "ok") || out.code === "backstop") ended.done = true;
      return {
        text: out.text,
        isError: ["refused", "error", "unknown_tool", "backstop"].includes(out.code),
        code: out.code,
      };
    },
  };
}
