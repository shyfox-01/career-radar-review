import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connectDify, createStore, listJobs, screenBatch, simulateWorkflow } from "./screening.js";
import { demo } from "./sample.js";
import {
  canScreen,
  configure,
  createScans,
  haltScreening,
  isScreening,
  readNext,
  screenSaved,
  screeningFailure,
  screeningHalt,
  waitForScreening,
} from "./scan.js";
import { exportJobs, scanLabels } from "./excel.js";
import { hasReader, sourceById, sources } from "./sources.js";
import { mergeAcrossSources, rankJobs } from "./ranking.js";
import { applicationRoutes } from "./applications/routes.js";
import { readNotes, writeNotes } from "./notes.js";
import { languageOf, languageSwitch, translator } from "./i18n.js";
import { planWith, runChannelAgent } from "./channel-agent.js";
import { readFileSync, existsSync } from "node:fs";
import {
  MCF_SOURCE,
  confirmWith,
  findOtherChannel,
  pickWith,
  readChannels,
  saveChannel,
} from "./channels.js";

const root = new URL("../.data/", import.meta.url);

// Shown until a retry succeeds: screening stopped, reading still saves pages.
function haltBanner(t, halt, waiting) {
  if (!halt) return "";
  const why = t(
    halt.reason === "dify"
      ? "Dify 工作流不可用"
      : "Dify 运行完成，但模型没有给出筛选结论（模型步骤失败或输出不完整）",
  );
  return `<p role="alert" class="halt">${escape(
    t(
      "筛选已停止：{why}。之后读取的页面照常保存，{waiting} 条职位等候筛选，不会被当成正常结果。检查 Dify 和模型后，点“筛选待判断职位”重试。",
      { why, waiting },
    ),
  )}</p>`;
}
// Some sites draw characters with a private-use font to deter scraping; those code points
// carry no text, so they are left out of what is shown.
const escape = (value) =>
  String(value)
    .replace(/[-]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const labels = { keep: "匹配", drop: "排除", pending: "待判断" };

function render(
  jobs,
  notice,
  {
    base,
    readSource,
    source,
    scan,
    directory,
    combined,
    query,
    view,
    applyEnabled,
    notesEnabled,
    channelsEnabled,
    lang = "en",
    back = "/",
  } = {},
) {
  const t = translator(lang);
  const live = Boolean(source);
  const title = source?.name ?? t(combined ? "三地职位清单" : directory ? "招聘渠道" : "职位筛选");
  const visible =
    !combined || view === "all"
      ? jobs
      : jobs.filter((job) =>
          view === "shortlist"
            ? job.shortlist?.listed
            : view === "mcf_only"
              ? job.sourceId === MCF_SOURCE &&
                ["mcf_only", "incomplete"].includes(job.channel?.state)
              : job.status === view,
        );
  // For MCF jobs: where else the same job can be applied for, or why not.
  const channel = (job) => {
    if (job.sourceId !== MCF_SOURCE || !job.channel) return "";
    const row = job.channel;
    if (row.state === "found")
      return `<small class="note">${escape(t("可在其他网站投递："))}<a href="${escape(row.channel_url)}" rel="noreferrer">${escape(row.channel_source)}</a></small>`;
    return `<small class="note">${escape(t(row.state === "mcf_only" ? "仅 MCF 可投" : "其他渠道未查完"))}</small>`;
  };
  const note = (job) =>
    job.note
      ? `<small class="note">${escape(t("AI 建议，仅供参考，不影响筛选："))}${escape(job.note.fit)}${
          job.note.gap ? `${escape(t("；差距："))}${escape(job.note.gap)}` : ""
        }</small>`
      : "";
  const rows = visible
    .map(
      (
        job,
      ) => `<tr><td><strong>${escape(job.title)}</strong><small>${escape(job.company)}</small></td>
    <td>${job.shortlist?.rank ?? ""}</td><td><span class="${job.status}">${t(labels[job.status])}</span></td><td>${escape(t(job.reason))}${note(job)}</td>
    <td><small>${escape(job.id)}</small><a href="${escape(job.url)}" rel="noreferrer">${escape(job.source)}</a>${channel(job)}</td></tr>`,
    )
    .join("");
  const nav = readSource
    ? `<a href="/sources">${t("招聘渠道")}</a> · <a href="/results">${t("三地清单")}</a> · `
    : "";
  return `<!doctype html><html lang="${lang === "en" ? "en" : "zh-CN"}"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>Career Radar</title>
  <style>
    :root{font:16px "Segoe UI","Microsoft YaHei",sans-serif;color:#1c312c;background:#f1f7f4}
    body{max-width:980px;margin:3rem auto;padding:0 1.25rem} header{margin-bottom:1.5rem}
    h1{font-size:2.1rem;margin:0 0 .5rem} p,small{color:#4a625a} small{display:block;margin:.2rem 0}
    form{display:flex;gap:.7rem;flex-wrap:wrap;margin:1.1rem 0}
    button{font:inherit;background:#155743;color:white;border:1px solid #155743;border-radius:.45rem;padding:.55rem .85rem;cursor:pointer}
    button+button{background:white;color:#155743}.results{overflow:auto;background:white;border:1px solid #dce9e2;border-radius:.7rem}
    .lang{float:right;margin:0}
    .note{display:block;color:#3d5a52;margin-top:.3rem}
    .halt{background:#fdecea;border:1px solid #e3a59d;border-radius:.5rem;padding:.6rem .8rem;color:#7a271a}
    table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.8rem;border-bottom:1px solid #e3eee8}
    th{background:#e6f0eb}tr:last-child td{border-bottom:0}a{color:#155743}
    td span{white-space:nowrap}.keep{color:#065b43}.drop{color:#7b3338}.pending{color:#755000}.empty{padding:1rem}
  </style>
  <header>${languageSwitch(lang, back)}<h1>${escape(title)}</h1><p>Career Radar · ${t(base ? "Dify 工作流" : "本机模式")}${scan ? ` · ${escape(scan.role)}` : ""}</p>
  ${readSource || applyEnabled ? `<nav>${nav}<a href="/">${t("职位样例")}</a>${applyEnabled ? ` · <a href="/applications">${t("申请助手")}</a>` : ""}</nav>` : ""}</header>
  ${
    live
      ? searchControls(t, source, scan, jobs, base, query, channelsEnabled)
      : directory || combined
        ? ""
        : `<form method="post" action="/run">
    <button>${t("筛选十条样例")}</button>${base ? "" : `<button formaction="/run/failure">${t("模拟模型失败")}</button>`}
  </form>`
  }
  ${notice ? `<p role="status">${escape(t(notice.text ?? notice, notice.values))}</p>` : ""}
  ${directory ? sourceDirectory(t, directory) : ""}
  ${
    combined
      ? `<p><a href="/results/export.xlsx">${t("导出三地 Excel")}</a></p>
    <nav aria-label="${t("职位筛选")}">${Object.entries({
      all: "全部",
      shortlist: "投递清单",
      ...labels,
      mcf_only: "仅 MCF 可投",
    })
      .map(
        ([value, label]) =>
          `<a href="/results?view=${value}"${view === value ? ' aria-current="page"' : ""}>${t(label)}</a>`,
      )
      .join(
        " · ",
      )}</nav>${notesEnabled && view === "shortlist" ? `<form method="post" action="/results/notes"><button>${t("为投递清单写建议")}</button></form>` : ""}`
      : ""
  }
  ${
    directory
      ? ""
      : `
  <section class="results">${
    rows
      ? `<table><thead><tr><th>${t("职位")}</th><th>${t("排名")}</th><th>${t("筛选结果")}</th><th>${t("依据")}</th><th>${t("来源")}</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<p class="empty">${t(live || combined ? "当前视图没有职位。" : "运行样例后，这里会显示职位与筛选结果。")}</p>`
  }</section>`
  }
  </html>`;
}

const sourcePath = (source) =>
  source.id === "sg-jobstreet" ? "/jobstreet" : `/sources/${source.id}`;

function sourceDirectory(t, scans) {
  return Object.entries({ SG: "新加坡", CN: "中国大陆", HK: "香港" })
    .map(
      ([market, label]) =>
        `<h2>${t(label)}</h2><ul>${sources
          .filter((source) => source.market === market)
          .map((source) => {
            const state =
              scanLabels[scans.get(source.id)?.status] ??
              (hasReader(source) ? "未开始" : "手动搜索");
            return `<li><a href="${sourcePath(source)}">${escape(source.name)}</a> · ${escape(t(state))}</li>`;
          })
          .join("")}</ul>`,
    )
    .join("");
}

function searchControls(t, source, scan, jobs, base, query, channelsEnabled) {
  const path = sourcePath(source);
  const openSite = `<a href="${escape(source.searchUrl(scan?.role ?? query ?? ""))}">${t("打开原站")}</a>`;
  if (!hasReader(source))
    return `<form method="get" action="${path}">
    <label>${t("岗位")} <input name="role" value="${escape(query ?? "")}" maxlength="80"></label><button>${t("更新搜索链接")}</button>
    </form><p>${openSite}</p>`;
  if (!scan)
    return `<form method="post" action="${path}">
    <label>${t("岗位")} <input name="role" value="${source.market === "CN" ? "数据分析" : "Data Analyst"}" required maxlength="80"></label>
    <label>${t("已脱敏简历")} <textarea name="resume" maxlength="4000" rows="3" ${base ? "required" : ""}></textarea></label>
    ${source.id === "sg-mcf" ? `<label>${t("新加坡身份")} <select name="eligibility" required><option value="">${t("请选择")}</option><option value="citizen">${t("公民")}</option><option value="pr">${t("永久居民")}</option><option value="other">${t("两者都不是（通过其他网站投递）")}</option></select></label>` : ""}
    <button>${t("读取第 1 页")}</button>
  </form><p>${openSite}</p>`;
  const pendingCount = jobs.filter(canScreen).length;
  const waiting = jobs.filter(({ reason }) => reason === "等候筛选").length;
  const unchecked = jobs.filter((job) => !job.channel).length;
  const progress = t("已确认读取 {pages} 页 · {jobs} 条职位", {
    pages: scan.pages,
    jobs: jobs.length,
  });
  return `<p>${escape(t(scanLabels[scan.status]))} · ${escape(progress)}</p>
  ${haltBanner(t, screeningHalt(scan), waiting)}
  ${isScreening(scan.workspace) ? `<p role="status">${escape(t("后台筛选中，还有 {waiting} 条等候筛选。可以继续读取下一页。", { waiting }))}</p>` : ""}
  <form method="post" action="${path}">
    ${scan.next ? `<button>${t(scan.status === "more" ? "读取下一页" : "重试当前页")}</button>` : ""}
    ${base && pendingCount ? `<button formaction="${path}/screen">${escape(t("筛选待判断职位（{count}）", { count: pendingCount }))}</button>` : ""}
    ${channelsEnabled && source.id === MCF_SOURCE && unchecked ? `<button formaction="${path}/channels">${escape(t("查找其他投递渠道（{count} 条待查）", { count: unchecked }))}</button>` : ""}
  </form><p><a href="${path}/export.xlsx">${t("导出 Excel")}</a> · ${openSite}</p>`;
}

async function readForm(request) {
  let data = "";
  for await (const chunk of request.setEncoding("utf8")) {
    data += chunk;
    if (data.length > 60000) throw new Error("表单超过大小上限。");
  }
  return new URLSearchParams(data);
}

export function startWorkbench({
  readSource,
  readFixture,
  searchSource,
  inspectPage,
  webSearch,
  readWebPage,
} = {}) {
  mkdirSync(root, { recursive: true });
  const base = process.env.DIFY_BASE_URL;
  const key = process.env.DIFY_APP_KEY;
  if (Boolean(base) !== Boolean(key))
    throw new Error("Set DIFY_BASE_URL and DIFY_APP_KEY together");
  const run = base ? connectDify(base, key) : simulateWorkflow;
  const defaultLanguage = process.env.CAREER_RADAR_LANG === "zh" ? "zh" : "en";
  // Suggestions come from a separate workflow, after screening, and only when configured.
  // Same-job checks for MCF listings use their own small workflow, when configured.
  const matchKey = process.env.DIFY_MATCH_APP_KEY;
  const matchRun = base && matchKey ? connectDify(base, matchKey) : null;
  // Picking the employer's page among web results is a third small workflow.
  const pickKey = process.env.DIFY_PICK_APP_KEY;
  const pickRun = base && pickKey ? connectDify(base, pickKey) : null;
  // The agent way: the model chooses each tool call (workflow/agent.js), the tools keep the rules.
  const agentKey = process.env.DIFY_AGENT_APP_KEY;
  const agentRun = base && agentKey ? connectDify(base, agentKey) : null;
  const hintsFile = new URL("../docs/mcf-channel-hints.md", import.meta.url);
  const agentHints = () => (existsSync(hintsFile) ? readFileSync(hintsFile, "utf8") : "");
  const notesKey = process.env.DIFY_NOTES_APP_KEY;
  const notesRun = base && notesKey ? connectDify(base, notesKey) : null;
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
        defaultLanguage: process.env.CAREER_RADAR_LANG === "zh" ? "zh" : "en",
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
    // "English · 中文": remember the choice in a cookie and go back to the same page.
    if (request.method === "GET" && path === "/lang") {
      const to = url.searchParams.get("to") === "zh" ? "zh" : "en";
      const back = url.searchParams.get("back") ?? "/";
      response
        .writeHead(303, {
          "Set-Cookie": `lang=${to}; Path=/; SameSite=Strict; Max-Age=31536000`,
          Location: back.startsWith("/") && !back.startsWith("//") ? back : "/",
        })
        .end();
      return;
    }
    if (handleApplication && (await handleApplication(request, response, path))) return;
    const matched = /^\/sources\/([a-z0-9-]+)(?:\/(screen|channels|export\.xlsx))?$/u.exec(path);
    const jobstreet = /^\/jobstreet(?:\/(screen|export\.xlsx))?$/u.exec(path);
    const source = readSource && sourceById(jobstreet ? "sg-jobstreet" : matched?.[1]);
    const action = jobstreet?.[1] ?? matched?.[2];
    const liveWorkspace = source && workspaceFor(source);
    const combined = Boolean(readSource && ["/results", "/results/export.xlsx"].includes(path));
    const selectedView = url.searchParams.get("view");
    const view = ["all", "shortlist", "keep", "pending", "drop", "mcf_only"].includes(selectedView)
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
      const jobs = selected.flatMap((entry) => {
        const task = scans.get(workspaceFor(entry));
        const notes = task ? readNotes(db, task.workspace, task.revision) : new Map();
        const channels =
          entry.id === MCF_SOURCE ? readChannels(db, workspaceFor(entry)) : new Map();
        return listJobs(db, workspaceFor(entry)).map((job) => ({
          market: entry.market,
          sourceId: entry.id,
          ...job,
          note: notes.get(job.url) ?? null,
          channel: channels.get(job.url) ?? null,
        }));
      });
      return {
        tasks,
        jobs: rankJobs(
          combined ? mergeAcrossSources(jobs) : jobs,
          tasks.map((task) => task.role),
        ),
      };
    };
    if (request.method === "POST" && readSource && path === "/results/notes") {
      request.resume();
      if (!notesRun || pending) {
        response.writeHead(303, { Location: "/results?view=shortlist" }).end();
        return;
      }
      pending = true;
      try {
        // The next 12 kept jobs without notes, in shortlist order, grouped by the search
        // (resume and role) they came from.
        const next = readResults()
          .jobs.filter((job) => job.shortlist?.listed && job.status === "keep" && !job.note)
          .slice(0, 12);
        for (const entry of sources) {
          const task = scans.get(workspaceFor(entry));
          const mine = next.filter((job) => job.sourceId === entry.id);
          if (task && mine.length)
            await writeNotes(db, task, mine, notesRun, { limit: mine.length });
        }
      } finally {
        pending = false;
      }
      response.writeHead(303, { Location: "/results?view=shortlist" }).end();
      return;
    }
    const failureDemo = !base && request.url === "/run/failure";
    if (
      request.method === "GET" &&
      ((source && action === "export.xlsx") || (path === "/results/export.xlsx" && combined))
    ) {
      try {
        const { jobs, tasks } = readResults();
        const workbook = await exportJobs(jobs, tasks, languageOf(request, defaultLanguage));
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
          if (action === "channels" && source.id === MCF_SOURCE) {
            // The next ten MCF jobs without a result, searched one at a time. ?mode=agent runs
            // the agent instead and keeps its results apart, so the two ways can be compared.
            const agent = url.searchParams.get("mode") === "agent" && agentRun;
            const resultsKey = agent ? `${liveWorkspace}:agent` : liveWorkspace;
            const known = readChannels(db, resultsKey);
            const todo = listJobs(db, liveWorkspace)
              .filter((job) => !known.has(job.url))
              .slice(0, 10);
            const ledger = sources
              .filter((entry) => entry.market === "SG" && entry.id !== MCF_SOURCE)
              .flatMap((entry) =>
                listJobs(db, workspaceFor(entry)).map((job) => ({
                  ...job,
                  sourceId: entry.id,
                  source: entry.name,
                  market: entry.market,
                })),
              );
            const confirm = matchRun ? confirmWith(matchRun, liveWorkspace) : null;
            const pick = pickRun ? pickWith(pickRun, liveWorkspace) : null;
            const tally = { found: 0, mcf_only: 0, incomplete: 0, tokens: 0, ms: 0 };
            for (const job of todo) {
              const result = agent
                ? await runChannelAgent(job, {
                    plan: planWith(agentRun, liveWorkspace),
                    hints: agentHints(),
                    ledger,
                    webSearch,
                    search: searchSource,
                    readPage: readWebPage,
                    inspect: inspectPage,
                    confirm,
                  })
                : await findOtherChannel(job, {
                    ledger,
                    webSearch,
                    pick,
                    readPage: readWebPage,
                    search: searchSource,
                    inspect: inspectPage,
                    confirm,
                  });
              saveChannel(db, resultsKey, job.url, result);
              tally[result.state] += 1;
              tally.tokens += result.tokens;
              tally.ms += result.ms;
            }
            notice = {
              text: "查找了 {checked} 条：找到其他渠道 {found} 条，仅 MCF 可投 {only} 条，未查完 {incomplete} 条。用时 {seconds} 秒，模型 token {tokens}。",
              values: {
                checked: todo.length,
                found: tally.found,
                only: tally.mcf_only,
                incomplete: tally.incomplete,
                seconds: Math.round(tally.ms / 1000),
                tokens: tally.tokens,
              },
            };
          } else if (action === "screen") {
            await waitForScreening(liveWorkspace);
            const result = await screenSaved(db, liveWorkspace, base ? run : null);
            if (base) haltScreening(db, liveWorkspace, screeningFailure(result));
            notice = result.workflowError
              ? "Dify 暂不可用，保留待判断。"
              : result.modelUnanswered
                ? {
                    text: "本轮送入筛选 {processed} 条，模型未给出 {unanswered} 条结论，已保留待判断，可再次筛选。",
                    values: { processed: result.processed, unanswered: result.modelUnanswered },
                  }
                : {
                    text: "本轮送入筛选 {processed} 条。",
                    values: { processed: result.processed },
                  };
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
              ? {
                  text: "本轮处理 {processed} 个职位，模型未给出 {unanswered} 条结论，已保留待判断。",
                  values: { processed: result.processed, unanswered: result.modelUnanswered },
                }
              : result.processed
                ? {
                    text: "本轮处理 {processed} 个唯一职位或待判断职位。",
                    values: { processed: result.processed },
                  }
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
          notesEnabled: Boolean(notesRun),
          channelsEnabled: Boolean(searchSource && inspectPage),
          query: url.searchParams.get("role")?.slice(0, 80),
          directory: directory ? new Map(sources.map((entry) => [entry.id, scanFor(entry)])) : null,
          lang: languageOf(request, defaultLanguage),
          back: path + url.search,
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
