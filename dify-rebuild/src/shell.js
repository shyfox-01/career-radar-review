// The page frame shared by every workbench page. It follows the released app's look (the
// light frame, numbered workflow sidebar and white work surface in public/styles.css), so
// the Dify version reads as the same app with a different screening backend.

const RADAR =
  '<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 8l3.9-3.9"/><path d="M13.75 8A5.75 5.75 0 1 1 8 2.25"/><path d="M10.75 8A2.75 2.75 0 1 1 8 5.25"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/></svg>';
const LOCK =
  '<svg class="i sm" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5"/><path d="M5.25 7.25V5.5a2.75 2.75 0 0 1 5.5 0v1.75"/></svg>';

export const STYLES = `
:root{--frame:#eef2f7;--frame-raised:#fff;--frame-line:#dce3ec;--frame-hover:#e4eaf2;--bg:#f8fafc;--surface:#fff;--subtle:#f6f8fb;
--line:#e2e8f0;--line-soft:#edf1f6;--line-strong:#cbd4e0;--ink:#141b2b;--ink-2:#4a5568;--ink-3:#626d80;
--accent:#3559e6;--accent-hover:#2c4cd0;--accent-ink:#2a45bf;--accent-tint:#e8edfd;
--ok:#1b6a3c;--ok-tint:#e6f4eb;--warn:#855300;--warn-tint:#fbf1dc;--info:#0b6a92;--info-tint:#e3f2f8;--danger:#a3262a;--danger-tint:#fcebec;
--radius:8px;--radius-lg:10px;--shadow-sm:0 1px 2px rgba(20,30,45,.06);
--font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif}
*{box-sizing:border-box}html,body{margin:0}
body{background:var(--frame);color:var(--ink);font:13px/1.5 var(--font);-webkit-font-smoothing:antialiased}
a{color:var(--accent-ink)}p{margin:0}h1,h2,h3{margin:0}
button,input,select,textarea{font:inherit;color:inherit}
.i{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}.i.sm{width:14px;height:14px}
.app{display:grid;grid-template-columns:228px minmax(0,1fr);grid-template-rows:52px auto;min-height:100vh}
.topbar{grid-column:1/-1;display:flex;align-items:center;gap:12px;padding:0 16px 0 18px}
.brand{width:210px;display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--ink)}
.logo{width:26px;height:26px;border-radius:7px;display:grid;place-items:center;background:var(--accent);color:#fff}.logo .i{width:18px;height:18px}
.brand-name{font-size:15px;font-weight:600}.spacer{flex:1}
.chip{display:flex;align-items:center;gap:10px;height:32px;padding:0 12px;border:1px solid var(--frame-line);border-radius:999px;background:var(--frame-raised);white-space:nowrap}
.live{width:8px;height:8px;border-radius:50%;background:#a0a9b8;box-shadow:0 0 0 3px rgba(160,169,184,.2)}
.chip.ready .live{background:#1f9d63;box-shadow:0 0 0 3px rgba(31,157,99,.16)}.chip .muted{color:var(--ink-2)}
.markets{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;align-items:start}.markets .card{margin:0}
/* Application assistant */
.app-page article,.app-page fieldset,.app-page ul>li{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius-lg);margin:0 0 12px;padding:14px 18px}
.app-page ul{list-style:none;padding-left:0}.app-page legend{font-weight:600;padding:0 4px}.app-page label{margin:8px 0}
.app-page textarea{width:100%;min-height:4rem}.app-page .draft{border-left:3px solid var(--accent);padding-left:10px}.app-page .error{color:var(--danger)}
.app-page dt{font-weight:600}.app-page dd{margin:0 0 12px;white-space:pre-wrap;overflow-wrap:anywhere}.app-page form{margin:8px 0}
.lang{display:flex;height:32px;padding:2px;border:1px solid var(--frame-line);border-radius:var(--radius);background:var(--frame-raised)}
.lang a,.lang strong{display:grid;place-items:center;padding:0 10px;border-radius:6px;text-decoration:none;color:var(--ink-2);font-weight:500}
.lang strong{background:var(--accent-tint);color:var(--accent-ink)}
.sidebar{display:flex;flex-direction:column;padding:16px 12px}
.side-label{padding:0 8px 8px;color:var(--ink-3)}.side-label.gap{margin-top:24px}
.steps{list-style:none;margin:0;padding:0}.step{position:relative}
.step:not(:last-child)::after{content:"";position:absolute;left:18.5px;top:38px;bottom:-4px;width:1px;background:var(--frame-line)}
.step-link{display:grid;grid-template-columns:22px minmax(0,1fr);column-gap:12px;padding:10px 8px 12px;border-radius:var(--radius-lg);text-decoration:none;color:var(--ink)}
.step-link:hover{background:var(--frame-hover)}.step-link.active{background:var(--surface);box-shadow:0 0 0 1px var(--frame-line),var(--shadow-sm)}
.node{position:relative;z-index:1;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--frame);border:1.5px solid var(--line-strong);color:var(--ink-3);font-size:12px;font-weight:600}
.active .node{border-color:var(--accent);color:var(--accent-ink);background:var(--surface)}
.step-title{font-size:14px;font-weight:500;line-height:22px}.step-sum{display:block;margin-top:2px;color:var(--ink-2)}
.side-link{display:block;padding:7px 8px;border-radius:var(--radius);color:var(--ink-2);text-decoration:none}.side-link:hover,.side-link.active{background:var(--frame-hover);color:var(--ink)}
.side-foot{margin-top:auto;display:flex;align-items:center;gap:8px;padding:12px 8px 0;border-top:1px solid var(--frame-line);color:var(--ink-3)}
.main{margin:0 8px 8px 0;padding:24px 28px 32px;border-radius:12px;background:var(--bg);box-shadow:0 0 0 1px var(--frame-line),0 1px 3px rgba(20,30,40,.04);min-width:0}
.view{max-width:1100px;margin:0 auto}
.page-head{margin-bottom:20px}.eyebrow{color:var(--accent-ink);font-size:12px;font-weight:500}
.page-head h1{margin-top:6px;font-size:24px;line-height:1.25;font-weight:600;letter-spacing:-.01em}
.page-sub{margin-top:4px;color:var(--ink-2)}
.card{margin-bottom:16px;border:1px solid var(--line);border-radius:var(--radius-lg);background:var(--surface)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 20px;border-bottom:1px solid var(--line-soft)}
.card-head h2{font-size:15px;font-weight:600}.card-sub{color:var(--ink-3)}
.card-body{padding:16px 20px}
.rows{list-style:none;margin:0;padding:0}.rows li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 20px;border-bottom:1px solid var(--line-soft)}
.rows li:last-child{border-bottom:0}.rows a{color:var(--ink);font-weight:500;text-decoration:none}.rows a:hover{color:var(--accent-ink)}
.badge{display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:999px;background:#eff1f4;color:var(--ink-2);font-size:12px;white-space:nowrap}
.badge.ok,.badge.keep{background:var(--ok-tint);color:var(--ok)}.badge.warn,.badge.pending{background:var(--warn-tint);color:var(--warn)}
.badge.info{background:var(--info-tint);color:var(--info)}.badge.danger,.badge.drop{background:var(--danger-tint);color:var(--danger)}.badge.accent{background:var(--accent-tint);color:var(--accent-ink)}
form{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px}
label{display:grid;gap:6px;color:var(--ink-2);font-weight:500}
input,select,textarea{min-height:36px;padding:7px 10px;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);color:var(--ink)}
textarea{min-width:320px}
button{display:inline-flex;align-items:center;height:36px;padding:0 16px;border:0;border-radius:var(--radius);background:var(--accent);color:#fff;font-weight:600;cursor:pointer;box-shadow:0 1px 2px rgba(22,27,38,.14)}
button:hover{background:var(--accent-hover)}
button+button{background:var(--surface);color:var(--ink);border:1px solid var(--line);box-shadow:0 1px 1px rgba(22,27,38,.04)}
.actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:14px;color:var(--ink-2)}
.actions a{font-weight:500;text-decoration:none}
.stats{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.callout{display:flex;gap:8px;margin:0 0 16px;padding:10px 14px;border-radius:var(--radius);background:var(--accent-tint);color:var(--accent-ink)}
.callout.halt{background:var(--danger-tint);color:var(--danger);border:1px solid #f1c7c9}
.tabs{display:flex;flex-wrap:wrap;gap:4px;padding:3px;border:1px solid var(--line);border-radius:var(--radius);background:var(--subtle);width:max-content;max-width:100%}
.tabs a{padding:5px 12px;border-radius:6px;color:var(--ink-2);text-decoration:none;font-weight:500}
.tabs a[aria-current]{background:var(--surface);color:var(--ink);box-shadow:0 0 0 1px var(--line),var(--shadow-sm)}
.toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.results{overflow:auto}
table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;padding:11px 14px;border-bottom:1px solid var(--line-soft)}
th{background:var(--subtle);color:var(--ink-3);font-weight:500;font-size:12px}tr:last-child td{border-bottom:0}
td strong{display:block;font-weight:600}td small{display:block;color:var(--ink-3);margin-top:2px}
td a{font-weight:500;text-decoration:none}
td:nth-child(2),td:nth-child(3){white-space:nowrap}
.note{display:block;color:var(--ink-2);margin-top:4px}
.empty{padding:20px;color:var(--ink-3)}
.muted{color:var(--ink-2)}
`;

// sections: the workflow steps in the sidebar, with the current one marked.
export function shell({ t, lang, escape, title, eyebrow, sub, body, active, base, switcher }) {
  const host = (() => {
    try {
      return new URL(base).host;
    } catch {
      return "";
    }
  })();
  const steps = [
    ["sources", "/sources", "招聘渠道", "三地 27 个渠道"],
    ["results", "/results", "三地清单", "筛选结果与投递清单"],
    ["applications", "/applications", "申请助手", "只起草，不提交"],
  ];
  const step = ([id, href, name, summary], index) =>
    `<li class="step"><a class="step-link${active === id ? " active" : ""}" href="${href}"${active === id ? ' aria-current="page"' : ""}><span class="node">${index + 1}</span><span><span class="step-title">${t(name)}</span><span class="step-sum">${t(summary)}</span></span></a></li>`;
  return `<!doctype html><html lang="${lang === "en" ? "en" : "zh-CN"}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Career Radar</title>
<style>${STYLES}</style>
<div class="app">
  <header class="topbar">
    <a class="brand" href="/sources"><span class="logo">${RADAR}</span><span class="brand-name">Career Radar</span></a>
    <span class="spacer"></span>
    <span class="chip${base ? " ready" : ""}"><span class="live"></span>${
      base ? `${t("Dify 工作流")}<span class="muted">${escape(host)}</span>` : t("本机模式")
    }</span>
    ${switcher}
  </header>
  <nav class="sidebar" aria-label="${t("工作流")}">
    <div class="side-label">${t("工作流")}</div>
    <ol class="steps">${steps.map(step).join("")}</ol>
    <div class="side-label gap">${t("演示")}</div>
    <a class="side-link${active === "sample" ? " active" : ""}" href="/">${t("职位样例")}</a>
    <div class="side-foot">${LOCK}${t("数据存储在本地")}</div>
  </nav>
  <main class="main"><div class="view${active === "applications" ? " app-page" : ""}">
    <div class="page-head">${eyebrow ? `<div class="eyebrow">${escape(eyebrow)}</div>` : ""}<h1>${escape(title)}</h1>${sub ? `<p class="page-sub">${sub}</p>` : ""}</div>
    ${body}
  </div></main>
</div></html>`;
}
