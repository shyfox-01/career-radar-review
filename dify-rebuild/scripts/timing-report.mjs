// Summarize recorded stage timings for one workspace prefix.
// Usage: node scripts/timing-report.mjs <workspace-prefix> [database]
import { DatabaseSync } from "node:sqlite";

const [prefix, file = new URL("../.data/dify.sqlite", import.meta.url)] = process.argv.slice(2);
if (!prefix) throw new Error("Usage: node scripts/timing-report.mjs <workspace-prefix> [database]");
const db = new DatabaseSync(file, { readOnly: true });
const rows = db
  .prepare("SELECT * FROM timings WHERE workspace LIKE ? ORDER BY rowid")
  .all(`${prefix}%`);
db.close();

const sum = (list, key) => list.reduce((total, row) => total + (row[key] ?? 0), 0);
const sec = (ms) => Math.round(ms / 100) / 10;
const bySource = new Map();
for (const row of rows) {
  const source = row.workspace.slice(prefix.length).replace(/^-/u, "");
  if (!bySource.has(source)) bySource.set(source, []);
  bySource.get(source).push(row);
}

const table = [];
for (const [source, list] of bySource) {
  const pages = list.filter(({ kind }) => kind === "page");
  const screens = list.filter(({ kind }) => kind === "screen");
  const navigate = sum(pages, "navigate_ms");
  const script = sum(pages, "script_ms");
  const read = sum(pages, "read_ms");
  const save = sum(pages, "save_ms");
  const screen = sum(pages, "screen_ms") + sum(screens, "screen_ms");
  const total = read + save + screen;
  const unique = sum(pages, "new_cards");
  // Screening overlaps with reading, so wall-clock time is first start to last finish.
  const spans = list.map((row) => {
    const end = Date.parse(row.at);
    const length = (row.read_ms ?? 0) + (row.save_ms ?? 0) + (row.screen_ms ?? 0);
    return [end - length, end];
  });
  const wall =
    Math.max(...spans.map(([, end]) => end)) - Math.min(...spans.map(([start]) => start));
  table.push({
    source,
    pages: pages.length,
    unique,
    "read s": sec(read),
    "load s": sec(navigate),
    "script s": sec(script),
    "wait s": sec(read - navigate - script),
    "save s": sec(save),
    "screen s": sec(screen),
    screened: sum(pages, "screened") + sum(screens, "screened"),
    "read/s": read ? Math.round((unique / read) * 1e4) / 10 : null,
    "wall s": sec(wall),
    "per s (wall)": wall ? Math.round((unique / wall) * 1e4) / 10 : null,
    "screen share": total ? `${Math.round((screen / total) * 100)}%` : null,
  });
}
console.table(table);
console.log(JSON.stringify(table));
