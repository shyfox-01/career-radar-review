import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connectDify, createStore, listJobs, screenBatch, simulateWorkflow } from "./screening.js";
import { demo } from "./sample.js";
import {
  canScreen,
  configure,
  createScans,
  isScreening,
  readNext,
  screenSaved,
  waitForScreening,
} from "./scan.js";
import { exportJobs, scanLabels } from "./excel.js";
import { hasReader, sourceById, sources } from "./sources.js";
import { mergeAcrossSources, rankJobs } from "./ranking.js";
import { applicationRoutes } from "./applications/routes.js";

const root = new URL("../.data/", import.meta.url);
const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const labels = { keep: "匹配", drop: "排除", pending: "待判断" };

function render(
  jobs,
  notice,
  { base, readSource, source, scan, directory, combined, query, view, applyEnabled } = {},
) {
  const live = Boolean(source);
  const title = source?.name ?? (combined ? "三地职位清单" : directory ? "招聘渠道" : "职位筛选");
  const visible =
    !combined || view === "all"
      ? jobs
      : jobs.filter((job) => (view === "shortlist" ? job.shortlist?.listed : job.status === view));
  const rows = visible
    .map(
      (
        job,
      ) => `<tr><td><strong>${escape(job.title)}</strong><small>${escape(job.company)}</small></td>
    <td>${job.shortlist?.rank ?? ""}</td><td><span class="${job.status}">${labels[job.status]}</span></td><td>${escape(job.reason)}</td>
    <td><small>${escape(job.id)}</small><a href="${escape(job.url)}" rel="noreferrer">${escape(job.source)}</a></td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>Career Radar</title>
  <style>
    :root{font:16px "Segoe UI","Microsoft YaHei",sans-serif;color:#1c312c;background:#f1f7f4}
    body{max-width:980px;margin:3rem auto;padding:0 1.25rem} header{margin-bottom:1.5rem}
    h1{font-size:2.1rem;margin:0 0 .5rem} p,small{color:#4a625a} small{display:block;margin:.2rem 0}
    form{display:flex;gap:.7rem;flex-wrap:wrap;margin:1.1rem 0}
    button{font:inherit;background:#155743;color:white;border:1px solid #155743;border-radius:.45rem;padding:.55rem .85rem;cursor:pointer}
    button+button{background:white;color:#155743}.results{overflow:auto;background:white;border:1px solid #dce9e2;border-radius:.7rem}
    table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.8rem;border-bottom:1px solid #e3eee8}
    th{background:#e6f0eb}tr:last-child td{border-bottom:0}a{color:#155743}
    td span{white-space:nowrap}.keep{color:#065b43}.drop{color:#7b3338}.pending{color:#755000}.empty{padding:1rem}
  </style>
  <header><h1>${escape(title)}</h1><p>Career Radar · ${base ? "Dify 工作流" : "本机模式"}${scan ? ` · ${escape(scan.role)}` : ""}</p>
  ${readSource || applyEnabled ? `<nav>${readSource ? '<a href="/sources">招聘渠道</a> · <a href="/results">三地清单</a> · ' : ""}<a href="/">职位样例</a>${applyEnabled ? ' · <a href="/applications">申请助手</a>' : ""}</nav>` : ""}</header>
  ${
    live
      ? searchControls(source, scan, jobs, base, query)
      : directory || combined
        ? ""
        : `<form method="post" action="/run">
    <button>筛选十条样例</button>${base ? "" : '<button formaction="/run/failure">模拟模型失败</button>'}
  </form>`
  }
  ${notice ? `<p role="status">${escape(notice)}</p>` : ""}
  ${directory ?? ""}
  ${
    combined
      ? `<p><a href="/results/export.xlsx">导出三地 Excel</a></p>
    <nav aria-label="职位筛选">${Object.entries({ all: "全部", shortlist: "投递清单", ...labels })
      .map(
        ([value, label]) =>
          `<a href="/results?view=${value}"${view === value ? ' aria-current="page"' : ""}>${label}</a>`,
      )
      .join(" · ")}</nav>`
      : ""
  }
  ${
    directory
      ? ""
      : `
  <section class="results">${
    rows
      ? `<table><thead><tr><th>职位</th><th>排名</th><th>筛选结果</th><th>依据</th><th>来源</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<p class="empty">${live || combined ? "当前视图没有职位。" : "运行样例后，这里会显示职位与筛选结果。"}</p>`
  }</section>`
  }
  </html>`;
}

const sourcePath = (source) =>
  source.id === "sg-jobstreet" ? "/jobstreet" : `/sources/${source.id}`;

function sourceDirectory(scans) {
  return Object.entries({ SG: "新加坡", CN: "中国大陆", HK: "香港" })
    .map(
      ([market, label]) =>
        `<h2>${label}</h2><ul>${sources
          .filter((source) => source.market === market)
          .map(
            (source) =>
              `<li><a href="${sourcePath(source)}">${escape(source.name)}</a> · ${escape(scanLabels[scans.get(source.id)?.status] ?? (hasReader(source) ? "未开始" : "手动搜索"))}</li>`,
          )
          .join("")}</ul>`,
    )
    .join("");
}

function searchControls(source, scan, jobs, base, query) {
  const path = sourcePath(source);
  const openSite = `<a href="${escape(source.searchUrl(scan?.role ?? query ?? ""))}">打开原站</a>`;
  if (!hasReader(source))
    return `<form method="get" action="${path}">
    <label>岗位 <input name="role" value="${escape(query ?? "")}" maxlength="80"></label><button>更新搜索链接</button>
    </form><p>${openSite}</p>`;
  if (!scan)
    return `<form method="post" action="${path}">
    <label>岗位 <input name="role" value="${source.market === "CN" ? "数据分析" : "Data Analyst"}" required maxlength="80"></label>
    <label>已脱敏简历 <textarea name="resume" maxlength="4000" rows="3" ${base ? "required" : ""}></textarea></label>
    ${source.id === "sg-mcf" ? '<label>新加坡身份 <select name="eligibility" required><option value="">请选择</option><option value="citizen">公民</option><option value="pr">永久居民</option></select></label>' : ""}
    <button>读取第 1 页</button>
  </form><p>${openSite}</p>`;
  const pendingCount = jobs.filter(canScreen).length;
  const waiting = jobs.filter(({ reason }) => reason === "等候筛选").length;
  return `<p>${escape(scanLabels[scan.status])} · 已确认读取 ${scan.pages} 页 · ${jobs.length} 条职位</p>
  ${isScreening(scan.workspace) ? `<p role="status">后台筛选中，还有 ${waiting} 条等候筛选。可以继续读取下一页。</p>` : ""}
  <form method="post" action="${path}">
    ${scan.next ? `<button>${scan.status === "more" ? "读取下一页" : "重试当前页"}</button>` : ""}
    ${base && pendingCount ? `<button formaction="${path}/screen">筛选待判断职位（${pendingCount}）</button>` : ""}
  </form><p><a href="${path}/export.xlsx">导出 Excel</a> · ${openSite}</p>`;
}

async function readForm(request) {
  let data = "";
  for await (const chunk of request.setEncoding("utf8")) {
    data += chunk;
    if (data.length > 60000) throw new Error("表单超过大小上限。");
  }
  return new URLSearchParams(data);
}

export function startWorkbench({ readSource, readFixture } = {}) {
  mkdirSync(root, { recursive: true });
  const base = process.env.DIFY_BASE_URL;
  const key = process.env.DIFY_APP_KEY;
  if (Boolean(base) !== Boolean(key))
    throw new Error("Set DIFY_BASE_URL and DIFY_APP_KEY together");
  const run = base ? connectDify(base, key) : simulateWorkflow;
  const db = createStore(fileURLToPath(new URL(base ? "dify.sqlite" : "demo.sqlite", root)));
  const workspace = process.env.CAREER_RADAR_DIFY_WORKSPACE || demo.workspace_ref;
  if (!/^[a-z0-9_-]{1,48}$/u.test(workspace)) throw new Error("Invalid workspace name");
  const applyBase = process.env.DIFY_APPLY_BASE_URL;
  const applyKey = process.env.DIFY_APPLY_APP_KEY;
  if (readFixture && Boolean(applyBase) !== Boolean(applyKey))
    throw new Error("Set both Dify application settings");
  if (
    readFixture &&
    applyBase &&
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(applyBase).hostname)
  ) {
    throw new Error("The simulation uses a local Dify endpoint");
  }
  const handleApplication = readFixture
    ? applicationRoutes({
        db,
        workspace,
        readFixture,
        readForm,
        escape,
        run: applyBase ? connectDify(applyBase, applyKey) : null,
      })
    : null;
  const workspaceFor = (source) =>
    `${workspace}-${source.id === "sg-jobstreet" ? "jobstreet" : source.id}`;
  const scans = createScans(db);
  const port = Number(process.env.CAREER_RADAR_DIFY_PORT || 4328);
  const origin = `http://127.0.0.1:${port}`;
  let pending = false;
  const server = createServer(async (request, response) => {
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    );
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (
      request.headers.host !== `127.0.0.1:${port}` ||
      (request.headers.origin && request.headers.origin !== origin)
    ) {
      response.writeHead(403).end();
      return;
    }
    let notice;
    let url;
    try {
      url = new URL(request.url, origin);
      if (url.origin !== origin) throw new Error("Unexpected request origin");
    } catch {
      response.writeHead(400).end();
      return;
    }
    const path = url.pathname;
    if (handleApplication && (await handleApplication(request, response, path))) return;
    const matched = /^\/sources\/([a-z0-9-]+)(?:\/(screen|export\.xlsx))?$/u.exec(path);
    const jobstreet = /^\/jobstreet(?:\/(screen|export\.xlsx))?$/u.exec(path);
    const source = readSource && sourceById(jobstreet ? "sg-jobstreet" : matched?.[1]);
    const action = jobstreet?.[1] ?? matched?.[2];
    const liveWorkspace = source && workspaceFor(source);
    const combined = Boolean(readSource && ["/results", "/results/export.xlsx"].includes(path));
    const selectedView = url.searchParams.get("view");
    const view = ["all", "shortlist", "keep", "pending", "drop"].includes(selectedView)
      ? selectedView
      : "all";
    const directory = Boolean(readSource && path === "/sources");
    const scanFor = (entry) => {
      const task = scans.get(workspaceFor(entry));
      return task && { ...task, source: entry.name, market: entry.market };
    };
    const readResults = () => {
      const selected = source ? [source] : sources;
      const tasks = selected.map(scanFor).filter(Boolean);
      const jobs = selected.flatMap((entry) =>
        listJobs(db, workspaceFor(entry)).map((job) => ({
          market: entry.market,
          sourceId: entry.id,
          ...job,
        })),
      );
      return {
        tasks,
        jobs: rankJobs(
          combined ? mergeAcrossSources(jobs) : jobs,
          tasks.map((task) => task.role),
        ),
      };
    };
    const failureDemo = !base && request.url === "/run/failure";
    if (
      request.method === "GET" &&
      ((source && action === "export.xlsx") || (path === "/results/export.xlsx" && combined))
    ) {
      try {
        const { jobs, tasks } = readResults();
        const workbook = await exportJobs(jobs, tasks);
        response
          .writeHead(200, {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="Career-Radar-${source?.id ?? "all-markets"}.xlsx"`,
          })
          .end(workbook);
      } catch {
        response.writeHead(500).end("Excel 导出失败");
      }
      return;
    }
    if (request.method === "POST" && source && hasReader(source) && action !== "export.xlsx") {
      if (pending) {
        request.resume();
        notice = "当前操作正在运行。";
      } else {
        pending = true;
        try {
          const form = await readForm(request);
          if (!scans.get(liveWorkspace)) {
            const resume = form.get("resume")?.trim() ?? "";
            if (resume.length > 4000 || (base && !resume))
              throw new Error("请提供最多 4,000 字的脱敏简历。");
            configure(
              db,
              liveWorkspace,
              form.get("role")?.trim() ?? "",
              resume,
              source.id,
              form.get("eligibility") ?? "",
            );
          }
          if (action === "screen") {
            await waitForScreening(liveWorkspace);
            const result = await screenSaved(db, liveWorkspace, base ? run : null);
            notice = result.workflowError
              ? "Dify 暂不可用，保留待判断。"
              : result.modelUnanswered
                ? `本轮送入筛选 ${result.processed} 条，模型未给出 ${result.modelUnanswered} 条结论，已保留待判断，可再次筛选。`
                : `本轮送入筛选 ${result.processed} 条。`;
          } else {
            await readNext(
              db,
              liveWorkspace,
              (_next, scan) => readSource(source, scan),
              base ? run : null,
              source.id,
              { background: true },
            );
          }
        } catch (error) {
          response.statusCode = 400;
          notice = error.message;
        } finally {
          pending = false;
        }
      }
      if (!notice) {
        response.writeHead(303, { Location: sourcePath(source) }).end();
        return;
      }
    } else if (request.method === "POST" && (request.url === "/run" || failureDemo)) {
      request.resume();
      if (pending) {
        notice = "正在筛选，请稍后刷新。";
      } else {
        pending = true;
        try {
          const batch = { ...demo, workspace_ref: failureDemo ? "failure-demo" : workspace };
          const result = await screenBatch(db, batch, run, failureDemo ? "failure" : "normal");
          notice = result.workflowError
            ? "工作流暂不可用，本批仍可复核或重试。"
            : result.modelUnanswered
              ? `本轮处理 ${result.processed} 个职位，模型未给出 ${result.modelUnanswered} 条结论，已保留待判断。`
              : result.processed
                ? `本轮处理 ${result.processed} 个唯一职位或待判断职位。`
                : "已有筛选结论。";
        } catch {
          response.statusCode = 500;
          notice = "本机清单写入失败。";
        } finally {
          pending = false;
        }
      }
    } else if (
      request.method !== "GET" ||
      (path !== "/" && !directory && !combined && (!source || action))
    ) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(
      render(
        source || combined
          ? readResults().jobs
          : directory
            ? []
            : listJobs(db, failureDemo ? "failure-demo" : workspace),
        notice,
        {
          base,
          readSource,
          source,
          combined,
          view,
          applyEnabled: Boolean(handleApplication),
          query: url.searchParams.get("role")?.slice(0, 80),
          directory: directory
            ? sourceDirectory(new Map(sources.map((entry) => [entry.id, scanFor(entry)])))
            : null,
          scan: source ? scanFor(source) : null,
        },
      ),
    );
  });

  server.once("close", () => db.close());
  server.listen(port, "127.0.0.1", () => console.log(origin));
  return { server, origin };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startWorkbench();
