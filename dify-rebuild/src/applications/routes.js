import { fixtureFor, fixtureList } from "./fixtures.js";
import { matchingReadback } from "./fields.js";
import { languageOf, languageSwitch, translator } from "../i18n.js";
import {
  ApplicationError,
  choices,
  createApplicationStore,
  humanOnly,
  reviewToken,
  unanswered,
} from "./store.js";

function layout(title, body, escape, t = translator("zh"), back = "/applications") {
  const lang = t("是") === "Yes" ? "en" : "zh";
  return `<!doctype html><html lang="${lang === "en" ? "en" : "zh-CN"}"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
  <style>
    :root{font:16px "Microsoft YaHei",sans-serif;color:#17362c;background:#f1f7f4}
    body{max-width:890px;margin:2rem auto;padding:0 1rem}a{color:#175e49}
    .muted,small{color:#496358} h1{margin:1.1rem 0 .4rem}
    article,fieldset,li{background:white;border:1px solid #d6e6de;border-radius:.55rem;margin:.7rem 0;padding:.8rem}
    ul{padding-left:0;list-style:none} legend{font-weight:600} label{display:block;margin:.5rem 0}
    button,input,select,textarea{font:inherit} input:not([type=checkbox]),select,textarea{box-sizing:border-box;max-width:100%}
    textarea{width:100%;min-height:4rem} button{padding:.5rem .8rem;border:1px solid #175e49;background:#175e49;color:white;border-radius:.35rem;cursor:pointer}
    .draft{border-left:3px solid #175e49;padding-left:.6rem}.error{color:#952f37}
    dt{font-weight:600}dd{margin:0 0 .9rem;white-space:pre-wrap;overflow-wrap:anywhere}
    .lang{float:right;margin:0}
  </style>
  ${languageSwitch(lang, back)}<nav><a href="/sources">${t("招聘渠道")}</a> · <a href="/results">${t("三地清单")}</a> · <a href="/applications">${t("申请助手")}</a></nav>
  <h1>${escape(title)}</h1><p class="muted">${t("本机模拟申请")}</p>${body}</html>`;
}

const kindLabels = {
  declaration: "声明 · 本人填写",
  consent: "同意项 · 本人决定",
  voluntary: "自愿披露 · 本人决定",
  open: "开放题",
  ask: "待确认问题",
  fact: "事实",
  preference: "个人偏好",
};

function fieldEditor(field, application, escape, t) {
  const key = field.key;
  const options = choices(field);
  const answer = application.answers[key];
  const draft = application.drafts[key];
  const value = answer?.value ?? "";
  const current = t(answer?.mode === "skip" ? "已选择跳过" : answer ? "已确认答案" : "待答");
  const controlName = `value-${key}`;
  const textTypes = ["email", "tel", "number", "date", "month"];
  const control = options.length
    ? `<select id="${controlName}" name="${controlName}"><option value="">${t("请选择")}</option>${options
        .map((option) => `<option${option === value ? " selected" : ""}>${escape(option)}</option>`)
        .join("")}</select>`
    : field.type === "textarea"
      ? `<textarea id="${controlName}" name="${controlName}" maxlength="${field.maxLength ?? 2000}">${escape(value)}</textarea>`
      : `<input id="${controlName}" name="${controlName}" type="${textTypes.includes(field.type) ? field.type : "text"}" value="${escape(value)}" maxlength="${field.maxLength ?? 2000}">`;
  return `<fieldset><legend>${escape(field.question)}${t(field.required ? "（必答）" : "（可选）")}</legend>
    <small>${escape(t(field.type === "file" ? "附件 · 选择模拟简历" : kindLabels[field.kind]))} · ${current}</small>
    ${draft ? `<div class="draft"><p>${escape(draft.text)}</p><small>${t("依据 · ")}${draft.evidence.map(escape).join(" / ")}</small></div>` : ""}
    <label for="${controlName}">${t("本人答案")}</label>${control}
    <label>${t("处理方式 ")}<select name="action-${key}"><option value="unchanged">${t("维持当前状态")}</option>
    <option value="answer">${t("保存本人答案")}</option>
    ${draft && !humanOnly(field) ? `<option value="draft">${t("采用草稿")}</option>` : ""}
    ${field.required ? "" : `<option value="skip">${t("跳过本题")}</option>`}
    ${answer ? `<option value="clear">${t("清除当前答案")}</option>` : ""}</select></label></fieldset>`;
}

function renderDetail(application, draftEnabled, escape, t, error = "") {
  const path = `/applications/${application.id}`;
  const revision = `<input type="hidden" name="revision" value="${application.revision}">`;
  const pending = unanswered(application);
  const summary = t("{company} · {fields} 个字段 · {pending} 项待答", {
    company: application.company,
    fields: application.fields.length,
    pending: pending.length,
  });
  const heading = `<p>${escape(summary)}</p>
    ${error ? `<p class="error" role="alert">${escape(t(error))}</p>` : ""}`;
  if (application.confirmed)
    return layout(
      application.title,
      `${heading}
    <p role="status">${t("已人工确认（模拟）")}</p><a href="${path}/review">${t("查看已确认答案")}</a>
    <form action="${path}/reopen" method="post">${revision}<button>${t("重新打开修改")}</button></form>`,
      escape,
      t,
      path,
    );

  const draftMessage = {
    local_only: "已生成可直接对应的本机草稿。开放题仍待本人补答。",
    complete: "草稿已生成。请逐题查看依据，再决定是否采用。",
    workflow_failed: "Dify 草稿暂不可用。已保留本机草稿和待答题。",
  }[application.draftRun];
  return layout(
    application.title,
    `${heading}
    ${draftMessage ? `<p role="status">${t(draftMessage)}</p>` : ""}
    <form action="${path}/draft" method="post">${revision}
      <button>${t(draftEnabled ? "生成 Dify 草稿" : "生成草稿")}</button></form>
    <form action="${path}/save" method="post">${revision}
      ${application.fields.map((field) => fieldEditor(field, application, escape, t)).join("")}
      <button>${t("保存处理结果")}</button></form>
    ${pending.length ? "" : `<p><a href="${path}/review">${t("逐份审阅本申请")}</a></p>`}`,
    escape,
    t,
    path,
  );
}

function renderReview(application, escape, t) {
  const path = `/applications/${application.id}`;
  const pending = unanswered(application);
  const answers = application.fields
    .map((field) => {
      const answer = application.answers[field.key];
      const text = answer?.mode === "skip" ? t("已跳过") : (answer?.value ?? t("待答"));
      return `<dt>${escape(field.question)}</dt><dd>${escape(text)}${answer?.mode === "draft" ? t("（已采用草稿）") : ""}</dd>`;
    })
    .join("");
  return layout(
    t("审阅 · {title}", { title: application.title }),
    `<p>${escape(application.company)}</p><dl>${answers}</dl>
    ${
      application.confirmed
        ? `<p role="status">${t("已人工确认（模拟）")}</p>`
        : pending.length
          ? `<p>${t("仍有待答项。请补全后再确认。")}</p>`
          : `<form method="post" action="${path}/confirm">
        <input type="hidden" name="revision" value="${application.revision}">
        <input type="hidden" name="token" value="${reviewToken(application)}">
        <label><input type="checkbox" name="reviewed" value="yes" required>${t("我已逐项核对这份模拟申请的答案")}</label>
        <button>${t("确认本份模拟申请")}</button></form>`
    }
    <p><a href="${path}">${t("返回本份申请")}</a></p>`,
    escape,
    t,
    `${path}/review`,
  );
}

export function applicationRoutes({
  db,
  workspace,
  readFixture,
  run,
  readForm,
  escape,
  defaultLanguage = "en",
}) {
  const store = createApplicationStore(db, workspace);
  const respond = (response, html, status = 200) =>
    response
      .writeHead(status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      })
      .end(html);
  const redirect = (response, id) =>
    response.writeHead(303, { Location: `/applications/${id}` }).end();
  return async function handle(request, response, path) {
    if (path !== "/applications" && !path.startsWith("/applications/")) return false;
    const route =
      /^\/applications\/(analyst|research)(?:\/(draft|save|review|confirm|reopen))?$/u.exec(path);
    const id = route?.[1];
    const action = route?.[2];
    const t = translator(languageOf(request, defaultLanguage));
    try {
      if (path === "/applications" && request.method === "GET") {
        const saved = new Map(store.list().map((item) => [item.id, item]));
        respond(
          response,
          layout(
            t("申请助手"),
            `<ul>${fixtureList
              .map((entry) => {
                const application = saved.get(entry.id);
                return `<li><strong>${escape(entry.title)}</strong> · ${escape(entry.company)}
            ${
              application
                ? `<p><a href="/applications/${entry.id}">${
                    application.confirmed
                      ? t("查看模拟确认")
                      : t("继续准备 · {count} 项待答", { count: unanswered(application).length })
                  }</a></p>`
                : `<form method="post" action="/applications/start"><button name="fixture" value="${entry.id}">${t("读取模拟表单")}</button></form>`
            }</li>`;
              })
              .join("")}</ul>`,
            escape,
            t,
          ),
        );
      } else if (path === "/applications/start" && request.method === "POST") {
        const form = await readForm(request);
        const fixture = form.get("fixture");
        if (!fixtureFor(fixture)) throw new ApplicationError("请选择内置模拟表单。", 404);
        if (!store.get(fixture)) store.create(fixture, await readFixture(fixture));
        redirect(response, fixture);
      } else if (id && request.method === "GET" && (!action || action === "review")) {
        const application = store.get(id);
        if (!application) throw new ApplicationError("请先读取这份模拟表单。", 404);
        respond(
          response,
          action === "review"
            ? renderReview(application, escape, t)
            : renderDetail(application, Boolean(run), escape, t),
        );
      } else if (
        id &&
        request.method === "POST" &&
        ["draft", "save", "confirm", "reopen"].includes(action)
      ) {
        const form = await readForm(request);
        const revision = form.get("revision");
        if (action === "draft") await store.draft(id, revision, run);
        if (action === "save") store.save(id, revision, form);
        if (action === "confirm") {
          const application = store.get(id);
          const token = form.get("token");
          const reviewed = form.get("reviewed");
          if (
            !application ||
            application.confirmed ||
            String(application.revision) !== revision ||
            unanswered(application).length ||
            token !== reviewToken(application) ||
            reviewed !== "yes"
          ) {
            throw new ApplicationError("请打开当前版本，逐项审阅后再确认本份模拟申请。", 409);
          }
          const snapshot = await readFixture(id, application.answers);
          if (!matchingReadback(application, snapshot)) {
            throw new ApplicationError("模拟表单回读不一致，请重新检查本份答案。", 409);
          }
          store.confirm(id, revision, token, reviewed);
        }
        if (action === "reopen") store.reopen(id, revision);
        redirect(response, id);
      } else {
        response.writeHead(404).end();
      }
    } catch (error) {
      const message =
        error instanceof ApplicationError ? error.message : "本机模拟申请处理失败，请重试。";
      const status = error instanceof ApplicationError ? error.status : 500;
      const application = id && store.get(id);
      respond(
        response,
        application
          ? renderDetail(application, Boolean(run), escape, t, message)
          : layout(
              t("申请助手"),
              `<p class="error" role="alert">${escape(t(message))}</p>`,
              escape,
              t,
            ),
        status,
      );
    }
    return true;
  };
}
