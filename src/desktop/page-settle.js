// Waiting for a page by its own activity instead of a fixed pause, telling what an action
// changed, and typing with real key events. See THIRD_PARTY_NOTICES.md.
//
// Adapted from browser-use/browser-use-pi src/ax.ts (probe() / PROBE_JS, settle(), change(), the
// in-flight request tracking of trackNetwork() and the key sequence of type())
// @ 3583b8a10a2cf393956ad75c32fec302b227aa32
//   MIT License
//   Copyright (c) 2026 Browser Use contributors
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this
//   software and associated documentation files (the "Software"), to deal in the Software
//   without restriction, including without limitation the rights to use, copy, modify,
//   merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following
//   conditions:
//   The above copyright notice and this permission notice shall be included in all copies
//   or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
//   INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
//   HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
//   OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//   Modified: plain JavaScript over Electron's webContents.debugger; the page state lives
//   under one non-enumerable key; the probe returns no title; JavaScript dialogs are never
//   answered here (the original accepts them).

// Runs in the page. URL, document identity, and a counter of DOM mutations (repeated style
// writes aside) and form input/change events. Same-origin frames count as the page.
export function probePage() {
  const key = "__careerRadarSettle";
  const w = window;
  let state = w[key];
  const watch = (win, counted) => {
    const doc = win.document;
    if (state.watched.has(doc)) return;
    state.watched.add(doc);
    if (counted) {
      state.last = performance.now();
      state.n++;
    }
    // A style change counts only as the first on its element in 200 ms: a menu shown through
    // style.display is a change, an animation loop goes quiet.
    const styled = new WeakMap();
    new win.MutationObserver((records) => {
      const now = performance.now();
      let real = false;
      for (const r of records) {
        // Writing an attribute's current value changes nothing.
        if (
          r.attributeName &&
          r.oldValue === r.target.getAttributeNS(r.attributeNamespace, r.attributeName)
        )
          continue;
        if (r.attributeName !== "style") real = true;
        else if (now - (styled.get(r.target) ?? -1e9) > 200) real = true;
        if (r.attributeName === "style") styled.set(r.target, now);
      }
      if (real) {
        state.last = now;
        state.n++;
      }
    }).observe(doc, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeOldValue: true,
      characterData: true,
    });
    for (const type of ["input", "change"])
      win.addEventListener(
        type,
        () => {
          state.n++;
        },
        true,
      );
  };
  const first = !state;
  if (first) {
    state = { last: performance.now(), n: 0, doc: Math.random(), watched: new WeakSet() };
    Object.defineProperty(w, key, { value: state, configurable: false, enumerable: false });
    watch(window, false);
  }
  const frames = (win) => {
    for (let i = 0; i < win.frames.length; i++) {
      let frame;
      try {
        frame = win.frames[i];
        if (!frame.document) continue;
      } catch {
        continue; // cross-origin
      }
      watch(frame, !first);
      frames(frame);
    }
  };
  frames(window);
  return {
    idle: performance.now() - state.last,
    ready: document.readyState,
    url: location.href,
    n: state.n,
    doc: state.doc,
  };
}

const IGNORED_REQUESTS = new Set(["WebSocket", "EventSource", "Media", "Ping", "Manifest"]);

// In-flight requests of the page, from the debugger's Network events (no page patching).
export function createNetworkTracker(now = () => Date.now()) {
  const inflight = new Map();
  let lastNet = 0;
  return {
    onMessage(method, params = {}) {
      if (!method?.startsWith?.("Network.")) return;
      if (method === "Network.requestWillBeSent") {
        if (!IGNORED_REQUESTS.has(params.type ?? "")) inflight.set(params.requestId, now());
      } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed")
        inflight.delete(params.requestId);
      else return;
      lastNet = now();
    },
    // Requests older than 1.5 s are treated as long polls or analytics.
    pending: () => [...inflight.values()].filter((t) => now() - t < 1500).length,
    sinceLast: () => now() - lastNet,
    reset() {
      inflight.clear();
      lastNet = 0;
    },
  };
}

const isProbe = (value) =>
  value &&
  typeof value === "object" &&
  Number.isFinite(value.idle) &&
  typeof value.ready === "string" &&
  typeof value.url === "string";

// Event-based wait, never a fixed sleep: document parsed, no fresh in-flight request and no
// DOM mutation for quietMs. Bounded by capMs (3 s at least while the document is loading), so
// a page that never goes quiet is read anyway.
export async function settlePage({
  probe,
  network = null,
  capMs = 800,
  quietMs = 80,
  since = 0,
  now = () => Date.now(),
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const start = now();
  let limit = capMs;
  let pending = 0;
  let last;
  const netBusy = () =>
    (pending = network?.pending() ?? 0) > 0 || (network ? network.sinceLast() : quietMs) < quietMs;
  while (now() - start < limit) {
    let value;
    try {
      value = await probe();
    } catch {
      value = null; // A navigation in progress: wait for the new document.
    }
    if (value !== null && value !== undefined && !isProbe(value))
      return { why: "error", pending, ms: now() - start };
    last = value ?? undefined;
    if (last) {
      if (last.ready === "loading") limit = Math.max(capMs, 3000);
      // Quiet must be observed after this action began.
      last.idle = Math.min(last.idle, now() - (since || start));
      if (last.ready !== "loading" && last.idle >= quietMs && !netBusy())
        return { why: "quiet", pending, ms: now() - start, probe: last };
    }
    await delay(last && last.ready !== "loading" ? Math.max(20, quietMs - last.idle) : 40);
    while (last && last.idle >= quietMs && netBusy() && now() - start < limit) await delay(20);
  }
  return { why: "cap", pending: network?.pending() ?? 0, ms: now() - start, probe: last };
}

// What an action did: "navigated" (another document or address), "changed", "none", or
// "unknown" when either side could not be read.
export function pageChange(before, after) {
  if (!isProbe(before) || !isProbe(after)) return "unknown";
  if (after.doc !== before.doc || after.url !== before.url) return "navigated";
  return after.n !== before.n ? "changed" : "none";
}

// The type step: select all, insert all but the last character, then press the last one as a
// key, since date pickers and autocompletes react to key events that insertText never sends.
// check() runs after select-all and must confirm the field still has focus before any
// character is sent.
export async function typeWithKeys(send, value, check = async () => true) {
  const selectAll = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 };
  await send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    ...selectAll,
    commands: ["selectAll"],
  });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...selectAll });
  if (!(await check())) return false;
  await send("Input.insertText", { text: value });
  // Then one key that writes nothing (End), so a site listening for keys sees the whole value.
  // A letter pressed as the last key was lost on Lever's location box: its handler kept the
  // value from before the key. Enter or Tab is never pressed: Enter can send a form, Tab
  // moves on.
  if (!/[\u0000-\u001f\u007f]$/u.test(value)) {
    const end = { key: "End", code: "End", windowsVirtualKeyCode: 35 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...end });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...end });
  }
  return true;
}
