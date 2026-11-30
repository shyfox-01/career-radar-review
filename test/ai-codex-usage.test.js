import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, open, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  codexSessionsDirectory,
  createCodexUsageReader,
  lastRateLimits,
  parseRateLimits,
} from "../src/ai/codex-usage.js";

const NOW = Date.parse("2026-11-22T12:00:00+08:00");
const RESETS = Math.floor(Date.parse("2026-11-25T02:14:18+08:00") / 1000);

function tokenCount(primary, secondary, timestamp = "2026-11-22T03:00:00.000Z") {
  return JSON.stringify({
    timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { input_tokens: 1 } },
      rate_limits: { primary, secondary },
    },
  });
}

const weekly = (used) => ({ used_percent: used, window_minutes: 10_080, resets_at: RESETS });
const fiveHour = (used) => ({ used_percent: used, window_minutes: 300, resets_at: RESETS - 3600 });

function dayFolder(root, ms) {
  const day = new Date(ms);
  return path.join(
    root,
    "sessions",
    String(day.getFullYear()),
    String(day.getMonth() + 1).padStart(2, "0"),
    String(day.getDate()).padStart(2, "0"),
  );
}

// Every path the reader touches, so a test can show it never reached auth.json.
function watchedFs(touched) {
  const note = (file) => {
    touched.push(String(file));
    if (/auth\.json|config\.toml/u.test(String(file)))
      throw new Error(`read a file it must never open: ${file}`);
  };
  return {
    readdir: async (folder) => (note(folder), readdir(folder)),
    stat: async (file) => (note(file), stat(file)),
    open: async (file, flags) => (note(file), open(file, flags)),
  };
}

async function codexHome(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "career-radar-codex-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Present, but never to be opened.
  await writeFile(path.join(root, "auth.json"), '{"tokens":"secret"}');
  await writeFile(path.join(root, "config.toml"), 'model = "x"');
  return root;
}

async function rollout(root, ms, name, lines, mtimeMs = ms) {
  const folder = dayFolder(root, ms);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, name);
  await writeFile(file, lines.join("\n") + "\n");
  await utimes(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

test("the sessions folder is $CODEX_HOME/sessions, else ~/.codex/sessions", () => {
  assert.equal(
    codexSessionsDirectory({ env: { CODEX_HOME: "/x/codex" }, home: "/home/a" }),
    path.join("/x/codex", "sessions"),
  );
  assert.equal(
    codexSessionsDirectory({ env: {}, home: "/home/a" }),
    path.join("/home/a", ".codex", "sessions"),
  );
});

test("the weekly window is the one of a week or longer; the five-hour one is kept apart", () => {
  const parsed = parseRateLimits({ primary: weekly(55), secondary: fiveHour(12) });
  assert.equal(parsed.weekly.usedPercent, 55);
  assert.equal(parsed.weekly.windowMinutes, 10_080);
  assert.equal(parsed.weekly.resetsAt, new Date(RESETS * 1000).toISOString());
  assert.equal(parsed.fiveHour.usedPercent, 12);
  // The keys may be the other way round.
  const swapped = parseRateLimits({ primary: fiveHour(3), secondary: weekly(61) });
  assert.equal(swapped.weekly.usedPercent, 61);
  assert.equal(swapped.fiveHour.usedPercent, 3);
  // An older form: seconds until the reset, from the event's time.
  const relative = parseRateLimits(
    { primary: { used_percent: 40, window_minutes: 10_080, resets_in_seconds: 3600 } },
    "2026-11-22T00:00:00.000Z",
  );
  assert.equal(relative.weekly.resetsAt, "2026-11-22T01:00:00.000Z");
  assert.equal(parseRateLimits(null), null);
  assert.equal(parseRateLimits({ primary: { used_percent: "x" } }), null);
});

test("the newest token_count line wins; broken lines and lines without rate limits are skipped", () => {
  const text = [
    tokenCount(weekly(50), fiveHour(1), "2026-11-22T01:00:00.000Z"),
    '{"type":"event_msg","payload":{"type":"token_count","info":{}}}',
    tokenCount(weekly(52), fiveHour(2), "2026-11-22T02:00:00.000Z"),
    '{"type":"event_msg","payload":{"type":"token_count", "rate_limits": {',
    '{"type":"response_item","payload":{"text":"what the person asked"}}',
  ].join("\n");
  const found = lastRateLimits(text);
  assert.equal(found.weekly.usedPercent, 52);
  assert.equal(found.observedAt, "2026-11-22T02:00:00.000Z");
  // Only the rate limits come back, nothing else from the log.
  assert.deepEqual(Object.keys(found).sort(), ["fiveHour", "observedAt", "weekly"]);
});

test("reads only recent rollout files under sessions, newest first, never auth.json", async (t) => {
  const root = await codexHome(t);
  await rollout(root, NOW - 2 * 86_400_000, "rollout-old.jsonl", [
    tokenCount(weekly(40), fiveHour(5)),
  ]);
  await rollout(root, NOW - 3_600_000, "rollout-new.jsonl", [
    tokenCount(weekly(55), fiveHour(9), "2026-11-22T03:00:00.000Z"),
    '{"type":"response_item","payload":{"text":"private"}}',
  ]);
  // Not a rollout file, and a file in a folder far older than a week.
  await rollout(root, NOW - 3_600_000, "notes.jsonl", [tokenCount(weekly(99), fiveHour(99))]);
  await rollout(root, NOW - 20 * 86_400_000, "rollout-ancient.jsonl", [
    tokenCount(weekly(98), fiveHour(98)),
  ]);
  const touched = [];
  const reader = createCodexUsageReader({
    env: { CODEX_HOME: root },
    fs: watchedFs(touched),
    clock: () => NOW,
  });
  const result = await reader.read();
  assert.equal(result.ok, true);
  assert.equal(result.weekly.usedPercent, 55);
  assert.equal(result.fiveHour.usedPercent, 9);
  assert.equal(result.source, "codex_sessions");
  const sessions = path.join(root, "sessions");
  assert.ok(touched.length > 0);
  assert.ok(
    touched.every((file) => file.startsWith(sessions)),
    touched.join("\n"),
  );
  assert.ok(!touched.some((file) => /notes\.jsonl|ancient/u.test(file)));
});

test("a rollout file not written in the last eight days is not read", async (t) => {
  const root = await codexHome(t);
  await rollout(
    root,
    NOW - 3 * 86_400_000,
    "rollout-a.jsonl",
    [tokenCount(weekly(61), fiveHour(1))],
    NOW - 10 * 86_400_000,
  );
  const reader = createCodexUsageReader({ env: { CODEX_HOME: root }, clock: () => NOW });
  const result = await reader.read();
  assert.equal(result.ok, false);
  assert.equal(result.reason, "no_sessions");
});

test("no folder, an empty folder and files without rate limits are each reported, not read as zero", async (t) => {
  const root = await codexHome(t);
  const reader = createCodexUsageReader({ env: { CODEX_HOME: root }, clock: () => NOW });
  assert.deepEqual(
    { ok: (await reader.read()).ok, reason: (await reader.read({ fresh: true })).reason },
    { ok: false, reason: "no_sessions" },
  );
  await rollout(root, NOW - 60_000, "rollout-x.jsonl", [
    '{"type":"event_msg","payload":{"type":"token_count","info":{}}}',
    "not json at all",
  ]);
  const result = await reader.read({ fresh: true });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "no_rate_limits");
});

test("only the last 256 KB of a long log is read", async (t) => {
  const root = await codexHome(t);
  const filler = '{"type":"response_item","payload":{"text":"' + "x".repeat(1000) + '"}}';
  const lines = [tokenCount(weekly(10), fiveHour(1))];
  for (let i = 0; i < 400; i += 1) lines.push(filler);
  await rollout(root, NOW - 60_000, "rollout-long.jsonl", lines);
  const reader = createCodexUsageReader({ env: { CODEX_HOME: root }, clock: () => NOW });
  // The only reading is at the start, beyond the tail, so none is found.
  assert.equal((await reader.read()).reason, "no_rate_limits");
});

test("a reading is reused for a minute, and read again when asked fresh", async (t) => {
  const root = await codexHome(t);
  let now = NOW;
  await rollout(root, NOW - 60_000, "rollout-1.jsonl", [tokenCount(weekly(55), fiveHour(1))]);
  const reader = createCodexUsageReader({ env: { CODEX_HOME: root }, clock: () => now });
  assert.equal((await reader.read()).weekly.usedPercent, 55);
  await rollout(root, NOW - 30_000, "rollout-2.jsonl", [tokenCount(weekly(58), fiveHour(1))]);
  now += 10_000;
  assert.equal((await reader.read()).weekly.usedPercent, 55);
  assert.equal((await reader.read({ fresh: true })).weekly.usedPercent, 58);
});
