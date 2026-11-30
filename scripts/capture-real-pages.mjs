// Saves the public pages in test/fixtures/apply/real/pages.json as static snapshots, so the
// page reader can be measured offline. Each page is opened once as a visitor in a hidden
// window with a throwaway profile; nothing is clicked or typed. The snapshot keeps the
// rendered markup and the styles the page applied (inlined, so a replay needs no network)
// and drops scripts, frames, inline handlers and every form value.
//
//   npx electron scripts/capture-real-pages.mjs [id ...]
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pageCall } from "../src/apply/page/page-call.js";
import { readApplicationPage } from "../src/apply/page/form-script.js";
import { REAL_PAGES_DIR, REAL_PAGES_LIST, pagePlaceholders, summarizePage } from "./real-pages.mjs";

const CAPTURE_DATE = "2026-11-21";
const SIZE_LIMIT = 1.5 * 1024 * 1024;

if (process.versions.electron) {
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });
}

// Runs in the page. Stylesheets whose rules the page cannot read (another origin) are
// returned so the main process can fetch their text.
function closedSheets() {
  const out = new Set();
  const walk = (root) => {
    for (const link of root.querySelectorAll('link[rel~="stylesheet"][href]')) {
      try {
        if (link.sheet) void link.sheet.cssRules;
      } catch {
        out.add(link.href);
      }
    }
    for (const element of root.querySelectorAll("*"))
      if (element.shadowRoot) walk(element.shadowRoot);
  };
  walk(document);
  return [...out];
}

// Runs in the page, in one task, so no page script can change the DOM halfway through.
function staticSnapshot(fetched, note) {
  const baseUrl = document.baseURI;
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const element of root.querySelectorAll("*"))
      if (element.shadowRoot) walk(element.shadowRoot);
  };
  walk(document);
  const absolute = (css, base) =>
    css
      .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gu, (match, quote, url) => {
        const value = url.trim();
        if (/^(?:data:|#|[a-z][\w+.-]*:)/iu.test(value)) return match;
        try {
          return `url("${new URL(value, base).href}")`;
        } catch {
          return match;
        }
      })
      .replace(/@import\s+(['"])([^'"]+)\1/gu, (match, quote, url) => {
        try {
          return `@import "${new URL(url, base).href}"`;
        } catch {
          return match;
        }
      });
  const rulesOf = (sheet) => {
    const parts = [];
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSImportRule && rule.styleSheet) {
        let inner = "";
        try {
          inner = rulesOf(rule.styleSheet);
        } catch {
          inner = fetched[rule.styleSheet.href] ?? "";
        }
        const media = rule.media?.mediaText;
        parts.push(media ? `@media ${media} {\n${inner}\n}` : inner);
      } else parts.push(rule.cssText);
    }
    return absolute(parts.join("\n"), sheet.href || document.baseURI);
  };
  const styleElement = (ownerDocument, css, media, source) => {
    const style = ownerDocument.createElement("style");
    if (media) style.setAttribute("media", media);
    if (source) style.setAttribute("data-source", source);
    style.textContent = css;
    return style;
  };
  const stats = { inlined: 0, dropped: 0 };
  for (const root of roots) {
    // Styles first, while the sheets are still attached and readable.
    for (const link of [...root.querySelectorAll('link[rel~="stylesheet"]')]) {
      let css = null;
      try {
        if (link.sheet) css = rulesOf(link.sheet);
      } catch {
        if (fetched[link.href] != null) css = fetched[link.href];
      }
      if (css == null || link.disabled) {
        stats.dropped++;
        link.remove();
        continue;
      }
      stats.inlined++;
      link.replaceWith(styleElement(document, css, link.media, link.href));
    }
    for (const style of root.querySelectorAll("style")) {
      try {
        if (style.sheet) style.textContent = rulesOf(style.sheet);
      } catch {
        /* Keep the element's own text. */
      }
    }
    const adopted = root.adoptedStyleSheets ?? [];
    if (adopted.length) {
      const css = adopted.map((sheet) => rulesOf(sheet)).join("\n");
      const target = root === document ? document.head : root;
      target.append(styleElement(document, css, "", "adopted"));
    }
  }
  for (const root of roots) {
    for (const element of [
      ...root.querySelectorAll(
        'script,noscript,iframe,frame,frameset,object,embed,base,link[rel~="preload"],link[rel~="modulepreload"],link[rel~="prefetch"],link[rel~="prerender"],link[rel~="preconnect"],link[rel~="dns-prefetch"],link[rel~="manifest"]',
      ),
    ])
      element.remove();
    for (const meta of root.querySelectorAll("meta[http-equiv]"))
      if (/refresh|content-security-policy/iu.test(meta.getAttribute("http-equiv"))) meta.remove();
    for (const meta of root.querySelectorAll("meta[name],meta[property]"))
      if (/csrf|token|nonce/iu.test(meta.getAttribute("name") || meta.getAttribute("property")))
        meta.setAttribute("content", "");
    for (const element of root.querySelectorAll("*")) {
      for (const name of element.getAttributeNames())
        if (/^on/iu.test(name) || name === "nonce" || name === "srcdoc")
          element.removeAttribute(name);
      if (element instanceof HTMLInputElement) {
        const type = (element.getAttribute("type") || "text").toLowerCase();
        if (["checkbox", "radio"].includes(type)) element.removeAttribute("checked");
        else if (!["submit", "button", "reset", "image"].includes(type))
          element.removeAttribute("value");
      } else if (element instanceof HTMLTextAreaElement) element.textContent = "";
      else if (element instanceof HTMLOptionElement) element.removeAttribute("selected");
    }
  }
  if (!document.head) document.documentElement.prepend(document.createElement("head"));
  const head = document.head;
  const base = document.createElement("base");
  base.setAttribute("href", baseUrl);
  head.prepend(base);
  if (!document.querySelector("meta[charset]")) {
    const charset = document.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    head.prepend(charset);
  }
  const html = document.documentElement;
  const open = `<html${html
    .getAttributeNames()
    .map(
      (name) =>
        ` ${name}="${html.getAttribute(name).replace(/&/gu, "&amp;").replace(/"/gu, "&quot;")}"`,
    )
    .join("")}>`;
  const shadowRoots = roots.filter((root) => root !== document && root.mode === "open");
  const inner =
    typeof html.getHTML === "function"
      ? html.getHTML({ serializableShadowRoots: true, shadowRoots })
      : html.innerHTML;
  return {
    html: `<!DOCTYPE html>\n<!-- ${note} -->\n${open}${inner}</html>\n`,
    stats: { ...stats, shadowRoots: shadowRoots.length },
  };
}

function shrink(html) {
  const tiny = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  return html
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]{200,}/giu, tiny)
    .replace(/<svg\b([^>]*)>([\s\S]*?)<\/svg>/giu, (match, attributes, body) =>
      body.length > 2000 ? `<svg${attributes}></svg>` : match,
    )
    .replace(/@font-face\s*\{[^}]*\}/giu, "");
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  const profile = await mkdtemp(path.join(tmpdir(), "career-radar-capture-"));
  app.setPath("userData", profile);
  app.setPath("sessionData", path.join(profile, "session"));
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-") && !arg.endsWith(".mjs"));
  const pages = JSON.parse(await readFile(REAL_PAGES_LIST, "utf8"));
  const log = [];
  for (const page of pages) {
    if (only.length && !only.includes(page.id)) continue;
    const visitor = session.fromPartition(`capture-${page.id}-${Date.now()}`);
    const window = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: visitor,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) =>
      callback(false),
    );
    const call = (fn, ...args) => window.webContents.executeJavaScript(pageCall(fn, ...args));
    try {
      await window.loadURL(page.url).catch(() => {});
      // Wait until the rendered page stops changing (or 25 s), not a fixed time.
      const started = Date.now();
      let last = "";
      let still = 0;
      while (Date.now() - started < 25000) {
        await pause(500);
        const now = await call(function () {
          return `${document.querySelectorAll("*").length}:${document.readyState}`;
        }).catch(() => "");
        const reader = await call(readApplicationPage, {}).catch(() => null);
        const signature = `${now}|${reader?.fields?.length ?? -1}|${reader?.entries?.length ?? -1}`;
        still = signature === last ? still + 1 : 0;
        last = signature;
        if (still >= 4 && Date.now() - started > 4000) break;
      }
      const live = await call(readApplicationPage, {});
      const livePlaceholders = await call(pagePlaceholders);
      const finalUrl = window.webContents.getURL();
      const sheets = await call(closedSheets);
      const fetched = {};
      for (const href of sheets) {
        try {
          const response = await visitor.fetch(href);
          if (response.ok) fetched[href] = await response.text();
        } catch {
          /* An unreachable sheet is dropped from the snapshot. */
        }
      }
      for (const [href, css] of Object.entries(fetched))
        fetched[href] = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gu, (match, quote, url) => {
          const value = url.trim();
          if (/^(?:data:|#|[a-z][\w+.-]*:)/iu.test(value)) return match;
          try {
            return `url("${new URL(value, href).href}")`;
          } catch {
            return match;
          }
        });
      const note = `Public page read as a visitor on ${CAPTURE_DATE} from ${finalUrl.replace(/--/gu, "-%2D")}. Scripts, frames, inline handlers and form values removed; styles inlined. Offline test input only.`;
      const snapshot = await call(staticSnapshot, fetched, note);
      // A named person's address in a job description is replaced; a shared mailbox such as
      // jobs@ stays. Check the snapshot by eye for other contact details before saving it.
      let html = snapshot.html.replace(
        /\b[a-z]+[._-][a-z]+@(?:[a-z0-9-]+\.)+[a-z]{2,}/giu,
        "recruiter@example.com",
      );
      if (Buffer.byteLength(html) > SIZE_LIMIT) html = shrink(html);
      await writeFile(path.join(REAL_PAGES_DIR, `${page.id}.html`), html);
      const summary = summarizePage(live, livePlaceholders);
      Object.assign(page, {
        finalUrl,
        captured: CAPTURE_DATE,
        title: live.title,
        live: { fields: summary.fields, entries: summary.entries },
      });
      log.push(
        `${page.id}: ${new URL(finalUrl).hostname} ${summary.platform} fields=${summary.fields} unreadable=${summary.unreadable} entries=${summary.entries} size=${Math.round(Buffer.byteLength(html) / 1024)}KB sheets=${snapshot.stats.inlined}/${snapshot.stats.inlined + snapshot.stats.dropped} shadow=${snapshot.stats.shadowRoots}`,
      );
    } catch (error) {
      log.push(`${page.id}: failed ${String(error.message).slice(0, 160)}`);
    } finally {
      window.destroy();
    }
  }
  await writeFile(REAL_PAGES_LIST, `${JSON.stringify(pages, null, 2)}\n`);
  const text = `${log.join("\n")}\n`;
  process.stdout.write(text);
  await writeFile(path.join(profile, "..", "career-radar-capture-log.txt"), text).catch(() => {});
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  app.exit(0);
}
