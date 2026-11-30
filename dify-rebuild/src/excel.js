import JSZip from "jszip";

const xml = (value) =>
  String(value ?? "")
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const docRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkgRel = "http://schemas.openxmlformats.org/package/2006/relationships";
const relations = (body) => `<Relationships xmlns="${pkgRel}">${body}</Relationships>`;
const relation = (id, kind, target, external = "") =>
  `<Relationship Id="${id}" Type="${docRel}/${kind}" Target="${xml(target)}"${external}/>`;
const labels = { keep: "匹配", drop: "排除", pending: "待判断" };
export const scanLabels = {
  ready: "等待读取",
  more: "可继续",
  complete: "网站确认已完成",
  login_required: "请在来源窗口完成登录",
  verification_required: "请在来源窗口处理验证",
  unreadable: "本页暂时无法读取",
  end_unconfirmed: "尚无末页证据",
  partial_page: "本页部分读取，可继续",
  ineligible: "尚未确认申请资格",
};

function addSheet(zip, name, rows, links = []) {
  const body = rows
    .map(
      (row, i) =>
        `<row r="${i + 1}">${row
          .map((value, j) => {
            const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
            return Number.isFinite(value)
              ? `<c r="${ref}" t="n"><v>${value}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
          })
          .join("")}</row>`,
    )
    .join("");
  const anchors = links.map((_, i) => `<hyperlink ref="D${i + 2}" r:id="rId${i + 1}"/>`).join("");
  const path = `xl/worksheets/${name}.xml`;
  zip.file(
    path,
    `<worksheet xmlns="${sheetNs}" xmlns:r="${docRel}">
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols><col min="1" max="1" width="55" customWidth="1"/><col min="2" max="8" width="26" customWidth="1"/></cols>
    <sheetData>${body}</sheetData>${anchors ? `<hyperlinks>${anchors}</hyperlinks>` : ""}
  </worksheet>`,
  );
  if (links.length)
    zip.file(
      `xl/worksheets/_rels/${name}.xml.rels`,
      relations(
        links
          .map((url, i) => relation(`rId${i + 1}`, "hyperlink", url, ' TargetMode="External"'))
          .join(""),
      ),
    );
}

export function exportJobs(jobs, scan) {
  const coverage = Array.isArray(scan) ? scan : [scan].filter(Boolean);
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/jobs.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/worksheets/shortlist.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/worksheets/coverage.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  </Types>`,
  );
  zip.file("_rels/.rels", relations(relation("rId1", "officeDocument", "xl/workbook.xml")));
  zip.file(
    "xl/_rels/workbook.xml.rels",
    relations(
      relation("rId1", "worksheet", "worksheets/jobs.xml") +
        relation("rId2", "worksheet", "worksheets/coverage.xml") +
        relation("rId3", "worksheet", "worksheets/shortlist.xml"),
    ),
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="${sheetNs}" xmlns:r="${docRel}"><sheets>
    <sheet name="投递清单" sheetId="3" r:id="rId3"/><sheet name="职位" sheetId="1" r:id="rId1"/><sheet name="搜索覆盖" sheetId="2" r:id="rId2"/>
  </sheets></workbook>`,
  );
  for (const [name, entries] of [
    ["jobs", jobs],
    ["shortlist", jobs.filter((job) => job.shortlist?.listed)],
  ]) {
    addSheet(
      zip,
      name,
      [
        [
          "职位",
          "公司",
          "地点",
          "原帖",
          "筛选结果",
          "依据",
          "薪资",
          "类型",
          "排名",
          "地区",
          "来源",
        ],
        ...entries.map((job) => [
          job.title,
          job.company,
          job.location,
          job.url,
          labels[job.status],
          job.reason,
          job.salary,
          job.employment,
          job.shortlist?.rank,
          job.market,
          job.source,
        ]),
      ],
      entries.map(({ url }) => url),
    );
  }
  addSheet(zip, "coverage", [
    [
      "岗位",
      "状态",
      "已确认页数",
      "已读记录数",
      "继续位置",
      "来源",
      "地区",
      "停止原因",
      "登录状态",
    ],
    ...coverage.map((task) => {
      const evidence = JSON.parse(task.evidence ?? "{}");
      return [
        task.role,
        scanLabels[task.status],
        task.pages,
        task.slots,
        task.next,
        task.source,
        task.market,
        evidence.reason,
        evidence.capability?.authentication,
      ];
    }),
  ]);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
