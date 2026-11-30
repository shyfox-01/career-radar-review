import { createPageLogic } from "./platforms.js";
import { createPageDOM } from "./dom-runtime.js";

// Only these trusted, source-controlled functions enter the generated body. Arguments
// enter later through pageCall's JSON serialization, never through source interpolation.
function standalone(name, action) {
  return new Function(`return async function ${name}(...args) {
    const logic = (${createPageLogic.toString()})();
    const dom = (${createPageDOM.toString()})(logic);
    return (${action.toString()})(dom, ...args);
  }`)();
}

export const readApplicationPage = standalone("readApplicationPage", function (dom, options = {}) {
  // Reading never opens a dropdown or causes a request; unknown menus stay incomplete.
  void options;
  return dom.collect({ description: true }).snapshot;
});

export const fillApplicationPage = standalone(
  "fillApplicationPage",
  async function (dom, plan, options = {}) {
    if (!Array.isArray(plan)) throw new TypeError("Plan must be an array");
    const timeout = Math.min(5000, Math.max(100, Number(options?.optionTimeoutMs) || 1500));
    const maxScrolls = Math.min(
      30,
      Math.max(0, Number.isInteger(options?.maxOptionScrolls) ? options.maxOptionScrolls : 12),
    );
    const results = [];
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    function current(item) {
      const state = dom.collect();
      const element = dom.resolve(item.locator);
      const record = state.records.find((entry) => entry.element === element);
      if (!record) return { reason: "field_changed" };
      if (
        !item.locator.question ||
        record.field.question !== dom.cleanQuestion(item.locator.question) ||
        (item.question != null && record.field.question !== dom.cleanQuestion(item.question)) ||
        record.field.type !== item.type ||
        item.locator.type !== item.type ||
        record.field.sectionType !== item.locator.sectionType ||
        record.field.repeatIndex !== item.locator.repeatIndex ||
        record.field.context !== item.locator.context
      )
        return { reason: "field_changed" };
      const block = dom.blocked(state.snapshot);
      if (block) return { reason: block };
      if (record.group.some(dom.disabled) || element.readOnly) return { reason: "not_editable" };
      return record;
    }
    for (const item of plan) {
      const result = { locator: item?.locator ?? null, ok: false, readback: null, reason: null };
      try {
        if (!item || typeof item !== "object") {
          result.reason = "invalid_plan";
          results.push(result);
          continue;
        }
        let record = current(item);
        if (record.reason) {
          result.reason = record.reason;
          results.push(result);
          continue;
        }
        const { element, field, group } = record;
        if (field.type === "file") {
          result.reason = "needs_upload";
          result.readback = field.value;
          results.push(result);
          continue;
        }
        let expected;
        if (["text", "textarea", "email", "tel", "number", "date", "month"].includes(field.type)) {
          if (
            typeof item.value !== "string" &&
            !(
              field.type === "number" &&
              typeof item.value === "number" &&
              Number.isFinite(item.value)
            )
          )
            result.reason = "invalid_value";
          else if (field.maxLength != null && String(item.value).length > field.maxLength)
            result.reason = "max_length";
          else {
            expected = String(item.value);
            dom.setValue(element, expected);
            dom.blur(element);
          }
        } else if (field.type === "checkbox") {
          expected = Object.hasOwn(item, "checked") ? item.checked : item.value;
          if (typeof expected !== "boolean") result.reason = "invalid_boolean";
          else if (!dom.safeWidgetClick(element)) result.reason = "unsafe_control";
          else {
            if (dom.valueFor(element) !== expected) element.click();
            dom.blur(element);
          }
        } else if (field.type === "radio") {
          expected = item.option ?? item.value;
          const matches = group.filter((node) => dom.cleanQuestion(dom.label(node)) === expected);
          if (typeof expected !== "string" || matches.length !== 1)
            result.reason = matches.length > 1 ? "ambiguous_option" : "option_not_found";
          else if (!dom.safeWidgetClick(matches[0])) result.reason = "unsafe_control";
          else {
            matches[0].click();
            dom.blur(matches[0]);
          }
        } else if (field.type === "select") {
          expected = element.multiple ? item.options : (item.option ?? item.value);
          const wanted = element.multiple ? expected : [expected];
          if (
            !Array.isArray(wanted) ||
            wanted.some((value) => typeof value !== "string") ||
            new Set(wanted).size !== wanted.length
          )
            result.reason = "invalid_value";
          else {
            const choices = wanted.map((value) =>
              [...element.options].filter(
                (node) =>
                  !node.disabled &&
                  !node.hidden &&
                  !node.parentElement?.disabled &&
                  dom.text(node) === value,
              ),
            );
            if (choices.some((nodes) => nodes.length !== 1))
              result.reason = choices.some((nodes) => nodes.length > 1)
                ? "ambiguous_option"
                : "option_not_found";
            else {
              if (element.multiple) {
                const selected = choices.map(([node]) => node);
                for (const option of element.options) option.selected = selected.includes(option);
                const realm = element.ownerDocument.defaultView;
                element.dispatchEvent(new realm.Event("input", { bubbles: true }));
                element.dispatchEvent(new realm.Event("change", { bubbles: true }));
                expected = [...element.options]
                  .filter((node) => node.selected && node.value !== "")
                  .map(dom.text);
              } else {
                // Duplicate option values cannot be addressed safely with the native setter.
                const selected = choices[0][0];
                if (
                  [...element.options].filter((node) => node.value === selected.value).length !== 1
                )
                  result.reason = "ambiguous_option";
                else dom.setValue(element, selected.value);
              }
              dom.blur(element);
            }
          }
        } else if (field.type === "combobox") {
          expected = item.option ?? item.value;
          // Workday search menus: type, wait for the list, take only the exact choice.
          const searchable = field.searchable === true;
          let nested = false;
          if (typeof expected !== "string" || !expected) result.reason = "invalid_value";
          else if (!dom.safeWidgetClick(element)) result.reason = "unsafe_control";
          else {
            element.click();
            const input =
              element.tagName === "INPUT"
                ? element
                : element.querySelector(
                    'input:not([type]),input[type="text"],input[type="search"]',
                  );
            if (input && !input.readOnly) dom.setValue(input, expected);
            const started = Date.now();
            let scrolls = 0;
            let selected = false;
            // What the menu offered for the typed words, for the caller to pick from.
            let offered = [];
            while (Date.now() - started < timeout) {
              await dom.sleep(75);
              record = current(item);
              if (record.reason || record.element !== element) {
                result.reason = record.reason ?? "field_changed";
                break;
              }
              const options = dom.menuOptions(element);
              if (options.length) offered = options.map((node) => dom.text(node)).filter(Boolean);
              let matches = options.filter((node) => dom.text(node) === expected);
              // A dialling code such as "+65" names exactly one "Singapore (+65)" entry.
              if (searchable && item.dialCode && !matches.length && /^\+\d{1,4}$/u.test(expected))
                matches = options.filter((node) => dom.text(node).endsWith(`(${expected})`));
              nested = searchable && options.some(dom.hierarchical);
              if (matches.length > 1) {
                result.reason = "ambiguous_option";
                break;
              }
              if (matches.length === 1) {
                if (searchable && dom.hierarchical(matches[0])) {
                  // A category opens another level; its final choice is the person's.
                  result.reason = "hierarchical_option";
                  break;
                }
                if (!dom.safeWidgetClick(matches[0])) {
                  result.reason = "unsafe_control";
                  break;
                }
                if (dom.disabled(matches[0])) {
                  result.reason = "option_disabled";
                  break;
                }
                if (searchable && dom.text(matches[0]) !== expected) {
                  expected = dom.text(matches[0]);
                  result.chosen = expected;
                }
                matches[0].click();
                selected = true;
                dom.blur(input ?? element);
                break;
              }
              if (scrolls < maxScrolls) {
                const menu = dom
                  .menus(element)
                  .find((node) => node.scrollHeight > node.clientHeight);
                if (menu) {
                  // Bound virtual-list exploration; never guess an unseen option or press Enter.
                  menu.scrollTop += Math.max(menu.clientHeight, 40);
                  menu.dispatchEvent(
                    new menu.ownerDocument.defaultView.Event("scroll", { bubbles: true }),
                  );
                  scrolls++;
                }
              }
            }
            if (!selected && offered.length) result.offered = [...new Set(offered)].slice(0, 30);
            if (!selected && !result.reason)
              result.reason = nested ? "hierarchical_option" : "option_not_found";
            if (!selected && searchable) {
              // Leave no typed search text behind for the person to mistake for an answer.
              if (input && !input.readOnly) dom.setValue(input, "");
              dom.blur(input ?? element);
            }
          }
        } else result.reason = "unsupported_type";
        await dom.sleep(60 + Math.floor(Math.random() * 91));
        record = current(item);
        if (record.reason) result.reason ??= record.reason;
        else {
          result.readback = record.field.value;
          if (!result.reason && !equal(result.readback, expected))
            result.reason = "readback_mismatch";
        }
        result.ok = result.reason === null;
        if (result.ok) result.expected = expected;
      } catch {
        // Do not return DOM exceptions: site-provided exception strings can contain secrets.
        result.reason = "interaction_failed";
      }
      results.push(result);
    }
    // Some sites clear a value a moment after it loses focus (a date box that takes only its
    // own format, a search box that keeps only a picked suggestion): look once more after
    // their timers, so a value the site did not keep is never reported as written.
    const written = results.filter((result) => result.ok);
    if (written.length) {
      await dom.sleep(Math.min(1000, Math.max(0, Number(options?.keepMs ?? 320))));
      for (const [index, result] of results.entries()) {
        if (!result.ok) continue;
        try {
          const record = current(plan[index]);
          const now = record.reason ? null : record.field.value;
          if (record.reason || !equal(now, result.expected)) {
            result.ok = false;
            result.reason = "not_kept";
            result.readback = now;
          }
        } catch {
          result.ok = false;
          result.reason = "interaction_failed";
        }
      }
    }
    for (const result of results) delete result.expected;
    return results;
  },
);

// Presses one Add control of a repeating section (another job, school or language), found by
// its words and its place on the page. Never one that sends a form or opens another page:
// the reader leaves those out, and the control is checked again here before the click.
export const clickAdd = standalone("clickAdd", async function (dom, expectedText, target) {
  const state = dom.collect();
  const before = { url: state.snapshot.url, step: state.snapshot.step };
  const block = dom.blocked(state.snapshot);
  if (block) return { ok: false, reason: block };
  const adds = state.buttons.filter(
    (button) =>
      button.kind === "add" &&
      button.text === expectedText &&
      JSON.stringify(button.locator.target) === JSON.stringify(target),
  );
  if (adds.length !== 1) return { ok: false, reason: adds.length ? "ambiguous" : "not_found" };
  const { element } = adds[0];
  if (
    adds[0].disabled ||
    adds[0].directSubmit ||
    dom.submitsForm(element) ||
    dom.unsafeActivation(element) ||
    dom.directControl(element, expectedText) ||
    !(element instanceof element.ownerDocument.defaultView.HTMLElement)
  )
    return { ok: false, reason: "unsafe_control" };
  const link = element.closest("a[href]");
  if (link && !/^(?:#|javascript:void\(0\);?)?$/iu.test(link.getAttribute("href") ?? ""))
    return { ok: false, reason: "unsafe_control" };
  const cover = dom.coverOf(element);
  if (cover && cover.kind !== "other") return { ok: false, reason: "covered", covered: cover.kind };
  element.click();
  await dom.sleep(200);
  const after = dom.collect().snapshot;
  return { ok: true, before, after: { url: after.url, step: after.step } };
});

// What covers a click target decides the click: a sign-in dialog is never clicked through; a
// cookie notice is reported first so the driver can decline it (options.allowCovered then
// clicks anyway, as before); anything else is clicked as before and named in the result.
// Nothing before the click may throw: the driver reads a script that failed as a click whose
// page went away.
export const clickEntry = standalone(
  "clickEntry",
  async function (dom, expectedText, options = {}) {
    let element;
    let cover;
    try {
      const { snapshot } = dom.collect();
      if (dom.blocked(snapshot)) return { ok: false, reason: "blocked" };
      const entries = snapshot.entries.filter(
        (e) =>
          ["manual", "apply", "resume"].includes(e.kind) &&
          e.text === expectedText &&
          !e.directSubmit &&
          !e.disabled,
      );
      if (entries.length !== 1) return { ok: false, reason: "ambiguous" };
      element = dom.resolve(entries[0].locator);
      // What the click would activate is checked, not only what it lands on: a label (even
      // role=button) activates its control, which may tick a box or send the form.
      if (
        !element ||
        dom.unsafeActivation(element) ||
        dom.submitsForm(element) ||
        dom.directControl(element, expectedText)
      )
        return { ok: false, reason: "unsafe_entry" };
      cover = dom.coverOf(element);
      if (cover?.kind === "sign_in" || (cover?.kind === "cookie" && !options?.allowCovered))
        return { ok: false, reason: "covered", covered: cover.kind };
    } catch {
      return { ok: false, reason: "interaction_failed" };
    }
    element.click();
    return cover ? { ok: true, covered: cover.kind } : { ok: true };
  },
);

// The agent's press of one control on a page with no form yet (a tab, "View job", "Apply",
// "Continue to the application"): found by its words, never one that sends anything. Refused
// ("unsafe_control") when it, or what it activates, sends a form or a stored profile, is a
// step, review or final button, a cookie choice, Workday's step button, or reads as sending,
// confirming, withdrawing, deleting, paying or signing out; "covered" when a sign-in dialog is
// over it. The driver holds back what the page tries to send while and just after it presses.
export const pressControl = standalone("pressControl", async function (dom, expectedText) {
  let element;
  try {
    const { snapshot } = dom.collect();
    if (dom.blocked(snapshot)) return { ok: false, reason: "blocked" };
    const found = dom.pageControls().elements.get(expectedText) ?? [];
    if (!found.length) return { ok: false, reason: "not_found" };
    const href = (e) => e.closest("a[href]")?.href ?? null;
    if (found.length > 1 && !(href(found[0]) && found.every((e) => href(e) === href(found[0]))))
      return { ok: false, reason: "ambiguous" };
    element = found[0];
    // Only the clearest one-click controls are refused here (by any of their names, by the
    // page's marks, or by the page saying its entry sends a stored profile at once): a send by
    // loading an address cannot be held. Everything else is pressed with the page's sends held
    // by the window (prd-apply-entry-agent 3.2), so what the press would send never goes out.
    if (
      found.some((e) => dom.directControl(e, expectedText) || dom.markedDirect(e)) ||
      (dom.applyLike(expectedText) &&
        dom.directSendHint(element.ownerDocument.body?.innerText ?? ""))
    )
      return { ok: false, reason: "direct" };
    // A press that only loads an address (a real link, a form sent by GET) cannot be held
    // either: one whose words read as sending, confirming, withdrawing or signing out is refused.
    const link = element.closest("a[href]");
    const linkLoads =
      Boolean(link) && !/^(?:#|javascript:)/iu.test(link.getAttribute("href") ?? "#");
    const form = element.closest("form");
    const getForm =
      Boolean(form) &&
      dom.submitsForm(element) &&
      String(form.getAttribute("method") ?? "get").toLowerCase() === "get";
    if (
      (linkLoads || getForm) &&
      (dom.neverPress(expectedText) || dom.neverPress(element.getAttribute("aria-label") ?? ""))
    )
      return { ok: false, reason: "unsafe_control" };
    if (
      element.disabled ||
      element.getAttribute("aria-disabled") === "true" ||
      // A label that would tick or press another control is not the control the agent chose.
      dom.unsafeActivation(element) ||
      // Cookie notices are the program's (declined, never accepted).
      Boolean(dom.cookieChoice(expectedText)) ||
      /^(?:bottom-navigation-next-button|pageFooterNextButton)$/iu.test(
        element.getAttribute("data-automation-id") ?? "",
      ) ||
      !(element instanceof element.ownerDocument.defaultView.HTMLElement)
    )
      return { ok: false, reason: "unsafe_control" };
    const cover = dom.coverOf(element);
    if (cover?.kind === "sign_in") return { ok: false, reason: "covered", covered: "sign_in" };
    if (cover?.kind === "cookie") return { ok: false, reason: "covered", covered: "cookie" };
  } catch {
    return { ok: false, reason: "interaction_failed" };
  }
  element.click();
  return { ok: true };
});

// The agent's close of a dialog drawn over the page (a newsletter, "stay signed in", a job
// alert): its close or cancel control, never a sign-in, a cookie choice (the driver declines
// those itself) or one with a form in it.
export const closeDialog = standalone("closeDialog", async function (dom) {
  const doc = document;
  const visible = (e) =>
    e.getClientRects().length > 0 && !e.closest('[hidden],[aria-hidden="true"]');
  const layers = [
    ...doc.querySelectorAll(
      'dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]',
    ),
  ].filter(visible);
  const layer = layers.at(-1);
  if (!layer) return { ok: false, reason: "not_found" };
  if (layer.querySelector('input[type="password"]')) return { ok: false, reason: "sign_in" };
  const words = dom.text(layer);
  if (/cookie/iu.test(words) && layer.querySelector("button"))
    return { ok: false, reason: "cookie" };
  const close = [...layer.querySelectorAll('button,[role="button"],a')]
    .filter(visible)
    .find((e) =>
      /^(?:×|✕|x|close|dismiss|no,? thanks|not now|maybe later|cancel|关闭|取消|以后再说|暂不|跳过)$/iu.test(
        `${dom.text(e) || e.getAttribute("aria-label") || e.getAttribute("title") || ""}`.trim(),
      ),
    );
  if (!close) return { ok: false, reason: "no_close" };
  if (dom.submitsForm(close) || dom.unsafeActivation(close))
    return { ok: false, reason: "unsafe_control" };
  close.click();
  await dom.sleep(150);
  return { ok: true };
});

// The page's visible controls, for the model layer's entry question: words only.
export const listControls = standalone("listControls", function (dom) {
  return dom.pageControls().list;
});

// The control a model chose to start an application is never clicked: a click runs the page's
// own script, which can send the application whatever the control's words say. Only a link
// can be followed, by loading its address (the driver checks the address's site first). This
// finds the link and returns its address:
// - "direct": the control sends a stored profile at once by any of its names, the page marks
//   it (or a block around it) data-direct-submit, or the page says its entry sends at once;
// - "unsafe_entry": a submit control (or a label of one), Workday's step button, a LinkedIn,
//   "last application", next, review or submit step, or a cookie choice;
// - "entry_needs_person": anything else that is not a link to another page (a button, a
//   role=button element, a label, a "#" or script link, a download, mail or phone link);
// - "covered": a sign-in dialog is drawn over it.
// Several controls with these words count only when they are the same link.
export const controlLink = standalone("controlLink", function (dom, expectedText) {
  const { snapshot } = dom.collect();
  if (dom.blocked(snapshot)) return { ok: false, reason: "blocked" };
  const found = dom.pageControls().elements.get(expectedText) ?? [];
  if (!found.length) return { ok: false, reason: "not_found" };
  const href = (element) => element.closest("a[href]")?.href ?? null;
  if (found.length > 1 && !(href(found[0]) && found.every((e) => href(e) === href(found[0]))))
    return { ok: false, reason: "ambiguous" };
  const element = found[0];
  if (
    found.some((e) => dom.directControl(e, expectedText) || dom.markedDirect(e)) ||
    // The page says its entry sends a saved profile at once: no apply-like control then.
    (dom.applyLike(expectedText) && dom.directSendHint(element.ownerDocument.body?.innerText ?? ""))
  )
    return { ok: false, reason: "direct" };
  if (
    found.some((e) => dom.submitsForm(e)) ||
    // Workday's step button sends the application on its last step, whatever it reads.
    /^(?:bottom-navigation-next-button|pageFooterNextButton)$|submit/iu.test(
      element.getAttribute("data-automation-id") ?? "",
    ) ||
    ["linkedin", "last_application", "submit", "review", "next"].includes(
      dom.classifyButton(expectedText),
    ) ||
    Boolean(dom.cookieChoice(expectedText))
  )
    return { ok: false, reason: "unsafe_entry" };
  const link = element.closest("a[href]");
  let target = null;
  try {
    target = link ? new URL(link.getAttribute("href"), element.ownerDocument.baseURI) : null;
  } catch {
    target = null;
  }
  const here = new URL(element.ownerDocument.URL);
  // A link to this same page (a "#" fragment, or the address itself) leads nowhere new.
  const samePage =
    target &&
    target.origin + target.pathname + target.search === here.origin + here.pathname + here.search;
  if (
    !target ||
    !["http:", "https:"].includes(target.protocol) ||
    link.hasAttribute("download") ||
    samePage
  )
    return { ok: false, reason: "entry_needs_person" };
  if (dom.coverOf(element)?.kind === "sign_in")
    return { ok: false, reason: "covered", covered: "sign_in" };
  return { ok: true, href: target.href };
});

// Focuses one text field the reader found, for typing with real key events. Never a field the
// reader leaves out (passwords, codes, robot traps), never a disabled or read-only one.
export const focusTextField = standalone("focusTextField", function (dom, locator, check = false) {
  const state = dom.collect();
  if (dom.blocked(state.snapshot)) return { ok: false, reason: "blocked" };
  const element = dom.resolve(locator);
  const record = state.records.find((entry) => entry.element === element);
  if (
    !record ||
    !["text", "textarea", "email", "tel", "number"].includes(record.field.type) ||
    record.field.question !== dom.cleanQuestion(locator?.question ?? "") ||
    record.field.type !== locator?.type
  )
    return { ok: false, reason: "field_changed" };
  if (dom.disabled(element) || element.readOnly) return { ok: false, reason: "not_editable" };
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (check) return { ok: active === element, reason: active === element ? null : "focus_moved" };
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  element.focus();
  return { ok: true, reason: null };
});

// The choices of a menu the site draws itself (a button and a listbox), for the person to pick
// from in the checklist. Opening a menu sends nothing; the menu is closed again (Escape, then
// a second press of its own button) and nothing is chosen. A search box whose list depends on
// what is typed is not opened here.
export const readMenuOptions = standalone(
  "readMenuOptions",
  async function (dom, locator, options = {}) {
    const timeout = Math.min(3000, Math.max(100, Number(options?.timeoutMs) || 1200));
    const state = dom.collect();
    if (dom.blocked(state.snapshot)) return { ok: false, reason: "blocked", options: [] };
    const element = dom.resolve(locator);
    const record = state.records.find((entry) => entry.element === element);
    if (!record || record.field.type !== "combobox")
      return { ok: false, reason: "field_changed", options: [] };
    if (record.field.searchable === true) return { ok: false, reason: "searchable", options: [] };
    if (dom.disabled(element) || !dom.safeWidgetClick(element))
      return { ok: false, reason: "unsafe_control", options: [] };
    const seen = [];
    const take = () => {
      for (const node of dom.menuOptions(element)) {
        const label = dom.text(node);
        if (label && !seen.includes(label)) seen.push(label);
      }
    };
    element.click();
    const started = Date.now();
    let scrolls = 0;
    let stable = 0;
    while (Date.now() - started < timeout) {
      await dom.sleep(75);
      const before = seen.length;
      take();
      const menu = dom.menus(element).find((node) => node.scrollHeight > node.clientHeight);
      if (menu && scrolls < 12 && menu.scrollTop + menu.clientHeight < menu.scrollHeight) {
        menu.scrollTop += Math.max(menu.clientHeight, 40);
        menu.dispatchEvent(new menu.ownerDocument.defaultView.Event("scroll", { bubbles: true }));
        scrolls++;
        continue;
      }
      if (seen.length && seen.length === before && ++stable >= 2) break;
    }
    const view = element.ownerDocument.defaultView;
    const escape = { key: "Escape", code: "Escape", keyCode: 27, bubbles: true };
    element.dispatchEvent(new view.KeyboardEvent("keydown", escape));
    element.dispatchEvent(new view.KeyboardEvent("keyup", escape));
    await dom.sleep(60);
    if (dom.menuOptions(element).length && dom.safeWidgetClick(element)) element.click();
    dom.blur(element);
    return {
      ok: seen.length > 0,
      reason: seen.length ? null : "no_options",
      options: seen.slice(0, 60),
    };
  },
);

// The field the person fills by hand, marked in the window: scrolled to the middle, a frame
// around it and one short line above the page. The program's own marks only; nothing of the
// site's is pressed or changed. An empty locator removes the marks.
export const markField = standalone("markField", function (dom, locator, note = "") {
  const doc = document;
  for (const node of [...doc.querySelectorAll("[data-career-radar-mark]")]) node.remove();
  if (!locator) return { ok: true };
  const element = dom.resolve(locator);
  if (!element) return { ok: false, reason: "field_changed" };
  element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  const box = element.getBoundingClientRect();
  const frame = doc.createElement("div");
  frame.setAttribute("data-career-radar-mark", "frame");
  Object.assign(frame.style, {
    position: "absolute",
    left: `${box.left + window.scrollX - 6}px`,
    top: `${box.top + window.scrollY - 6}px`,
    width: `${box.width + 12}px`,
    height: `${box.height + 12}px`,
    border: "3px solid #3a5bd9",
    borderRadius: "8px",
    pointerEvents: "none",
    zIndex: "2147483647",
  });
  const bar = doc.createElement("div");
  bar.setAttribute("data-career-radar-mark", "bar");
  bar.textContent = String(note ?? "").slice(0, 120);
  Object.assign(bar.style, {
    position: "fixed",
    left: "0",
    right: "0",
    top: "0",
    padding: "8px 16px",
    background: "#3a5bd9",
    color: "#fff",
    font: "14px system-ui, sans-serif",
    pointerEvents: "none",
    zIndex: "2147483647",
  });
  doc.body.append(frame, bar);
  return { ok: true };
});

export const declineCookies = standalone("declineCookies", function (dom) {
  return dom.declineCookies();
});

// Waits, watching the page, until an upload shows its receipt: Workday's success mark next to
// the file's name, or the name alone elsewhere. The caller still reads the field to verify.
export const waitForUploadReceipt = standalone(
  "waitForUploadReceipt",
  async function (dom, filename, timeoutMs) {
    const wanted = dom.text({ textContent: filename });
    const timeout = Math.min(15000, Math.max(0, Number(timeoutMs) || 0));
    const workdayList = document.querySelector(
      "[data-automation-id='file-upload-drop-zone'],[data-automation-id='file-upload-input-ref']",
    );
    const chosen = () =>
      [...document.querySelectorAll('input[type="file"]')].some((input) =>
        [...(input.files ?? [])].some((file) => file.name === filename),
      );
    const shown = () =>
      (!workdayList && chosen()) ||
      [
        ...document.querySelectorAll(
          "[data-automation-id='file-upload-item'],[data-automation-id='file-upload-item-name'],[data-automation-id='fileName']",
        ),
      ].some((node) => {
        if (!dom.visible(node)) return false;
        const item = node.closest("[data-automation-id='file-upload-item']");
        if (item && dom.workdayUploading(item)) return false;
        return dom.text(node).includes(wanted);
      });
    return { shown: await dom.waitFor(shown, timeout) };
  },
);

export const clickNavigation = standalone(
  "clickNavigation",
  async function (dom, kind, expectedText, options = {}) {
    const state = dom.collect();
    const before = { url: state.snapshot.url, step: state.snapshot.step };
    const finish = (ok, reason, extra = {}) => {
      const snapshot = dom.collect().snapshot;
      return { ok, reason, ...extra, before, after: { url: snapshot.url, step: snapshot.step } };
    };
    if (!["next", "submit"].includes(kind)) return finish(false, "invalid_kind");
    const block = dom.blocked(state.snapshot);
    if (block) return finish(false, block);
    if (state.snapshot.blockers.unsupportedFrames || state.snapshot.blockers.closedShadowRoots)
      return finish(false, "inaccessible_content");
    const buttons = state.buttons.filter((button) => button.kind === kind);
    if (buttons.length !== 1) return finish(false, buttons.length ? "ambiguous" : "not_found");
    const button = buttons[0];
    if (typeof expectedText !== "string" || button.text !== expectedText)
      return finish(false, "text_changed");
    if (button.disabled) return finish(false, "disabled");
    // An SVG link has no click(); the call would throw before anything happened.
    if (!(button.element instanceof button.element.ownerDocument.defaultView.HTMLElement))
      return finish(false, "not_clickable");
    const cover = dom.coverOf(button.element);
    if (cover?.kind === "sign_in" || (cover?.kind === "cookie" && !options?.allowCovered))
      return finish(false, "covered", { covered: cover.kind });
    button.element.click();
    await dom.sleep(120);
    // Full document navigation can destroy this promise. The runner must observe the
    // load and read again; a returned click is never a submission receipt.
    return finish(true, null, cover ? { covered: cover.kind } : {});
  },
);

// A message a page sends over a connection it already has open (a WebSocket, a WebRTC data
// channel) is no request, so the window's request hold never sees it. While the program holds
// sends (state.on, or until state.until), such a message is dropped here and reported on the
// console (the driver counts it as a held send); nothing goes out. Installed in each frame's
// main world once its document is ready; later calls only pass the new state.
export function installSendGate(state) {
  const key = "__careerRadarSendGate";
  const read = (next) => ({ on: Boolean(next?.on), until: Number(next?.until) || 0 });
  if (window[key]) {
    window[key].set(state);
    return { installed: true };
  }
  let current = read(state);
  const holding = () => current.on || Date.now() < current.until;
  const report = window.console.debug.bind(window.console);
  const gate = (prototype, where) => {
    const original = prototype?.send;
    if (typeof original !== "function") return;
    Object.defineProperty(prototype, "send", {
      configurable: true,
      writable: true,
      value: function (...args) {
        if (holding()) {
          try {
            report(`__careerRadarHeldSend ${where(this)}`);
          } catch {
            /* Reporting is best effort; the message is dropped all the same. */
          }
          return undefined;
        }
        return original.apply(this, args);
      },
    });
  };
  gate(window.WebSocket?.prototype, (socket) => String(socket?.url ?? ""));
  gate(window.RTCDataChannel?.prototype, () => `webrtc://${window.location.hostname}`);
  Object.defineProperty(window, key, {
    value: Object.freeze({
      set: (next) => {
        current = read(next);
      },
    }),
    configurable: false,
  });
  return { installed: true };
}

// Optional document-start instrumentation: keep counts only, never a closed-root reference.
// Must run in the page's main world before its scripts; prior roots are unobservable.
export function installShadowObserver() {
  const key = "__careerRadarShadowObservation";
  if (window[key]) return { installed: true, coverage: "since_install_only" };
  const prototype = window.Element.prototype;
  const original = prototype.attachShadow;
  const hosts = new WeakSet();
  let count = 0;
  Object.defineProperty(prototype, "attachShadow", {
    configurable: true,
    writable: true,
    value: function (options) {
      const root = original.call(this, options);
      if (options?.mode === "closed" && !hosts.has(this)) {
        hosts.add(this);
        count++;
      }
      return root;
    },
  });
  Object.defineProperty(window, key, {
    value: Object.freeze({ count: () => count }),
    configurable: false,
  });
  return { installed: true, coverage: "since_install_only" };
}
