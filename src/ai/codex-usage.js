// How much of the week's Codex plan allowance is used, as Codex itself records it. Codex
// writes its session logs under $CODEX_HOME/sessions/<year>/<month>/<day>/rollout-*.jsonl,
// and each "token_count" event carries the plan's rate limits. Only that one part of the
// newest such event is read: never the conversation in the log, never auth.json or
// config.toml, and nothing under ~/.codex is written or deleted.

import { open, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const TAIL_BYTES = 256 * 1024;
const RECENT_DAYS = 8;
const CACHE_MS = 60_000;
const ROLLOUT_FILE = /^rollout-[^/\\]*\.jsonl$/u;
const TOKEN_COUNT = /"type"\s*:\s*"token_count"/u;
const WEEK_MINUTES = 10_080;

export function codexSessionsDirectory({ env = process.env, home = os.homedir() } = {}) {
  const codexHome = String(env.CODEX_HOME ?? "").trim() || path.join(home, ".codex");
  return path.join(codexHome, "sessions");
}

function pad(number) {
  return String(number).padStart(2, "0");
}

function percent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : null;
}

// One window of Codex's rate limits. `resets_at` is in epoch seconds; older versions gave
// `resets_in_seconds` from the time of the event instead.
function readWindow(window, observedMs) {
  if (!window || typeof window !== "object") return null;
  const usedPercent = percent(window.used_percent);
  const windowMinutes = Number(window.window_minutes);
  if (usedPercent === null || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return null;
  let resetsMs = null;
  if (Number.isFinite(Number(window.resets_at)) && Number(window.resets_at) > 0)
    resetsMs = Number(window.resets_at) * 1000;
  else if (Number.isFinite(Number(window.resets_in_seconds)) && Number.isFinite(observedMs))
    resetsMs = observedMs + Number(window.resets_in_seconds) * 1000;
  return {
    usedPercent,
    windowMinutes,
    resetsAt: resetsMs === null ? null : new Date(resetsMs).toISOString(),
  };
}

// The weekly and five-hour windows from one rate_limits object, whichever key holds them.
export function parseRateLimits(rateLimits, observedAt = null) {
  if (!rateLimits || typeof rateLimits !== "object") return null;
  const observedMs = observedAt ? Date.parse(observedAt) : NaN;
  const windows = Object.values(rateLimits)
    .map((window) => readWindow(window, observedMs))
    .filter(Boolean);
  const weekly = windows
    .filter((window) => window.windowMinutes >= WEEK_MINUTES)
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
  const fiveHour = windows
    .filter((window) => window.windowMinutes < WEEK_MINUTES)
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
  if (!weekly && !fiveHour) return null;
  return { weekly: weekly ?? null, fiveHour: fiveHour ?? null };
}

// The last "token_count" line with rate limits in a piece of a log. A cut-off first line
// is skipped, as is any line that is not JSON.
export function lastRateLimits(text, fallbackObservedAt = null) {
  const lines = String(text ?? "").split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!TOKEN_COUNT.test(line)) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const rateLimits = event?.payload?.rate_limits;
    const observedAt =
      typeof event?.timestamp === "string" && Number.isFinite(Date.parse(event.timestamp))
        ? new Date(event.timestamp).toISOString()
        : fallbackObservedAt;
    const parsed = parseRateLimits(rateLimits, observedAt);
    if (parsed) return { ...parsed, observedAt };
  }
  return null;
}

async function tail(fs, file, size) {
  const handle = await fs.open(file, "r");
  try {
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, Math.max(0, size - length));
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

const nodeFs = { open, readdir, stat };

export function createCodexUsageReader({
  env = process.env,
  home = os.homedir(),
  fs = nodeFs,
  clock = () => Date.now(),
  cacheMs = CACHE_MS,
} = {}) {
  const root = codexSessionsDirectory({ env, home });
  let cached = null;

  // Only the day folders of the last few days are listed, so the rest of ~/.codex is
  // never touched.
  async function recentFiles() {
    const now = Number(clock());
    const files = [];
    for (let back = 0; back <= RECENT_DAYS; back += 1) {
      const day = new Date(now - back * 86_400_000);
      const folder = path.join(
        root,
        String(day.getFullYear()),
        pad(day.getMonth() + 1),
        pad(day.getDate()),
      );
      let names;
      try {
        names = await fs.readdir(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!ROLLOUT_FILE.test(name)) continue;
        const file = path.join(folder, name);
        try {
          const info = await fs.stat(file);
          if (typeof info.isFile === "function" && !info.isFile()) continue;
          if (now - info.mtimeMs > RECENT_DAYS * 86_400_000) continue;
          files.push({ file, mtimeMs: info.mtimeMs, size: info.size });
        } catch {}
      }
    }
    return [...new Map(files.map((entry) => [entry.file, entry])).values()].sort(
      (a, b) => b.mtimeMs - a.mtimeMs,
    );
  }

  async function readFresh() {
    let files;
    try {
      files = await recentFiles();
    } catch {
      return { ok: false, reason: "unreadable" };
    }
    if (!files.length) return { ok: false, reason: "no_sessions" };
    for (const entry of files) {
      let text;
      try {
        text = await tail(fs, entry.file, entry.size);
      } catch {
        continue;
      }
      const found = lastRateLimits(text, new Date(entry.mtimeMs).toISOString());
      if (found) return { ok: true, source: "codex_sessions", ...found };
    }
    return { ok: false, reason: "no_rate_limits" };
  }

  return {
    directory: root,
    // Read at most once a minute; `fresh` reads again, as before a call to Codex.
    async read({ fresh = false } = {}) {
      const now = Number(clock());
      if (!fresh && cached && now - cached.at < cacheMs) return cached.value;
      const value = { ...(await readFresh()), readAt: new Date(now).toISOString() };
      cached = { at: now, value };
      return value;
    },
  };
}
