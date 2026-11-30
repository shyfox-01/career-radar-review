import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import sax from "sax";
import { jobsToXlsx } from "../src/domain/xlsx.js";
import { readJobsXlsx } from "../src/domain/xlsx-import.js";

function tree(xml) {
  const parser = sax.parser(true, { xmlns: true });
  const stack = [];
  let root;
  parser.onopentag = (tag) => {
    const node = {
      name: tag.local,
      attrs: Object.fromEntries(Object.values(tag.attributes).map((a) => [a.local, a.value])),
      children: [],
      text: "",
    };
    if (stack.length) stack.at(-1).children.push(node);
    else root = node;
    stack.push(node);
  };
  parser.ontext = (text) => {
    stack.at(-1).text += text;
  };
  parser.onclosetag = () => {
    stack.pop();
  };
  parser.write(xml).close();
  return root;
}
const child = (n, name) => n.children.find((c) => c.name === name);
const all = (n, name) => n.children.flatMap((c) => (c.name === name ? [c] : all(c, name)));
const labels = (row) => all(row, "t").map((t) => t.text);
const statuses = ["new", "viewed", "saved", "applied", "interview", "offer", "rejected"];
const jobs = statuses.map((status, i) => ({
  id: `test-${i}`,
  title: `Analyst ${i}`,
  company: "Example",
  market: "SG",
  employmentType: "internship",
  sourceId: "sg-linkedin",
  status,
  url: `https://example.test/jobs/${i}`,
  fitLevel: ["strong", "adjacent", "broad"][i % 3],
  shortlist: {
    listed: true,
    rank: i + 1,
    points: 10,
    why: ["start_fits", "early_title", "fresh", "specific", "several_roles"],
  },
}));

test("R21 workbook presentation has bounded rows, readable columns and valid ordered XML parts", async () => {
  const zip = await JSZip.loadAsync(await jobsToXlsx({ jobs, approvedRoles: ["Analyst"] }));
  const parts = new Map();
  for (const [name, file] of Object.entries(zip.files))
    if (!file.dir && /\.(xml|rels)$/.test(name)) parts.set(name, tree(await file.async("string")));
  const styles = parts.get("xl/styles.xml");
  for (const collection of styles.children)
    assert.equal(Number(collection.attrs.count), collection.children.length, collection.name);
  for (const font of child(styles, "fonts").children) {
    assert.equal(child(font, "name").attrs.val, "微软雅黑");
    assert.equal(child(font, "charset").attrs.val, "134");
  }
  assert.ok(all(styles, "alignment").every((n) => !n.attrs.wrapText || n.attrs.wrapText === "0"));
  const formats = child(styles, "cellXfs").children;
  const fonts = child(styles, "fonts").children;
  const dxfs = child(styles, "dxfs").children;
  assert.equal(dxfs.length, 11);
  const fills = child(styles, "fills").children;
  const borders = child(styles, "borders").children;
  const order = [
    "sheetPr",
    "dimension",
    "sheetViews",
    "sheetFormatPr",
    "cols",
    "sheetData",
    "autoFilter",
    "mergeCells",
    "conditionalFormatting",
    "dataValidations",
    "hyperlinks",
  ];
  for (const entry of all(parts.get("xl/workbook.xml"), "sheet")) {
    const sheet = parts.get(`xl/worksheets/sheet${entry.attrs.sheetId}.xml`);
    const main = /^(投递清单|全部)/u.test(entry.attrs.name);
    const shortlist = entry.attrs.name.startsWith("投递清单");
    const rows = child(sheet, "sheetData").children;
    const indexes = sheet.children.map((c) => {
      assert.ok(order.includes(c.name));
      return order.indexOf(c.name);
    });
    assert.deepEqual(
      indexes,
      [...indexes].sort((a, b) => a - b),
    );
    for (const row of rows) {
      assert.equal(row.attrs.ht, row.attrs.r === "2" ? "26" : "22");
      assert.equal(row.attrs.customHeight, "1");
      for (const cell of row.children) {
        const format = formats[Number(cell.attrs.s)];
        assert.ok(format);
        assert.equal(child(format, "alignment").attrs.vertical, "center");
        assert.equal(
          child(fonts[Number(format.attrs.fontId)], "sz").attrs.val,
          row.attrs.r === "1" || labels({ children: [cell] }).some((s) => s.includes("开始时间 +3"))
            ? "9"
            : "10",
        );
        if (main && Number(row.attrs.r) > 2) {
          const bottom = child(borders[Number(format.attrs.borderId)], "bottom");
          assert.equal(bottom.attrs.style, "thin");
          assert.equal(child(bottom, "color").attrs.rgb, "FFE5E7EB");
        }
      }
    }
    const view = all(sheet, "sheetView")[0];
    const pane = child(view, "pane");
    assert.equal(pane.attrs.ySplit, "2");
    assert.ok(
      all(view, "selection").some((s) => s.attrs.activeCell === "A3" && s.attrs.sqref === "A3"),
    );
    const header = labels(rows[1]);
    assert.ok(!header.includes("投递状态"));
    const format = formats[Number(rows[1].children[0].attrs.s)];
    assert.equal(all(fills[Number(format.attrs.fillId)], "fgColor")[0].attrs.rgb, "FFEEF2F1");
    assert.equal(child(fonts[Number(format.attrs.fontId)], "color").attrs.rgb, "FF1F2937");
    assert.ok(child(fonts[Number(format.attrs.fontId)], "b"));
    const bottom = child(borders[Number(format.attrs.borderId)], "bottom");
    assert.equal(bottom.attrs.style, "medium");
    assert.equal(child(bottom, "color").attrs.rgb, "FF94A3B8");
    const cols = child(sheet, "cols").children;
    if (main) {
      assert.equal(view.attrs.showGridLines, "0");
      assert.equal(cols.at(-1).attrs.hidden, "1");
      assert.equal(header.at(-1), "编号");
      assert.deepEqual(
        cols.map((c) => Number(c.attrs.width)),
        shortlist ? [6, 60, 26, 15, 10, 11, 6, 46, 12] : [60, 26, 15, 10, 11, 9, 10, 12],
      );
      assert.equal(pane.attrs.xSplit, shortlist ? "2" : "1");
      assert.equal(pane.attrs.topLeftCell, shortlist ? "C3" : "B3");
      assert.equal(all(sheet, "tabColor")[0].attrs.rgb, shortlist ? "FF0F766E" : "FF64748B");
      assert.equal(all(sheet, "mergeCell")[0].attrs.ref, shortlist ? "A1:H1" : "A1:G1");
      if (rows.length > 2) {
        const rules = all(sheet, "cfRule");
        assert.deepEqual(
          rules.slice(0, 7).map((r) => child(r, "formula").text),
          ['"新职位"', '"已查看"', '"已收藏"', '"已投递"', '"面试中"', '"已获 Offer"', '"未通过"'],
        );
        rules.slice(0, 7).forEach((r) => {
          assert.equal(r.attrs.type, "cellIs");
          assert.equal(r.attrs.operator, "equal");
          assert.ok(Number(r.attrs.priority) < Number(rules.at(-1).attrs.priority));
        });
        assert.equal(child(rules.at(-1), "formula").text, "MOD(ROW(),2)=0");
        assert.equal(
          sheet.children.filter((n) => n.name === "conditionalFormatting").at(-1).attrs.sqref,
          shortlist ? "A3:H9" : "A3:G9",
        );
      } else assert.equal(all(sheet, "cfRule").length, 0);
    } else {
      assert.notEqual(view.attrs.showGridLines, "0");
      assert.ok(cols.every((c) => c.attrs.hidden !== "1"));
      assert.equal(all(sheet, "tabColor").length, 0);
      assert.equal(all(sheet, "cfRule").length, 0);
    }
  }
  const first = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(first, /开始时间 \+3 · 实习\/初级 \+2 · 7 天内 \+2 · 标题对口 \+2 · 多个岗位 \+1/);
  assert.match(
    first,
    /离线副本 · 导出于 \d{4}-\d{2}-\d{2} · 在这里改的状态，要在 App 里“导入”这个文件才会同步（按链接合并去重）/,
  );
  const expected = [
    ["FF6B7280", null, false],
    ["FF1D4ED8", "FFEFF6FF", false],
    ["FFB45309", "FFFFFBEB", false],
    ["FF047857", "FFECFDF5", true],
    ["FF6D28D9", "FFF5F3FF", true],
    ["FFFFFFFF", "FF059669", true],
    ["FF9CA3AF", "FFF3F4F6", false],
  ];
  expected.forEach(([color, fill, bold], i) => {
    assert.equal(child(child(dxfs[i], "font"), "color").attrs.rgb, color);
    assert.equal(all(dxfs[i], "fgColor")[0]?.attrs.rgb ?? null, fill);
    assert.equal(Boolean(child(child(dxfs[i], "font"), "b")), bold);
  });
  assert.equal(all(dxfs.at(-1), "fgColor")[0].attrs.rgb, "FFF8FAFC");
});

test("R21 short, previous long and early bilingual headers preserve records and editable status", async () => {
  const bytes = await jobsToXlsx({ jobs, approvedRoles: ["Analyst"] });
  const aliases = [
    {
      投递链接: "链接",
      投递状态: "状态",
      "发布日期（约）": "发布日期",
      "记录编号（导入时用来对应，请不要改）": "编号",
      记录编号: "编号",
    },
    {
      链接: "投递链接",
      状态: "投递状态",
      发布日期: "发布日期（约）",
      编号: "记录编号（导入时用来对应，请不要改）",
    },
    {
      职位: "Title / 职位",
      公司: "Company / 公司",
      链接: "Apply URL / 投递链接",
      状态: "Status / 投递状态",
      发布日期: "Date / 发布日期（约）",
      编号: "Record ID / 记录编号",
    },
  ];
  for (const mapping of aliases) {
    const zip = await JSZip.loadAsync(bytes);
    for (const [part, file] of Object.entries(zip.files)) {
      if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(part)) continue;
      let xml = await file.async("string");
      xml = xml.replace(
        /(<t[^>]*>)([^<]*)(<\/t>)/g,
        (_, a, text, b) => `${a}${mapping[text] ?? text}${b}`,
      );
      zip.file(part, xml);
    }
    const read = await readJobsXlsx(await zip.generateAsync({ type: "nodebuffer" }));
    assert.equal(read.records.length, 7);
    assert.deepEqual(read.unreadSheets, []);
    assert.deepEqual(read.approvedRoles, ["Analyst"]);
    for (const job of jobs) {
      const record = read.records.find((r) => r.id === job.id);
      assert.equal(record.title, job.title);
      assert.equal(record.url, job.url);
      assert.equal(record.status, job.status);
    }
  }
});
