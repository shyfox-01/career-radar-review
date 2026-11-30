import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { bankWith, field, AT } from "./apply-fixtures.js";
import { putFact } from "../src/apply/answer-bank.js";
import { reasonText } from "../public/apply-view.js";

const HASH = "a".repeat(64);

// A two-step form: step 1 has a Next, step 2 a Submit. nextSends: the page tries to send when
// step 1's Next is pressed (the window holds it when asked to). stepsAhead: what step 1 shows of
// its steps. platform: the site's application system.
function harness({ nextSends = false, stepsAhead = null, platform = "generic" } = {}) {
  let saved = initialApplyState();
  saved.bank = putFact(
    bankWith({ value: "Ada Example", commonId: "full_name" }),
    {
      id: "synthetic-email",
      kind: "fact",
      valueType: "text",
      value: "ada@example.test",
      scope: "global",
      phrasings: ["Email address"],
      commonId: "email",
    },
    { at: AT },
  );
  const calls = [];
  const applied = [];
  let stage = 0;
  let sent = false;
  let holding = false;
  let held = 0;
  // Step 1 asks the name, step 2 the email.
  const fields = () => [
    stage === 0
      ? field("Full name", { key: "name", value: values[0] ?? "", locator: { key: "name" } })
      : field("Email address", {
          key: "email",
          type: "email",
          value: values[1] ?? "",
          locator: { key: "email" },
        }),
  ];
  const values = {};
  const driver = {
    isClosed: () => false,
    load: async () => calls.push(["load"]),
    read: async () => ({
      url: `https://jobs.example.test/apply/${stage}`,
      title: sent ? "Application result" : "Application",
      platform,
      ...(platform === "workday" ? { pageKind: "form" } : {}),
      supported: true,
      step: stage === 0 ? "Your details" : "More about you",
      stepsAhead: stage === 0 ? stepsAhead : false,
      fields: sent ? [] : fields(),
      blockers: { loginRequired: false },
      entries: [],
      errors: [],
      confirmation: sent ? { text: "Thank you for applying. Application received." } : null,
      navigation: sent
        ? {}
        : {
            [stage === 0 ? "next" : "submit"]: {
              buttons: [{ text: stage === 0 ? "Continue" : "Submit application" }],
              ambiguous: false,
            },
          },
    }),
    fill: async (plan) => {
      for (const item of plan) values[stage] = item.value;
      return plan.map((item) => ({ ok: true, readback: item.value }));
    },
    click: async (kind, _text, options = {}) => {
      calls.push([kind, options.hold ? "held" : options.submitting ? "approved" : "plain"]);
      if (kind === "next") {
        held = 0;
        // Held: what the page tries to send never goes out, and the page stays on its step.
        if (nextSends && options.hold) {
          held = 1;
          return { ok: true, change: "none", held: 1, heldTo: { host: "jobs.example.test" } };
        }
        stage++;
        return { ok: true, change: "navigated" };
      }
      if (kind === "submit") sent = true;
      return { ok: true };
    },
    holdSends: (on) => {
      holding = Boolean(on);
      calls.push(["hold", holding]);
    },
    heldSincePress: () => (held ? { held } : null),
    currentUrl: async () => `https://jobs.example.test/apply/${stage}`,
    show: async () => {},
    hide: async () => {},
    close: async () => {},
  };
  const repository = {
    load: async () => structuredClone(saved),
    update: async (fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const runner = createApplyRunner({
    repository,
    driverFactory: async () => driver,
    hashResume: async () => HASH,
    markApplied: async (app) => applied.push(app.id),
    now: () => AT,
  });
  return {
    runner,
    calls,
    applied,
    stage: () => stage,
    async start() {
      await runner.setResume({ path: "synthetic/resume.pdf", filename: "resume.pdf" });
      await runner.queue([
        { id: "a", org: "Example", entryUrl: "https://jobs.example.test/apply/0" },
      ]);
      await runner.run();
      await runner.waitIdle();
    },
    async app() {
      return (await runner.state()).applications.find((a) => a.id === "a");
    },
  };
}

const nexts = (calls) => calls.filter(([kind]) => kind === "next").map(([, how]) => how);

test("a Next with no later step shown that makes the page send waits for approval; nothing went out", async (t) => {
  const h = harness({ nextSends: true });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = await h.app();
  assert.equal(app.state, "ready_for_approval");
  assert.equal(app.reason, "step_sends");
  assert.deepEqual(nexts(h.calls), ["held"], "pressed once, held");
  assert.equal(h.stage(), 0, "the page stayed on its step");
  assert.match(reasonText(app.reason), /下一步.*批准/u);
  const todo = (await h.runner.state()).todo.find((item) => item.type === "approval");
  assert.equal(todo.stepSends, true, "the approval says why it asks");
  // Approved: the same Next is pressed for real, and the form's next step is filled as usual.
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  const after = await h.app();
  assert.deepEqual(nexts(h.calls), ["held", "approved"]);
  assert.equal(after.state, "ready_for_approval", "the final Submit waits for approval again");
  assert.notEqual(after.reason, "step_sends");
  assert.equal(h.calls.filter(([kind]) => kind === "submit").length, 0);
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "submitted");
  assert.deepEqual(h.applied, ["a"]);
});

test("a held Next that only moves to the next step goes on without asking", async (t) => {
  const h = harness({ nextSends: false });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = await h.app();
  assert.deepEqual(nexts(h.calls), ["held"]);
  assert.equal(h.stage(), 1);
  assert.equal(app.state, "ready_for_approval");
  assert.notEqual(app.reason, "step_sends");
  // The hold ends once the press is read.
  const holds = h.calls.filter(([kind]) => kind === "hold");
  assert.deepEqual(holds.at(-1), ["hold", false]);
});

test("a Next with a later step shown is pressed as before", async (t) => {
  const h = harness({ nextSends: true, stepsAhead: true });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.deepEqual(nexts(h.calls), ["plain"]);
  assert.equal(h.stage(), 1);
});

test("a Next on the last step shown is held too", async (t) => {
  const h = harness({ nextSends: true, stepsAhead: false });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.deepEqual(nexts(h.calls), ["held"]);
  assert.equal((await h.app()).reason, "step_sends");
});

test("a message over a connection the page already has open is dropped while sends are held", async () => {
  const { installSendGate } = await import("../src/apply/page/form-script.js");
  const { pageCall } = await import("../src/apply/page/page-call.js");
  const vm = await import("node:vm");
  const out = [];
  const reports = [];
  class WebSocket {
    url = "wss://jobs.example.test/live";
    send(data) {
      out.push(["ws", data]);
    }
  }
  class RTCDataChannel {
    send(data) {
      out.push(["rtc", data]);
    }
  }
  const window = {
    WebSocket,
    RTCDataChannel,
    location: { hostname: "jobs.example.test" },
    console: { debug: (line) => reports.push(line) },
  };
  const run = (state) => vm.runInNewContext(pageCall(installSendGate, state), { window, Date });
  run({ on: true, until: 0 });
  const socket = new WebSocket();
  const channel = new RTCDataChannel();
  socket.send("apply");
  channel.send("apply");
  assert.deepEqual(out, [], "nothing went out while held");
  assert.deepEqual(reports, [
    "__careerRadarHeldSend wss://jobs.example.test/live",
    "__careerRadarHeldSend webrtc://jobs.example.test",
  ]);
  // A few seconds' grace after the hold ends holds too.
  run({ on: false, until: Date.now() + 60_000 });
  socket.send("late");
  assert.deepEqual(out, []);
  // Let go: messages pass as the page sends them.
  run({ on: false, until: 0 });
  socket.send("chat");
  channel.send("chat");
  assert.deepEqual(out, [
    ["ws", "chat"],
    ["rtc", "chat"],
  ]);
});
