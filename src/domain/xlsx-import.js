import path from "node:path";
import JSZip from "jszip";
import { canonicalUrl, deduplicateJobs } from "./jobs.js";
import { xmlText } from "./xml-text.js";
import { ROLES_LINE } from "./xlsx.js";
import {
  JOB_STATUSES,
  JOB_STATUS_ALIASES,
  MARKET_SHORT_LABELS,
  UNKNOWN_TYPE_LABEL,
  XLSX_TYPE_ALIASES,
  codeFor,
} from "../../public/job-labels.js";

const PROGRESS = Object.fromEntries(JOB_STATUSES.map((status, rank) => [status, rank]));
const TYPES = XLSX_TYPE_ALIASES;
const MARKETS = {
  ...Object.fromEntries(Object.entries(MARKET_SHORT_LABELS).map(([code, label]) => [label, code])),
  SG: "SG",
  HK: "HK",
  CN: "CN",
};
const laterStatus = (a, b) => ((own(PROGRESS, b) ?? -1) > (own(PROGRESS, a) ?? -1) ? b : a);
const localName = (name) => name.split(":").at(-1);
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
const decode = (text) =>
  xmlText(
    text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code) => {
      if (code[0] === "#") {
        const point =
          code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
        return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
      }
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[code];
    }),
  );
const formatError = () => new TypeError("Invalid XML / Excel 文件格式不完整");
const sizeError = () =>
  new RangeError("Workbook too large or malformed / 文件太大或格式异常，没有导入");
// A small, non-resolving XML reader: no entities, external resources or formula evaluation.
// Namespace prefixes, rich text and sparse cells survive Excel/LibreOffice resaves.
function parseXml(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new TypeError("Unsupported XML / Excel 文件包含不支持的 XML 声明");
  const root = { name: "", attrs: {}, children: [], text: "" };
  const stack = [root];
  let offset = 0,
    nodes = 0;
  while (offset < text.length) {
    const start = text.indexOf("<", offset);
    if (start === -1) {
      stack.at(-1).text += decode(text.slice(offset));
      break;
    }
    stack.at(-1).text += decode(text.slice(offset, start));
    const special = text.startsWith("<!--", start)
      ? [4, "-->"]
      : text.startsWith("<?", start)
        ? [2, "?>"]
        : text.startsWith("<![CDATA[", start)
          ? [9, "]]>"]
          : null;
    const end = text.indexOf(special?.[1] ?? ">", start + (special?.[0] ?? 1));
    if (end === -1) throw formatError();
    offset = end + (special?.[1].length ?? 1);
    if (special) {
      if (special[0] === 9) stack.at(-1).text += xmlText(text.slice(start + 9, end));
      continue;
    }
    const value = text.slice(start, offset);
    if (value.indexOf("<", 1) !== -1) throw formatError();
    if (value.startsWith("</")) {
      const node = stack.pop();
      if (!stack.length || node.name !== localName(value.slice(2, -1).trim()))
        throw new TypeError("Invalid XML / Excel 文件格式不完整");
      stack.at(-1).text += node.text;
    } else if (value.startsWith("<")) {
      const name = value.match(/^<([^\s/<>]+)/)?.[1];
      if (!name) throw new TypeError("Invalid XML / Excel 文件格式不完整");
      const attrs = Object.create(null);
      const limit = value.length - (value.endsWith("/>") ? 2 : 1);
      const attribute = /\s+([^\s=<>/]+)\s*=\s*(["'])([^]*?)\2/y;
      let pos = name.length + 1;
      while (pos < limit) {
        let content = pos;
        while (content < limit && /\s/u.test(value[content])) content++;
        if (content === limit) break;
        attribute.lastIndex = pos;
        const match = attribute.exec(value);
        if (!match || attribute.lastIndex > limit) throw formatError();
        attrs[localName(match[1])] = decode(match[3]);
        pos = attribute.lastIndex;
      }
      if (++nodes > 1000000 || stack.length > 128) throw sizeError();
      const node = { name: localName(name), attrs, children: [], text: "" };
      stack.at(-1).children.push(node);
      if (!value.endsWith("/>")) stack.push(node);
    }
  }
  if (stack.length !== 1) throw new TypeError("Invalid XML / Excel 文件格式不完整");
  return root;
}
const children = (node, name) => node?.children.filter((n) => n.name === name) ?? [];
const child = (node, name) => children(node, name)[0];
const all = (node, name) => node.children.flatMap((n) => (n.name === name ? [n] : all(n, name)));
const partPath = (base, target) =>
  path.posix.normalize(
    target.startsWith("/") ? target.slice(1) : path.posix.join(path.posix.dirname(base), target),
  );
const relPath = (part) =>
  path.posix.join(path.posix.dirname(part), "_rels", `${path.posix.basename(part)}.rels`);
const urlKey = (value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      ? canonicalUrl(value)
      : null;
  } catch {
    return null;
  }
};
const headerKey = (value) => {
  const text = String(value ?? "").trim();
  const zh = text.split(" / ").at(-1);
  if (zh.startsWith("记录编号")) return "id";
  return own(
    {
      职位: "title",
      公司: "company",
      编号: "id",
      状态: "status",
      链接: "link",
      发布日期: "postedAt",
      投递状态: "status",
      投递链接: "link",
      链接地址: "url",
      类型: "type",
      "发布日期（约）": "postedAt",
      "发布时间（原文）": "postedText",
      发布时间: "postedText",
      地点: "location",
      // 城市 is worked out from 地点 again, so it is not read back.
      工资: "salary",
      来源: "source",
      地区: "market",
    },
    zh,
  );
};
const inferredType = (name) =>
  name.includes("类型待确认")
    ? undefined
    : (Object.entries(TYPES).find(([label]) => name.includes(label))?.[1] ??
      own({ Internships: "internship", "Full-time": "full_time", "Part-time": "part_time" }, name));
function mergeRecord(previous, record) {
  const merged = { ...previous };
  for (const [key, value] of Object.entries(record))
    if (value !== "" && value != null) merged[key] = value;
  merged.status = laterStatus(previous?.status, record.status);
  merged.rowCount = (previous?.rowCount ?? 0) + (record.rowCount ?? 0);
  return merged;
}

export async function readJobsXlsx(bytes) {
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new TypeError("Invalid workbook / 无法读取 Excel 文件，请选择有效的 .xlsx 文件");
  }
  let total = 0;
  const read = async (part, required = false) => {
    const file = zip.file(part);
    if (!file) {
      if (required) throw new TypeError("Missing workbook part / Excel 文件缺少工作表信息");
      return parseXml("");
    }
    const budget = Math.min(30 * 1024 * 1024, 60 * 1024 * 1024 - total);
    if (file._data?.uncompressedSize > budget) throw sizeError();
    const bytes = await new Promise((resolve, reject) => {
      let count = 0,
        stopped = false;
      const chunks = [];
      const stream = file.internalStream("uint8array");
      const fail = (error) => {
        if (stopped) return;
        stopped = true;
        stream.pause();
        chunks.length = 0;
        reject(error);
      };
      stream
        .on("data", (chunk) => {
          if (stopped) return;
          count += chunk.byteLength;
          if (count > budget) return fail(sizeError());
          chunks.push(Buffer.from(chunk));
        })
        .on("error", () => fail(sizeError()))
        .on("end", () => {
          if (stopped) return;
          stopped = true;
          total += count;
          resolve(Buffer.concat(chunks, count));
        })
        .resume();
    });
    return parseXml(bytes.toString("utf8"));
  };
  const workbookPath = "xl/workbook.xml";
  const workbook = await read(workbookPath, true);
  const relations = new Map(
    all(await read(relPath(workbookPath), true), "Relationship").map((r) => [r.attrs.Id, r.attrs]),
  );
  const stringsRel = [...relations.values()].find((r) => r.Type?.endsWith("/sharedStrings"));
  const strings = all(
    await read(stringsRel ? partPath(workbookPath, stringsRel.Target) : "xl/sharedStrings.xml"),
    "si",
  ).map((n) =>
    all(n, "t")
      .map((t) => t.text)
      .join(""),
  );
  const date1904 = ["1", "true"].includes(all(workbook, "workbookPr")[0]?.attrs.date1904);
  const records = [];
  const details = [];
  const unreadSheets = [];
  const approvedRoles = [];
  let jobSheets = 0;
  let rows = 0;
  for (const sheet of all(workbook, "sheet")) {
    const relation = relations.get(sheet.attrs.id);
    if (!relation || relation.TargetMode === "External" || !relation.Type?.endsWith("/worksheet"))
      continue;
    const part = partPath(workbookPath, relation.Target);
    const document = await read(part, true);
    const rels = new Map(
      all(await read(relPath(part)), "Relationship").map((r) => [r.attrs.Id, r.attrs]),
    );
    const links = new Map(
      all(document, "hyperlink").map((l) => {
        const rel = rels.get(l.attrs.id);
        return [l.attrs.ref, rel?.Type?.endsWith("/hyperlink") ? rel.Target : undefined];
      }),
    );
    const sheetRows = all(document, "row").map((row, index) => ({
      number: Number(row.attrs.r ?? index + 1),
      cells: children(row, "c").map((cell, i) => {
        const ref = cell.attrs.r ?? `${String.fromCharCode(65 + i)}${row.attrs.r ?? index + 1}`;
        const raw = child(cell, "v")?.text ?? "";
        return {
          column: ref.replace(/\d/g, ""),
          ref,
          numeric: !cell.attrs.t || cell.attrs.t === "n",
          value:
            cell.attrs.t === "s"
              ? (strings[Number(raw)] ?? "")
              : cell.attrs.t === "inlineStr"
                ? all(child(cell, "is") ?? cell, "t")
                    .map((n) => n.text)
                    .join("")
                : raw,
        };
      }),
    }));
    const name = sheet.attrs.name ?? "";
    if (name.startsWith("搜索覆盖")) {
      for (const row of sheetRows.filter((r) => r.number <= 20)) {
        for (const cell of row.cells) {
          const prefix = [ROLES_LINE, "已确认岗位（JSON）："].find((p) => cell.value.startsWith(p));
          if (!prefix) continue;
          try {
            const roles = JSON.parse(cell.value.slice(prefix.length));
            if (Array.isArray(roles))
              for (const role of roles) {
                if (
                  typeof role === "string" &&
                  role.trim() &&
                  !approvedRoles.includes(role.trim()) &&
                  approvedRoles.length < 12
                )
                  approvedRoles.push(role.trim());
              }
          } catch {}
        }
      }
    }
    const isDetail = name.includes("详细信息");
    const header = sheetRows.find(
      (row) =>
        row.number <= 20 &&
        row.cells.some((c) => headerKey(c.value) === "title") &&
        row.cells.some((c) => headerKey(c.value) === (isDetail ? "type" : "status")),
    );
    if (!header) {
      if (/^(投递清单|全部|待复核|类型待确认)/u.test(name)) unreadSheets.push(name);
      continue;
    }
    if (!isDetail) jobSheets++;
    const headers = new Map(header.cells.map((c) => [c.column, headerKey(c.value)]));
    for (const row of sheetRows.filter((r) => r.number > header.number)) {
      if (!row.cells.some((c) => c.value.trim() || links.get(c.ref))) continue;
      const record = {
        employmentType: inferredType(sheet.attrs.name),
        market: ["SG", "HK", "CN"].find((m) => sheet.attrs.name.includes(MARKET_SHORT_LABELS[m])),
        rowCount: isDetail ? 0 : 1,
      };
      for (const cell of row.cells) {
        const key = headers.get(cell.column);
        if (!key) continue;
        const value = cell.value.trim();
        // Every alias has a lowercase twin, so this matches the lowercased value as before.
        if (key === "status") record.status = codeFor(JOB_STATUS_ALIASES, value);
        else if (key === "type")
          record.employmentType =
            value === UNKNOWN_TYPE_LABEL ? "unknown" : (own(TYPES, value) ?? record.employmentType);
        else if (key === "market") record.market = own(MARKETS, value) ?? record.market;
        else if (key === "link")
          record.url = links.get(cell.ref) ?? (urlKey(value) ? value : record.url);
        else if (key === "postedAt" && cell.numeric && value) {
          const time =
            (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + Number(value) * 86400000;
          if (Number.isFinite(time) && Math.abs(time) <= 8.64e15)
            record.postedAt = new Date(time).toISOString().slice(0, 10);
        } else if (value) record[key] = value;
      }
      // Prefer hyperlink targets even when a sheet also carries a plain URL column.
      const linked = row.cells.find(
        (c) => ["link", "url"].includes(headers.get(c.column)) && links.get(c.ref),
      );
      if (linked) record.url = links.get(linked.ref);
      record.url = urlKey(record.url) ?? "";
      if (isDetail) details.push(record);
      else {
        rows++;
        records.push(record);
      }
    }
  }
  if (!jobSheets)
    throw new TypeError(
      "No job sheet found / 没有在文件里找到 Career Radar 导出的职位表（需要有“职位”和“投递状态”两列），没有导入任何内容",
    );
  const detailById = new Map(details.filter((r) => r.id).map((r) => [r.id, r]));
  const detailByUrl = new Map(details.filter((r) => r.url).map((r) => [r.url, r]));
  const grouped = new Map();
  for (const [i, record] of records.entries()) {
    const byId = detailById.get(record.id);
    const detail =
      detailByUrl.get(record.url) ??
      (byId && (!record.url || !byId.url || byId.url === record.url) ? byId : undefined);
    // Details enrich existing rows, but do not add another copy or an editable status.
    if (detail) {
      record.employmentType = detail.employmentType ?? record.employmentType;
      for (const key of ["url", "location", "salary", "source", "postedText", "market"])
        record[key] ||= detail[key];
    }
    const key = record.url ? `url:${record.url}` : record.id ? `id:${record.id}` : `row:${i}`;
    grouped.set(key, mergeRecord(grouped.get(key), record));
  }
  return { rows, records: [...grouped.values()], approvedRoles, unreadSheets };
}

export function mergeXlsxJobs(existing, imported, normalize, now = new Date().toISOString()) {
  const byId = new Map(existing.filter((j) => j.id).map((j) => [j.id, j]));
  const byUrl = new Map(existing.filter((j) => urlKey(j.url)).map((j) => [urlKey(j.url), j]));
  const targets = new Map();
  const summary = {
    rows: imported.rows,
    jobs: 0,
    updated: 0,
    keptApp: 0,
    added: 0,
    skipped: 0,
    adoptedRoles: [],
    unreadSheets: imported.unreadSheets ?? [],
  };
  for (const record of imported.records) {
    const idTarget = byId.get(record.id);
    const target =
      idTarget && (!record.url || record.url === urlKey(idTarget.url))
        ? idTarget
        : byUrl.get(record.url);
    if (!target && (!record.title || !record.url)) {
      summary.skipped += record.rowCount;
      continue;
    }
    const key = target ?? record.url;
    const previous = targets.get(key);
    targets.set(key, { target, record: mergeRecord(previous?.record, record) });
  }
  summary.jobs = targets.size;
  const changes = new Map();
  const additions = [];
  for (const { target, record } of targets.values()) {
    if (target) {
      const status = record.status;
      if (!status || status === "new" || status === target.status) continue;
      if (own(PROGRESS, status) > (own(PROGRESS, target.status) ?? 0)) {
        changes.set(target, { ...target, status, statusUpdatedAt: now, everTracked: true });
        summary.updated++;
      } else summary.keptApp++;
    } else {
      const { rowCount, ...job } = record;
      // Foreign IDs are hints, never allowed to introduce a duplicate ID in this workspace.
      delete job.id;
      additions.push({
        ...job,
        company: job.company ?? "",
        status: job.status ?? "new",
        ...(job.status && job.status !== "new" ? { statusUpdatedAt: now, everTracked: true } : {}),
      });
    }
  }
  const jobs = deduplicateJobs([
    ...existing.map((j) => changes.get(j) ?? j),
    ...normalize(additions),
  ]);
  summary.added = jobs.length - existing.length;
  // The saved jobs this table's rows matched (added ones are found by their link afterwards).
  const matchedIds = [...targets.values()].flatMap(({ target }) => (target?.id ? [target.id] : []));
  return { jobs, summary, matchedIds };
}
