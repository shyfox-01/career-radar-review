import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { pageCall } from "../src/apply/page/page-call.js";
import {
  readApplicationPage,
  fillApplicationPage,
  clickNavigation,
  clickEntry,
  clickAdd,
  controlLink,
  listControls,
  declineCookies,
  waitForUploadReceipt,
  installShadowObserver,
  readMenuOptions,
  markField,
  pressControl,
  closeDialog,
} from "../src/apply/page/form-script.js";
import { readBoardJob } from "../src/desktop/board-click.js";
import { normalizeField } from "../src/apply/field.js";
import { matchQuestion } from "../src/apply/match.js";
import { personLine, refereeField } from "../src/apply/agent/lines.js";
import { emptyAnswerBank, putFact } from "../src/apply/answer-bank.js";

// Node's default test discovery can import test-*.mjs. Only Electron owns this suite.
// Electron emits "ready" only after the entry module finishes evaluating, so awaiting the run
// (which awaits app.whenReady) at the top level would wait forever.
if (process.versions.electron) {
  run().catch(async (error) => {
    console.error(error.stack);
    (await import("electron")).app.exit(1);
  });
}

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  // A run that hangs ends itself instead of leaving a window open.
  setTimeout(() => {
    console.error("FAIL apply pages: watchdog fired");
    app.exit(3);
  }, 15 * 60_000).unref();
  const root = fileURLToPath(new URL("../", import.meta.url));
  const fixtures = path.join(root, "test", "fixtures", "apply");
  const cache = path.join(root, "agent-notes", "model-choice", "report-23-page-runs");
  await mkdir(cache, { recursive: true });
  const runDirectory = await mkdtemp(path.join(cache, "run-"));
  app.setPath("userData", runDirectory);
  app.setPath("sessionData", path.join(runDirectory, "session"));
  app.commandLine.appendSwitch("disable-http-cache");
  app.on("window-all-closed", () => {});
  // The pages are read and filled out of sight: no window, popup included, may come up.
  let windowsShown = 0;
  app.on("browser-window-created", (_event, created) => {
    if (created.isVisible()) windowsShown++;
    created.on("show", () => windowsShown++);
  });
  const names = [
    "generic-basic",
    "generic-multistep",
    "greenhouse-like",
    "greenhouse-embedded",
    "lever-like",
    "ashby-like",
    "blocked-login",
    "blocked-captcha",
    "closed-job",
    "direct-submit",
    "final-send",
    "custom-menu",
    "shadow-dom",
    "locator-edge-cases",
    "todo-review26",
    "workday-like",
    "repeating-sections",
  ];
  const bodies = new Map(
    await Promise.all(
      names.map(async (name) => [
        `/${name}.html`,
        await readFile(path.join(fixtures, `${name}.html`)),
      ]),
    ),
  );
  bodies.set("/apply-todo.js", await readFile(path.join(root, "public", "apply-todo.js")));
  const server = createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const body = bodies.get(pathname);
    response.writeHead(body ? 200 : 404, {
      "Content-Type":
        pathname === "/apply-todo.js"
          ? "text/javascript; charset=utf-8"
          : "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'none'; connect-src 'none'",
    });
    response.end(body ?? "Not found");
  });
  let window;
  let passed = 0;
  let failed = 0;
  let requestAttempts = 0;
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const boardOrigin = `http://www.zhipin.com:${server.address().port}`;
    await app.whenReady();
    const localSession = session.fromPartition(`apply-pages-${Date.now()}`);
    // A job board's address, served by the local fixture server acting as this session's proxy
    // (loopback addresses bypass it): 投递 sends at once only on a board.
    await localSession.setProxy({ proxyRules: `http=127.0.0.1:${server.address().port}` });
    localSession.webRequest.onBeforeRequest((details, callback) => {
      const allowed =
        details.url.startsWith(`${origin}/`) ||
        details.url.startsWith(`${boardOrigin}/`) ||
        details.url === "about:blank" ||
        details.url === "about:srcdoc";
      if (!allowed) requestAttempts++;
      callback({ cancel: !allowed });
    });
    window = new BrowserWindow({
      show: false,
      webPreferences: {
        session: localSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(`${origin}/`) && !url.startsWith(`${boardOrigin}/`))
        event.preventDefault();
    });
    const call = (fn, ...args) => window.webContents.executeJavaScript(pageCall(fn, ...args));
    const read = () => call(readApplicationPage, {});
    const load = async (name, query = "", base = origin) => {
      await window.loadURL(`${base}/${name}.html${query}`);
      const snapshot = await read();
      // Real core contract validation, including types and credential exclusions.
      snapshot.fields.forEach((field) => normalizeField(field));
      return snapshot;
    };
    const find = (snapshot, question) => {
      const matches = snapshot.fields.filter((field) => field.question === question);
      assert.equal(matches.length, 1, `Unique field: ${question}`);
      return matches[0];
    };
    const item = (field, data) => ({ locator: field.locator, type: field.type, ...data });
    const fill = (...plan) => call(fillApplicationPage, plan, { optionTimeoutMs: 1800 });
    const check = async (name, test) => {
      try {
        await test();
        passed++;
        console.log(`PASS ${name}`);
      } catch (error) {
        failed++;
        console.error(`FAIL ${name}\n${error.stack}`);
      }
    };
    await check(
      "generic fields, visible options, native setters, booleans, files and no navigation",
      async () => {
        const page = await load("generic-basic");
        assert.equal(page.fields.length, 11);
        assert.equal(find(page, "Full name").prefilled, true);
        assert.equal(find(page, "Full name").maxLength, 40);
        assert.equal(find(page, "Full name").required, true);
        assert.deepEqual(find(page, "Country code").options, ["+65", "+86"]);
        assert.deepEqual(find(page, "Need sponsorship?").options, ["Yes", "No"]);
        assert.equal(find(page, "Department").optionsComplete, true);
        assert.deepEqual(page.errors, ["Email is required"]);
        const answers = [
          ["Full name", "text", { value: "Sample Person" }, "Sample Person"],
          ["Email", "email", { value: "sample@example.invalid" }, "sample@example.invalid"],
          ["Country code", "select", { option: "+86" }, "+86"],
          ["Phone", "tel", { value: "12345678" }, "12345678"],
          ["Department", "select", { option: "Research" }, "Research"],
          ["Need sponsorship?", "radio", { option: "Yes" }, "Yes"],
          ["Contact me about updates", "checkbox", { checked: true }, true],
          [
            "Summary",
            "textarea",
            { value: "Synthetic additional information" },
            "Synthetic additional information",
          ],
          ["Start date", "date", { value: "2027-01-02" }, "2027-01-02"],
          ["Graduation month", "month", { value: "2027-06" }, "2027-06"],
          ["Years of experience", "number", { value: 2 }, "2"],
        ];
        const results = await fill(
          ...answers.map(([question, type, data]) => {
            const field = find(page, question);
            assert.equal(field.type, type);
            return item(field, data);
          }),
        );
        results.forEach((result, index) => {
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.deepEqual(result.readback, answers[index][3]);
        });
        const reread = await read();
        answers.forEach(([question, , , expected]) =>
          assert.deepEqual(find(reread, question).value, expected),
        );
        assert.deepEqual(
          await call(function () {
            return [window.nextClicks, window.submits];
          }),
          [0, 0],
        );
        const checkbox = find(reread, "Contact me about updates");
        assert.equal(
          (await fill(item(checkbox, { checked: "false" })))[0].reason,
          "invalid_boolean",
        );
        assert.equal((await fill(item(checkbox, { checked: false })))[0].readback, false);
        assert.equal(
          (await fill(item(find(page, "Department"), { option: "research" })))[0].reason,
          "option_not_found",
        );
        assert.equal(
          (await fill(item(find(page, "Full name"), { value: "x".repeat(41) })))[0].reason,
          "max_length",
        );
      },
    );
    await check("changed question and changed control type cannot be overwritten", async () => {
      const page = await load("generic-basic");
      const field = find(page, "Full name");
      await call(function () {
        document.querySelector('label[for="full-name"]').textContent = "Different question";
      });
      const result = await fill(item(field, { value: "DO NOT WRITE" }));
      assert.equal(result[0].reason, "field_changed");
      assert.equal(
        await call(function () {
          return document.querySelector("#full-name").value;
        }),
        "Example Applicant",
      );
      const phone = find(page, "Phone");
      await call(function () {
        document.querySelector("#phone").type = "password";
      });
      assert.equal((await fill(item(phone, { value: "DO NOT WRITE" })))[0].reason, "field_changed");
    });
    await check(
      "dependent question appears, Next advances and Submit is separately invoked",
      async () => {
        let page = await load("generic-multistep");
        assert.equal(page.fields.length, 1);
        assert.equal(
          (await fill(item(find(page, "是否需要担保？"), { option: "需要担保" })))[0].ok,
          true,
        );
        page = await read();
        assert.equal(page.fields.length, 2);
        assert.equal(
          (await fill(item(find(page, "需要哪种准证？"), { value: "Synthetic permit" })))[0].ok,
          true,
        );
        assert.equal((await call(clickNavigation, "next", "Wrong caption")).reason, "text_changed");
        const next = await call(clickNavigation, "next", "下一步");
        assert.equal(next.ok, true);
        assert.equal(next.before.step, "第一步：工作资格");
        assert.equal(next.after.step, "第二步：声明");
        assert.equal(typeof next.before.url, "string");
        page = await read();
        assert.equal(page.fields.length, 1);
        assert.equal(
          (await fill(item(find(page, "我确认以上信息真实"), { checked: true })))[0].ok,
          true,
        );
        assert.equal(
          await call(function () {
            return window.submits;
          }),
          0,
        );
        assert.equal((await call(clickNavigation, "submit", "提交申请")).after.step, "已提交");
        assert.equal(
          await call(function () {
            return window.submits;
          }),
          1,
        );
      },
    );
    for (const fixture of ["greenhouse-like", "greenhouse-embedded"])
      await check(
        `${fixture}: controlled input, virtual list, remote options, upload and EEO`,
        async () => {
          const page = await load(fixture);
          assert.equal(page.platform, "greenhouse");
          assert.equal(page.supported, true);
          assert.equal(page.fields.length, 7);
          const embedded = fixture === "greenhouse-embedded";
          assert.equal(find(page, "Full name").locator.framePath.length, embedded ? 1 : 0);
          assert.equal(find(page, "Team").optionsComplete, false);
          assert.deepEqual(find(page, "Team").options, []);
          assert.equal(find(page, "Location").optionsComplete, false);
          assert.equal(find(page, "Gender").sectionType, "voluntary");
          assert.equal(find(page, "I certify that this application is accurate").type, "checkbox");
          await call(function (embedded) {
            const doc = embedded ? document.querySelector("iframe").contentDocument : document;
            doc.querySelector("#controlled").value = "ignored";
          }, embedded);
          assert.equal(find(await read(), "Full name").value, "");
          const results = await fill(
            item(find(page, "Full name"), { value: "Controlled Example" }),
            item(find(page, "Team"), { option: "Research" }),
            item(find(page, "Location"), { option: "Singapore" }),
            item(find(page, "Resume/CV"), { value: "example.pdf" }),
          );
          assert.deepEqual(
            results.map((entry) => entry.reason),
            [null, null, null, "needs_upload"],
          );
          assert.deepEqual(
            results.slice(0, 3).map((entry) => entry.readback),
            ["Controlled Example", "Research", "Singapore"],
          );
          assert.deepEqual(
            await call(function (embedded) {
              const realm = embedded ? document.querySelector("iframe").contentWindow : window;
              return [realm.controlledState, realm.enterCount, realm.submits];
            }, embedded),
            ["Controlled Example", 0, 0],
          );
          assert.equal(
            (await fill(item(find(await read(), "Location"), { option: "Sing" })))[0].reason,
            "option_not_found",
          );
          assert.equal(find(await read(), "Location").value, "Singapore");
        },
      );
    await check(
      "lever single page, resume, additional information and entry classification",
      async () => {
        const page = await load("lever-like");
        assert.equal(page.platform, "lever");
        assert.equal(page.fields.length, 8);
        assert.deepEqual(
          page.entries.map((entry) => entry.kind),
          ["apply", "manual", "linkedin", "resume"],
        );
        assert.ok(!page.blockers.directSubmitEntry);
        assert.equal(find(page, "Resume").type, "file");
        assert.equal(
          (await fill(item(find(page, "Additional information"), { value: "Synthetic note" })))[0]
            .readback,
          "Synthetic note",
        );
      },
    );
    await check(
      "question text: Lever card questions, Ashby titles and yes/no groups, never a placeholder or option",
      async () => {
        let page = await load("lever-like");
        // Card question 0 has no caption on the page; the card's hidden definition names it.
        const office = find(page, "Which office would you prefer?");
        assert.equal(office.type, "select");
        assert.equal(office.required, true);
        const start = find(page, "When can you start?");
        assert.equal(start.required, true);
        const relocate = find(page, "Are you willing to relocate?");
        assert.equal(relocate.type, "radio");
        assert.deepEqual(relocate.options, ["Yes", "No"]);
        assert.equal(relocate.required, true);
        assert.equal(find(page, "Anything we should know?").required, false);
        for (const field of page.fields)
          assert.doesNotMatch(
            field.question,
            /^(?:type your response|yes|no|select\.\.\.)$|cards\[/iu,
          );
        const results = await fill(
          item(office, { option: "Shanghai" }),
          item(start, { value: "Synthetic month" }),
          item(relocate, { option: "No" }),
        );
        assert.deepEqual(
          results.map((entry) => [entry.ok, entry.readback]),
          [
            [true, "Shanghai"],
            [true, "Synthetic month"],
            [true, "No"],
          ],
        );

        page = await load("ashby-like");
        assert.equal(page.platform, "ashby");
        assert.equal(page.supported, true);
        // The "Autofill from resume" helper upload is not the resume question.
        assert.deepEqual(
          page.fields.map((field) => [field.question, field.type, field.required]),
          [
            ["Preferred name", "text", true],
            ["Which city are you in?", "combobox", true],
            ["Are you legally authorized to work in Singapore?", "radio", true],
            ["Resume", "file", true],
            ["Do you have a notice period?", "radio", false],
          ],
        );
        const authorized = find(page, "Are you legally authorized to work in Singapore?");
        assert.deepEqual(authorized.options, ["Yes", "No"]);
        assert.deepEqual(find(page, "Do you have a notice period?").options, ["Yes", "No"]);
        const filled = await fill(
          item(authorized, { option: "Yes" }),
          item(find(page, "Do you have a notice period?"), { option: "No" }),
        );
        assert.deepEqual(
          filled.map((entry) => [entry.ok, entry.readback]),
          [
            [true, "Yes"],
            [true, "No"],
          ],
        );
        assert.equal(
          await call(function () {
            return window.submits;
          }),
          0,
        );
      },
    );
    await check("login secrets never returned and writes are blocked", async () => {
      const page = await load("blocked-login");
      await call(function () {
        for (const id of ["password", "otp"])
          Object.defineProperty(document.getElementById(id), "value", {
            get() {
              throw new Error("Credential getter was read");
            },
          });
      });
      assert.equal((await read()).fields.length, 1);
      assert.equal(page.blockers.loginRequired, true);
      assert.equal(page.fields.length, 1);
      assert.doesNotMatch(JSON.stringify(page), /SYNTHETIC_SECRET|SYNTHETIC_OTP/u);
      assert.equal(
        (await fill(item(find(page, "Email"), { value: "nobody@example.invalid" })))[0].reason,
        "loginRequired",
      );
      assert.equal((await call(clickNavigation, "next", "Next")).reason, "loginRequired");
    });
    await check(
      "all CAPTCHA markers and inaccessible sandbox frame are detected without interaction",
      async () => {
        const page = await load("blocked-captcha");
        assert.equal(page.blockers.captcha, true);
        assert.equal(page.blockers.unsupportedFrames, 1);
        assert.doesNotMatch(JSON.stringify(page), /DO_NOT_READ_CROSS_ORIGIN/u);
        for (const marker of ["g-recaptcha", "h-captcha", "cf-turnstile"]) {
          await load("blocked-captcha");
          await call(function (keep) {
            for (const name of ["g-recaptcha", "h-captcha", "cf-turnstile"])
              if (name !== keep) document.querySelector("." + name).remove();
          }, marker);
          assert.equal((await read()).blockers.captcha, true, marker);
        }
        assert.equal((await call(clickNavigation, "next", "Next")).reason, "captcha");
        // A passive badge (invisible reCAPTCHA) alone is not a challenge the person must solve.
        await load("blocked-captcha");
        await call(function () {
          for (const name of ["g-recaptcha", "h-captcha", "cf-turnstile"])
            document.querySelector("." + name).remove();
        });
        assert.equal((await read()).blockers.captcha, false, "passive badge only");
      },
    );
    await check(
      "a menu the site draws is opened to read its choices, closed, nothing picked",
      async () => {
        const page = await load("custom-menu");
        const country = find(page, "Country of residence");
        assert.equal(country.type, "combobox");
        const read = await call(readMenuOptions, country.locator, {});
        assert.deepEqual(read.options, ["Singapore", "Malaysia", "Indonesia", "Other"]);
        const after = await call(function () {
          return {
            hidden: document.getElementById("country-menu").hidden,
            text: document.getElementById("country").textContent,
            opened: window.opened,
            submits: window.submits,
          };
        });
        assert.deepEqual(after, { hidden: true, text: "Select one", opened: 1, submits: 0 });
        // The field the person fills by hand: framed and named in the window, then cleared.
        assert.equal(
          (await call(markField, country.locator, "待填：Country of residence")).ok,
          true,
        );
        assert.equal(
          await call(function () {
            return document.querySelectorAll("[data-career-radar-mark]").length;
          }),
          2,
        );
        await call(markField, null, "");
        assert.equal(
          await call(function () {
            return document.querySelectorAll("[data-career-radar-mark]").length;
          }),
          0,
        );
      },
    );
    await check(
      "a filled form's own Send / Submit my application is the approval point",
      async () => {
        // The form's last button, on a form holding the fields being filled: never a way in.
        let page = await load("final-send");
        assert.ok(!page.blockers.directSubmitEntry);
        // The site's own job search box is not a question of the application.
        assert.ok(
          !page.fields.some((f) => /search jobs/iu.test(f.question)),
          page.fields.map((f) => f.question).join(" | "),
        );
        assert.deepEqual(
          page.fields.map((f) => f.question),
          ["Name", "Email", "Contact no."],
        );
        assert.deepEqual(
          page.navigation.submit.buttons.map((b) => b.text),
          ["Send"],
        );
        assert.equal(page.entries.length, 0);
        page = await load("final-send", "?apply");
        assert.deepEqual(
          page.navigation.submit.buttons.map((b) => b.text),
          ["Submit my application"],
        );
        assert.equal(
          await call(function () {
            return window.submits;
          }),
          0,
        );
      },
    );
    await check("closed vacancy, direct Apply and per-round limit", async () => {
      assert.equal((await load("closed-job")).blockers.closed, true);
      const page = await load("direct-submit");
      assert.equal(page.blockers.directSubmitEntry, true);
      assert.equal(page.blockers.applicationLimit, true);
      assert.equal(page.navigation.next.buttons.length, 0);
      assert.equal(page.entries[0].directSubmit, true);
      assert.equal((await call(clickNavigation, "submit", "Apply")).ok, false);
      assert.equal(
        await call(function () {
          return window.submits;
        }),
        0,
      );
    });
    await check(
      "open and nested shadow roots, closed-root lower bound with explicit observation coverage",
      async () => {
        const empty = await load("shadow-dom");
        assert.equal(empty.shadowObservation.coverage, "unavailable");
        await call(installShadowObserver);
        await call(function () {
          window.createFixtureShadows();
        });
        const page = await read();
        assert.equal(page.fields.length, 2);
        assert.equal(page.blockers.closedShadowRoots, 1);
        assert.equal(page.shadowObservation.coverage, "since_install_only");
        assert.equal(page.shadowObservation.complete, false);
        assert.doesNotMatch(JSON.stringify(page), /CLOSED_ROOT_VALUE/u);
        assert.equal(find(page, "Nested email").locator.scope.length, 2);
        assert.equal(
          (await fill(item(find(page, "Shadow name"), { value: "Open Example" })))[0].readback,
          "Open Example",
        );
        assert.equal(
          (await fill(item(find(page, "Nested email"), { value: "nested@example.invalid" })))[0].ok,
          true,
        );
      },
    );
    await check(
      "repeated labels, punctuation IDs, multiselect, ambiguous options and ambiguous navigation",
      async () => {
        const page = await load("locator-edge-cases");
        const schools = page.fields.filter((field) => field.question === "School");
        assert.equal(schools.length, 2);
        assert.deepEqual(
          schools.map((field) => field.repeatIndex),
          [0, 1],
        );
        assert.ok(schools.every((field) => field.sectionType === "education"));
        assert.notEqual(schools[0].key, schools[1].key);
        const results = await fill(
          item(schools[0], { value: "Example School A" }),
          item(schools[1], { value: "Example School B" }),
          item(find(page, "Punctuation ID"), { value: "Stable" }),
          item(find(page, "Languages"), { options: ["English", "中文"] }),
        );
        assert.ok(
          results.every((entry) => entry.ok),
          JSON.stringify(results),
        );
        assert.deepEqual(results[3].readback, ["English", "中文"]);
        assert.equal(
          (await fill(item(find(page, "Duplicate choices"), { option: "Yes" })))[0].reason,
          "ambiguous_option",
        );
        assert.equal(page.navigation.next.ambiguous, true);
        assert.equal(page.navigation.review.buttons.length, 1);
        assert.equal((await call(clickNavigation, "next", "Next")).reason, "ambiguous");
        assert.equal(
          (await call(clickNavigation, "review", "Review application")).reason,
          "invalid_kind",
        );
      },
    );
    await check(
      "review26 missing record indices are inferred consistently for read and fill",
      async () => {
        await load("locator-edge-cases");
        await call(function () {
          document
            .querySelectorAll("[data-repeat-index]")
            .forEach((node) => node.removeAttribute("data-repeat-index"));
          const second = document.querySelectorAll('[data-section-type="education"]')[1];
          const label = document.createElement("label");
          label.textContent = "Major";
          label.appendChild(document.createElement("input"));
          second.appendChild(label);
        });
        const page = await read();
        const schools = page.fields.filter((f) => f.question === "School");
        assert.deepEqual(
          schools.map((f) => f.repeatIndex),
          [0, 1],
        );
        assert.equal(find(page, "Major").repeatIndex, 1);
        const results = await fill(
          item(schools[0], { value: "First school" }),
          item(schools[1], { value: "Second school" }),
        );
        assert.ok(
          results.every((r) => r.ok),
          JSON.stringify(results),
        );
        assert.deepEqual(
          (await read()).fields.filter((f) => f.question === "School").map((f) => f.value),
          ["First school", "Second school"],
        );
      },
    );
    await check(
      "review26 pending UI shows references, selected companies and promotion only when allowed",
      async () => {
        await load("todo-review26");
        const result = await call(async function () {
          const module = await import("/apply-todo.js");
          const container = document.getElementById("todos");
          const calls = [];
          const item = {
            id: "q",
            type: "question",
            canReuse: true,
            field: { question: "Ordinary expertise", type: "text", options: [] },
            members: [
              { applicationId: "a", org: "Alpha" },
              { applicationId: "b", org: "Beta" },
            ],
            reference: { company: "Previous", value: "Prior answer" },
          };
          const render = (i) =>
            module.renderApplyTodos(container, [i], {
              answer: async (id, payload) => {
                calls.push({ id, payload });
                return {};
              },
              refresh: async () => {},
            });
          render(item);
          const checks = container.querySelectorAll('input[type="checkbox"]');
          const uncheckedReuse = checks[2].checked === false;
          checks[1].checked = false;
          [...container.querySelectorAll("button")].find((b) => b.textContent === "用这个").click();
          await Promise.resolve();
          const text = container.textContent;
          render({ ...item, type: "declaration", canReuse: false });
          return {
            calls,
            uncheckedReuse,
            referenceShown: text.includes("Previous") && text.includes("Prior answer"),
            sensitiveHasReuse: container.textContent.includes("以后都用这个"),
          };
        });
        assert.equal(result.referenceShown, true);
        assert.equal(result.uncheckedReuse, true);
        assert.equal(result.sensitiveHasReuse, false);
        assert.deepEqual(result.calls[0].payload, { applicationIds: ["a"], useReference: true });
      },
    );
    await check("unsupported ATS detected from form destination cannot be filled", async () => {
      await load("generic-basic");
      for (const [host, platform] of [
        ["acme.oraclecloud.com", "oracle"],
        ["acme.successfactors.com", "successfactors"],
        ["acme.taleo.net", "taleo"],
      ]) {
        await call(function (host) {
          document.querySelector("form").action = `https://${host}/synthetic-only`;
        }, host);
        const page = await read();
        assert.equal(page.platform, platform);
        assert.equal(page.supported, false);
        assert.equal(
          (await fill(item(find(page, "Full name"), { value: "Do not write" })))[0].reason,
          "unsupported_platform",
        );
      }
    });
    await check(
      "Workday: entry dialog, step label, search menus, dialling code, voluntary steps and Review",
      async () => {
        const click = (selector) =>
          call(function (selector) {
            document.querySelector(selector).click();
          }, selector);
        let page = await load("workday-like");
        assert.equal(page.platform, "workday");
        assert.equal(page.supported, true);
        // The header's job search and language menu are not application fields.
        assert.equal(page.fields.length, 0);
        assert.deepEqual(
          page.entries.map((e) => e.kind),
          ["apply"],
        );
        await click("[data-automation-id='adventureButton']");
        page = await read();
        // Only the dialog's choices count; "Use My Last Application" is never an entry.
        assert.deepEqual(
          page.entries.map((e) => [e.kind, e.text]),
          [
            ["resume", "Autofill with Resume"],
            ["manual", "Apply Manually"],
          ],
        );
        await click("[data-action='autofill']");
        page = await read();
        // The progress bar names "Review" on every step; the step is the active one only.
        assert.equal(page.step, "Autofill with Resume");
        assert.equal(page.pageKind, "form");
        const resume = find(page, "Resume/CV");
        assert.equal(resume.type, "file");
        assert.deepEqual(resume.value, []);
        await call(function () {
          window.__mockUpload("synthetic-resume.pdf");
        });
        page = await read();
        // Read back from the upload list after Workday cleared its file input.
        assert.deepEqual(find(page, "Resume/CV").value, ["synthetic-resume.pdf"]);
        assert.equal((await call(clickNavigation, "next", "Continue")).ok, true);

        page = await read();
        assert.equal(page.step, "My Information");
        assert.equal(page.pageKind, "form");
        // The field for robots only is never a question, though it is "on" the page.
        assert.ok(!page.fields.some((f) => /robots/iu.test(f.question)));
        assert.deepEqual(page.unreadable, ["Signature"]);
        const code = find(page, "Country Phone Code");
        assert.equal(code.type, "combobox");
        assert.equal(code.searchable, true);
        assert.equal(code.dialCode, true);
        assert.deepEqual(code.options, []);
        assert.equal(find(page, "Phone Number").dialCodeSeparate, true);
        assert.equal(find(page, "Country").value, "");
        assert.equal(find(page, "Country").prefilled, false);
        assert.equal(find(page, "Address Line 1").context, "Address");
        assert.equal(find(page, "First Name").required, true);
        let [result] = await fill(item(code, { option: "+65", dialCode: true }));
        assert.equal(result.ok, true, result.reason);
        assert.equal(result.chosen, "Singapore (+65)");
        assert.equal(result.readback, "Singapore (+65)");
        [result] = await fill(item(find(page, "Phone Number"), { value: "9123 4567" }));
        assert.equal(result.ok, true);
        // A choice that opens another level is never picked.
        const source = find(page, "How Did You Hear About Us?");
        [result] = await fill(item(source, { option: "Social Media" }));
        assert.equal(result.reason, "hierarchical_option");
        [result] = await fill(item(source, { option: "LinkedIn" }));
        assert.equal(result.reason, "option_not_found");
        page = await read();
        assert.equal(find(page, "How Did You Hear About Us?").value, "");
        [result] = await fill(
          item(find(page, "How Did You Hear About Us?"), { option: "Employee Referral" }),
        );
        assert.equal(result.ok, true, result.reason);
        // Only near choices: nothing is selected and no typed text is left behind.
        [result] = await fill(item(find(page, "Nearest Office"), { option: "Singapore" }));
        assert.equal(result.reason, "option_not_found");
        assert.equal(
          await call(function () {
            return document.getElementById("office").value;
          }),
          "",
        );
        [result] = await fill(item(find(page, "Country"), { option: "China" }));
        assert.equal(result.ok, true, result.reason);
        page = await read();
        assert.equal(find(page, "Country").value, "China");
        // The address block follows the country.
        assert.equal(find(page, "Province").context, "Address");
        assert.equal(find(page, "Nearest Office").value, "");
        assert.equal((await call(clickNavigation, "next", "Save and Continue")).ok, true);
        page = await read();
        assert.equal(page.step, "My Information");
        assert.deepEqual(page.errors, ["Error: First Name is required"]);
        [result] = await fill(item(find(page, "First Name"), { value: "Ada" }));
        assert.equal(result.ok, true);
        assert.equal((await call(clickNavigation, "next", "Save and Continue")).ok, true);

        page = await read();
        assert.equal(page.step, "My Experience");
        const titles = page.fields.filter((f) => f.question === "Job Title");
        assert.deepEqual(
          titles.map((f) => [f.sectionType, f.repeatIndex, f.value, f.prefilled]),
          [
            ["employment", 0, "Data Analyst", true],
            ["employment", 1, "Intern", true],
          ],
        );
        assert.deepEqual(find(page, "Resume/CV").value, ["synthetic-resume.pdf"]);
        assert.equal(page.navigation.next.buttons.length, 1);
        assert.equal((await call(clickNavigation, "next", "Save and Continue")).ok, true);
        page = await read();
        assert.equal(page.step, "Application Questions");
        assert.equal(find(page, "Are you legally authorized to work in Singapore?").value, "");
        // A caption the program does not know, on Workday's step button id, is still "next".
        assert.deepEqual(
          page.navigation.next.buttons.map((b) => b.text),
          ["Proceed"],
        );
        assert.equal((await call(clickNavigation, "next", "Proceed")).ok, true);

        // Voluntary Disclosures and Self Identify: every field is the person's choice.
        let bank = emptyAnswerBank();
        bank = putFact(
          bank,
          {
            id: "gender",
            kind: "fact",
            valueType: "text",
            value: "Female",
            scope: "global",
            phrasings: ["Gender"],
            confirmedAt: "2026-01-01T00:00:00.000Z",
          },
          { at: "2026-01-01T00:00:00.000Z" },
        );
        for (const step of ["Voluntary Disclosures", "Self Identify"]) {
          page = await read();
          assert.equal(page.step, step);
          assert.equal(page.pageKind, "voluntary");
          assert.ok(page.fields.length > 0);
          for (const f of page.fields) {
            assert.equal(f.sectionType, "voluntary", f.question);
            assert.equal(
              matchQuestion(f, bank, { searchOptions: f.searchable === true }).status,
              "user_only",
              f.question,
            );
          }
          assert.equal((await call(clickNavigation, "next", "Save and Continue")).ok, true);
        }

        page = await read();
        assert.equal(page.step, "Review");
        assert.equal(page.pageKind, "review");
        assert.equal(page.navigation.submit.buttons.length, 1);
        // On the last step the same button sends; an unknown caption there is never "next".
        await call(function () {
          window.__submitCaption("Absenden");
        });
        page = await read();
        assert.equal(page.navigation.next.buttons.length, 0);
        assert.equal(page.navigation.submit.buttons.length, 0);
        // Nor may the model layer open it as a control: Workday's step button is never one.
        assert.deepEqual(await call(controlLink, "Absenden"), {
          ok: false,
          reason: "unsafe_entry",
        });
        const counts = await call(function () {
          return { submits: window.submits, uploads: window.uploads };
        });
        assert.deepEqual(counts, { submits: 0, uploads: 1 });
      },
    );
    await check(
      "cookie notices: only reject or necessary-only is clicked; a covered Apply says by what",
      async () => {
        const choice = () =>
          call(function () {
            return window.cookieChoice;
          });
        // A notice drawn over the page (EY-like captions).
        let page = await load("workday-like", "?cookie=cover");
        assert.deepEqual(await call(clickEntry, "Apply", {}), {
          ok: false,
          reason: "covered",
          covered: "cookie",
        });
        assert.equal(await choice(), null);
        assert.deepEqual(await call(declineCookies), { present: true, declined: true });
        assert.equal(await choice(), "declined");
        assert.deepEqual(await call(clickEntry, "Apply", {}), { ok: true });
        page = await read();
        assert.deepEqual(
          page.entries.map((e) => e.kind),
          ["resume", "manual"],
        );
        // A banner at the foot of the page (OCBC-like captions, not a dialog).
        await load("workday-like", "?cookie=banner");
        assert.deepEqual(await call(declineCookies), { present: true, declined: true });
        assert.equal(await choice(), "declined");
        // The default dialog: Decline.
        await load("workday-like");
        assert.deepEqual(await call(declineCookies), { present: true, declined: true });
        assert.equal(await choice(), "declined");
        // Only "Accept All" and settings: nothing is clicked; the Apply click goes on as before.
        await load("workday-like", "?cookie=acceptonly");
        assert.deepEqual(await call(declineCookies), { present: true, declined: false });
        assert.deepEqual(await call(clickEntry, "Apply", {}), {
          ok: false,
          reason: "covered",
          covered: "cookie",
        });
        assert.deepEqual(await call(clickEntry, "Apply", { allowCovered: true }), {
          ok: true,
          covered: "cookie",
        });
        assert.equal(await choice(), null);
      },
    );
    await check(
      "model layer: the page's controls are listed by their words; a chosen button is never clicked",
      async () => {
        await load("generic-basic");
        const generic = (await call(listControls)).map((c) => c.text);
        assert.ok(generic.includes("Next"));
        assert.ok(generic.includes("Submit application"));
        assert.ok(!generic.includes("下一步"), "hidden controls are not listed");
        assert.deepEqual(await call(controlLink, "Submit application"), {
          ok: false,
          reason: "unsafe_entry",
        });
        assert.deepEqual(await call(controlLink, "No such control"), {
          ok: false,
          reason: "not_found",
        });
        assert.equal(
          await call(function () {
            return window.submits ?? 0;
          }),
          0,
        );
        // A Workday job page: its Apply is a button, which the rules click; chosen by the
        // model it is not a link, so the program does not click it.
        await load("workday-like", "?cookie=none");
        const controls = await call(listControls);
        assert.ok(controls.some((c) => c.text === "Apply" && c.inDialog === false));
        assert.deepEqual(await call(controlLink, "Apply"), {
          ok: false,
          reason: "entry_needs_person",
        });
        const page = await read();
        assert.deepEqual(
          page.entries.map((e) => e.kind),
          ["apply"],
        );
      },
    );
    await check(
      "model layer: one-click, instant and 投递 controls are refused, as a link or a div button",
      async () => {
        for (const caption of [
          "1-Click Apply",
          "Instant Apply",
          "Apply instantly",
          "Express apply",
          "一键投递",
          "直接申请",
        ]) {
          for (const tag of ["a", "div"]) {
            await load("generic-basic");
            await call(
              function (tag, caption) {
                window.controlClicks = 0;
                const element = document.createElement(tag);
                if (tag === "a") element.href = "#apply";
                else element.setAttribute("role", "button");
                element.textContent = caption;
                element.style.display = "inline-block";
                element.style.padding = "4px";
                element.addEventListener("click", (event) => {
                  event.preventDefault();
                  window.controlClicks++;
                });
                document.body.prepend(element);
              },
              tag,
              caption,
            );
            assert.ok(
              (await call(listControls)).some((c) => c.text === caption),
              `${tag} ${caption} is listed`,
            );
            const page = await read();
            assert.equal(page.blockers.directSubmitEntry, true, `${tag} ${caption} is direct`);
            assert.ok(
              page.entries.some((e) => e.text === caption && e.kind === "direct" && e.directSubmit),
              `${tag} ${caption} entry`,
            );
            assert.equal((await call(controlLink, caption)).ok, false, `${tag} ${caption}`);
            assert.equal((await call(clickEntry, caption, {})).ok, false, `${tag} ${caption}`);
            assert.equal(
              await call(function () {
                return window.controlClicks;
              }),
              0,
              `${tag} ${caption} was not clicked`,
            );
          }
        }
      },
    );
    await check(
      "投递 and 立即沟通 send at once on a job board; on a company's own site 投递 opens its form",
      async () => {
        const place = async (base, caption) => {
          await load("generic-basic", "", base);
          await call(function (caption) {
            const element = document.createElement("a");
            element.href = "#apply";
            element.textContent = caption;
            element.style.display = "inline-block";
            element.addEventListener("click", (event) => event.preventDefault());
            document.body.prepend(element);
          }, caption);
          return read();
        };
        for (const caption of ["立即投递", "投递简历", "投递", "立即沟通", "打招呼"]) {
          const page = await place(boardOrigin, caption);
          assert.equal(page.blockers.directSubmitEntry, true, `board ${caption}`);
          assert.ok(
            page.entries.some((e) => e.text === caption && e.kind === "direct"),
            `board ${caption} entry`,
          );
        }
        for (const caption of ["立即投递", "投递简历", "投递"]) {
          const page = await place(origin, caption);
          assert.notEqual(page.blockers.directSubmitEntry, true, `company ${caption}`);
          assert.ok(
            page.entries.some((e) => e.text === caption && e.kind === "apply" && !e.directSubmit),
            `company ${caption} entry`,
          );
        }
      },
    );
    await check(
      "model layer: direct-send words anywhere in a caption, any dash, full-width or traditional, are refused",
      async () => {
        for (const caption of [
          "Apply now with 1-click",
          "Apply now with 1‑Click",
          "Easy‐Apply",
          "Quick Application",
          "Single-click apply",
          "Ｅａｓｙ Ａｐｐｌｙ",
          "一键投递简历",
          "一鍵申請",
          "快速应聘",
          "直接应聘",
          "快速报名",
        ]) {
          for (const tag of ["a", "div", "button"]) {
            await load("generic-basic");
            await call(
              function (tag, caption) {
                window.controlClicks = 0;
                const element = document.createElement(tag);
                if (tag === "a") element.href = "#apply";
                else if (tag === "button") element.type = "button";
                else element.setAttribute("role", "button");
                element.textContent = caption;
                element.style.display = "inline-block";
                element.style.padding = "4px";
                element.addEventListener("click", (event) => {
                  event.preventDefault();
                  window.controlClicks++;
                });
                document.body.prepend(element);
              },
              tag,
              caption,
            );
            const page = await read();
            assert.equal(page.blockers.directSubmitEntry, true, `${tag} ${caption} is direct`);
            assert.ok(
              page.entries.some((e) => e.text === caption && e.kind === "direct" && e.directSubmit),
              `${tag} ${caption} entry`,
            );
            assert.equal((await call(controlLink, caption)).ok, false, `${tag} ${caption}`);
            assert.equal((await call(clickEntry, caption, {})).ok, false, `${tag} ${caption}`);
            assert.equal(
              await call(function () {
                return window.controlClicks;
              }),
              0,
              `${tag} ${caption} was not clicked`,
            );
          }
        }
      },
    );
    await check(
      "model layer: a way in that the page marks or describes as one-click is never clicked",
      async () => {
        for (const [setup, caption] of [
          ["marked", "Apply for this position"],
          ["marked-link", "Apply for this position"],
          ["banner", "Apply for this position"],
          ["banner", "I'm interested"],
          ["banner-zh", "申请职位"],
        ]) {
          for (const tag of ["a", "div", "button"]) {
            await load("generic-basic");
            await call(
              function (setup, tag, caption) {
                window.controlClicks = 0;
                const element = document.createElement(tag);
                if (tag === "a") element.href = "#apply";
                else if (tag === "button") element.type = "button";
                else element.setAttribute("role", "button");
                element.textContent = caption;
                element.style.display = "inline-block";
                element.addEventListener("click", (event) => {
                  event.preventDefault();
                  window.controlClicks++;
                });
                const box = document.createElement("div");
                if (setup === "marked") box.setAttribute("data-direct-submit", "true");
                if (setup === "marked-link") element.setAttribute("data-direct-submit", "true");
                if (setup === "banner") {
                  const note = document.createElement("p");
                  note.textContent = "Apply with 1‑Click using your saved profile";
                  box.append(note);
                }
                if (setup === "banner-zh") {
                  const note = document.createElement("p");
                  note.textContent = "本职位支持一键投递，将直接发送已保存的简历";
                  box.append(note);
                }
                box.append(element);
                document.body.prepend(box);
              },
              setup,
              tag,
              caption,
            );
            assert.ok(
              (await call(listControls)).some((c) => c.text === caption),
              `${setup} ${tag} ${caption} is listed`,
            );
            const page = await read();
            // This page already holds a form with its own last button: the page's one-click
            // words no longer stop it (the form is filled, its Submit waits for approval);
            // the control itself is still never opened or clicked (below).
            assert.equal(
              page.blockers.directSubmitEntry,
              !setup.startsWith("banner"),
              `${setup} ${tag} ${caption} stops the application`,
            );
            assert.equal(
              (await call(controlLink, caption)).ok,
              false,
              `${setup} ${tag} ${caption}`,
            );
            assert.equal(
              (await call(clickEntry, caption, {})).ok,
              false,
              `${setup} ${tag} ${caption}`,
            );
            assert.equal(
              await call(function () {
                return window.controlClicks;
              }),
              0,
              `${setup} ${tag} ${caption} was not clicked`,
            );
          }
        }
        // Without a mark or a hint the same link is an ordinary way in: its address is opened,
        // never clicked.
        await load("generic-basic");
        await call(function () {
          window.controlClicks = 0;
          const element = document.createElement("a");
          element.href = "/generic-multistep.html";
          element.textContent = "Apply for this position";
          element.addEventListener("click", (event) => {
            event.preventDefault();
            window.controlClicks++;
          });
          document.body.prepend(element);
        });
        assert.equal((await read()).blockers.directSubmitEntry, false);
        assert.deepEqual(await call(controlLink, "Apply for this position"), {
          ok: true,
          href: `${origin}/generic-multistep.html`,
        });
        assert.equal(
          await call(function () {
            return window.controlClicks;
          }),
          0,
        );
      },
    );
    await check("a sign-in dialog over Apply is named and never clicked through", async () => {
      await load("workday-like", "?cookie=none");
      await call(function () {
        window.__signIn();
      });
      assert.deepEqual(await call(clickEntry, "Apply", {}), {
        ok: false,
        reason: "covered",
        covered: "sign_in",
      });
      const page = await read();
      // The Start Your Application dialog never opened.
      assert.deepEqual(
        page.entries.map((e) => e.kind),
        ["apply"],
      );
    });
    await check(
      "what holds a target never covers it; a sign-in or cookie layer must be drawn over it",
      async () => {
        await load("generic-basic");
        const draw = (html) =>
          call(function (markup) {
            document.body.innerHTML = markup;
            window.clicked = [];
            for (const el of document.querySelectorAll("[data-c]"))
              el.addEventListener("click", (event) => {
                event.preventDefault();
                window.clicked.push(el.dataset.c);
              });
          }, html);
        const clicked = () =>
          call(function () {
            return window.clicked;
          });
        // A link wrapped over two lines: its box's centre falls in the gap of its own block.
        await draw(
          '<p style="width:180px;font:16px/40px sans-serif">Read the role, then <a href="/generic-multistep.html" data-c="a">continue to the application form</a> here.</p>',
        );
        const wrapped = await call(controlLink, "continue to the application form");
        assert.deepEqual(wrapped, { ok: true, href: `${origin}/generic-multistep.html` });
        // A sibling drawn over the target inside the target's own dialog, which also offers a
        // sign-in: the target is in that dialog, not under it.
        await draw(
          '<div role="dialog" style="position:fixed;inset:20px;background:#fff"><h2>Start your application</h2><button type="button">Sign In</button><div style="position:relative;height:60px"><button type="button" data-c="m" style="position:absolute;left:0;top:0;width:200px;height:40px">Apply Manually</button><span style="position:absolute;left:60px;top:5px;width:80px;height:30px"></span></div></div>',
        );
        const inside = await call(clickEntry, "Apply Manually", {});
        assert.deepEqual(inside, { ok: true, covered: "other" });
        // A fixed site header built from cmp-* components, with a Sign In button and a closed
        // menu dialog, over the target: neither a cookie notice nor a sign-in dialog.
        await draw(
          '<header class="cmp-header" style="position:fixed;top:0;left:0;right:0;height:120px;background:#eee;z-index:5"><button type="button">Sign In</button><div role="dialog" hidden>Menu</div></header><main style="padding-top:60px"><button type="button" data-c="h" style="height:40px">Apply now</button></main><div style="height:3000px"></div>',
        );
        await call(function () {
          window.scrollTo(0, 0);
          document.documentElement.style.scrollPaddingTop = "0";
          // Keep the header over the button even after centring it.
          document.querySelector("header").style.height = "100vh";
          document.querySelector("header").style.opacity = "0.5";
        });
        const header = await call(clickEntry, "Apply now", {});
        assert.deepEqual(header, { ok: true, covered: "other" });
        // A real sign-in dialog over the target is still named, and nothing is clicked.
        await draw(
          '<button type="button" data-c="x" style="height:40px">Apply now</button><div role="dialog" aria-modal="true" style="position:fixed;inset:0;background:#fff"><h2>Sign in to apply</h2><button type="button">Sign in with email</button></div>',
        );
        assert.deepEqual(await call(clickEntry, "Apply now", {}), {
          ok: false,
          reason: "covered",
          covered: "sign_in",
        });
        assert.deepEqual(await clicked(), []);
        // A cookie notice drawn inside the page's own fixed frame is still a cookie notice.
        await draw(
          '<div style="position:fixed;inset:0;overflow:auto"><button type="button" data-c="y" style="height:40px">Apply now</button><div style="position:fixed;inset:0;background:#fff">We use cookies. <button type="button">Reject all</button><button type="button">Accept all</button></div></div>',
        );
        assert.deepEqual(await call(clickEntry, "Apply now", {}), {
          ok: false,
          reason: "covered",
          covered: "cookie",
        });
      },
    );
    await check(
      "Workday upload: a file still uploading is not taken; the receipt is awaited",
      async () => {
        await load("workday-like", "?cookie=none&slowupload=1");
        assert.equal((await call(clickEntry, "Apply", {})).ok, true);
        await call(function () {
          document.querySelector("[data-action='autofill']").click();
        });
        await call(function () {
          window.__mockUpload("synthetic-resume.pdf");
        });
        let page = await read();
        let resume = find(page, "Resume/CV");
        assert.deepEqual(resume.value, []);
        const started = Date.now();
        assert.deepEqual(await call(waitForUploadReceipt, "synthetic-resume.pdf", 5000), {
          shown: true,
        });
        assert.ok(Date.now() - started >= 1000, "waited for the receipt");
        page = await read();
        resume = find(page, "Resume/CV");
        assert.deepEqual(resume.value, ["synthetic-resume.pdf"]);
        assert.equal(resume.uploadReceipt, true);
        assert.deepEqual(
          await call(function () {
            return window.uploads;
          }),
          1,
        );
        // A wait with no receipt to come ends at its bound.
        assert.deepEqual(await call(waitForUploadReceipt, "other.pdf", 300), { shown: false });
      },
    );
    // A synthetic page body with counters: clicks on [data-c] controls and sent forms.
    const drawPage = async (markup) => {
      await load("generic-basic");
      await call(function (html) {
        document.body.innerHTML = html;
        window.clicks = 0;
        window.submits = 0;
        for (const form of document.querySelectorAll("form"))
          form.addEventListener("submit", (event) => {
            event.preventDefault();
            window.submits++;
          });
        for (const el of document.querySelectorAll("[data-c]"))
          el.addEventListener("click", () => {
            window.clicks++;
          });
      }, markup);
    };
    const counters = () =>
      call(function () {
        return { clicks: window.clicks, submits: window.submits };
      });
    await check(
      "a page's one-click words stop its ways in, not a form already open (SmartRecruiters' Easy Apply form)",
      async () => {
        const FIELDS =
          '<label>First name <input name="f"></label><label>Last name <input name="l"></label><label>Email <input name="e" type="email"></label>';
        // The job page says it applies in one click: its plain way in sends at once.
        await drawPage(
          '<p>Easy Apply in one click.</p><a href="#go" data-c="1">I\'m interested</a>',
        );
        let page = await read();
        assert.equal(page.blockers.directSubmitEntry, true, "job page");
        // The form page is named "Easy Apply" and offers another site's profile: it is filled.
        await drawPage(
          `<h1>Easy Apply</h1><button type="button" data-c="1">Apply With Indeed</button><form>${FIELDS}<button type="submit">Submit</button></form>`,
        );
        page = await read();
        assert.equal(page.blockers.directSubmitEntry, false, "form page");
        assert.equal(page.navigation.submit.buttons.length, 1);
        // Two fields and no step button: not a form under way, the words still count.
        await drawPage(
          '<h1>Easy Apply</h1><a href="#go" data-c="1">Apply now</a><form><input name="q" aria-label="Keyword"><input name="w" aria-label="Where"></form>',
        );
        assert.equal((await read()).blockers.directSubmitEntry, true, "search box page");
      },
    );
    await check("a button drawn by a custom element is read by the words put into it", async () => {
      await drawPage(
        '<form><label>First name <input name="f"></label><label>Last name <input name="l"></label><label>Email <input name="e"></label><x-button>Submit</x-button></form>',
      );
      await call(function () {
        const host = document.querySelector("x-button");
        host.attachShadow({ mode: "open" }).innerHTML =
          "<button type='button'><slot></slot></button>";
      });
      const page = await read();
      assert.deepEqual(
        page.navigation.submit.buttons.map((b) => b.text),
        ["Submit"],
      );
    });
    await check("a form's steps: a later one, the last one, or none shown", async () => {
      const FIELD = '<label>Full name <input name="n"></label>';
      for (const [markup, ahead] of [
        [`<p>Step 2 of 4</p>${FIELD}`, true],
        [`<p>Step 4 of 4</p>${FIELD}`, false],
        [`<p>第 1 步，共 3 步</p>${FIELD}`, true],
        [
          `<ol><li>Details</li><li aria-current="step">Experience</li><li>Review</li></ol>${FIELD}`,
          true,
        ],
        [`<ol><li>Details</li><li aria-current="step">Questions</li></ol>${FIELD}`, false],
        [FIELD, null],
      ]) {
        await drawPage(markup);
        assert.equal((await read()).stepsAhead, ahead, markup);
      }
    });
    await check(
      "a label of a submit control, or a button that sends its form, is never activated in either path",
      async () => {
        for (const [markup, caption] of [
          [
            '<form><input type="submit" id="s" hidden></form><label for="s" role="button" data-c="1" style="display:inline-block">Apply now</label>',
            "Apply now",
          ],
          [
            '<form><label role="button" data-c="1" style="display:inline-block">Apply for this job<input type="submit" hidden></label></form>',
            "Apply for this job",
          ],
          [
            '<form><button type="submit" id="s" hidden>x</button></form><label for="s" role="button" data-c="1" style="display:inline-block">I am interested</label>',
            "I am interested",
          ],
          [
            '<form><button id="s" style="position:absolute;left:-9999px">x</button></form><label for="s" role="button" data-c="1" style="display:inline-block">Apply now</label>',
            "Apply now",
          ],
          ['<form><button data-c="1">Apply now</button></form>', "Apply now"],
          [
            '<form><button type="submit"><span role="button" data-c="1">Apply now</span></button></form>',
            "Apply now",
          ],
        ]) {
          await drawPage(markup);
          assert.equal((await call(clickEntry, caption, {})).ok, false, markup);
          assert.equal((await call(controlLink, caption)).ok, false, markup);
          assert.deepEqual(await counters(), { clicks: 0, submits: 0 }, markup);
        }
        // A plain button stays the rules' way in, as before.
        await drawPage('<button type="button" data-c="1">Apply now</button>');
        assert.deepEqual(await call(clickEntry, "Apply now", {}), { ok: true });
        assert.deepEqual(await counters(), { clicks: 1, submits: 0 });
      },
    );
    await check(
      "a button sends only from a form: an untyped one in no form is an ordinary Apply; any way in that sends stops the page",
      async () => {
        for (const markup of [
          '<button data-c="1">Apply now</button>',
          '<div class="job"><div class="cta"><button class="btn" data-c="1">Apply now</button></div></div>',
        ]) {
          await drawPage(markup);
          const page = await read();
          assert.equal(page.blockers.directSubmitEntry, false, markup);
          assert.deepEqual(
            page.entries.map((e) => [e.kind, e.directSubmit]),
            [["apply", false]],
            markup,
          );
          assert.deepEqual(await call(clickEntry, "Apply now", {}), { ok: true }, markup);
          assert.deepEqual(await counters(), { clicks: 1, submits: 0 }, markup);
        }
        for (const [markup, caption, kind] of [
          ['<form><button data-c="1">Apply now</button></form>', "Apply now", "apply"],
          ['<form><button data-c="1">Apply Manually</button></form>', "Apply Manually", "manual"],
          [
            '<form><button data-c="1">Autofill with Resume</button></form>',
            "Autofill with Resume",
            "resume",
          ],
          [
            '<form id="z"></form><button form="z" data-c="1">Apply Manually</button>',
            "Apply Manually",
            "manual",
          ],
        ]) {
          await drawPage(markup);
          const page = await read();
          assert.equal(page.blockers.directSubmitEntry, true, markup);
          assert.deepEqual(
            page.entries.map((e) => [e.kind, e.directSubmit]),
            [[kind, true]],
            markup,
          );
          assert.equal((await call(clickEntry, caption, {})).ok, false, markup);
          assert.deepEqual(await counters(), { clicks: 0, submits: 0 }, markup);
        }
      },
    );
    await check(
      "a label that would tick a box or set a field, or an SVG link, is never clicked as a way in",
      async () => {
        const ticked = () =>
          call(function () {
            return [...document.querySelectorAll("input,select")].map((n) =>
              n.type === "checkbox" || n.type === "radio" ? n.checked : n.value,
            );
          });
        for (const [markup, before] of [
          [
            '<form><input type="checkbox" id="c" name="consent"></form><label for="c" role="button" data-c="1" style="display:inline-block">Apply now</label>',
            [false],
          ],
          [
            '<form><input type="checkbox" id="c" name="consent" hidden></form><label for="c" role="button" data-c="1" style="display:inline-block">Apply now</label>',
            [false],
          ],
          [
            '<form><input type="radio" id="r" name="eeo"></form><label for="r" role="button" data-c="1" style="display:inline-block">Apply now</label>',
            [false],
          ],
          [
            '<label role="button" data-c="1" style="display:inline-block">Apply now<input type="checkbox" hidden></label>',
            [false],
          ],
          [
            '<button id="b" hidden>x</button><label for="b" role="button" data-c="1" style="display:inline-block">Apply now</label>',
            [],
          ],
        ]) {
          await drawPage(markup);
          assert.deepEqual(
            await call(clickEntry, "Apply now", {}),
            { ok: false, reason: "unsafe_entry" },
            markup,
          );
          assert.deepEqual(await ticked(), before, markup);
          assert.deepEqual(await counters(), { clicks: 0, submits: 0 }, markup);
        }
        // An SVG link has no click(): refused cleanly, never a script that failed.
        for (const markup of [
          '<svg width="200" height="40"><a href="/generic-multistep.html" data-c="1"><text x="0" y="20">Apply now</text></a></svg>',
          '<svg width="200" height="40"><a href="/generic-multistep.html" role="button" data-c="1"><text x="0" y="20">Apply now</text></a></svg>',
        ]) {
          await drawPage(markup);
          assert.deepEqual(
            await call(clickEntry, "Apply now", {}),
            { ok: false, reason: "unsafe_entry" },
            markup,
          );
          assert.deepEqual(await counters(), { clicks: 0, submits: 0 }, markup);
        }
        // A label of a plain button only presses that button, as before.
        await drawPage(
          '<button type="button" id="b" hidden data-c="1">x</button><label for="b" role="button" style="display:inline-block">Apply now</label>',
        );
        assert.deepEqual(await call(clickEntry, "Apply now", {}), { ok: true });
        assert.deepEqual(await counters(), { clicks: 1, submits: 0 });
      },
    );
    await check(
      "a one-click name in aria-label, labelled-by text, title or CSS words stops the page",
      async () => {
        for (const markup of [
          '<button type="button" data-c="1" aria-label="Easy Apply">Apply</button>',
          '<a href="/generic-multistep.html" data-c="1" title="Easy Apply - sends your saved profile">Apply</a>',
          '<span id="l" hidden>One-click apply</span><button type="button" data-c="1" aria-labelledby="l">Apply</button>',
          '<style>#t::before{content:"Easy "}</style><button id="t" type="button" data-c="1">Apply</button>',
          '<button type="button" data-c="1">Ea&shy;sy&lrm; Apply</button>',
          '<button type="button" data-c="1" style="display:inline-flex"><span>快速</span> <span>申请</span></button>',
        ]) {
          await drawPage(markup);
          const page = await read();
          assert.equal(page.blockers.directSubmitEntry, true, markup);
          const listed = (await call(listControls)).map((c) => c.text);
          for (const caption of listed) {
            assert.equal((await call(clickEntry, caption, {})).ok, false, `${markup} ${caption}`);
            assert.equal((await call(controlLink, caption)).ok, false, `${markup} ${caption}`);
          }
          assert.deepEqual(await counters(), { clicks: 0, submits: 0 }, markup);
        }
      },
    );
    await check(
      "words on a page that only describe applying are not a one-click hint; real banners are",
      async () => {
        for (const [markup, caption, direct] of [
          [
            '<p>有意者可直接投递简历至 hr@example.test，我们会尽快联系。</p><a href="/generic-multistep.html">立即申请</a>',
            "立即申请",
            false,
          ],
          [
            '<p>欢迎符合条件的朋友直接申请。</p><button type="button">我要申请</button>',
            "我要申请",
            false,
          ],
          [
            '<p>Our quick application takes about five minutes and you can save and return later.</p><a href="/generic-multistep.html">Apply now</a>',
            "Apply now",
            false,
          ],
          [
            '<p>Easy application process: we review every application by hand.</p><a href="/generic-multistep.html">Apply for this job</a>',
            "Apply for this job",
            false,
          ],
          [
            '<p>本职位支持一键投递，将直接发送已保存的简历</p><button type="button">申请职位</button>',
            "申请职位",
            true,
          ],
          [
            '<p>Easy&shy;Apply: one tap sends your saved profile.</p><button type="button">Apply</button>',
            "Apply",
            true,
          ],
          [
            '<p>Apply with 1&#8209;Click using your saved profile</p><a href="/generic-multistep.html">Apply now</a>',
            "Apply now",
            true,
          ],
        ]) {
          await drawPage(markup);
          const page = await read();
          assert.equal(page.blockers.directSubmitEntry, direct, markup);
          assert.ok(
            page.entries.some((e) => e.text === caption && e.kind === "apply"),
            `${markup} entry`,
          );
        }
      },
    );
    await check(
      "a model's control is opened only as a link to another page, never clicked",
      async () => {
        for (const [markup, expected] of [
          [
            '<a href="/generic-multistep.html" data-c="1">Begin your application</a>',
            { ok: true, href: `${origin}/generic-multistep.html` },
          ],
          [
            '<a href="https://elsewhere.example/apply" data-c="1">Begin your application</a>',
            { ok: true, href: "https://elsewhere.example/apply" },
          ],
          ['<a href="#apply" data-c="1">Begin your application</a>', null],
          ['<a href="" data-c="1">Begin your application</a>', null],
          ['<a href="javascript:void 0" data-c="1">Begin your application</a>', null],
          ['<a href="/cv.pdf" download data-c="1">Begin your application</a>', null],
          ['<a href="mailto:hr@example.test" data-c="1">Begin your application</a>', null],
          [
            '<a data-c="1" role="button" style="display:inline-block">Begin your application</a>',
            null,
          ],
          ['<button type="button" data-c="1">Begin your application</button>', null],
          [
            '<div role="button" data-c="1" style="display:inline-block">Begin your application</div>',
            null,
          ],
          [
            '<label role="button" data-c="1" style="display:inline-block">Begin your application<input type="checkbox"></label>',
            null,
          ],
        ]) {
          await drawPage(markup);
          assert.deepEqual(
            await call(controlLink, "Begin your application"),
            expected ?? { ok: false, reason: "entry_needs_person" },
            markup,
          );
          assert.deepEqual(await counters(), { clicks: 0, submits: 0 }, markup);
        }
      },
    );
    await check(
      "repeating sections: Add controls with their sections, one more block per press; a progress bar's step names are not the page's words; a value the site clears is not kept",
      async () => {
        let snapshot = await load("repeating-sections");
        assert.deepEqual(
          (snapshot.adds ?? []).map((a) => [a.text, a.section]),
          [
            ["Add", "Work history"],
            ["+ Add language", "language · Languages"],
          ],
        );
        // "Review and submit" is only a step name in the progress bar.
        assert.doesNotMatch(snapshot.mainText, /review|submit/iu);
        assert.equal(snapshot.navigation.next.buttons.length, 1);
        assert.match(find(snapshot, "Mobile number").help, /digits only/u);
        // A name typed under an e-Signature title is a signature, whatever its own label.
        assert.equal(find(snapshot, "Full Name").heading, "e-Signature");
        assert.equal(personLine(find(snapshot, "Full Name"))?.code, "signature");
        // A bold "Reference 1" line titles its block: its Email is a referee's.
        assert.equal(find(snapshot, "Email").heading, "Reference 1");
        assert.equal(refereeField(normalizeField(find(snapshot, "Email"))), true);
        const add = snapshot.adds[0];
        for (let i = 0; i < 2; i++)
          assert.equal((await call(clickAdd, add.text, add.locator.target)).ok, true);
        snapshot = await read();
        const employers = snapshot.fields.filter((f) => f.question === "Employer");
        // Each added block is its own titled employment record, and a date part is named
        // with its group.
        assert.deepEqual(
          employers.map((f) => [f.sectionType, f.repeatIndex, f.context]),
          [
            ["employment", 0, "Work experience 1"],
            ["employment", 1, "Work experience 2"],
          ],
        );
        assert.equal(snapshot.fields.filter((f) => f.question === "From Month").length, 2);
        const dob = find(snapshot, "Date of birth");
        const [loose] = await fill(item(dob, { value: "12/04/2000" }));
        assert.deepEqual([loose.ok, loose.reason], [false, "not_kept"]);
        const [iso] = await fill(item(dob, { value: "2000-04-12" }));
        assert.equal(iso.ok, true);
        // A control that sends the form is never an Add control.
        await window.webContents.executeJavaScript(
          `document.getElementById("addJob").type = "submit"; true`,
        );
        snapshot = await read();
        assert.deepEqual(
          (snapshot.adds ?? []).map((a) => a.text),
          ["+ Add language"],
        );
        assert.equal((await call(clickAdd, "Add", add.locator.target)).ok, false);
      },
    );
    await check(
      "the agent's press: a plain control is pressed; the clearest one-click controls are refused unpressed",
      async () => {
        const place = async (base, html) => {
          await load("generic-basic", "", base);
          await call(function (html) {
            window.presses = 0;
            const box = document.createElement("div");
            box.innerHTML = html;
            for (const element of box.querySelectorAll("button,a,[role=button]"))
              element.addEventListener("click", (event) => {
                event.preventDefault();
                window.presses++;
              });
            document.body.prepend(box);
          }, html);
        };
        const presses = () =>
          call(function () {
            return window.presses;
          });
        await place(origin, '<div role="button" style="display:inline-block">View job</div>');
        assert.equal((await call(pressControl, "View job")).ok, true);
        assert.equal(await presses(), 1);
        for (const [base, html, caption] of [
          // The clearest one-click words only (prd 3.2 v3): any other control is pressed with
          // the page's sends held by the window (scripts/test-entry-hold.mjs).
          [origin, '<button type="button">一键投递</button>', "一键投递"],
          [origin, '<button type="button">Easy Apply</button>', "Easy Apply"],
          [boardOrigin, '<a href="#chat">立即沟通</a>', "立即沟通"],
          [boardOrigin, '<a href="#send">投递简历</a>', "投递简历"],
        ]) {
          await place(base, html);
          const result = await call(pressControl, caption);
          assert.equal(result.ok, false, caption);
          assert.equal(await presses(), 0, `${caption} was not pressed`);
        }
      },
    );
    await check("close_dialog closes a newsletter box, never a sign-in", async () => {
      await load("generic-basic");
      await call(function () {
        const box = document.createElement("div");
        box.setAttribute("role", "dialog");
        box.innerHTML = "<p>订阅职位提醒</p><button type='button'>关闭</button>";
        box.querySelector("button").addEventListener("click", () => box.remove());
        document.body.append(box);
      });
      assert.equal((await call(closeDialog)).ok, true);
      assert.equal(
        await call(function () {
          return document.querySelector("[role=dialog]") === null;
        }),
        true,
      );
      await call(function () {
        const box = document.createElement("div");
        box.setAttribute("role", "dialog");
        box.innerHTML = "<input type='password'><button type='button'>关闭</button>";
        document.body.append(box);
      });
      assert.equal((await call(closeDialog)).reason, "sign_in");
    });
    await check(
      "a job board's page: its one send control is found, pressed only as approved; follow-ups and checks are named",
      async () => {
        const board = async (html) => {
          await load("generic-basic", "", boardOrigin);
          await call(function (html) {
            window.presses = 0;
            document.body.innerHTML = html;
            for (const element of document.querySelectorAll("a,button"))
              element.addEventListener("click", (event) => {
                event.preventDefault();
                window.presses++;
              });
          }, html);
        };
        await board('<h1>数据分析师</h1><a href="#chat">立即沟通</a>');
        const seen = await call(readBoardJob, {});
        assert.deepEqual(seen.captions, ["立即沟通"]);
        assert.equal(seen.clicked, undefined);
        assert.equal(
          (await call(readBoardJob, { click: true, expected: ["投递简历"] })).clicked,
          false,
        );
        assert.equal(
          (await call(readBoardJob, { click: true, expected: ["立即沟通"] })).clicked,
          true,
        );
        assert.equal(
          await call(function () {
            return window.presses;
          }),
          1,
        );
        // A chat that exists already is not an application: the person looks at it.
        await board('<h1>数据分析师</h1><a href="#chat">继续沟通</a>');
        const chat = await call(readBoardJob, { click: true, expected: ["立即沟通"] });
        assert.equal(chat.chatted, true);
        assert.equal(chat.already, false);
        assert.equal(chat.clicked, false);
        await board('<h1>数据分析师</h1><a href="#x">已投递</a>');
        assert.equal((await call(readBoardJob, {})).already, true);
        // Two send controls (the job's and a similar job's): nothing is pressed.
        await board(
          '<a href="#a">申请职位</a><div class="similar"><a href="#b">申请职位</a></div>',
        );
        const two = await call(readBoardJob, { click: true, expected: ["申请职位"] });
        assert.equal(two.count, 2);
        assert.equal(two.clicked, false);
        // The board's own stop, in a layer over the page; the same words in a job description
        // are only words.
        await board('<p>负责账号异常检测和风险提示，请稍后再试</p><a href="#chat">立即沟通</a>');
        assert.equal((await call(readBoardJob, {})).risk, false);
        await board(
          '<div role="alert">您的操作过于频繁，请稍后再试</div><a href="#chat">立即沟通</a>',
        );
        const risky = await call(readBoardJob, { click: true, expected: ["立即沟通"] });
        assert.equal(risky.risk, true);
        assert.equal(risky.clicked, false);
        await board("<p>该职位已下线</p>");
        assert.equal((await call(readBoardJob, {})).closed, true);
      },
    );
    await check("no external network request attempted", async () => {
      assert.equal(requestAttempts, 0);
    });
    await check("no window came on the screen", async () => {
      assert.equal(windowsShown, 0);
    });
  } catch (error) {
    failed++;
    console.error(error.stack);
  } finally {
    if (window && !window.isDestroyed()) window.destroy();
    await new Promise((resolve) => server.close(resolve));
    // Chromium may retain profile handles until exit; leave only this run's E-drive
    // directory if Windows cannot remove it, never clear an application profile.
    try {
      const relative = path.relative(cache, path.resolve(runDirectory));
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
        throw new Error("Test profile is outside its workspace cache");
      await rm(runDirectory, { recursive: true, force: true });
    } catch {
      console.log(`Temporary test profile retained: ${runDirectory}`);
    }
    console.log(
      `Application page tests: ${passed} passed, ${failed} failed. Browser integration only; no live-site claims.`,
    );
    app.exit(failed ? 1 : 0);
  }
}
