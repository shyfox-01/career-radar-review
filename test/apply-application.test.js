import test from "node:test";
import assert from "node:assert/strict";
import {
  createApplication,
  recordResumeUpload,
  transitionApplication,
  updateLoginProgress,
  createApplicationStore,
  resumeSha256,
  TRANSITIONS,
  BLOCK_REASONS,
} from "../src/apply/application.js";
import { AT, temporaryRoot } from "./apply-fixtures.js";

const hash = resumeSha256("Synthetic nurse resume");
const otherHash = resumeSha256("Synthetic accountant resume");
const base = () =>
  createApplication({
    id: "a",
    org: "Example",
    entryUrl: "https://example.test",
    resumeSha256: hash,
  });
const next = (app, to, extra = {}) => transitionApplication(app, to, { at: AT, ...extra });
function ready() {
  return next(next(next(base(), "resolving_entry"), "filling"), "ready_for_approval");
}

test("state machine rejects every transition outside the explicit table and records events", () => {
  for (const from of Object.keys(TRANSITIONS))
    for (const to of Object.keys(TRANSITIONS)) {
      if (!TRANSITIONS[from].includes(to))
        assert.throws(() => next({ ...base(), state: from }, to), `${from} -> ${to}`);
    }
  const app = ready();
  assert.equal(app.events.length, 3);
  assert.deepEqual(app.events[0], {
    at: AT,
    from: "queued",
    to: "resolving_entry",
    reason: null,
    evidence: null,
  });
  for (const reason of BLOCK_REASONS)
    assert.equal(next({ ...base(), state: "filling" }, "blocked", { reason }).reason, reason);
  assert.throws(() => next({ ...base(), state: "filling" }, "blocked", { reason: "unknown" }));
  assert.throws(() => createApplication({ id: "a", org: "Example", resumeSha256: "filename.pdf" }));
});

test("resume content hash is checked before approval and submission; mismatch requires fresh upload", () => {
  assert.equal(hash.length, 64);
  assert.notEqual(hash, otherHash);
  assert.throws(() => next(ready(), "approved"));
  const changedBeforeApproval = next(ready(), "approved", { currentResumeSha256: otherHash });
  assert.equal(changedBeforeApproval.state, "filling");
  assert.equal(changedBeforeApproval.reason, "resume_changed");
  assert.equal(changedBeforeApproval.approval, null);
  const approved = next(ready(), "approved", { currentResumeSha256: hash });
  const changedBeforeSubmit = next(approved, "submitting", { currentResumeSha256: otherHash });
  assert.equal(changedBeforeSubmit.state, "filling");
  assert.equal(changedBeforeSubmit.approval, null);
  assert.throws(() => next(changedBeforeSubmit, "approved", { currentResumeSha256: otherHash }));
  assert.throws(() => next(changedBeforeSubmit, "ready_for_approval"));
  const renewed = next(
    next(recordResumeUpload(changedBeforeSubmit, otherHash), "ready_for_approval"),
    "approved",
    { currentResumeSha256: otherHash },
  );
  assert.equal(next(renewed, "submitting", { currentResumeSha256: otherHash }).state, "submitting");
});

test("account creation survives session expiry and login progress never rewinds state", () => {
  const created = updateLoginProgress(ready(), { accountCreated: true, sessionValid: true });
  const expired = updateLoginProgress(created, { accountCreated: false, sessionValid: false });
  assert.equal(expired.accountCreated, true);
  assert.equal(expired.sessionValid, false);
  assert.equal(expired.state, "ready_for_approval");
  const login = next(expired, "needs_login");
  assert.equal(login.accountCreated, true);
});

test("unknown submission freezes and cannot retry; verified receipt is required to reconcile", () => {
  const submitting = next(next(ready(), "approved", { currentResumeSha256: hash }), "submitting", {
    currentResumeSha256: hash,
  });
  assert.throws(() => next(submitting, "failed"));
  assert.equal(next(submitting, "failed", { evidence: "confirmed_not_submitted" }).state, "failed");
  const frozen = next(submitting, "submit_unknown", { reason: "receipt_missing" });
  assert.throws(() => next(frozen, "submitting", { currentResumeSha256: hash }));
  assert.throws(() => next(frozen, "resolving_entry"));
  assert.throws(() => next(frozen, "submitted"));
  assert.equal(next(frozen, "submitted", { evidence: "Synthetic receipt" }).state, "submitted");
});

test("application store persists queued transitions and login evidence across instances", async (t) => {
  const root = await temporaryRoot(t);
  const a = createApplicationStore(root),
    b = createApplicationStore(root);
  await Promise.all(["a", "b", "c"].map((id) => a.add({ ...base(), id })));
  await Promise.all([
    a.transition("a", "resolving_entry", { at: AT }),
    b.transition("b", "resolving_entry", { at: AT }),
    b.updateLogin("a", { accountCreated: true }),
  ]);
  const data = await createApplicationStore(root).load();
  assert.equal(data.applications.length, 3);
  assert.equal(data.applications.find((app) => app.id === "a").accountCreated, true);
  assert.equal(data.applications.find((app) => app.id === "b").events.length, 1);
  await assert.rejects(a.transition("a", "submitted", { at: AT }));
  await assert.rejects(a.add(base()));
  await assert.rejects(a.updateLogin("missing", { sessionValid: true }));
});
