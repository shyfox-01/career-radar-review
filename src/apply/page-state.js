// What an account page is showing, and what a site said after the person registered or
// signed in. The rules read the page's own yes/no signals first; only when they cannot tell
// is a model asked, and then only to pick one of a few fixed labels, which the program
// checks against stable signals before it counts (PRD 9.19). No value is read or sent.

import { lastJsonObject } from "./agent/text-calls.js";

export const PAGE_STATES = Object.freeze([
  "signed_in",
  "login_form",
  "register_form",
  "email_first",
  "sso_only",
  "verification",
  "no_account_needed",
  "unknown",
]);
export const ACCOUNT_RESPONSES = Object.freeze([
  "registered",
  "exists",
  "check_email",
  "error",
  "unknown",
]);

const EMAIL_FIELD = /e-?mail|邮箱|電子郵件|电子邮件/iu;
const NAME_FIELD = /\b(?:first|last|given|family|full)?\s*name\b|姓名|名字|姓氏/iu;
const ACCOUNT_FIELD = /e-?mail|user\s*name|login|邮箱|用户名|账号|帳號/iu;

function signals(page) {
  const a = page?.account ?? {};
  const fields = (page?.fields ?? []).filter((f) => !f.disabled);
  return {
    passwords: Number(a.passwords) || 0,
    confirmPassword: a.confirmPassword === true,
    createAccount: a.createAccount === true,
    sso: Number(a.sso) || 0,
    emails: fields.filter((f) => f.type === "email" || EMAIL_FIELD.test(f.question ?? "")).length,
    names: fields.filter((f) => NAME_FIELD.test(f.question ?? "")).length,
    // Fields of an application, as opposed to the fields of a sign-in or sign-up form.
    others: fields.filter(
      (f) => !ACCOUNT_FIELD.test(f.question ?? "") && !NAME_FIELD.test(f.question ?? ""),
    ).length,
    fields: fields.length,
    marker: page?.accountMarker === true || page?.signedIn === true,
    verification: Boolean(page?.blockers?.captcha || page?.humanRequired),
    loginRequired: page?.blockers?.loginRequired === true,
    forward: Boolean(page?.navigation?.next?.buttons?.length),
  };
}

// The rules' reading of the page, or null when they cannot tell.
export function recognizePageState(page) {
  const s = signals(page);
  if (s.verification) return "verification";
  if (s.passwords >= 2 || s.confirmPassword) return "register_form";
  if (s.passwords === 1 && s.createAccount && s.names) return "register_form";
  if (s.passwords === 1) return "login_form";
  if (s.marker) return "signed_in";
  if (s.sso && !s.emails && !s.fields) return "sso_only";
  if (s.emails === 1 && s.fields <= 2 && !s.others && (s.forward || s.loginRequired))
    return "email_first";
  if (s.fields && s.others && !s.loginRequired) return "no_account_needed";
  return null;
}

// A model's label counts only when the page's own signals agree with it; else "unknown".
export function verifyPageState(candidate, page) {
  const s = signals(page);
  const checks = {
    signed_in: s.marker || (s.others > 0 && !s.passwords && !s.loginRequired),
    login_form: s.passwords >= 1 || s.loginRequired,
    register_form: s.passwords >= 1 || s.createAccount,
    email_first: s.emails >= 1 && !s.passwords,
    sso_only: s.sso >= 1 && !s.passwords,
    verification: s.verification,
    no_account_needed: s.others > 0 && !s.loginRequired && !s.passwords,
  };
  return checks[candidate] ? candidate : "unknown";
}

const pageText = (page) =>
  [page?.title, page?.step, page?.mainText, ...(page?.errors ?? [])]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1500);
const buttonsOf = (page) =>
  [
    ...["next", "review", "submit"].flatMap((kind) =>
      (page?.navigation?.[kind]?.buttons ?? []).map((b) => b.text),
    ),
    ...(page?.entries ?? []).map((e) => e.text),
  ]
    .filter(Boolean)
    .slice(0, 20);

export const PAGE_STATE_SCHEMA = Object.freeze({
  type: "object",
  properties: { state: { type: "string", enum: [...PAGE_STATES] } },
  required: ["state"],
  additionalProperties: false,
});
export const RESPONSE_SCHEMA = Object.freeze({
  type: "object",
  properties: { response: { type: "string", enum: [...ACCOUNT_RESPONSES] } },
  required: ["response"],
  additionalProperties: false,
});

export function pageStatePrompt(page) {
  return [
    'A job site page is open. Which one describes it? Reply with JSON {"state": "..."}.',
    "signed_in: the person is signed in. login_form: sign in with a password. register_form: create an account.",
    "email_first: only an e-mail box, the site decides next. sso_only: only 'sign in with LinkedIn/Google/Microsoft'.",
    "verification: a robot check or a code. no_account_needed: the application form itself. unknown: none of these.",
    "Page text:",
    pageText(page),
    `Buttons: ${buttonsOf(page).join(" | ")}`,
  ].join("\n");
}

// Rules first; a model (any `ask({ system, prompt, schema })` returning { text }) only when
// they cannot tell; the program's check last.
export async function pageStateFor(page, { ask = null } = {}) {
  const ruled = recognizePageState(page);
  if (ruled) return { state: ruled, by: "rules" };
  if (!ask) return { state: "unknown", by: "rules" };
  try {
    const reply = await ask({
      system: "You classify a web page. Reply with one JSON object only.",
      prompt: pageStatePrompt(page),
      schema: PAGE_STATE_SCHEMA,
      maxOutputTokens: 64,
    });
    const label = lastJsonObject(reply?.text)?.state;
    if (!PAGE_STATES.includes(label)) return { state: "unknown", by: "model" };
    return { state: verifyPageState(label, page), by: "model" };
  } catch {
    return { state: "unknown", by: "rules" };
  }
}

const EXISTS =
  /already (?:exists|registered|in use|taken|associated)|account (?:with|for) this (?:e-?mail|address) (?:already )?exists|(?:e-?mail|address) is already|you already have an account|邮箱已(?:被)?(?:注册|使用|占用)|该邮箱已|已(?:经)?注册过|账号已存在|帳號已存在/iu;
const CHECK_EMAIL =
  /check your (?:e-?mail|inbox)|verify your e-?mail|(?:confirmation|verification|activation) (?:e-?mail|link)|we(?:'ve| have) sent (?:you )?an? e-?mail|请(?:查收|去)邮箱|确认邮件|激活邮件|验证邮件/iu;
const REGISTERED =
  /account (?:has been |was )?created|registration (?:was )?(?:successful|complete)|welcome,? |注册成功|账号已创建/iu;

// What the site said after the person pressed register or sign in, by the rules; null when
// they cannot tell.
export function recognizeAccountResponse(page) {
  const text = pageText(page);
  if (EXISTS.test(text)) return "exists";
  if (CHECK_EMAIL.test(text)) return "check_email";
  if (REGISTERED.test(text)) return "registered";
  if ((page?.errors ?? []).length) return "error";
  return null;
}

// "Exists" and "check e-mail" need words actually on the page; an empty page proves nothing.
export function verifyAccountResponse(candidate, page) {
  const text = pageText(page).trim();
  if (!ACCOUNT_RESPONSES.includes(candidate)) return "unknown";
  if (["exists", "check_email", "registered"].includes(candidate) && text.length < 12)
    return "unknown";
  if (candidate === "error" && !(page?.errors ?? []).length) return "unknown";
  return candidate;
}

export async function accountResponseFor(page, { ask = null } = {}) {
  const ruled = recognizeAccountResponse(page);
  if (ruled) return { response: ruled, by: "rules" };
  if (!ask) return { response: "unknown", by: "rules" };
  try {
    const reply = await ask({
      system: "You read what a job site said. Reply with one JSON object only.",
      prompt: [
        'What did the site say after the person tried to register or sign in? Reply {"response": "..."}.',
        "registered: the account was made. exists: this e-mail already has an account. check_email: confirm by e-mail. error: something went wrong. unknown: none of these.",
        "Page text:",
        pageText(page),
      ].join("\n"),
      schema: RESPONSE_SCHEMA,
      maxOutputTokens: 64,
    });
    const label = lastJsonObject(reply?.text)?.response;
    return { response: verifyAccountResponse(label, page), by: "model" };
  } catch {
    return { response: "unknown", by: "rules" };
  }
}
