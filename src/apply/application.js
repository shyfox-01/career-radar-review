import { createHash } from "node:crypto";
import { createApplyStore } from "./storage.js";

export const TRANSITIONS = Object.freeze({
  queued: ["resolving_entry", "withdrawn"],
  resolving_entry: ["needs_login", "filling", "blocked", "failed", "withdrawn"],
  needs_login: ["resolving_entry", "filling", "blocked", "failed", "withdrawn"],
  filling: [
    "submit_unknown",
    "needs_login",
    "waiting_answers",
    "ready_for_approval",
    "blocked",
    "failed",
    "withdrawn",
  ],
  waiting_answers: ["filling", "needs_login", "blocked", "failed", "withdrawn", "submitted"],
  ready_for_approval: [
    "approved",
    "filling",
    "needs_login",
    "blocked",
    "withdrawn",
    "submit_unknown",
  ],
  approved: ["submitting", "ready_for_approval", "needs_login", "withdrawn", "submit_unknown"],
  // filling: an approved Next that sent one step of a form and led to its next step.
  submitting: ["submitted", "submit_unknown", "failed", "filling"],
  submitted: ["withdrawn"],
  submit_unknown: ["submitted", "failed", "withdrawn"],
  blocked: ["queued", "resolving_entry", "withdrawn", "submitted"],
  failed: ["resolving_entry", "withdrawn", "submitted"],
  withdrawn: [],
});
export const BLOCK_REASONS = Object.freeze([
  "needs_adapter",
  "closed",
  "direct_submit_entry",
  // The model's way in could not be opened safely (not a link to this site or a known
  // application system); the person applies by themselves.
  "entry_needs_person",
  "application_limit",
  "easy_apply",
  // A job board where applying sends the resume kept there (BOSS直聘, 智联 …).
  "on_board",
  // The agent used every step allowed for finding the way in (or a fifth site): 自己去投.
  "entry_limit",
]);
// The person applied on the site by themselves ("自己去投", then "我已投递"). The program
// clicked nothing; this is the only way an application it could not finish becomes submitted.
export const SELF_APPLIED = "user_self_applied";
const SELF_APPLY_FROM = new Set(["blocked", "failed", "waiting_answers"]);
export const resumeSha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const checkHash = (hash) => {
  if (!/^[a-f0-9]{64}$/u.test(hash ?? "")) throw new TypeError("Resume SHA-256 required");
};

export function createApplication({
  id,
  org,
  entryUrl,
  resumeSha256: hash,
  type = null,
  market = null,
}) {
  if (!id || !org) throw new TypeError("Application needs id and company");
  checkHash(hash);
  return {
    id,
    org,
    entryUrl,
    type,
    market,
    resumeSha256: hash,
    state: "queued",
    events: [],
    accountCreated: false,
    sessionValid: false,
    approval: null,
    answers: [],
  };
}

export function transitionApplication(
  app,
  to,
  { at, reason = null, currentResumeSha256, evidence } = {},
) {
  if (!at || !TRANSITIONS[app.state]?.includes(to))
    throw new TypeError(`Illegal application transition: ${app.state} -> ${to}`);
  if (to === "blocked" && !BLOCK_REASONS.includes(reason))
    throw new TypeError("Blocked reason required");
  if (
    to === "submitted" &&
    (evidence === "confirmed_not_submitted" || (app.state === "submit_unknown" && !evidence))
  )
    throw new TypeError("Unknown outcome needs a verified receipt");
  if (
    to === "submitted" &&
    (SELF_APPLY_FROM.has(app.state) ? evidence !== SELF_APPLIED : evidence === SELF_APPLIED)
  )
    throw new TypeError("Only the person can mark this application as applied");
  if (app.state === "submit_unknown" && to === "failed" && evidence !== "confirmed_not_submitted")
    throw new TypeError("Confirm that the application was not received");
  if (app.state === "submitting" && to === "failed" && evidence !== "confirmed_not_submitted")
    throw new TypeError("Uncertain submissions must freeze as submit_unknown");
  const next = structuredClone(app);
  if (["approved", "submitting"].includes(to)) {
    checkHash(currentResumeSha256);
    if (
      currentResumeSha256 !== app.resumeSha256 ||
      (to === "submitting" && app.approval?.resumeSha256 !== currentResumeSha256)
    ) {
      next.pendingResumeSha256 = currentResumeSha256;
      next.resumeUploadRequired = true;
      to = "filling";
      reason = "resume_changed";
    } else if (to === "approved") next.approval = { at, resumeSha256: currentResumeSha256 };
  }
  if (to === "ready_for_approval" && app.resumeUploadRequired)
    throw new TypeError("Upload and verify the changed resume before approval");
  if (!["approved", "submitting", "submitted"].includes(to)) next.approval = null;
  next.state = to;
  next.reason = reason;
  next.evidence = evidence ?? null;
  next.events.push({ at, from: app.state, to, reason, evidence: evidence ?? null });
  return next;
}

export function recordResumeUpload(app, hash) {
  checkHash(hash);
  if (app.state !== "filling" || (app.pendingResumeSha256 && app.pendingResumeSha256 !== hash))
    throw new TypeError("Resume upload does not match the pending application");
  return {
    ...structuredClone(app),
    resumeSha256: hash,
    pendingResumeSha256: null,
    resumeUploadRequired: false,
    approval: null,
  };
}

export function updateLoginProgress(app, { accountCreated, sessionValid }) {
  return {
    ...structuredClone(app),
    accountCreated: app.accountCreated || accountCreated === true,
    sessionValid: sessionValid === undefined ? app.sessionValid : sessionValid === true,
  };
}

export function createApplicationStore(dataRoot) {
  const store = createApplyStore(dataRoot, "applications.json", { version: 1, applications: [] });
  return {
    ...store,
    add: (input) =>
      store.update((data) => {
        if (data.applications.some((app) => app.id === input.id))
          throw new TypeError("Duplicate application");
        return { ...data, applications: [...data.applications, createApplication(input)] };
      }),
    transition: (id, to, options) =>
      store.update((data) => {
        if (!data.applications.some((app) => app.id === id))
          throw new TypeError("Unknown application");
        return {
          ...data,
          applications: data.applications.map((app) =>
            app.id === id ? transitionApplication(app, to, options) : app,
          ),
        };
      }),
    updateLogin: (id, progress) =>
      store.update((data) => {
        if (!data.applications.some((app) => app.id === id))
          throw new TypeError("Unknown application");
        return {
          ...data,
          applications: data.applications.map((app) =>
            app.id === id ? updateLoginProgress(app, progress) : app,
          ),
        };
      }),
  };
}
