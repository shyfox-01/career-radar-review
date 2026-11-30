import JSZip from "jszip";
import { jobTypeView } from "./job-type-view.js";
import { postedAgeDays, postedCalendarDate, localCalendarDate } from "./job-timing.js";
import { getSourceById } from "../sources/catalog.js";
import { inferJobMarket, knownMarket } from "./job-market.js";
import { xmlText } from "./xml-text.js";
import { jobPlace } from "./shortlist.js";
import { payText, placeText } from "../../public/job-visibility.js";
import {
  FIT_LABELS,
  JOB_STATUS_LABELS,
  JOB_TYPE_LABELS,
  MARKET_SHORT_LABELS,
  UNKNOWN_TYPE_LABEL,
} from "../../public/job-labels.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
// The roles travel with the file so a workspace without roles can rank what it imports.
export const ROLES_LINE = "已确认岗位（导入时使用，请不要改）：";
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
const xml = (value) =>
  xmlText(xmlText(value).slice(0, 32767))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const STATUS_LABELS = JOB_STATUS_LABELS;
const TYPES = JOB_TYPE_LABELS;
const MARKETS = MARKET_SHORT_LABELS;
const FIT = FIT_LABELS;
// Unknown diagnostic codes stay out of cells.
const NOTES = {
  title_role_evidence: "职位名称与岗位相符",
  description_skill_evidence: "职位描述提到相关技能",
  adjacent_role_evidence: "相关岗位",
  limited_role_evidence: "直接依据较少",
  source_company_normalized: "公司名已按网站原文整理",
  source_company_unresolved: "网站未给出可用的公司名",
  critical_field_missing: "关键职位字段无法读取",
};
const SHORTLIST_NOTES = {
  start_fits: "开始时间 +3",
  early_title: "实习/初级 +2",
  fresh: "7 天内 +2",
  recent: "14 天内 +1",
  specific: "标题对口 +2",
  several_roles: "多个岗位 +1",
  preferred_company: "关注的公司 +3",
  same_family: "同方向补充",
};
const STOP_REASONS = {
  running: "正在读取",
  last_page: "已到末页",
  end_of_results: "已到末页",
  page_limit: "达到本批上限，可继续",
  scroll_limit: "达到滚动上限，可继续",
  cancelled: "已暂停",
  pagination_unavailable: "下一页尚未确认",
  page_incomplete: "本页未加载完整",
  pagination_loop: "页面重复",
  sign_in_required: "需要登录",
  challenge_required: "需要安全验证",
  authentication_unknown: "需要确认登录状态",
  job_results_not_ready: "网站暂未显示职位",
  results_stopped: "网站不再给出更多结果",
  not_started: "尚未开始",
  not_verified: "未核实",
  provider_results_unverified: "AI 已筛选",
  provider_search_failed: "AI 不可用",
  provider_source_unsupported: "AI 无法搜索该来源",
  applicant_not_eligible: "身份不符，已跳过",
  local_model_failed: "本地模型出错",
  source_api_unreachable: "网站无法连接",
  source_api_failed: "网站搜索失败",
  source_run_failed: "搜索中断",
  ai_limit_reached: "已到 AI 用量上限",
  ai_stopped: "AI 已停止",
  ai_quota_exhausted: "AI 额度已用完",
  ai_auth_failed: "AI 未登录或密钥无效",
  ai_failed: "AI 调用失败",
  ai_bad_output: "AI 返回格式错误",
};
const notes = (codes, labels = NOTES, separator = "；") =>
  (codes ?? []).map((code) => own(labels, code) ?? "待确认").join(separator);
const ID_HEADER = "编号";
const sourceName = (job) => getSourceById(job.sourceId ?? job.source)?.name ?? job.source ?? "";
const siteName = (id) => getSourceById(id)?.name.replace(/ Jobs$/, "") ?? "";
const link = (job) => {
  try {
    const url = new URL(job.url);
    if (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.href.length <= 2079
    ) {
      const name = siteName(job.sourceId ?? job.source);
      return { text: name ? `在 ${name} 打开` : "打开", url: url.href };
    }
  } catch {}
  return "无可用链接";
};
function column(index) {
  let name = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
function workbookStyles() {
  const font = (size, color, extras = "") =>
    `<font>${extras}<sz val="${size}"/><color rgb="${color}"/><name val="微软雅黑"/><charset val="134"/></font>`;
  const fill = (color) =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`;
  const border = (style, color) =>
    `<border><left/><right/><top/>${style ? `<bottom style="${style}"><color rgb="${color}"/></bottom>` : "<bottom/>"}<diagonal/></border>`;
  const fonts = [
    font(10, "FF1F2937"),
    font(10, "FF1F2937", "<b/>"),
    font(10, "FF0563C1", "<u/>"),
    font(10, "FF6B7280"),
    font(9, "FF6B7280"),
    font(10, "FF111827"),
  ];
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    fill("FFEEF2F1"),
    fill("FFF8FAFC"),
  ];
  const borders = [border(), border("thin", "FFE5E7EB"), border("medium", "FF94A3B8")];
  // The second set omits body borders on auxiliary sheets, where gridlines stay visible.
  const base = [
    [0, 0, 1],
    [1, 2, 2],
    [0, 0, 1, "center"],
    [2, 0, 1],
    [4, 3, 0],
    [3, 0, 1],
    [4, 0, 1],
    [3, 0, 1, "center"],
    [0, 0, 1, "center"],
    [5, 0, 1],
  ];
  const formats = [
    ...base,
    ...base.map(([font, fill, , horizontal]) => [font, fill, 0, horizontal]),
  ].map(
    ([fontId, fillId, borderId, horizontal]) =>
      `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${horizontal ? ` horizontal="${horizontal}"` : ""}/></xf>`,
  );
  // A conditional format's solid fill takes its colour from bgColor; Excel paints the
  // cell black when only fgColor is set. Both are set so other spreadsheet apps agree.
  const conditionalFill = (color) =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor rgb="${color}"/></patternFill></fill>`;
  const differential = (color, background, bold = false) =>
    `<dxf><font>${bold ? "<b/>" : ""}<color rgb="${color}"/></font>${background ? conditionalFill(background) : ""}</dxf>`;
  const dxfs = [
    differential("FF6B7280"),
    differential("FF1D4ED8", "FFEFF6FF"),
    differential("FFB45309", "FFFFFBEB"),
    differential("FF047857", "FFECFDF5", true),
    differential("FF6D28D9", "FFF5F3FF", true),
    differential("FFFFFFFF", "FF059669", true),
    differential("FF9CA3AF", "FFF3F4F6"),
    differential("FF0F766E", null, true),
    differential("FF374151"),
    differential("FF9CA3AF"),
    `<dxf>${conditionalFill("FFF8FAFC")}</dxf>`,
  ];
  const collection = (name, values) =>
    `<${name} count="${values.length}">${values.join("")}</${name}>`;
  return `<?xml version="1.0"?><styleSheet xmlns="${ns}">${collection("fonts", fonts)}${collection("fills", fills)}${collection("borders", borders)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${collection("cellXfs", formats)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${collection("dxfs", dxfs)}</styleSheet>`;
}
function sheet({ rows, widths, main = false, tabColor }) {
  const headerRow = 2;
  const headers = rows[1];
  const links = [];
  const idCol = headers.indexOf(ID_HEADER);
  const lastVisible = column(widths.length - (main ? 2 : 1));
  const frozenColumns = Math.max(0, headers.indexOf("职位") + 1);
  const dataStyle = (header) => {
    if (header === ID_HEADER) return 5;
    if (header === "分数说明") return 6;
    if (["排名", "发布日期"].includes(header)) return 7;
    if (["状态", "清单排名", "分数"].includes(header)) return 2;
    if (header === "职位") return 9;
    return 0;
  };
  const cells = rows
    .map(
      (row, r) =>
        `<row r="${r + 1}" ht="${r === 1 ? 26 : 22}" customHeight="1">${row
          .map((value, c) => {
            const ref = `${column(c)}${r + 1}`;
            let style = dataStyle(headers[c]);
            if (value && typeof value === "object") {
              links.push({ ref, url: value.url });
              style = 3;
              value = value.text;
            }
            if (!main) style += 10;
            if (r === 0) style = 4;
            if (r === 1) style = 1;
            // Explicit inline strings keep =, +, -, @ literal, without altering round-trip values.
            return typeof value === "number" && Number.isFinite(value)
              ? `<c r="${ref}" s="${style}"><v>${value}</v></c>`
              : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
          })
          .join("")}</row>`,
    )
    .join("");
  const statusCol = headers.indexOf("状态");
  const fitCol = headers.indexOf("匹配");
  const hasData = rows.length > headerRow;
  let priority = 0;
  const equalRules = (col, labels, offset) =>
    `<conditionalFormatting sqref="${column(col)}3:${column(col)}${rows.length}">${labels.map((label, i) => `<cfRule type="cellIs" dxfId="${offset + i}" priority="${++priority}" operator="equal"><formula>${xml(`"${label}"`)}</formula></cfRule>`).join("")}</conditionalFormatting>`;
  // Status fills win over striping; font-only rules still inherit the stripe underneath.
  const formatting =
    main && hasData
      ? `${equalRules(statusCol, Object.values(STATUS_LABELS), 0)}${fitCol >= 0 ? equalRules(fitCol, Object.values(FIT), 7) : ""}<conditionalFormatting sqref="A3:${lastVisible}${rows.length}"><cfRule type="expression" dxfId="10" priority="${++priority}"><formula>MOD(ROW(),2)=0</formula></cfRule></conditionalFormatting>`
      : "";
  return {
    xml: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${tabColor ? `<sheetPr><tabColor rgb="${tabColor}"/></sheetPr>` : ""}<dimension ref="A1:${column(widths.length - 1)}${rows.length}"/><sheetViews><sheetView workbookViewId="0" showGridLines="${main ? 0 : 1}"><pane ${frozenColumns ? `xSplit="${frozenColumns}" ` : ""}ySplit="2" topLeftCell="${column(frozenColumns)}3" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A3" sqref="A3"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="22"/><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${main && i === idCol ? ' hidden="1"' : ""}/>`).join("")}</cols><sheetData>${cells}</sheetData><autoFilter ref="A2:${column(widths.length - 1)}${rows.length}"/><mergeCells count="1"><mergeCell ref="A1:${lastVisible}1"/></mergeCells>${formatting}${statusCol >= 0 && hasData ? `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="请选择投递状态" error="请使用下拉列表中的状态" sqref="${column(statusCol)}3:${column(statusCol)}${rows.length}"><formula1>"${Object.values(STATUS_LABELS).join(",")}"</formula1></dataValidation></dataValidations>` : ""}${links.length ? `<hyperlinks>${links.map((l, i) => `<hyperlink ref="${l.ref}" r:id="link${i + 1}"/>`).join("")}</hyperlinks>` : ""}</worksheet>`,
    rels: links.length
      ? `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${links.map((l, i) => `<Relationship Id="link${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(l.url)}" TargetMode="External"/>`).join("")}</Relationships>`
      : null,
  };
}
export async function jobsToXlsx(workspace, { now = new Date() } = {}) {
  const date = new Date(now);
  const jobs = workspace.jobs ?? [];
  const views = new Map(jobs.map((j) => [j, jobTypeView(j, workspace.searchPlan ?? [])]));
  const tabType = (j) => (j.displayType === undefined ? views.get(j).type : j.displayType);
  const typeEvidence = (j) =>
    ({
      listing: "招聘信息标注",
      search: "仅依据搜索条件，请自行确认",
      mixed_search: "实习和全职搜索中都有该职位，请自行确认",
    })[views.get(j).basis] ?? "未标注";
  const postedDate = (j) => postedCalendarDate(j, date);
  const fitOrder = { strong: 0, adjacent: 1, broad: 2 };
  const ordered = (list) =>
    [...list].sort(
      (a, b) =>
        (own(fitOrder, a.fitLevel) ?? 9) - (own(fitOrder, b.fitLevel) ?? 9) ||
        (b.shortlistPoints ?? b.shortlist?.points ?? 0) -
          (a.shortlistPoints ?? a.shortlist?.points ?? 0) ||
        (postedAgeDays(a, date) ?? Infinity) - (postedAgeDays(b, date) ?? Infinity),
    );
  const notice = `离线副本 · 导出于 ${localCalendarDate(date)} · 在这里改的状态，要在 App 里“导入”这个文件才会同步（按链接合并去重）`;
  const inferred = new Map(jobs.map((j) => [j, inferJobMarket(j, workspace.searchPlan ?? [])]));
  const known = [...new Set([...inferred.values()].filter(Boolean))];
  const marketOf = (j) =>
    inferred.get(j) || (known.length === 1 ? known[0] : knownMarket(j.market));
  const markets = [...new Set(jobs.map(marketOf))];
  if (!markets.length) markets.push("");
  const multiple = known.length > 1;
  const sheets = [];
  const grouped = (
    name,
    list,
    headers,
    widths,
    values,
    { main = false, omitEmpty = false, noticeRow = null } = {},
  ) => {
    for (const market of markets) {
      const entries = list.filter((j) => marketOf(j) === market);
      if (omitEmpty && !entries.length) continue;
      const parts = name.split("·");
      if (multiple) parts.splice(1, 0, own(MARKETS, market) ?? "地区待确认");
      sheets.push({
        name: parts
          .join("·")
          .replace(/[\[\]:*?/\\]/g, "")
          .slice(0, 31),
        rows: [[noticeRow ?? notice], headers, ...entries.map(values)],
        widths,
        main,
        tabColor: name.startsWith("投递清单")
          ? "FF0F766E"
          : name.startsWith("全部")
            ? "FF64748B"
            : null,
      });
    }
  };
  const status = (j) => own(STATUS_LABELS, j.status) ?? STATUS_LABELS.new;
  const ranked = [...jobs]
    .filter((j) => j.shortlist?.listed)
    .sort((a, b) => a.shortlist.rank - b.shortlist.rank);
  for (const type of [...Object.keys(TYPES), null])
    grouped(
      `投递清单·${own(TYPES, type) ?? "类型待确认"}`,
      ranked.filter((j) => (tabType(j) || null) === type),
      ["排名", "职位", "公司", "链接", "状态", "发布日期", "分数", "分数说明", ID_HEADER],
      [6, 60, 26, 15, 10, 11, 6, 46, 12],
      (j) => [
        j.shortlist.rank,
        j.title,
        j.company,
        link(j),
        status(j),
        postedDate(j),
        j.shortlist.points,
        notes(j.shortlist.why, SHORTLIST_NOTES, " · "),
        j.id,
      ],
      { main: true, omitEmpty: true },
    );
  const recommended = ordered(jobs.filter((j) => j.reviewStatus !== "needs_review"));
  for (const type of Object.keys(TYPES))
    grouped(
      `全部·${TYPES[type]}`,
      recommended.filter((j) => tabType(j) === type),
      ["职位", "公司", "链接", "状态", "发布日期", "匹配", "清单排名", ID_HEADER],
      [60, 26, 15, 10, 11, 9, 10, 12],
      (j) => [
        j.title,
        j.company,
        link(j),
        status(j),
        postedDate(j),
        own(FIT, j.fitLevel) ?? "",
        j.shortlist?.listed ? `第 ${j.shortlist.rank} 名` : "",
        j.id,
      ],
      { main: true, omitEmpty: multiple || type === "part_time" },
    );
  const detailHeaders = [
    ID_HEADER,
    "职位",
    "公司",
    "地点",
    "城市",
    "工资",
    "类型",
    "类型依据",
    "来源",
    "链接地址",
    "发布时间（原文）",
    "时长",
    "核验状态",
    "匹配",
    "匹配依据",
    "AI 匹配理由",
    "AI 欠缺条件",
    "数据提示",
    "原始公司字段",
  ];
  const detailWidths = [12, 60, 26, 24, 14, 18, 12, 34, 24, 62, 24, 20, 18, 9, 32, 40, 40, 32, 38];
  // The same city and pay the list shows, read by the list's own helper (the sheet's market
  // fallback above only groups rows).
  const city = (j) =>
    placeText({ location: j.location, ...jobPlace(j, workspace.searchPlan ?? []) });
  const detail = (j) => [
    j.id,
    j.title,
    j.company,
    j.location,
    city(j),
    payText(j.salary),
    own(TYPES, tabType(j)) ?? UNKNOWN_TYPE_LABEL,
    typeEvidence(j),
    sourceName(j),
    j.url,
    j.postedText ?? j.postedAt,
    j.duration ?? j.internshipDuration,
    j.verification === "source_checked" ? "来源已核验" : "来源待核验",
    own(FIT, j.fitLevel) ?? "",
    notes(j.fitReasons),
    (j.matchReasons ?? []).join("；"),
    (j.missingRequirements ?? []).join("；"),
    notes(j.dataWarnings),
    j.rawCompany ?? j.company,
  ];
  // Review/type tabs retain diagnostics and editable status for records outside the main tabs.
  const address = detailHeaders.indexOf("链接地址");
  const auxiliaryHeaders = [...detailHeaders.slice(1), "状态", "发布日期", ID_HEADER];
  auxiliaryHeaders[address - 1] = "链接";
  const auxiliaryWidths = [...detailWidths.slice(1), 10, 11, 12];
  auxiliaryWidths[address - 1] = 15;
  const auxiliary = (j) => [
    ...detail(j).slice(1, address),
    link(j),
    ...detail(j).slice(address + 1),
    status(j),
    postedDate(j),
    j.id,
  ];
  grouped(
    "待复核",
    ordered(jobs.filter((j) => j.reviewStatus === "needs_review")),
    [...auxiliaryHeaders.slice(0, -1), "复核原因", ID_HEADER],
    [...auxiliaryWidths.slice(0, -1), 52, 12],
    (j) => [...auxiliary(j).slice(0, -1), notes(j.reviewReasons), j.id],
  );
  grouped(
    "类型待确认",
    recommended.filter((j) => !tabType(j)),
    auxiliaryHeaders,
    auxiliaryWidths,
    auxiliary,
  );
  const tasks = [
    ...new Set([
      ...(workspace.searchPlan ?? []).map((t) => t.id),
      ...Object.keys(workspace.sourceCheckpoints ?? {}),
    ]),
  ].map((id, i) => {
    const task = workspace.searchPlan?.find((t) => t.id === id);
    return { id, task, number: i + 1, market: task?.market ?? markets[0] };
  });
  for (const task of tasks) if (!markets.includes(task.market)) task.market = markets[0];
  const multiPlan =
    new Set((workspace.searchPlan ?? []).map((t) => knownMarket(t.market)).filter(Boolean)).size >
    1;
  const roles = workspace.approvedRoles?.length
    ? workspace.approvedRoles
    : (workspace.profile?.roleTitles ?? []);
  grouped(
    "搜索覆盖",
    tasks,
    ["搜索任务", "已读页数", "去重职位数", "是否完成", "停止原因", "继续位置"],
    [55, 18, 22, 35, 30, 70],
    ({ id, task, number }) => {
      const checkpoint = workspace.sourceCheckpoints?.[id] ?? {};
      const failure = workspace.lastSourceAdapterRun?.failedTasks?.find((f) => f.taskId === id);
      return [
        task
          ? [
              siteName(task.sourceId) || task.provider,
              multiPlan ? MARKETS[knownMarket(task.market)] : null,
              task.roleTitle,
              own(TYPES, task.employmentType),
            ]
              .filter(Boolean)
              .join(" · ")
          : `搜索任务 ${number}`,
        checkpoint.pagesRead ?? 0,
        checkpoint.uniqueJobs ?? 0,
        checkpoint.complete ? "已到末页" : "未完成或未核实",
        own(STOP_REASONS, failure?.code ?? checkpoint.stopReason ?? "not_verified") ?? "待确认",
        checkpoint.nextUrl ?? task?.searchUrl,
      ];
    },
    { noticeRow: `${ROLES_LINE}${JSON.stringify(roles)}` },
  );
  grouped("详细信息", jobs, [...detailHeaders, "地区"], [...detailWidths, 12], (j) => [
    ...detail(j),
    MARKETS[marketOf(j)] ?? "地区待确认",
  ]);
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file("xl/styles.xml", workbookStyles());
  sheets.forEach((s, i) => {
    const output = sheet(s);
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, output.xml);
    if (output.rels) zip.file(`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, output.rels);
  });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
