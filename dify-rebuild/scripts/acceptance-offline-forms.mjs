import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, session } from "electron";
import { readApplicationPage } from "../../src/apply/page/form-script.js";
import { pageCall } from "../../src/apply/page/page-call.js";
import { QUESTIONS } from "../../test/fixtures/apply/real/labels.js";
import {
  inspectForm,
  markApplicationRoot,
  matchingReadback,
  recognizedFields,
} from "../src/applications/fields.js";
import {
  choices,
  createApplicationStore,
  reviewToken,
  unanswered,
} from "../src/applications/store.js";
import { createStore } from "../src/screening.js";

const fixtureRoot = new URL("../../test/fixtures/apply/", import.meta.url);
const out = new URL(`../.data/offline-forms-20261129/run-${Date.now()}/`, import.meta.url);
const holdoutOrigin = "https://career-radar-holdout.test";
const forward = new Map([
  ["03", "#nextBtn"],
  ["05", "#nextButton"],
  ["06", "#et-ef-content-ftf-saveContinueCmdBottom"],
  ["10", "#toStep2"],
]);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invoke = (fn, ...args) => `(${fn.toString()})(...${JSON.stringify(args)})`;

function submissionFlag() {
  return Boolean(window.__holdoutSubmitted || document.body?.dataset?.submitted === "true");
}

function moveFixtureForward(selector, enterPrerequisites = false) {
  const visible = (element) =>
    !element.closest('[hidden], [aria-hidden="true"]') && element.getClientRects().length;
  const next = document.querySelector(selector);
  if (
    !next ||
    next.type !== "button" ||
    next.disabled ||
    !visible(next) ||
    !/^(?:next|save and continue)(?:\s*[›»>]+)?$/iu.test((next.value || next.textContent).trim())
  )
    return false;
  if (enterPrerequisites) {
    // Test operator only. Inputs are prerequisites of the local fixtures, never generated answers.
    const fire = (element) => {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    };
    for (const field of document.querySelectorAll('[data-required="true"], [required]')) {
      if (!visible(field) || field.disabled || field.type === "file") continue;
      if (field.tagName === "BUTTON") {
        const container = field.closest("[data-hidden]");
        const hidden = container && document.getElementById(container.dataset.hidden);
        const options = container?.dataset.options?.split("|").filter(Boolean) ?? [];
        const value = options.find((entry) => /^no$/iu.test(entry)) ?? options[0];
        if (hidden && !hidden.value && value) {
          hidden.value = value;
          field.textContent = value;
          fire(hidden);
        }
      } else if (field.tagName === "SELECT") {
        if (!field.value) {
          const option = [...field.options].find((item) => item.value && !item.disabled);
          if (option) field.value = option.value;
          fire(field);
        }
      } else if (field.type === "checkbox") {
        field.checked = true;
        fire(field);
      } else if (
        /^(?:text|number|email|tel|date|month|textarea|url)$/u.test(field.type) &&
        !field.value
      ) {
        const name = `${field.id} ${field.name} ${field.getAttribute("aria-label")}`;
        field.value =
          field.type === "date"
            ? "2027-02-15"
            : field.type === "month"
              ? "2027-02"
              : field.type === "url"
                ? "https://example.test"
                : /email/iu.test(name) || field.type === "email"
                  ? "fixture@example.test"
                  : /postal|zip/iu.test(name)
                    ? "123456"
                    : field.getAttribute("aria-label") === "Year"
                      ? "2027"
                      : field.getAttribute("aria-label") === "Month"
                        ? "2"
                        : field.type === "number" ||
                            field.hasAttribute("data-numeric") ||
                            /phone/iu.test(name)
                          ? "81234567"
                          : "Offline Test";
        fire(field);
      }
    }
    const prior = [...document.querySelectorAll('input[name="candidateIsPreviousWorker"]')].filter(
      visible,
    );
    if (prior.length && !prior.some((input) => input.checked)) {
      const no = prior.find((input) => /^no$/iu.test(input.value)) ?? prior.at(-1);
      no.click();
    }
  }
  next.click();
  return true;
}

function valueFor(field) {
  const options = choices(field);
  if (options.length) return options[0];
  if (field.type === "email") return "fixture@example.test";
  if (field.type === "date") return "2027-02-15";
  if (field.type === "month") return "2027-02";
  if (field.type === "number") return field.min || "3";
  return "Offline test answer".slice(0, field.maxLength ?? 2000);
}

async function replaceLocalAttachment(browser, url) {
  await browser.loadURL(url);
  const selector = 'input[type="file"]';
  const webContents = browser.webContents;
  const inspector = webContents.debugger;
  const attachmentResults = [];
  inspector.attach("1.3");
  try {
    const { root } = await inspector.sendCommand("DOM.getDocument");
    const { nodeId } = await inspector.sendCommand("DOM.querySelector", {
      nodeId: root.nodeId,
      selector,
    });
    assert.ok(nodeId, "No native attachment in the saved form");
    for (const id of ["a", "b"]) {
      const data = `Offline synthetic attachment ${id}\n`;
      const name = `simulated-resume-${id}.txt`;
      const location = new URL(name, out);
      await writeFile(location, data);
      await inspector.sendCommand("DOM.setFileInputFiles", {
        nodeId,
        files: [fileURLToPath(location)],
      });
      const seen = await webContents.executeJavaScript(
        invoke(async (input) => {
          const file = document.querySelector(input)?.files?.[0];
          if (!file) return null;
          const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
          return {
            name: file.name,
            size: file.size,
            digest: Array.from(new Uint8Array(hash), (byte) =>
              byte.toString(16).padStart(2, "0"),
            ).join(""),
          };
        }, selector),
      );
      assert.equal(seen?.name, name);
      assert.equal(seen.size, Buffer.byteLength(data));
      assert.equal(seen.digest, createHash("sha256").update(data).digest("hex"));
      attachmentResults.push(seen);
    }
  } finally {
    inspector.detach();
  }
  assert.notEqual(attachmentResults[0].digest, attachmentResults[1].digest);
  return attachmentResults;
}

async function run() {
  await mkdir(new URL("electron/", out), { recursive: true });
  app.setPath("userData", fileURLToPath(new URL("electron/", out)));
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const [real, holdout] = await Promise.all([
    readFile(new URL("real/pages.json", fixtureRoot), "utf8").then(JSON.parse),
    readFile(new URL("holdout/keys.json", fixtureRoot), "utf8").then(JSON.parse),
  ]);
  const pages = [
    ...real.map((item) => ({
      id: item.id,
      kind: item.kind,
      steps: 1,
      group: "real",
      url: (item.finalUrl ?? item.url).split("#")[0],
      path: `real/${item.id}.html`,
    })),
    ...holdout.pages.map((item) => ({
      id: item.file,
      kind: "form",
      steps: item.steps,
      group: "holdout",
      url: `${holdoutOrigin}/${item.file}`,
      path: `holdout/${item.file}`,
    })),
  ];
  const bodies = new Map();
  for (const page of pages)
    bodies.set(page.url, { page, body: await readFile(new URL(page.path, fixtureRoot)) });
  let rejected = 0;
  let nonGet = 0;
  const offline = session.fromPartition("career-radar-offline-forms");
  const serve = (request) => {
    const saved = bodies.get(request.url);
    if (request.method !== "GET" || !saved) {
      rejected += 1;
      if (request.method !== "GET") nonGet += 1;
      return new Response("", { status: 403 });
    }
    const scripts = saved.page.group === "holdout" ? "'unsafe-inline'" : "'none'";
    return new Response(saved.body, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src ${scripts}; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'self'; form-action 'none'; connect-src 'none'`,
      },
    });
  };
  offline.protocol.handle("https", serve);
  offline.protocol.handle("http", serve);
  offline.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  offline.setPermissionCheckHandler(() => false);
  const browser = new BrowserWindow({
    show: false,
    webPreferences: {
      session: offline,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  browser.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const event of ["will-navigate", "will-redirect"]) {
    browser.webContents.on(event, (details) => details.preventDefault());
  }
  const frames = () => browser.webContents.mainFrame.framesInSubtree;
  async function readStep() {
    let selected = browser.webContents.mainFrame;
    let newFields = [];
    let originalFields = [];
    let entries = 0;
    for (const frame of frames()) {
      const legacy = await frame.executeJavaScript(pageCall(readApplicationPage, {}));
      if (legacy.fields.length > originalFields.length) originalFields = legacy.fields;
      entries = Math.max(entries, legacy.entries.length);
      if (!(await frame.executeJavaScript(invoke(markApplicationRoot)))) continue;
      const current = await frame.executeJavaScript(invoke(inspectForm));
      if (current.length > newFields.length) {
        selected = frame;
        newFields = current;
      }
    }
    const format = (field) => [field.question, field.type, field.required, field.options];
    return {
      selected,
      newFields,
      originalFields,
      entries,
      signature: digest([newFields.map(format), originalFields.map(format)]),
    };
  }

  const results = [];
  const snapshots = new Map();
  try {
    for (const page of pages) {
      await browser.loadURL(page.url);
      let snapshot = await readStep();
      const stages = [];
      const selector = forward.get(page.id.slice(0, 2));
      let blankBlocked = null;
      let prerequisiteSteps = 0;
      for (let step = 1; step <= page.steps; step += 1) {
        stages.push({
          step,
          originalFields: snapshot.originalFields.length,
          currentFields: snapshot.newFields.length,
          entries: snapshot.entries,
          iframe: snapshot.selected !== browser.webContents.mainFrame,
          // Question lists only for the real snapshots; the held-out forms stay an exam.
          ...(page.group === "real"
            ? {
                originalQuestions: snapshot.originalFields.map(
                  ({ question, type }) => `${type}: ${question}`,
                ),
                currentQuestions: snapshot.newFields.map(
                  ({ question, type }) => `${type}: ${question}`,
                ),
              }
            : {
                // Held-out: field types only, to diagnose without reading the questions.
                originalTypes: snapshot.originalFields.map(({ type }) => type),
                currentTypes: snapshot.newFields.map(({ type }) => type),
                // A checkbox group is one question; the legacy reader counts each box.
                currentAsLegacyCount: snapshot.newFields.reduce(
                  (sum, field) => sum + (field.type === "checkboxgroup" ? field.options.length : 1),
                  0,
                ),
              }),
        });
        if (step === 1) snapshots.set(page.id, { page, fields: snapshot.newFields });
        if (!selector || step === page.steps) break;
        if (!(await snapshot.selected.executeJavaScript(invoke(moveFixtureForward, selector))))
          break;
        let next = await readStep();
        if (step === 1) blankBlocked = next.signature === snapshot.signature;
        if (next.signature === snapshot.signature) {
          prerequisiteSteps += 1;
          if (
            !(await snapshot.selected.executeJavaScript(invoke(moveFixtureForward, selector, true)))
          )
            break;
          next = await readStep();
        }
        if (next.signature === snapshot.signature) break;
        snapshot = next;
      }
      const rawFirst = snapshots.get(page.id).fields;
      const targets = QUESTIONS[page.id] ?? [];
      const matched = targets.filter(({ question, options }) =>
        rawFirst.some(
          (field) =>
            field.question === question &&
            (!options || JSON.stringify(field.options) === JSON.stringify(options)),
        ),
      ).length;
      const submitted = (
        await Promise.all(frames().map((frame) => frame.executeJavaScript(invoke(submissionFlag))))
      ).some(Boolean);
      results.push({
        id: page.id,
        group: page.group,
        kind: page.kind,
        expectedSteps: page.steps,
        stages,
        blankBlocked,
        prerequisiteSteps,
        exactQuestions: matched,
        labelledQuestions: targets.length,
        submitted,
      });
    }
    await writeFile(
      new URL("snapshot-comparison.json", out),
      JSON.stringify(
        {
          cases: results,
          rejectedRequests: rejected,
          nonGet,
          attachments: [...snapshots.values()]
            .filter(({ fields }) => fields.some((field) => field.type === "file"))
            .map(({ page }) => page.id),
        },
        null,
        2,
      ) + "\n",
    );

    // Reopen SQLite mid-way and exercise the new preparation/confirmation state with real
    // archived field structures; answers are test-operator input rather than model output.
    const dbPath = fileURLToPath(new URL("acceptance.sqlite", out));
    let db = createStore(dbPath);
    let store = createApplicationStore(db, "offline-evidence");
    const draftSources = [
      ["analyst", "raine-form"],
      ["research", "shopback-form"],
    ];
    const locals = [];
    for (const [id, source] of draftSources) {
      const selected = snapshots.get(source);
      assert.ok(selected.fields.length > 0);
      const record = store.create(id, selected.fields);
      assert.ok(record.fields.some((field) => field.type === "file"));
      const one = record.fields.find((field) => field.type === "file");
      const first = store.save(
        id,
        record.revision,
        new URLSearchParams([
          [`action-${one.key}`, "answer"],
          [`value-${one.key}`, "模拟简历 A"],
        ]),
      );
      assert.equal(unanswered(first).length, first.fields.length - 1);
      assert.throws(() => store.confirm(id, first.revision, reviewToken(first), "yes"), /处理/u);
      locals.push({ id, page: selected.page, before: first, attachment: one.key });
    }
    db.close();
    db = createStore(dbPath);
    store = createApplicationStore(db, "offline-evidence");
    let earlierReview;
    for (const [index, item] of locals.entries()) {
      const resumed = store.get(item.id);
      assert.deepEqual(resumed, item.before);
      const form = new URLSearchParams();
      for (const field of resumed.fields) {
        const value = valueFor(field);
        form.set(
          `action-${field.key}`,
          field.required || field.type === "file" ? "answer" : "skip",
        );
        form.set(`value-${field.key}`, value);
      }
      const prepared = store.save(item.id, resumed.revision, form);
      const oldToken = reviewToken(prepared);
      const changed = store.save(
        item.id,
        prepared.revision,
        new URLSearchParams([
          [`action-${item.attachment}`, "answer"],
          [`value-${item.attachment}`, "模拟简历 B"],
        ]),
      );
      assert.throws(() => store.confirm(item.id, prepared.revision, oldToken, "yes"), /已更新/u);
      assert.throws(() => store.confirm(item.id, changed.revision, oldToken, "yes"), /审阅/u);
      if (earlierReview)
        assert.throws(
          () => store.confirm(item.id, changed.revision, earlierReview, "yes"),
          /审阅/u,
        );
      assert.throws(
        () => store.confirm(item.id, changed.revision, reviewToken(changed), ""),
        /审阅/u,
      );
      await browser.loadURL(item.page.url);
      const snapshot = await readStep();
      const readback = await snapshot.selected.executeJavaScript(
        invoke(inspectForm, changed.answers),
      );
      assert.ok(matchingReadback(changed, readback), `Readback did not match ${item.page.id}`);
      assert.ok(store.confirm(item.id, changed.revision, reviewToken(changed), "yes").confirmed);
      earlierReview = reviewToken(changed);
      if (!index) assert.equal(store.get(locals[1].id).confirmed, null);
      assert.equal(await snapshot.selected.executeJavaScript(invoke(submissionFlag)), false);
    }
    db.close();
    const attachmentReplacement = await replaceLocalAttachment(
      browser,
      snapshots.get("raine-form").page.url,
    );
    assert.equal(nonGet, 0);
    assert.equal(
      results.some(({ submitted }) => submitted),
      false,
    );
    const report = {
      cases: results,
      rejectedRequests: rejected,
      nonGet,
      confirmedLocally: locals.length,
      attachmentReplacement,
    };
    await writeFile(
      new URL("rebuilt-offline-results.json", out),
      JSON.stringify(report, null, 2) + "\n",
    );
    for (const row of results)
      console.log(
        `${row.id}: ${row.stages
          .map(
            ({ currentFields, originalFields, iframe }) =>
              `${currentFields}/${originalFields}${iframe ? "(iframe)" : ""}`,
          )
          .join(" → ")} steps ${row.stages.length}/${row.expectedSteps}`,
      );
    console.log(
      `Local confirmations: ${locals.length}; submission flags: 0; non-GET requests: ${nonGet}.`,
    );
    console.log(
      "Saved Lever form: two local files attached and their different content digests verified.",
    );
    console.log(fileURLToPath(out));
  } finally {
    browser.destroy();
  }
}

run()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
