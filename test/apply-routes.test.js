import test from "node:test";
import assert from "node:assert/strict";
import { createCareerRadarServer } from "../src/server.js";
import { temporaryRoot } from "./apply-fixtures.js";

// The helper is an experimental feature that is off by default; these checks turn it on
// first, as the person would on the resume page.
async function serve(t, options = {}) {
  const server = createCareerRadarServer({
    dataRoot: await temporaryRoot(t),
    localModelProvider: null,
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const switched = await fetch(`http://127.0.0.1:${server.address().port}/api/features`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      ...(options.accessToken ? { cookie: `career_radar_session=${options.accessToken}` } : {}),
    },
    body: JSON.stringify({ applyHelper: true }),
  });
  assert.equal(switched.status, 200);
  return async (path, method = "GET", body, cookie) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/apply/${path}`, {
      method,
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
}
const routes = [
  ["state", "GET", undefined, "state", []],
  [
    "queue",
    "POST",
    { ids: ["job"], workspaceId: "test" },
    "queue",
    [{ ids: ["job"], workspaceId: "test" }],
  ],
  [
    "todo/question%3Aone",
    "POST",
    { value: "Example" },
    "answer",
    ["question:one", { value: "Example" }],
  ],
  ["approve", "POST", { ids: ["app"] }, "approve", [["app"]]],
  ["run", "POST", {}, "run", []],
  ["pause", "POST", {}, "pause", []],
  ["explanations/retry", "POST", {}, "retryExplanations", []],
  [
    "login/jobs.lever.co%3Atenant",
    "POST",
    { action: "later" },
    "login",
    ["jobs.lever.co:tenant", { action: "later" }],
  ],
  ["login-prep/start", "POST", {}, "startLogins", []],
  ["withdraw/app", "POST", {}, "withdraw", ["app"]],
  ["answer-bank", "GET", undefined, "getAnswerBank", []],
  ["answer-bank", "PUT", { facts: [] }, "putAnswerBank", [[], undefined]],
  ["answer-bank", "PUT", { facts: [], deleteIds: ["fact"] }, "putAnswerBank", [[], ["fact"]]],
  ["window/app", "POST", {}, "showWindow", ["app"]],
  ["outcome/app", "POST", { submitted: false }, "recordOutcome", ["app", { submitted: false }]],
  [
    "self/default%3Aapp",
    "POST",
    { action: "open" },
    "selfApply",
    ["default:app", { action: "open" }],
  ],
  ["resume-file", "POST", { workspaceId: "test" }, "resumeFile", [{ workspaceId: "test" }]],
];

test("apply HTTP routes dispatch every contract and remain outside workspace search lock", async (t) => {
  const calls = [];
  let store;
  const controller = {
    bind: (dependencies) => {
      store = dependencies.store;
    },
  };
  for (const [, , , name] of routes)
    controller[name] = async (...args) => {
      calls.push({ name, args });
      return { ok: true };
    };
  const request = await serve(t, { applyController: controller });
  let release;
  let acquired;
  const entered = new Promise((resolve) => {
    acquired = resolve;
  });
  const holding = store.runExclusive("test", async () => {
    acquired();
    await new Promise((resolve) => {
      release = resolve;
    });
  });
  await entered;
  try {
    for (const [path, method, body, name, args] of routes) {
      const result = await request(path, method, body);
      assert.equal(result.status, 200);
      assert.deepEqual(calls.at(-1), { name, args });
    }
  } finally {
    release();
    await holding;
  }
  assert.equal((await request("missing")).status, 404);
});

test("apply browser mode returns desktop_required for every runtime endpoint", async (t) => {
  const request = await serve(t);
  for (const [path, method, body] of routes)
    assert.equal((await request(path, method, body)).body.code, "desktop_required");
});

test("apply routes enforce desktop session authentication before invoking runtime", async (t) => {
  let called = false;
  const request = await serve(t, {
    accessToken: "test-token",
    applyController: {
      run: async () => {
        called = true;
        return { ok: true };
      },
    },
  });
  assert.equal((await request("run", "POST", {})).status, 401);
  assert.equal(called, false);
  assert.equal((await request("run", "POST", {}, "career_radar_session=test-token")).status, 200);
  assert.equal(called, true);
});
