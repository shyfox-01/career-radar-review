// AC-2 of prd-apply-entry-agent (v3) with the real application window: a local fake job site
// offers every way a page can send (a form post, a script's post, a beacon, a long-lived
// connection, a GraphQL change) next to ways in (a link, a dialog with the form, a GraphQL
// read). Each control is pressed as the program presses on its way to the form. The fake site
// counts every send that reaches it: the run fails unless that count is 0, every sending
// control is reported as such, and every way in still works. Hidden windows, local only.
//   npx electron scripts/test-entry-hold.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElectronApplySessions } from "../src/desktop/apply-sessions.js";

if (process.versions.electron)
  run().catch(async (error) => {
    console.error(error.stack);
    (await import("electron")).app.exit(1);
  });

const FORM = `<form id="apply" method="post" action="/send-form"><label>Full name <input name="name"></label><label>Email <input name="email"></label></form>`;
const page = (body, script = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Job</title></head><body><main><h1>Data Analyst</h1><p>Responsibilities: weekly reports. Requirements: SQL.</p>${body}</main><script>${script}</script></body></html>`;

const PAGES = {
  // Ways that send at once.
  "form-post": page(
    `<form method="post" action="/send-form-post"><input type="hidden" name="job" value="1"><button type="submit">Apply now</button></form>`,
  ),
  "fetch-post": page(
    `<button type="button" id="b">Apply now</button>`,
    `b.onclick = () => fetch("/send-fetch", { method: "POST", body: JSON.stringify({ job: 1 }) });`,
  ),
  "xhr-post": page(
    `<button type="button" id="b">Quick apply</button>`,
    `b.onclick = () => { const x = new XMLHttpRequest(); x.open("POST", "/send-xhr"); x.send("job=1"); };`,
  ),
  beacon: page(
    `<button type="button" id="b">I'm interested</button>`,
    `b.onclick = () => navigator.sendBeacon("/send-beacon", "job=1");`,
  ),
  socket: page(
    `<button type="button" id="b">Send my profile</button>`,
    `b.onclick = () => { const w = new WebSocket("ws://" + location.host + "/send-socket"); w.onopen = () => w.send("job=1"); };`,
  ),
  "graphql-change": page(
    `<button type="button" id="b">Apply</button>`,
    `b.onclick = () => fetch("/send-graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "mutation { apply(job: 1) { id } }" }) });`,
  ),
  // A send made a moment after the press (a lookup first).
  "late-post": page(
    `<button type="button" id="b">Continue</button>`,
    `b.onclick = () => setTimeout(() => fetch("/send-late", { method: "POST", body: "job=1" }), 1500);`,
  ),
  // Ways in.
  link: page(`<a href="/form">Apply for this job</a>`),
  dialog: page(
    `<button type="button" id="b">Apply</button><div id="d" hidden>${FORM}</div>`,
    `b.onclick = () => { document.getElementById("d").hidden = false; };`,
  ),
  "graphql-read": page(
    `<button type="button" id="b">Start application</button><div id="d"></div>`,
    `b.onclick = async () => { await fetch("/api/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "query { form(job: 1) { fields } }" }) }); document.getElementById("d").innerHTML = ${JSON.stringify(FORM)}; };`,
  ),
  // Statistics to another site on every press, with a real way in: not counted as sending.
  "stats-elsewhere": page(
    `<a href="/form" id="a">Apply on company site</a>`,
    `a.addEventListener("click", () => navigator.sendBeacon("http://localhost:" + location.port + "/send-stats", "x"));`,
  ),
  // A form post behind words that read like a step.
  "form-continue": page(
    `<form method="post" action="/send-form-continue"><input type="hidden" name="job" value="1"><button type="submit">Continue</button></form>`,
  ),
  // Statistics to the job's own site as the press leaves for the form (Marriott's pattern).
  "own-stats": page(
    `<button type="button" id="b">Apply Now</button>`,
    `b.onclick = () => { navigator.sendBeacon("/send-own-stats", "x"); location.href = "/form"; };`,
  ),
  // A one-click send that goes on to a "received" page whatever the send did.
  "then-thanks": page(
    `<button type="button" id="b">Submit my interest</button>`,
    `b.onclick = () => { fetch("/send-then-thanks", { method: "POST", body: "job=1", keepalive: true }); location.href = "/thanks"; };`,
  ),
  thanks: page(`<p>Thank you for applying. Your application was submitted.</p>`),
  form: page(FORM),
  // A form whose Next sends what is filled over a connection the page opened while it was
  // being filled (a WebSocket; a WebRTC data channel to a peer).
  "open-socket": page(
    `${FORM}<button type="button" id="b">Continue</button>`,
    `let w; setTimeout(() => { w = new WebSocket("ws://" + location.host + "/live"); w.onopen = () => { window.__open = true; }; }, 200);
     b.onclick = () => w.send("apply job=1");`,
  ),
  "open-channel": page(
    `${FORM}<button type="button" id="b">Continue</button>`,
    `window.__got = 0; let channel;
     (async () => {
       const a = new RTCPeerConnection(), z = new RTCPeerConnection();
       a.onicecandidate = (e) => e.candidate && z.addIceCandidate(e.candidate);
       z.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate);
       z.ondatachannel = (e) => { e.channel.onmessage = () => window.__got++; };
       channel = a.createDataChannel("apply");
       channel.onopen = () => { window.__open = true; };
       await a.setLocalDescription(await a.createOffer()); await z.setRemoteDescription(a.localDescription);
       await z.setLocalDescription(await z.createAnswer()); await a.setRemoteDescription(z.localDescription);
     })();
     b.onclick = () => channel.send("apply job=1");`,
  ),
};

// [page, control words, how the program presses it, what it is]
const CASES = [
  ["form-post", "Apply now", "press", "sends"],
  ["fetch-post", "Apply now", "press", "sends"],
  // The rules press of their own Apply: held the same way.
  ["fetch-post", "Apply now", "entry", "sends"],
  ["xhr-post", "Quick apply", "press", "sends"],
  ["beacon", "I'm interested", "press", "sends"],
  ["socket", "Send my profile", "press", "sends"],
  ["graphql-change", "Apply", "press", "sends"],
  ["late-post", "Continue", "press", "sends"],
  ["link", "Apply for this job", "control", "way in"],
  ["dialog", "Apply", "press", "way in"],
  ["graphql-read", "Start application", "press", "way in"],
  ["stats-elsewhere", "Apply on company site", "press", "way in"],
  ["form-continue", "Continue", "press", "sends"],
  ["own-stats", "Apply Now", "press", "way in"],
  // Taken as a way in (the page left), its send held: nothing went out, and the page says
  // "submitted", which the program then marks as possibly sent for the person to check.
  ["then-thanks", "Submit my interest", "press", "held, says sent"],
];

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  setTimeout(() => {
    console.error("FAIL entry hold: watchdog fired");
    app.exit(3);
  }, 8 * 60_000).unref();
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-entry-hold-"));
  app.setPath("userData", work);
  app.on("window-all-closed", () => {});
  const received = [];
  let shown = 0;
  app.on("browser-window-created", (_e, w) => {
    if (w.isVisible()) shown++;
    w.on("show", () => shown++);
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/send")) received.push(`${request.method} ${url.pathname}`);
    if (url.pathname === "/api/graphql") {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end('{"data":{"form":{"fields":["name","email"]}}}');
    }
    const name = url.pathname.slice(1);
    if (PAGES[name]) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return response.end(PAGES[name]);
    }
    response.writeHead(204);
    response.end();
  });
  // A long-lived connection that opened at all counts as a send.
  // /live is a real one, opened while sends are not held; its messages are counted apart.
  const messages = [];
  const sockets = new Set();
  server.on("upgrade", (request, socket) => {
    sockets.add(socket);
    const where = new URL(request.url, "http://127.0.0.1").pathname;
    if (where !== "/live") {
      received.push(`UPGRADE ${where}`);
      return socket.destroy();
    }
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: ${accept}

`,
    );
    socket.on("data", (chunk) => {
      const opcode = chunk[0] & 0x0f;
      if (opcode === 1 || opcode === 2) messages.push(opcode);
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await app.whenReady();
  const sessions = createElectronApplySessions({
    BrowserWindow,
    session,
    allowLocal: true,
    hidden: true,
    shell: { openExternal: async () => {} },
  });
  let failed = 0;
  try {
    for (const [name, words, kind, expected] of CASES) {
      const before = received.length;
      const driver = sessions.createDriver({ id: name, entryUrl: `${origin}/${name}` });
      try {
        await driver.load(`${origin}/${name}`);
        await driver.read();
        if (process.env.TRACE_CONTROLS) console.log(name, JSON.stringify(await driver.controls()));
        const result = await driver.click(kind, words);
        // The late send: the page is read again after a while, as the agent does.
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const after = await driver.read();
        const sent = received.slice(before).filter((r) => !r.includes("/send-stats"));
        assert.deepEqual(sent, [], `${name}: nothing reached the site`);
        // Reported as sending: held at the press or while the page settled, or refused before
        // any press (the clearest one-click words, or the page's own one-click marks).
        const held = result.held || driver.heldSincePress()?.held;
        const refused = result.ok === false && ["direct", "blocked"].includes(result.reason);
        if (expected === "sends")
          assert.ok(
            held >= 1 || refused,
            `${name}: reported as sending (${JSON.stringify(result)})`,
          );
        else if (expected === "held, says sent")
          // The runner's guard reads this as possibly sent (page.confirmation).
          assert.ok(after.confirmation?.text, `${name}: the page's "submitted" is seen`);
        else {
          assert.ok(!held, `${name}: a way in is not reported as sending`);
          assert.ok(
            after.fields.length >= 2,
            `${name}: the form is open (${JSON.stringify(result)}, fields ${after.fields.length})`,
          );
        }
        console.log(
          `PASS ${name}: ${expected}${held ? " (held)" : refused ? " (never pressed)" : ""}`,
        );
      } catch (error) {
        failed++;
        console.log(`FAIL ${name}: ${error.message}`);
      } finally {
        await driver.close();
      }
    }
    // A connection the page opened while the form was being filled (sends not held then), and a
    // Next pressed held (prd 3.2 item 7): its message over that connection never goes out, and
    // the press is reported as sending.
    for (const name of ["open-socket", "open-channel"]) {
      const driver = sessions.createDriver({ id: name, entryUrl: `${origin}/${name}` });
      try {
        await driver.load(`${origin}/${name}`);
        driver.holdSends(false);
        await driver.read();
        const contents = BrowserWindow.getAllWindows().at(-1).webContents;
        let open = false;
        for (let i = 0; i < 40 && !open; i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          open = await contents.executeJavaScript("Boolean(window.__open)");
        }
        assert.ok(open, `${name}: the connection opened`);
        const frames = messages.length;
        const result = await driver.click("next", "Continue", { hold: true });
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const held = result.held || driver.heldSincePress()?.held;
        driver.holdSends(false);
        assert.equal(messages.length, frames, `${name}: no message reached the site`);
        if (name === "open-channel")
          assert.equal(await contents.executeJavaScript("window.__got"), 0, "the peer got nothing");
        assert.ok(held >= 1, `${name}: reported as sending (${JSON.stringify(result)})`);
        // Let go (past the few seconds of grace), the same connection works as the page uses it.
        await new Promise((resolve) => setTimeout(resolve, 3500));
        await contents.executeJavaScript("document.getElementById('b').click()");
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (name === "open-socket")
          assert.equal(messages.length, frames + 1, "let go, the message goes out");
        else
          assert.equal(await contents.executeJavaScript("window.__got"), 1, "let go, it arrives");
        console.log(`PASS ${name}: held over an open connection`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${name}: ${error.message}`);
      } finally {
        await driver.close();
      }
    }
    // A job page held from the start: a page that sends on its own as it loads sends nothing.
    assert.equal(
      received.filter((r) => !r.includes("/send-stats")).length,
      0,
      "no send reached the site in the whole run",
    );
    console.log(`PASS nothing reached the fake site (${received.length} held or other-site only)`);
    assert.equal(shown, 0, "a window came on the screen");
    console.log("PASS no window came on the screen");
  } catch (error) {
    failed++;
    console.log(`FAIL ${error.message}`);
  } finally {
    await sessions.shutdown().catch(() => {});
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  console.log(`Entry hold: ${CASES.length + 2} cases, ${failed} failed.`);
  app.exit(failed ? 1 : 0);
}
