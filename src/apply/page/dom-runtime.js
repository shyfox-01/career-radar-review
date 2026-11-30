// Embedded into the exported functions at import time, never installed as a page global.
//
// Parts of the question reading below are adapted from third-party code; see
// THIRD_PARTY_NOTICES.md. Each adapted function says which.
//
// Adapted from summitsingh/ai-job-pilot schema_dump.py (DUMP_JS: labelFor, groupQuestion,
// cardQuestions) @ 79b1cae1b794808e993105583d901fbb9f95b933
//   MIT License
//   Copyright (c) 2026 Summit Singh Thakur
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this
//   software and associated documentation files (the "Software"), to deal in the Software
//   without restriction, including without limitation the rights to use, copy, modify,
//   merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following
//   conditions:
//   The above copyright notice and this permission notice shall be included in all copies
//   or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
//   INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
//   HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
//   OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// Adapted from microsoft/playwright packages/injected/src/roleUtils.ts (getIdRefs, the
// order of getTextAlternativeInternal for form controls, and its rule that a control
// embedded in a label adds nothing to the label's text) @ 049226728d2da8054db18b04782a9848b755855e
//   Copyright (c) Microsoft Corporation.
//   Licensed under the Apache License, Version 2.0 (the "License"); you may not use this
//   file except in compliance with the License. You may obtain a copy of the License at
//   http://www.apache.org/licenses/LICENSE-2.0
//   Unless required by applicable law or agreed to in writing, software distributed under
//   the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF
//   ANY KIND, either express or implied. See the License for the specific language
//   governing permissions and limitations under the License.
//   Modified: rewritten as plain JavaScript without the full accessible-name engine;
//   embedded controls are left out instead of contributing their value, so a typed value
//   never becomes part of a question.
//
// Adapted from browser-use/browser-use-pi src/ax.ts (POINT_JS: the covered-by check through
// elementFromPoint, and CENTER_JS) @ 3583b8a10a2cf393956ad75c32fec302b227aa32
//   MIT License
//   Copyright (c) 2026 Browser Use contributors
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this
//   software and associated documentation files (the "Software"), to deal in the Software
//   without restriction, including without limitation the rights to use, copy, modify,
//   merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following
//   conditions:
//   The above copyright notice and this permission notice shall be included in all copies
//   or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
//   INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
//   HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
//   OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//   Modified: names what covers the target (a cookie notice, a sign-in dialog or something
//   else) instead of throwing, never counts an element that holds the target as covering
//   it, and runs inside the page function that clicks.
//
// Adapted from berellevy/job_app_filler src/shared/utils/getElements.ts (waitForElement) and
// src/inject/app/services/formFields/workday/FileMulti.ts (the file-upload-successful
// receipt) @ 6d6062cb98bbe70c2946d9d43b519a01b19da448
//   Copyright © 2024-present, Dovber Levy. All rights reserved.
//   Redistribution and use in source and binary forms, with or without modification, are
//   permitted provided that the following conditions are met:
//   Redistributions of source code must retain the above copyright notice, this list of
//   conditions and the following disclaimer.
//   Redistributions in binary form must reproduce the above copyright notice, this list of
//   conditions and the following disclaimer in the documentation and/or other materials
//   provided with the distribution.
//   Neither the name of the copyright holder nor the names of its contributors may be used
//   to endorse or promote products derived from this software without specific prior
//   written permission.
//   THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
//   EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
//   MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL
//   THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
//   SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT
//   OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
//   INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
//   LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE
//   USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
//   Modified: plain JavaScript; waits on a predicate instead of an XPath.
//
// Workday facts (the step button ids, the "beecatcher" field for robots) are from
// feder-cr/Jobs_Applier_AI_Agent src/aihawk/plugins/workday.md
// @ 0ce8c9678e40b6409ed3bae2e6f6e55e683e33ce (MIT, Copyright (c) 2026 feder-cr).
export function createPageDOM(logic) {
  const { cleanText: clean, cleanQuestion, identifyPlatform, buildLocator } = logic;
  // 投递 and 立即沟通 send at once on a job board and open a form on a company's own site.
  const onBoard = () =>
    typeof window === "undefined" || logic.jobBoard(window.location?.hostname ?? "");
  const classifyButton = (value) => logic.classifyButton(value, { board: onBoard() });
  const controls =
    'input,textarea,select,[role="combobox"],[role="radio"],[role="checkbox"],button[aria-haspopup="listbox"]';
  const boxSelector =
    ".field,.form-group,.application-question,.application-field,.application--field,.input-wrapper,.select__container,fieldset";
  const query = (root, selector) => [...root.querySelectorAll(selector)];
  const text = (element) => clean(element?.innerText ?? element?.textContent);
  const attr = (element, name) => element?.getAttribute(name) ?? "";
  // The words a page puts into a button from outside the button's shadow root
  // (<x-button>Submit</x-button> drawing <button><slot></slot></button>): its own text has none.
  const slotted = (element) =>
    clean(
      query(element, "slot")
        .flatMap((slot) => slot.assignedNodes?.({ flatten: true }) ?? [])
        .map((node) => node.innerText ?? node.textContent ?? "")
        .join(" "),
    );
  function visible(element) {
    if (!element || element.closest('[hidden],[aria-hidden="true"],script,style')) return false;
    const style = element.ownerDocument.defaultView.getComputedStyle(element);
    return (
      style.visibility !== "hidden" &&
      style.visibility !== "collapse" &&
      style.display !== "none" &&
      element.getClientRects().length > 0
    );
  }
  function announcementOnly(element) {
    const box = element.getBoundingClientRect?.();
    return Boolean(box && box.width <= 2 && box.height <= 2);
  }
  function captchaMarker(element) {
    const source = `${attr(element, "src")} ${attr(element, "title")}`;
    return (
      element.tagName === "IFRAME" &&
      /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile/iu.test(source)
    );
  }
  function activeCaptcha(element) {
    if (!visible(element)) return false;
    if (
      /^(?:g-recaptcha-response|h-captcha-response|cf-turnstile-response)$/iu.test(
        attr(element, "name"),
      )
    )
      return false;
    const source = `${attr(element, "src")} ${attr(element, "title")}`;
    const challenge = /\/bframe\b|\/challenge(?:\.html)?(?:[/?#]|$)/iu.test(source);
    if (
      !challenge &&
      (attr(element, "data-size") === "invisible" ||
        /(?:[?&]size=invisible|\/invisible(?:[/?#]|$))/iu.test(source) ||
        element.closest('.grecaptcha-badge,[data-size="invisible"]'))
    )
      return false;
    const box = element.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return false;
    if (element.tagName === "IFRAME") return true;
    // Container/class presence alone includes invisible widgets and v3 submit
    // buttons. Require an actual widget, checkbox or explicit challenge prompt.
    return (
      ["normal", "compact", "flex"].includes(attr(element, "data-size")) ||
      [
        ...(element.querySelectorAll?.('iframe,input[type="checkbox"],[role="checkbox"]') ?? []),
      ].some((node) =>
        node.tagName === "IFRAME" ? captchaMarker(node) && activeCaptcha(node) : visible(node),
      ) ||
      /verify (?:you are|that you are)|i(?:'|’)m not a robot|complete (?:the|this) (?:captcha|challenge)|请完成验证|人机验证/iu.test(
        text(element),
      )
    );
  }
  function disabled(element) {
    return element.matches(":disabled") || attr(element, "aria-disabled") === "true";
  }
  function safeWidgetClick(element) {
    // A custom option rendered as a default <button> can otherwise submit its form.
    const actionable = element.closest('button,input[type="submit"],input[type="image"],a[href]');
    if (actionable && !(actionable.tagName === "BUTTON" && actionable.type === "button"))
      return false;
    return ![
      "next",
      "review",
      "submit",
      "apply",
      "direct",
      "manual",
      "linkedin",
      "resume",
      "last_application",
    ].includes(classifyButton(text(element)));
  }
  // Workday reads its step from one marked item of the progress bar. Screen-reader
  // prefixes such as "current step 2 of 6" are not part of the step's name.
  const workdayActiveStep = () =>
    clean(
      query(document, "[data-automation-id='progressBarActiveStep']")
        .filter(visible)
        .map((node) =>
          text(node).replace(/^(?:current step \d+ of \d+|当前步骤\s*\d+\s*\/\s*\d+)\s*/iu, ""),
        )
        .join(" "),
    );
  let workdayPage = { step: "", kind: "form" };
  // Workday's step button, known by its id when its caption is in a language the program does
  // not read. Only on a step that is not the last one: on Review the same button sends.
  function workdayStepButton(element) {
    if (!logic.WORKDAY_NEXT_IDS.includes(attr(element, "data-automation-id"))) return null;
    if (!isWorkday(element) || workdayPage.kind !== "form") return null;
    if (query(document, "[data-automation-id='reviewJobApplicationPage']").length) return null;
    const items = query(
      document,
      "[data-automation-id='progressBarActiveStep'],[data-automation-id='progressBarInactiveStep'],[data-automation-id='progressBarCompletedStep']",
    );
    const active = items.findIndex(
      (node) => attr(node, "data-automation-id") === "progressBarActiveStep",
    );
    return items.length >= 2 && active >= 0 && active < items.length - 1 ? "next" : null;
  }
  const isWorkday = (element) => profileFor(element).platform === "workday";
  const workdayPrompt = (element) =>
    element.tagName === "INPUT" && attr(element, "data-uxi-widget-type") === "selectinput";
  // A menu item that opens a further level of choices, not a final answer.
  const hierarchical = (option) =>
    attr(option, "data-uxi-multiselectlistitem-hassidecharm") === "true" ||
    Boolean(option.querySelector("[data-uxi-multiselectlistitem-hassidecharm='true']"));
  function workdayFileLabel(element) {
    for (let node = element.parentElement; node; node = node.parentElement) {
      const heading = node.querySelector('h2,h3,h4,[role="heading"]');
      if (heading)
        return /resume|\bcv\b|curriculum|autofill|简历|履历/iu.test(text(heading))
          ? "Resume/CV"
          : "Attachment";
    }
    return "Attachment";
  }
  // Adapted from Playwright getIdRefs: ASCII-whitespace separated, the first element per id,
  // each element once.
  function idRefs(element, ref) {
    const root = element.getRootNode();
    const ids = ref.split(/[ \t\n\f\r]+/u).filter(Boolean);
    if (!ids.length) return [];
    const nodes = query(root, "[id]");
    const out = [];
    for (const id of ids) {
      const node = nodes.find((candidate) => candidate.id === id);
      if (node && !out.includes(node)) out.push(node);
    }
    return out;
  }
  function labelled(element) {
    return clean(
      idRefs(element, attr(element, "aria-labelledby"))
        .map((node) => text(node))
        .join(" "),
    );
  }
  // Labels, questions and Lever card texts read during one collect; reset by collect because
  // filling can change the page between reads.
  let names = new Map();
  let cardTexts = new Map();
  const embedded =
    'input,select,textarea,button,[role="combobox"],[role="listbox"],[role="option"],[role="radio"],[role="checkbox"],[role="textbox"]';
  function hiddenText(node) {
    if (node.matches("script,style,template,noscript") || attr(node, "aria-hidden") === "true")
      return true;
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    return style.display === "none" || style.visibility === "hidden";
  }
  // Visible text in reading order, leaving out controls and whatever `skip` names.
  function visibleText(container, skip) {
    let out = "";
    const walk = (node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) out += child.nodeValue;
        if (child.nodeType !== 1) continue;
        if (child.matches(embedded) || hiddenText(child) || skip(child)) continue;
        const inline = child.ownerDocument.defaultView.getComputedStyle(child).display === "inline";
        if (!inline) out += " ";
        walk(child);
        if (!inline) out += " ";
      }
    };
    walk(container);
    return clean(out);
  }
  // The visible text of a label or question box without the controls inside it. With
  // `strict`, any part that holds the control itself is left out as well, so a label that
  // wraps the whole field ("Full name" plus the input and its menu) gives only its caption.
  // Playwright's rule adds an embedded control's value; we add nothing.
  function captionText(container, element, strict = true) {
    const value = visibleText(
      container,
      (child) => child === element || (strict && child.contains(element)),
    );
    return value || !strict || !container.contains(element)
      ? value
      : captionText(container, element, false);
  }
  // The accessible name of a form control, in the order of Playwright's
  // getTextAlternativeInternal: aria-labelledby, aria-label, associated labels, title.
  // The placeholder is left out; it is a hint, not a question.
  function accessibleName(element) {
    return (
      labelled(element) ||
      clean(attr(element, "aria-label")) ||
      clean([...(element.labels ?? [])].map((node) => captionText(node, element)).join(" ")) ||
      clean(attr(element, "title"))
    );
  }
  // Adapted from ai-job-pilot cardQuestions: Lever keeps each custom card's questions as
  // JSON in a hidden input of the card; "cards[<card>][field<N>]" is question N.
  function leverCards(element) {
    const root = element.getRootNode();
    if (cardTexts.has(root)) return cardTexts.get(root);
    const texts = new Map();
    for (const hidden of query(root, 'input[type="hidden"]')) {
      const raw = hidden.value;
      if (!raw || raw.length > 200000 || !/^\s*\{/u.test(raw)) continue;
      let definition = null;
      try {
        definition = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!definition || !Array.isArray(definition.fields)) continue;
      let card = /^cards\[([^\]]+)\]/u.exec(hidden.name)?.[1];
      // Without a card name on the hidden input, the nearest card inputs say which card it is.
      for (let scope = hidden.parentElement; !card && scope; scope = scope.parentElement) {
        const named = query(scope, '[name^="cards["]').find((node) => node !== hidden);
        if (named) card = /^cards\[([^\]]+)\]/u.exec(named.name)?.[1];
      }
      if (!card) continue;
      definition.fields.forEach((field, index) => {
        if (field && typeof field.text === "string" && clean(field.text))
          texts.set(`${card}:${index}`, clean(field.text).slice(0, 280));
      });
    }
    cardTexts.set(root, texts);
    return texts;
  }
  // A question the application system states outside the control's own label.
  function platformQuestion(element) {
    // Adapted from ai-job-pilot labelFor: Ashby titles each question block.
    const title = element
      .closest("[data-field-path]")
      ?.querySelector(".ashby-application-form-question-title");
    if (title && visible(title)) {
      const value = captionText(title, element);
      if (value) return value;
    }
    const card = /^cards\[([^\]]+)\]\[field(\d+)\]$/u.exec(attr(element, "name"));
    return card ? (leverCards(element).get(`${card[1]}:${card[2]}`) ?? "") : "";
  }
  const peerTypes = '[role="radio"],[role="checkbox"],input[type="radio"],input[type="checkbox"]';
  // A label naming one of these choices is an answer, not the question.
  function choiceLabel(node, peers) {
    return (
      node.tagName === "LABEL" &&
      (peers.includes(node.control) || peers.some((peer) => node.contains(peer)))
    );
  }
  // Our container rules, extended upward: the first question box around the control that
  // shows a caption. Past the nearest box, a box that holds another question's control is
  // never used.
  function containerLabel(element, peers = null) {
    const own = peers ?? [element];
    const profile = profileFor(element);
    const selector = `${profile.containers},${boxSelector}`;
    let box = element.closest(selector);
    for (let depth = 0; box && depth < 6; depth++) {
      if (
        depth > 0 &&
        query(box, controls).some(
          (node) => !own.includes(node) && fieldType(node) && node.type !== "hidden",
        )
      )
        return "";
      for (const node of query(
        box,
        "legend,.application-label,.field-label,.input-label,.ashby-application-form-question-title,label",
      )) {
        if (peers && choiceLabel(node, peers)) continue;
        if (node.tagName === "LABEL" && node.control && node.control !== element) continue;
        const value = node.contains(element) ? captionText(node, element) : text(node);
        if (value) return value;
      }
      box = box.parentElement?.closest(selector);
    }
    return "";
  }
  // The nearest visible text before the control in reading order, when nothing names it.
  // Stops at another control, so it never borrows the question of the field before.
  function precedingText(element) {
    const root = element.getRootNode();
    const walker = element.ownerDocument.createTreeWalker(root, 5);
    walker.currentNode = element;
    for (let steps = 0; steps < 300 && walker.previousNode(); steps++) {
      const node = walker.currentNode;
      if (node.nodeType === 1) {
        if (!node.contains(element) && node.matches(embedded) && fieldType(node) !== null)
          return "";
        continue;
      }
      const host = node.parentElement;
      if (
        !host ||
        host.closest(
          'script,style,template,noscript,option,[role="listbox"],[role="option"],[aria-hidden="true"]',
        )
      )
        continue;
      const value = clean(node.nodeValue);
      if (!value || /^[*＊✱:：]+$/u.test(value) || !visible(host)) continue;
      return clean(host.contains(element) ? value : text(host)).slice(0, 280);
    }
    return "";
  }
  // A name the page made for itself: "cards[…][field3]", a UUID, "question_123".
  function machineName(value, element) {
    return (
      [element.name, element.id].includes(value) &&
      /[[\]_]|\d{3,}|[a-z][A-Z]|^[0-9a-f-]{20,}$/u.test(value)
    );
  }
  function profileFor(element) {
    const realm = element.ownerDocument.defaultView;
    let platform = identifyPlatform(realm.location.hostname).platform;
    const form = element.form ?? element.closest("form");
    if (platform === "generic" && form?.hasAttribute("action")) {
      try {
        platform = identifyPlatform(
          new realm.URL(form.action, element.ownerDocument.URL).hostname,
        ).platform;
      } catch {
        /* Keep generic behavior without trustworthy ATS evidence. */
      }
    }
    return logic.platformFields(platform);
  }
  function label(element) {
    if (!names.has(element)) names.set(element, computeLabel(element));
    return names.get(element);
  }
  function computeLabel(element) {
    const profile = profileFor(element);
    if (profile.platform === "workday") return workdayLabel(element, profile);
    // A choice's own name ("Yes", "Summer 2027") is its option label; questionFor finds the
    // question of the group.
    const choice =
      ["radio", "checkbox"].includes(element.type) ||
      ["radio", "checkbox"].includes(attr(element, "role"));
    const hint = clean(attr(element, "placeholder") || attr(element, "data-placeholder"));
    const weak = (value) =>
      logic.standInQuestion(value) ||
      (hint && logic.cleanQuestion(value).toLowerCase() === hint.toLowerCase()) ||
      machineName(value, element);
    let fallback = "";
    for (const candidate of [
      () => (choice ? "" : platformQuestion(element)),
      () => accessibleName(element),
      () =>
        element.type === "file" && Object.hasOwn(profile.files, element.id || element.name)
          ? profile.files[element.id || element.name]
          : "",
      // Greenhouse names an upload by its group ("Resume/CV"); the label only says "Attach".
      () => (element.type === "file" ? labelled(element.closest('[role="group"]') ?? element) : ""),
      () => containerLabel(element),
      () => (choice ? "" : precedingText(element)),
    ]) {
      const value = clean(candidate());
      if (!value) continue;
      if (choice || !weak(value)) return value;
      fallback ||= value;
    }
    return fallback || clean(element.placeholder || element.name || element.id);
  }
  // Workday keeps the reading it was tested with on real tenants.
  function workdayLabel(element, profile) {
    // Workday's aria-labels add the caption ("Select One") and "Required" to the name.
    const own =
      clean([...(element.labels ?? [])].map(text).join(" ")) ||
      (["radio", "checkbox"].includes(element.type)
        ? ""
        : text(element.closest(profile.containers)?.querySelector("label,legend")));
    if (own) return own;
    if (element.type === "file") return workdayFileLabel(element);
    return (
      labelled(element) ||
      clean(attr(element, "aria-label")) ||
      clean([...(element.labels ?? [])].map(text).join(" ")) ||
      (element.type === "file" && Object.hasOwn(profile.files, element.id || element.name)
        ? profile.files[element.id || element.name]
        : "") ||
      text(
        element
          .closest(`${profile.containers},${boxSelector}`)
          ?.querySelector("legend,.application-label,.field-label,.input-label,label"),
      ) ||
      clean(element.placeholder || element.name || element.id)
    );
  }
  function secret(element) {
    return (
      element.type === "password" ||
      /password|one-time-code/iu.test(element.autocomplete ?? "") ||
      /password|passcode|captcha|verification.?code|one.?time|security.?code|\botp\b|密码|验证码/iu.test(
        [element.id, element.name, label(element)].join(" "),
      )
    );
  }
  function fieldType(element) {
    if (workdayPrompt(element)) return "combobox";
    const role = attr(element, "role");
    if (role === "combobox" || attr(element, "aria-haspopup") === "listbox") return "combobox";
    if (["radio", "checkbox"].includes(role)) return role;
    if (element.tagName === "SELECT") return "select";
    if (element.tagName === "TEXTAREA") return "textarea";
    const type = element.type || "text";
    return [
      "text",
      "email",
      "tel",
      "number",
      "date",
      "month",
      "radio",
      "checkbox",
      "file",
    ].includes(type)
      ? type
      : null;
  }
  // Adapted from ai-job-pilot DUMP_JS: an unnamed upload inside an "Autofill from resume"
  // panel (Ashby) is a helper, not the application's resume question; using it rewrites
  // answers already on the page.
  function autofillUpload(element) {
    // Workday's own resume step is called "Autofill with Resume" and is the real upload.
    if (element.type !== "file" || element.id || element.name || element.required) return false;
    if (isWorkday(element)) return false;
    if ([...(element.labels ?? [])].length) return false;
    for (let node = element.parentElement, depth = 0; node && depth < 6; depth++) {
      if (/autofill|自动填写|自动填充/iu.test(text(node))) return true;
      node = node.parentElement;
    }
    return false;
  }
  // A field for robots only (Workday's "beecatcher", named "website"): filling it marks the
  // applicant as a robot, so it is never a question.
  function honeypot(element) {
    return (
      attr(element, "data-automation-id") === "beecatcher" ||
      Boolean(element.closest?.("[data-automation-id='beecatcher']")) ||
      /\bfor robots only\b/iu.test(
        [attr(element, "aria-label"), ...[...(element.labels ?? [])].map(text)].join(" "),
      )
    );
  }
  function usable(element) {
    if (!fieldType(element) || secret(element) || honeypot(element)) return false;
    const profile = profileFor(element);
    if (profile.exclude && element.closest(profile.exclude)) return false;
    if (autofillUpload(element)) return false;
    if (
      element.matches("input,textarea") &&
      !workdayPrompt(element) &&
      element.parentElement?.closest('[role="combobox"]')
    )
      return false;
    return (
      visible(element) ||
      (["file", "radio", "checkbox"].includes(fieldType(element)) &&
        ([...(element.labels ?? [])].some(visible) ||
          (element.type === "file" && visible(element.closest(boxSelector))) ||
          // Workday hides the file input behind its drop zone.
          (element.type === "file" &&
            profile.platform === "workday" &&
            visible(
              element.closest(`${profile.containers},[data-automation-id='file-upload-drop-zone']`),
            ))))
    );
  }
  function path(element) {
    const parts = [];
    for (let node = element; node?.nodeType === 1; node = node.parentElement) {
      const siblings = [...(node.parentNode?.children ?? [])].filter(
        (other) => other.tagName === node.tagName,
      );
      parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})`);
    }
    return parts.join(" > ");
  }
  function targetFor(element) {
    const root = element.getRootNode();
    return buildLocator({
      id: element.id,
      idUnique:
        !!element.id && query(root, "[id]").filter((node) => node.id === element.id).length === 1,
      name: element.name,
      nameUnique:
        !!element.name &&
        query(root, "[name]").filter((node) => node.name === element.name).length === 1,
      path: path(element),
    }).target;
  }
  function findTarget(root, target) {
    if (!target) return [];
    if (target.by === "id") return query(root, "[id]").filter((node) => node.id === target.value);
    if (target.by === "name")
      return query(root, "[name]").filter((node) => node.name === target.value);
    if (target.by === "path") {
      try {
        return query(root, target.value);
      } catch {
        return [];
      }
    }
    return [];
  }
  // The section an Add control belongs to, in the page's words: the caption when it names the
  // section ("Add Work Experience"), and the nearest heading or title before it, within its
  // own block or the blocks around it.
  function addSection(element, caption) {
    const own = clean(
      String(caption ?? "").replace(
        /^\+?\s*(?:add(?: an?| another| more| new)?|添加|新增|增加)\s*/iu,
        "",
      ),
    );
    const title =
      'h1,h2,h3,h4,h5,h6,legend,[role="heading"],[class*="title" i],[class*="heading" i],[class*="header" i]';
    let found = "";
    let node = element;
    for (let depth = 0; node && depth < 6 && !found; depth++, node = node.parentElement) {
      for (let sib = node.previousElementSibling; sib && !found; sib = sib.previousElementSibling) {
        if (!visible(sib)) continue;
        if (sib.matches(title)) found = text(sib);
        else if (sib.matches("fieldset,section")) break;
      }
      if (!found && node !== element && node.matches?.("fieldset,section,[role='group']"))
        found = text(node.querySelector('legend,h1,h2,h3,h4,[role="heading"]'));
    }
    return clean([own, found && found !== own ? found : ""].filter(Boolean).join(" · ")).slice(
      0,
      120,
    );
  }
  // What a field says about its form beyond its question: placeholder, help text it points
  // to, a title, and a digits-only pattern.
  function hintFor(element, question) {
    const words = [
      attr(element, "placeholder"),
      attr(element, "data-placeholder"),
      attr(element, "title"),
      ...attr(element, "aria-describedby")
        .split(/\s+/u)
        .filter(Boolean)
        .map((id) => text(element.ownerDocument.getElementById(id))),
    ]
      .map((value) => clean(value))
      .filter((value) => value && value.toLowerCase() !== String(question).toLowerCase());
    const pattern = attr(element, "pattern");
    if (
      /^\^?(?:\[0-9\]|\\d)(?:[*+]|\{\d+(?:,\d*)?\})\$?$/u.test(pattern) ||
      attr(element, "inputmode") === "numeric"
    )
      words.push("digits only");
    return clean([...new Set(words)].join(" · ")).slice(0, 200);
  }
  // Whether the form shows a step after this one: true when a list of steps marks the current
  // one and more follow it, or the page says "Step 2 of 5" (第 2 步，共 5 步, 步骤 2/5); false
  // when the marked or numbered step is the last; null when it shows neither.
  function stepsLeft(root, words) {
    const number =
      /\bstep\s*(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/iu.exec(words) ??
      /第\s*(\d{1,2})\s*步\s*[，,/]?\s*共\s*(\d{1,2})\s*步/u.exec(words) ??
      /步骤\s*(\d{1,2})\s*\/\s*(\d{1,2})/u.exec(words);
    if (number && Number(number[1]) >= 1 && Number(number[1]) <= Number(number[2]))
      return Number(number[1]) < Number(number[2]);
    const current = query(root, '[aria-current="step"],.current-step').filter(visible)[0];
    if (!current) return null;
    const item = current.closest("li") ?? current;
    const items = [...(item.parentElement?.children ?? [])].filter(visible);
    const at = items.indexOf(item);
    return items.length >= 2 && at >= 0 ? at < items.length - 1 : null;
  }
  // A step indicator: a progress bar or a list of the form's steps.
  const PROGRESS =
    '[role="progressbar"],[aria-label*="progress" i],[class*="progress" i],[class*="stepper" i],[data-automation-id*="progressBar" i],ol[class*="step" i],ul[class*="step" i],nav[aria-label*="step" i]';
  const SECTION_SELECTOR = "fieldset,section,[data-section-type],.education-item,.experience-item";
  const TITLE = 'h1,h2,h3,h4,h5,h6,legend,[role="heading"],[class*="title" i],[class*="heading" i]';
  const EDUCATION_WORDS =
    /education|academic|qualifications?|university|institution|school|degree|polytechnic|教育|学历|學歷|院校/iu;
  const EMPLOYMENT_WORDS =
    /employment|experience|career history|positions? held|current position|most recent job|previous employer|internship|work history|工作经历|工作經歷|工作经验|任职经历|工作履历|实习/iu;
  const blockKind = (words) =>
    EDUCATION_WORDS.test(words) ? "education" : EMPLOYMENT_WORDS.test(words) ? "employment" : null;
  // The nearest title before a field within a few levels around it, and the block it titles.
  function nearTitle(element) {
    let node = element;
    for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
      if (node !== element && node.matches("form,main,body")) break;
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
        // A bold line of its own ("Reference 1") titles the block it opens.
        if (!visible(sib) || !sib.matches(`${TITLE},b,strong`) || sib.querySelector(embedded))
          continue;
        const words = text(sib);
        if (words && words.length <= 80) return { text: words, block: node.parentElement };
      }
    }
    return null;
  }
  const sectionNodes = new WeakMap();
  function contextFor(element) {
    const profile = profileFor(element);
    // Workday's Voluntary Disclosures and Self Identify steps are the person's own choice,
    // field by field; set before the locator so reading and filling agree.
    if (profile.platform === "workday" && workdayPage.kind === "voluntary")
      return {
        context: workdayPage.step || "Voluntary disclosure",
        sectionType: "voluntary",
        repeatIndex: null,
      };
    const voluntary = element.closest(profile.voluntary);
    if (voluntary)
      return {
        context: text(voluntary.querySelector("legend,h2,h3")) || "Voluntary disclosure",
        sectionType: "voluntary",
        repeatIndex: null,
      };
    // A titled block inside a larger section ("Education 1" inside "My Experience") is the
    // field's own section: the nearest title before the field, closer than any section around
    // it, when it names a school or a job.
    if (profile.platform !== "workday") {
      const outer = element.parentElement?.closest(SECTION_SELECTOR) ?? null;
      const near = nearTitle(element);
      const kind = near && blockKind(near.text);
      if (kind && near.block && (!outer || (outer !== near.block && outer.contains(near.block)))) {
        sectionNodes.set(element, near.block);
        return { context: near.text, sectionType: kind, repeatIndex: null };
      }
    }
    for (let section = element.parentElement; section; section = section.parentElement) {
      if (
        !section.matches(
          `fieldset,section,[data-section-type],.education-item,.experience-item,.eeo,.eeoc,#eeoc_fields,#eeoc${profile.sections ? `,${profile.sections}` : ""}`,
        )
      )
        continue;
      const heading =
        text(section.querySelector('legend,h2,h3,[role="heading"]')) ||
        (profile.sections ? labelled(section) || text(section.querySelector("h4")) : "");
      const marker = `${attr(section, "data-section-type")} ${attr(section, "data-automation-id")} ${section.id} ${section.className} ${heading}`;
      const sectionType =
        /\beeo\b|eeoc|voluntary|equal employment opportunity|自愿|平等就业/iu.test(marker)
          ? "voluntary"
          : /declaration|attestation|声明|聲明/iu.test(marker)
            ? "declaration"
            : /consent|同意/iu.test(marker)
              ? "consent"
              : /education|academic|qualifications?|university|institution|school|degree|polytechnic|教育|学历|學歷|院校/iu.test(
                    marker,
                  )
                ? "education"
                : /employment|experience|career history|positions? held|current position|most recent job|previous employer|internship|工作经历|工作經歷|工作经验|任职经历|工作履历/iu.test(
                      marker,
                    )
                  ? "employment"
                  : null;
      if (sectionType) {
        const explicit = attr(section, "data-repeat-index");
        sectionNodes.set(element, section);
        // Missing indices are inferred in collect, shared by read and fill validation.
        const repeatIndex = /^(?:0|[1-9]\d*)$/u.test(explicit) ? Number(explicit) : null;
        return { context: heading, sectionType, repeatIndex };
      }
    }
    const context = text(element.closest("fieldset,section")?.querySelector("legend,h2,h3"));
    return {
      // Workday's address block changes with the country; keep its fields together.
      context:
        context ||
        (profile.platform === "workday" &&
        (/^address--/u.test(element.id) || element.id === "country--country")
          ? "Address"
          : ""),
      sectionType: null,
      repeatIndex: null,
    };
  }
  function groupFor(element, all) {
    if (fieldType(element) !== "radio") return [element];
    const container = element.closest('fieldset,[role="radiogroup"]');
    if (!container && !element.name) return [element];
    return all.filter(
      (other) =>
        fieldType(other) === "radio" &&
        other.getRootNode() === element.getRootNode() &&
        other.form === element.form &&
        other.name === element.name &&
        other.closest('fieldset,[role="radiogroup"]') === container,
    );
  }
  // The other choices of the same question, found without the page-wide control list.
  function choicePeers(element) {
    const type = fieldType(element);
    const group = element.closest('fieldset,[role="radiogroup"]');
    const scope = group ?? element.closest("[data-field-path]");
    const candidates = scope
      ? query(scope, peerTypes)
      : element.name
        ? query(element.getRootNode(), peerTypes).filter(
            (node) => node.name === element.name && node.form === element.form,
          )
        : [element];
    const peers = candidates.filter((node) => fieldType(node) === type);
    return peers.includes(element) ? peers : [element];
  }
  // Adapted from ai-job-pilot groupQuestion: the text around a group of choices, with the
  // choices' own names taken out, is the question. Names are removed only as whole words
  // ("No" leaves "Notice period" alone), and a box that holds another question's control is
  // never used.
  function groupQuestion(element, peers, choices) {
    let node = element.parentElement;
    for (let depth = 0; depth < 5 && node && node !== node.ownerDocument.body; depth++) {
      if (query(node, controls).some((other) => !peers.includes(other) && fieldType(other))) break;
      // The choices' own labels are left out whole; their names are also taken out of any
      // remaining text, as the original does.
      let value = visibleText(node, (child) => choiceLabel(child, peers));
      for (const choice of choices) {
        if (!choice) continue;
        const escaped = choice.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
        value = value.replace(
          new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"),
          " ",
        );
      }
      value = clean(value);
      if (value.length >= 12 && value.length <= 280) return value;
      node = node.parentElement;
    }
    return "";
  }
  function questionFor(element) {
    const type = fieldType(element);
    if (type !== "radio" && type !== "checkbox") {
      const own = cleanQuestion(label(element));
      // One part of a date ("Month", "YYYY") is named with its group: "From Month".
      if (!isWorkday(element) && /^(?:month|year|day|mm|yyyy|yy|dd|月份?|年份?|日)$/iu.test(own)) {
        const group = element.closest('[role="group"],fieldset');
        const whole = group
          ? cleanQuestion(
              labelled(group) ||
                attr(group, "aria-label") ||
                text(group.querySelector(":scope > legend")),
            )
          : "";
        if (whole && whole.toLowerCase() !== own.toLowerCase()) return `${whole} ${own}`;
      }
      return own;
    }
    const group = element.closest('fieldset,[role="radiogroup"]');
    const legacy = () =>
      labelled(group ?? element) ||
      attr(group, "aria-label") ||
      text(group?.querySelector("legend,.field-label"));
    if (isWorkday(element))
      return cleanQuestion(type === "radio" ? legacy() || label(element) : label(element));
    // A lone checkbox's own statement is its question unless it is only "Yes".
    const own = cleanQuestion(label(element));
    if (type === "checkbox" && own && !logic.standInQuestion(own)) return own;
    const peers = type === "radio" ? choicePeers(element) : [element];
    const choices = peers.map((node) => cleanQuestion(label(node)));
    const folded = choices.map((choice) => choice.toLowerCase());
    for (const candidate of [
      () => (group ? legacy() : ""),
      () => platformQuestion(element),
      () => containerLabel(element, peers),
      () => groupQuestion(element, peers, choices),
      () => precedingText(peers[0]),
    ]) {
      const value = cleanQuestion(candidate());
      if (value && !logic.standInQuestion(value) && !folded.includes(value.toLowerCase()))
        return value;
    }
    return own;
  }
  function menus(element) {
    const root = element.getRootNode();
    const ids = `${attr(element, "aria-controls")} ${attr(element, "aria-owns")}`
      .split(/\s+/u)
      .filter(Boolean);
    if (ids.length)
      return query(root, "[id]").filter((node) => ids.includes(node.id) && visible(node));
    // Workday lists the chosen values as a listbox too; those are not choices.
    const local = query(element.closest(boxSelector) ?? element, '[role="listbox"]').filter(
      (node) => visible(node) && attr(node, "data-automation-id") !== "selectedItemList",
    );
    if (local.length || !isWorkday(element)) return local;
    // Workday renders the open menu in one popup layer at the end of the page.
    const popups = query(
      element.ownerDocument,
      "[data-automation-id='activeListContainer'],[role='listbox']",
    ).filter((node) => visible(node) && attr(node, "data-automation-id") !== "selectedItemList");
    const outer = popups.filter(
      (node) => !popups.some((other) => other !== node && other.contains(node)),
    );
    return outer.length === 1 ? outer : [];
  }
  function menuOptions(element) {
    return menus(element)
      .flatMap((menu) => {
        const options = query(menu, '[role="option"]');
        return options.length || !isWorkday(element)
          ? options
          : query(
              menu,
              "[data-automation-id='promptOption'],[data-automation-id='promptLeafNode']",
            );
      })
      .filter(visible);
  }
  // Adapted from job_app_filler FileMulti: Workday adds [data-automation-id='file-upload-successful']
  // to an upload's item once the site has the file.
  function workdayUploading(item) {
    return (
      !item.querySelector("[data-automation-id='file-upload-successful']") &&
      query(item, "[role='progressbar'],[data-automation-id*='progress' i]").some(visible)
    );
  }
  function valueFor(element, group = [element]) {
    const type = fieldType(element);
    if (type === "file") {
      const names = [...(element.files ?? [])].map((file) => file.name);
      if (!isWorkday(element)) return names;
      // Workday can clear the input after reading the file; its upload list stays, and is
      // what counts once it shows.
      return workdayReceipt(element) ?? names;
    }
    if (type === "radio") {
      const selected = group.find((node) => node.checked || attr(node, "aria-checked") === "true");
      return selected ? cleanQuestion(label(selected)) : "";
    }
    return valueForControl(element, type);
  }
  // The names on Workday's upload list next to a file input, or null when it shows no list. A
  // file still uploading (a progress bar and no success receipt yet) is not listed.
  function workdayReceipt(element) {
    for (let node = element.parentElement, depth = 0; node && depth < 5; depth++) {
      const items = query(node, "[data-automation-id='file-upload-item']").filter(visible);
      const done = items
        .filter((item) => !workdayUploading(item))
        .map((item) =>
          text(
            item.querySelector(
              "[data-automation-id='file-upload-item-name'],[data-automation-id='fileName']",
            ),
          ),
        )
        .filter(Boolean);
      if (done.length) return done;
      if (items.some(workdayUploading)) return [];
      const receipts = query(
        node,
        "[data-automation-id='file-upload-item-name'],[data-automation-id='fileName']",
      )
        .filter(visible)
        .map(text)
        .filter(Boolean);
      if (receipts.length) return receipts;
      node = node.parentElement;
    }
    return null;
  }
  function valueForControl(element, type) {
    if (type === "checkbox")
      return element.checked === true || attr(element, "aria-checked") === "true";
    if (type === "select") {
      const selected = [...element.selectedOptions]
        .filter((option) => option.value !== "")
        .map(text);
      return element.multiple ? selected : (selected[0] ?? "");
    }
    if (type === "combobox" && isWorkday(element)) {
      // A Workday choice is committed only when it shows as a selected item.
      const box =
        element.closest("[data-automation-id='multiSelectContainer']") ??
        element.closest(profileFor(element).containers) ??
        element.parentElement;
      const chips = query(box, "[data-automation-id='selectedItem']")
        .filter(visible)
        .map((node) => text(node.querySelector("[data-automation-id='promptOption']") ?? node))
        .filter(Boolean);
      if (chips.length) return chips.length === 1 ? chips[0] : chips;
      if (element.tagName !== "BUTTON") return "";
      const caption = text(element);
      return /^(?:select one|请选择|选择一项)$/iu.test(caption) ? "" : caption;
    }
    if (type === "combobox") {
      const container =
        element.closest(
          ".select__container,.select__control,.field,.application-question,.input-wrapper",
        ) ?? element;
      const multiple = query(container, '[class*="multi-value__label"],[class*="multiValue"]');
      if (multiple.length) return multiple.map(text);
      const selected = container.querySelector(
        '[class*="single-value"],[class*="singleValue"],[data-selected-label]',
      );
      if (selected) return text(selected);
      const active = menuOptions(element).filter((node) => attr(node, "aria-selected") === "true");
      if (active.length === 1) return text(active[0]);
      // Search text alone is not proof that a React Select option was committed.
      return element.tagName === "BUTTON" ? text(element) : "";
    }
    return element.value ?? "";
  }
  // description: read the job description too (the page read only; every other check skips it).
  function collect({ description: withDescription = false } = {}) {
    const roots = [];
    const blockers = {
      loginRequired: false,
      captcha: false,
      closed: false,
      directSubmitEntry: false,
      applicationLimit: false,
      unsupportedFrames: 0,
      closedShadowRoots: 0,
    };
    let observedDocuments = 0;
    let documents = 0;
    names = new Map();
    cardTexts = new Map();
    const activeStep = workdayActiveStep();
    workdayPage = { step: activeStep, kind: logic.workdayStepKind(activeStep) };
    function visit(root, scope) {
      roots.push({ root, scope });
      if (root.nodeType === 9) {
        documents++;
        const observer = root.defaultView.__careerRadarShadowObservation;
        if (observer) {
          observedDocuments++;
          blockers.closedShadowRoots += observer.count();
        }
      }
      for (const node of query(root, "*")) {
        if (node.shadowRoot && visible(node))
          visit(node.shadowRoot, [...scope, { kind: "shadow", target: targetFor(node) }]);
        if (node.tagName === "IFRAME" && visible(node)) {
          // Provider frames have their own human-challenge signal. A passive
          // badge is not an unreadable application form and must not stop filling.
          if (captchaMarker(node)) continue;
          try {
            const child = node.contentDocument;
            if (!child || !child.documentElement) {
              blockers.unsupportedFrames++;
              continue;
            }
            visit(child, [...scope, { kind: "frame", target: targetFor(node), url: child.URL }]);
          } catch {
            blockers.unsupportedFrames++;
          }
        }
      }
    }
    visit(document, []);
    const fields = [];
    const records = [];
    const buttons = [];
    const errors = [];
    const steps = [];
    const unreadable = [];
    const instructions = [];
    // A one-click hint anywhere on the page (or a frame of it) and a visible way in.
    let sendHint = false;
    let entrySeen = false;
    // Ways in that send at once only if the page's one-click words count (formHere below).
    const hinted = [];
    // What the form shows of its steps (stepsLeft): a later step, the last one, or nothing.
    const stepMarks = [];
    let platform = identifyPlatform(window.location.hostname);
    for (const { root, scope } of roots) {
      const doc = root.nodeType === 9 ? root : root.ownerDocument;
      const here = identifyPlatform(doc.defaultView.location.hostname);
      if (platform.platform === "generic" && here.platform !== "generic") platform = here;
      if (!here.supported) platform = here;
      if (platform.platform === "generic") {
        for (const form of query(root, "form[action]")) {
          try {
            const formPlatform = identifyPlatform(new URL(form.action, doc.URL).hostname);
            if (formPlatform.platform !== "generic") {
              platform = formPlatform;
              break;
            }
          } catch {
            /* An invalid form action provides no platform evidence. */
          }
        }
      }
      const pageText = text(root.body ?? root);
      if (logic.directSendHint(pageText)) sendHint = true;
      stepMarks.push(stepsLeft(root, pageText));
      // Review instructions often live in the form/main content with a generic
      // document title. Only expose a bounded visible excerpt, never input values. A progress
      // bar's list of step names ("… Voluntary Disclosures, Review") is not what this step
      // says, so its words are left out; its active step is the page's step.
      // Only a small block of step names with no controls in it counts as one.
      const progress = query(root, PROGRESS).filter(
        (bar) =>
          visible(bar) &&
          !bar.querySelector("input,select,textarea,button,form,main") &&
          text(bar).length <= 300,
      );
      const withoutProgress = (node) => {
        let words = text(node);
        for (const bar of progress)
          if (node !== bar && node.contains(bar)) {
            const own = text(bar);
            if (own) words = clean(words.split(own).join(" "));
          }
        return words;
      };
      instructions.push(
        ...query(
          root,
          'main,[role="main"],form,h1,h2,[role="heading"],.instructions,.form-description',
        )
          .filter(visible)
          .filter((node) => !progress.some((bar) => bar === node || bar.contains(node)))
          .map((node) => withoutProgress(node).slice(0, 2000))
          .filter(Boolean),
      );
      if (
        query(root, 'input[type="password"]').length ||
        query(root, "form").some((form) =>
          /login|log-in|signin|sign-in/iu.test(`${form.id} ${form.name} ${attr(form, "action")}`),
        ) ||
        query(root, 'h1,h2,[role="heading"]').some(
          (node) => visible(node) && /^(?:log in|sign in|登录|登入)$/iu.test(text(node)),
        )
      )
        blockers.loginRequired = true;
      if (
        query(root, "iframe").some((node) => captchaMarker(node) && activeCaptcha(node)) ||
        query(
          root,
          '.g-recaptcha,.h-captcha,.cf-turnstile,[name="g-recaptcha-response"],[name="h-captcha-response"],[name="cf-turnstile-response"]',
        ).some(activeCaptcha)
      )
        blockers.captcha = true;
      if (
        // The same phrasings as the LinkedIn reader's closedJob (desktop/apply-entry.js).
        /(?<!\b(?:until|unless|once|when|if|till|before|after)\s+(?:the\s+|this\s+)?)\b(?:(?:job|position|vacancy)(?: posting)? (?:is |has been |has )?|role (?:is |has been |has ))(?:closed|filled|expired|no longer available)|no longer accepting applications|(?:职位|岗位|该职位|该岗位)已(?:关闭|结束|下线|失效|下架|过期|停招)|招聘已结束|已停止(?:接受申请|招聘)|停止接受申请/iu.test(
          pageText,
        )
      )
        blockers.closed = true;
      if (
        /application limit (?:reached|exceeded)|only (?:one|1) application (?:per|is allowed)|you (?:can|may) only apply (?:once|to one)|申请次数已达上限|每轮(?:只能|限)申请一(?:个|份)/iu.test(
          pageText,
        )
      )
        blockers.applicationLimit = true;
      const all = query(root, controls).filter(usable);
      const seen = new Set();
      for (const element of all) {
        if (seen.has(element)) continue;
        const group = groupFor(element, all);
        group.forEach((node) => seen.add(node));
        const type = fieldType(element);
        const question = questionFor(element);
        if (!question) continue;
        if (siteSearch(element, question)) continue;
        const context = contextFor(element);
        const target = targetFor(element);
        const locator = buildLocator({ question, type, scope, path: path(element), ...context });
        if (target.by !== "path") locator.target = target;
        const value = valueFor(element, group);
        // Workday menus open only when clicked and render in a shared popup, so a read
        // never lists their choices; filling types and accepts only an exact match.
        const searchable = type === "combobox" && isWorkday(element);
        const automationId = attr(element, "data-automation-id");
        const options = searchable
          ? []
          : type === "select"
            ? [...element.options]
                .filter(
                  (node) =>
                    !node.disabled &&
                    !node.hidden &&
                    !node.parentElement?.disabled &&
                    node.value !== "",
                )
                .map(text)
            : type === "radio"
              ? group.map((node) => cleanQuestion(label(node)))
              : type === "combobox"
                ? menuOptions(element).map(text)
                : [];
        const field = {
          key: JSON.stringify([
            scope,
            locator.target,
            type,
            context.sectionType,
            context.repeatIndex,
          ]),
          question,
          ...(["text", "textarea", "email", "tel", "number", "date", "month", "url"].includes(
            type,
          ) && hintFor(element, question)
            ? { help: hintFor(element, question) }
            : {}),
          // The nearest title above the field ("e-Signature"), when its section has none.
          ...(() => {
            if (isWorkday(element) || context.context) return {};
            const near = nearTitle(element)?.text;
            return near && near !== question ? { heading: near } : {};
          })(),
          type,
          required:
            group.some((node) => node.required || attr(node, "aria-required") === "true") ||
            /[*＊✱]|[（(](?:required|必填)[)）]/iu.test(label(element)) ||
            (type === "radio" &&
              /[*＊✱]|[（(](?:required|必填)[)）]/iu.test(
                text(element.closest('fieldset,[role="radiogroup"]')?.querySelector("legend")),
              )) ||
            // The mark can sit on a caption the question was not read from (Lever cards).
            (!isWorkday(element) &&
              /[*＊✱]|[（(](?:required|必填)[)）]/iu.test(
                containerLabel(element, type === "radio" ? group : null),
              )) ||
            // Adapted from ai-job-pilot DUMP_JS: Ashby marks a required question on its title.
            /(?:^|\s|_)required(?:\s|_|$)/iu.test(
              element
                .closest("[data-field-path]")
                ?.querySelector(".ashby-application-form-question-title")
                ?.getAttribute("class") ?? "",
            ),
          value,
          options: [...new Set(options)],
          optionsComplete: type !== "combobox",
          ...context,
          maxLength:
            Number.isInteger(element.maxLength) && element.maxLength >= 0
              ? element.maxLength
              : null,
          prefilled: Array.isArray(value)
            ? value.length > 0
            : typeof value === "boolean"
              ? value
              : value !== "",
          locator,
        };
        if (searchable) field.searchable = true;
        if (isWorkday(element)) {
          if (/countryPhoneCode/iu.test(`${element.id} ${automationId}`)) field.dialCode = true;
          if (
            /^phoneNumber--phoneNumber$|^phone-number$/u.test(element.id || automationId) &&
            document.querySelector(
              "[id$='countryPhoneCode'],[data-automation-id='countryPhoneCode']",
            )
          )
            field.dialCodeSeparate = true;
          // One part of Workday's month/day/year date control.
          if (/^dateSection(?:Month|Day|Year)-input$/u.test(automationId)) field.composite = true;
        }
        // Whether the site itself lists the file (Workday), not only the file input.
        if (type === "file" && isWorkday(element))
          field.uploadReceipt = value.length > 0 && workdayReceipt(element) !== null;
        fields.push(field);
        records.push({ field, element, group });
      }
      for (const element of query(
        root,
        'button,input[type="button"],input[type="submit"],a,[role="button"]',
      )) {
        if (
          !visible(element) ||
          element.closest('[role="listbox"]') ||
          fieldType(element) === "combobox"
        )
          continue;
        const caption = clean(
          element.tagName === "INPUT"
            ? element.value
            : text(element) || attr(element, "aria-label") || slotted(element),
        );
        let kind = classifyButton(caption) ?? workdayStepButton(element);
        // The form's own last button ("Send", "Apply", "Submit my application") on a form
        // holding the fields being filled is where the person approves, never a way in.
        if (
          (kind === null || kind === "apply" || kind === "submit") &&
          logic.finalSendCaption(caption) &&
          submitsForm(element) &&
          filledForm(activationTarget(element).form, records)
        )
          kind = "submit";
        // Any visible way in, named by the rules or only by its words ("I'm interested"),
        // is one-click when it or a block around it is marked so, or when the page says its
        // entry sends at once.
        const entryLike = kind
          ? ["apply", "manual", "linkedin", "resume", "direct"].includes(kind)
          : caption.length <= 80 &&
            logic.applyLike(caption) &&
            !/privacy|policy|notice|terms|cookie|隐私|政策|条款|声明/iu.test(caption);
        if (entryLike) entrySeen = true;
        const marked = markedDirect(element);
        // Its other names count too (aria-label, labelled-by text, title, CSS words), and a
        // way in of any kind (Apply, Apply Manually, Autofill with Resume) whose click sends a
        // form (itself, or the control its label belongs to) sends.
        const direct =
          kind === "direct" ||
          directControl(element, caption) ||
          (entryLike && marked) ||
          (["apply", "manual", "resume"].includes(kind) && submitsForm(element));
        if (direct) blockers.directSubmitEntry = true;
        // The page's own one-click words count once the whole page is read (below).
        else if (entryLike) hinted.push({ element, kind });
        if (!kind) continue;
        buttons.push({
          kind,
          text: caption,
          locator: {
            version: 1,
            scope,
            framePath: scope.filter((part) => part.kind === "frame"),
            target: targetFor(element),
          },
          disabled: disabled(element),
          directSubmit: direct,
          ...(kind === "add" ? { section: addSection(element, caption) } : {}),
          element,
        });
      }
      errors.push(
        ...query(
          root,
          '[role="alert"],.error,.field-error,.error-message,.invalid-feedback,[aria-live="assertive"],[data-automation-id="errorMessage"]',
        )
          .filter(visible)
          // A screen-reader-only announcement (Workday's "… page is loaded") is not an error.
          .filter((node) => !announcementOnly(node))
          .map(text)
          .filter(Boolean),
      );
      for (const element of all.filter((node) => attr(node, "aria-invalid") === "true")) {
        const ids = attr(element, "aria-describedby").split(/\s+/u);
        errors.push(
          ...query(root, "[id]")
            .filter((node) => ids.includes(node.id) && visible(node))
            .map(text),
        );
      }
      steps.push(
        ...query(root, '[aria-current="step"],.current-step,.step-title,[data-step-title]')
          .filter(visible)
          .map(text)
          .filter(Boolean),
      );
      if (platform.platform === "workday")
        // A labelled Workday container that gave no readable control: the person fills it.
        for (const box of query(root, "[data-automation-id^='formField']").filter(visible)) {
          if (
            box.closest(logic.platformFields("workday").exclude) ||
            box.querySelector('input[type="password"]') ||
            query(box, "input,textarea").some(honeypot) ||
            records.some((record) => box.contains(record.element))
          )
            continue;
          unreadable.push(
            cleanQuestion(text(box.querySelector("label,legend")) || "未命名的栏").slice(0, 80),
          );
        }
    }
    // A page that says its entry sends at once ("Easy Apply", 一键投递): every way in on it
    // sends at once. Not on a page that already holds an application form, with its own
    // step or final button and at least three fields to fill (SmartRecruiters names its
    // ordinary form "Easy Apply"): the form is filled, and its last button waits for the
    // person's approval as on any other form.
    const formHere =
      buttons.some((button) => ["submit", "next", "review"].includes(button.kind)) &&
      records.filter(({ field }) => field.type !== "file").length >= 3;
    // Its ways in send at once all the same and are never pressed.
    if (sendHint && entrySeen) {
      if (!formHere) blockers.directSubmitEntry = true;
      for (const { element } of hinted)
        for (const button of buttons) if (button.element === element) button.directSubmit = true;
    }
    const workday = platform.platform === "workday";
    if (workday) {
      steps.length = 0;
      if (workdayPage.step) steps.push(workdayPage.step);
    }
    // Number matching cells in document order, sharing the result with fill's
    // locator validation so reading and writing cannot disagree about the record.
    const occurrences = new Map();
    const blocks = new Map();
    for (const { field, element } of records) {
      if (!["education", "employment"].includes(field.sectionType)) continue;
      const node = sectionNodes.get(element);
      const list = blocks.get(field.sectionType) ?? [];
      if (node && !list.includes(node)) list.push(node);
      blocks.set(field.sectionType, list);
    }
    for (const { field, element } of records) {
      if (!["education", "employment"].includes(field.sectionType)) continue;
      const key = `${field.sectionType}:${cleanQuestion(field.question).toLowerCase()}`;
      const ordinal = occurrences.get(key) ?? 0;
      occurrences.set(key, ordinal + 1);
      const list = blocks.get(field.sectionType);
      const blockIndex = list.indexOf(sectionNodes.get(element));
      field.repeatIndex ??= list.length > 1 && blockIndex >= 0 ? blockIndex : ordinal;
      field.locator.repeatIndex = field.repeatIndex;
    }
    const publicButton = ({ element, kind, ...rest }) => rest;
    const navigation = Object.fromEntries(
      ["next", "review", "submit"].map((kind) => {
        const matches = buttons.filter((button) => button.kind === kind);
        return [kind, { ambiguous: matches.length > 1, buttons: matches.map(publicButton) }];
      }),
    );
    // Controls that add a block to a repeating section; one that sends a form is not one.
    const adds = buttons
      .filter(
        (button) =>
          button.kind === "add" &&
          !button.disabled &&
          !button.directSubmit &&
          !submitsForm(button.element),
      )
      .map(publicButton);
    // Workday's "Start your application" dialog sits over the job page's own Apply
    // button; only the dialog's choices are entries while it is open.
    // A cookie or other notice dialog offers no application choice and does not count.
    const entryKinds = ["apply", "manual", "linkedin", "resume", "direct"];
    const dialogs = workday
      ? query(document, '[role="dialog"],[aria-modal="true"]')
          .filter(visible)
          .filter((dialog) =>
            buttons.some(
              (button) => entryKinds.includes(button.kind) && dialog.contains(button.element),
            ),
          )
      : [];
    const entries = buttons
      .filter((button) => entryKinds.includes(button.kind))
      .filter(
        (button) => !dialogs.length || dialogs.some((dialog) => dialog.contains(button.element)),
      )
      .map(({ element, kind, ...rest }) => ({ kind, ...rest }));
    const pageKind = !workday
      ? null
      : workdayPage.kind === "review" ||
          query(document, "[data-automation-id='reviewJobApplicationPage']").some(visible)
        ? "review"
        : workdayPage.kind === "voluntary"
          ? "voluntary"
          : "form";
    // A job page's text is the job description for a job the search kept none of: the
    // description block when the page marks one, else (with no form on the page) its main
    // content, else the page; as the person reads it (no field values), at most 8000 characters.
    // Lines are kept, so the description's headings ("Requirements", "任职要求") still part it.
    const lines = (node) =>
      String(node?.innerText ?? node?.textContent ?? "")
        .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "")
        .replace(/[^\S\n]+/gu, " ")
        .replace(/ *\n[\s]*\n\s*/gu, "\n\n")
        .replace(/ *\n */gu, "\n")
        .trim();
    // A page with a form keeps only a marked description block that holds no field of it
    // (Greenhouse and Lever put the description above the form).
    const jobText = () => {
      const marked = query(
        document,
        '[class*="job-detail" i],[class*="jobdetail" i],[class*="job-description" i],[class*="jobdescription" i],[class*="job_description" i],[class*="job__description" i],[id*="job-description" i],[id*="jobdescription" i],[data-qa*="job-description" i],[data-automation-id="jobPostingDescription"],[itemprop="description"]',
      )
        .filter((node) => visible(node) && !node.querySelector("input,select,textarea"))
        .map(lines)
        .sort((a, b) => b.length - a.length)[0];
      if (fields.length) return (marked ?? "").slice(0, 8000);
      const main = query(document, 'main,[role="main"],article').filter(visible).map(lines)[0];
      return (marked || main || lines(document.body)).slice(0, 8000);
    };
    const description = withDescription ? jobText() : "";
    return {
      snapshot: {
        url: window.location.href,
        title: document.title,
        mainText: [...new Set(instructions)].join(" / ").slice(0, 2000),
        ...(description ? { jobText: description } : {}),
        ...platform,
        step: [...new Set(steps)].join(" / "),
        stepsAhead: stepMarks.includes(true) ? true : stepMarks.includes(false) ? false : null,
        ...(workday
          ? {
              pageKind,
              unreadable: [...new Set(unreadable)],
              loading: query(
                document,
                "[data-automation-id='loadingSpinner'],[data-automation-id='wd-LoadingPanel']",
              ).some(visible),
            }
          : {}),
        fields,
        navigation,
        ...(adds.length ? { adds } : {}),
        entries,
        errors: [...new Set(errors)],
        blockers,
        shadowObservation: {
          observedDocuments,
          documents,
          coverage: observedDocuments ? "since_install_only" : "unavailable",
          complete: false,
        },
      },
      records,
      buttons,
    };
  }
  function resolve(locator) {
    let root = document;
    if (locator?.version !== 1 || !Array.isArray(locator.scope)) return null;
    for (const part of locator.scope) {
      const nodes = findTarget(root, part.target);
      if (nodes.length !== 1) return null;
      try {
        root =
          part.kind === "frame"
            ? nodes[0].contentDocument
            : part.kind === "shadow"
              ? nodes[0].shadowRoot
              : null;
        if (!root || (part.kind === "frame" && root.URL !== part.url)) return null;
      } catch {
        return null;
      }
    }
    if (locator.target?.by === "label") {
      const matches = query(root, controls)
        .filter(usable)
        .filter(
          (element) =>
            questionFor(element) === locator.target.value && fieldType(element) === locator.type,
        );
      // A repeated label needs the captured structure as well as the label.
      return matches.length === 1 && path(matches[0]) === locator.target.path
        ? matches[0]
        : matches.filter((node) => path(node) === locator.target.path).length === 1
          ? matches.find((node) => path(node) === locator.target.path)
          : null;
    }
    const nodes = findTarget(root, locator.target);
    return nodes.length === 1 ? nodes[0] : null;
  }
  function setValue(element, value) {
    const realm = element.ownerDocument.defaultView;
    const prototype =
      element.tagName === "TEXTAREA"
        ? realm.HTMLTextAreaElement.prototype
        : element.tagName === "SELECT"
          ? realm.HTMLSelectElement.prototype
          : realm.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, value);
    element.dispatchEvent(new realm.Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new realm.Event("change", { bubbles: true, composed: true }));
  }
  function blur(element) {
    element.blur();
    const realm = element.ownerDocument.defaultView;
    element.dispatchEvent(new realm.FocusEvent("blur", { bubbles: false, composed: true }));
    element.dispatchEvent(new realm.FocusEvent("focusout", { bubbles: true, composed: true }));
  }
  const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  const caption = (element) =>
    clean(
      element.tagName === "INPUT"
        ? element.value
        : text(element) || attr(element, "aria-label") || slotted(element),
    );
  const clickables = 'button,[role="button"],input[type="button"],input[type="submit"],a';
  // Words CSS draws before or after a control are read with it.
  function drawnWords(element, pseudo) {
    const content = element.ownerDocument.defaultView.getComputedStyle(element, pseudo).content;
    return /^(["']).*\1$/su.test(content ?? "") ? content.slice(1, -1) : "";
  }
  // Every name a control carries besides its visible words: its aria-label, the text it is
  // labelled by, its title (an image input's alt), and its words with what CSS draws around them.
  function otherNames(element) {
    return [
      attr(element, "aria-label"),
      labelled(element),
      attr(element, "title"),
      element.tagName === "INPUT" ? attr(element, "alt") : "",
      clean(
        `${drawnWords(element, "::before")} ${caption(element)} ${drawnWords(element, "::after")}`,
      ),
    ].filter(Boolean);
  }
  // A control that sends a stored profile at once by any of its names.
  function directControl(element, words = caption(element)) {
    return [words, ...otherNames(element)].some((value) => classifyButton(value) === "direct");
  }
  // Marked by the page as sending at once, on the control or a block around it, in any case
  // and with or without a value ("false" alone unmarks).
  function markedDirect(element) {
    for (let node = element; node; node = node.parentElement)
      if (
        node.hasAttribute?.("data-direct-submit") &&
        !/^false$/iu.test(attr(node, "data-direct-submit"))
      )
        return true;
    return false;
  }
  // What a click on a control activates: the control itself, the link or button it sits in,
  // or, for a label, the control that label belongs to.
  function activationTarget(element) {
    const own = element.closest("a[href],button,input,label") ?? element;
    if (own.tagName !== "LABEL") return own;
    return own.control ?? own.querySelector("button,input") ?? own;
  }
  // The site's own search box (a search input, a role=search area, or a form holding only a
  // "Search …" box): part of the site, not a question of the application.
  function siteSearch(element, question) {
    if (attr(element, "type") === "search" || element.closest('[role="search"]')) return true;
    const form = element.form ?? element.closest("form");
    if (!form || !/^(?:search|find)\b|^搜索|^查找/iu.test(question)) return false;
    return query(form, controls).filter((node) => node !== element && usable(node)).length === 0;
  }
  // A form holding at least two of the fields read on the page (not files): an application
  // form under way, not a search box or a one-button entry.
  function filledForm(form, records) {
    if (!form) return false;
    return (
      records.filter(
        ({ field, element }) =>
          field.type !== "file" && (element.form === form || form.contains(element)),
      ).length >= 2
    );
  }
  // Whether that activation sends a form: a submit or image input, or any button that is not
  // a plain one (a button without a type is a submit button), when it belongs to a form. A
  // button with no form owner (in no form and naming none) has nothing to send.
  function submitsForm(element) {
    const target = activationTarget(element);
    return (
      Boolean(target.form) &&
      ((target.tagName === "BUTTON" && target.type !== "button") ||
        (target.tagName === "INPUT" && ["submit", "image"].includes(target.type)))
    );
  }
  // Whether a click on the control does something no way in does: it ticks a checkbox or
  // radio, or sets or resets another form field (a label, even role=button, activates its
  // control), presses a button other than a plain one through a label, or lands on a target
  // the page script cannot click (an SVG link). A label of a plain button only presses it.
  function unsafeActivation(element) {
    const target = activationTarget(element);
    const { HTMLElement } = element.ownerDocument.defaultView;
    if (!(element instanceof HTMLElement) || !(target instanceof HTMLElement)) return true;
    const tag = target.tagName;
    const type = tag === "INPUT" ? target.type : "";
    if (tag === "BUTTON" || ["button", "submit", "image"].includes(type))
      return target !== element && (tag === "BUTTON" ? target.type : type) !== "button";
    return /^(?:INPUT|SELECT|TEXTAREA)$/u.test(tag);
  }
  const consentMarker =
    // "cmp" alone, not the cmp-* component classes many company sites are built from.
    /onetrust|cookie|consent|gdpr|didomi|usercentrics|cookiebot|truste|osano|termly|(?<![\w-])cmp(?![\w-])/iu;
  const markers = (node) =>
    [node.id, attr(node, "class"), attr(node, "aria-label"), attr(node, "data-automation-id")].join(
      " ",
    );
  // The notice a cookie choice belongs to: the nearest small block that names cookies and also
  // offers another cookie choice or carries a consent tool's name. Never one with form fields.
  function cookieContainer(control) {
    for (let node = control.parentElement, depth = 0; node && depth < 8; depth++) {
      const words = text(node);
      if (words.length > 5000) return null;
      if (/cookie/iu.test(`${words} ${markers(node)}`)) {
        const choices = query(node, clickables)
          .filter((other) => other !== control && visible(other))
          .map((other) => logic.classifyCookieChoice(caption(other)));
        const signed =
          choices.some((choice) => choice === "accept" || choice === "settings") ||
          consentMarker.test(markers(node));
        if (!signed) {
          node = node.parentElement;
          continue;
        }
        const fields = query(
          node,
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="button"]):not([type="submit"]),textarea,select',
        ).filter(visible);
        const steps = query(node, clickables).filter(
          (other) => visible(other) && classifyButton(caption(other)),
        );
        return fields.length || steps.length ? null : node;
      }
      node = node.parentElement;
    }
    return null;
  }
  function cookieChoices() {
    const out = [];
    for (const element of query(document, clickables)) {
      if (!visible(element) || disabled(element)) continue;
      const choice = logic.classifyCookieChoice(caption(element));
      if (!choice) continue;
      const container = cookieContainer(element);
      if (container) out.push({ element, choice, container });
    }
    return out;
  }
  // Clicks only a "reject / necessary only" choice of an open cookie notice, never one that
  // accepts all or opens preferences, and never a link that leaves the page.
  function declineCookies() {
    const choices = cookieChoices();
    const safe = (element) => {
      const link = element.closest("a[href]");
      if (link && !/^(?:#|javascript:)/iu.test(attr(link, "href").trim())) return false;
      return !(
        element.closest("form") &&
        (element.type === "submit" || (element.tagName === "BUTTON" && !attr(element, "type")))
      );
    };
    const decline = choices.find((c) => c.choice === "decline" && safe(c.element));
    if (!decline) return { present: choices.length > 0, declined: false };
    decline.element.click();
    return { present: true, declined: true };
  }
  function signInLayer(layer) {
    if (query(layer, 'input[type="password"]').length) return true;
    if (
      query(
        layer,
        "[data-automation-id='signInContent'],[data-automation-id='SignInWithEmailButton'],[data-automation-id='signInSubmitButton'],[data-automation-id='createAccountLink']",
      ).length
    )
      return true;
    return query(layer, `${clickables},h1,h2,h3,[role="heading"]`)
      .filter(visible)
      .some((node) =>
        /^(?:sign in|log in|sign in with email|sign in to (?:apply|continue)|create account|create an account|登录|登入|注册|创建账户|创建帐户)$/iu.test(
          caption(node),
        ),
      );
  }
  // The dialog, or the outermost fixed layer, that a covering element belongs to.
  function overlayOf(node) {
    let fixed = null;
    for (let n = node; n?.nodeType === 1; n = n.parentElement ?? n.getRootNode()?.host) {
      if (n.matches('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]')) return n;
      const position = n.ownerDocument.defaultView.getComputedStyle(n).position;
      if (position === "fixed" || position === "sticky") fixed = n;
    }
    return fixed ?? node;
  }
  // Whether outer is node or holds it, across open shadow roots.
  function holds(outer, node) {
    for (let n = node; n; n = n.parentElement ?? n.getRootNode?.()?.host ?? null)
      if (n === outer) return true;
    return false;
  }
  // What covers the target: the dialog or fixed layer the covering element belongs to. When
  // that layer also holds the target (a page drawn inside one fixed frame, or a sibling
  // overlapping it inside its own dialog), only the part of it drawn over the target counts.
  function coverKind(hit, target) {
    let layer = overlayOf(hit);
    if (target && holds(layer, target)) {
      layer = hit;
      for (
        let n = hit.parentElement ?? hit.getRootNode()?.host;
        n?.nodeType === 1 && !holds(n, target);
        n = n.parentElement ?? n.getRootNode()?.host
      )
        layer = n;
    }
    const cookieHere =
      cookieChoices().some(
        (c) => c.container === layer || layer.contains(c.container) || c.container.contains(layer),
      ) || consentMarker.test(markers(layer));
    if (cookieHere) return "cookie";
    // Only a dialog (or a layer holding one) is a sign-in dialog, never a sticky site header
    // with its own Sign In button.
    const dialog = 'dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"]';
    if (
      signInLayer(layer) &&
      (layer.matches(dialog) ||
        query(layer, dialog).some(visible) ||
        layer.querySelector('input[type="password"]'))
    )
      return "sign_in";
    // A backdrop without words of its own over a page with an open cookie notice.
    if (!text(layer) && cookieChoices().length) return "cookie";
    return "other";
  }
  // Adapted from browser-use-pi POINT_JS: whether something else is drawn over the target's
  // centre; if so, centre the target once and look again, then say what covers it.
  function coverOf(element) {
    const target = element?.nodeType === 1 ? element : element?.parentElement;
    if (!target?.isConnected) return null;
    const win = target.ownerDocument.defaultView;
    const point = () => {
      const r = target.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      return { x, y, outside: x < 0 || y < 0 || x >= win.innerWidth || y >= win.innerHeight };
    };
    const hitAt = (p) => target.getRootNode().elementFromPoint(p.x, p.y);
    // The target's own part, or something it sits in (its label, the block a link wrapped
    // across lines leaves gaps in, the dialog it belongs to), is never drawn over it. The
    // click is made on the element itself, so only another layer can be in the way.
    const covered = (hit) => Boolean(hit) && !holds(target, hit) && !holds(hit, target);
    let p = point();
    if (!p) return null;
    let hit = p.outside ? null : hitAt(p);
    if (p.outside || covered(hit)) {
      try {
        target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      } catch {
        /* Scrolling is a help, not a requirement. */
      }
      p = point();
      if (!p || p.outside) return null;
      hit = hitAt(p);
    }
    return covered(hit) ? { kind: coverKind(hit, target) } : null;
  }
  // Adapted from job_app_filler waitForElement: resolves with true as soon as test() holds,
  // watching DOM changes, or false after timeoutMs.
  function waitFor(test, timeoutMs = 3000) {
    return new Promise((resolve) => {
      let done = false;
      const check = () => {
        try {
          return Boolean(test());
        } catch {
          return false;
        }
      };
      if (check()) return resolve(true);
      const finish = (value) => {
        if (done) return;
        done = true;
        observer.disconnect();
        window.clearTimeout(timer);
        resolve(value);
      };
      const observer = new window.MutationObserver(() => {
        if (check()) finish(true);
      });
      const timer = window.setTimeout(() => finish(check()), timeoutMs);
      observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    });
  }
  // Every visible, enabled control a person could click, in page order, for the model's
  // "which one starts the application" question: its words and whether it sits in a pop-up.
  // Texts only, never values; same words count once.
  function pageControls(limit = 60) {
    const out = [];
    const seen = new Map();
    for (const element of query(document, clickables)) {
      if (!visible(element) || disabled(element)) continue;
      const words = caption(element);
      if (!words || words.length > 80) continue;
      if (seen.has(words)) {
        seen.get(words).push(element);
        continue;
      }
      seen.set(words, [element]);
      if (out.length >= limit) continue;
      out.push({
        text: words,
        inDialog: Boolean(element.closest('dialog,[role="dialog"],[aria-modal="true"]')),
      });
    }
    return { list: out, elements: seen };
  }
  const blocked = (snapshot) =>
    !snapshot.supported
      ? "unsupported_platform"
      : (Object.entries(snapshot.blockers).find(
          ([key, value]) => value && !["closedShadowRoots", "unsupportedFrames"].includes(key),
        )?.[0] ?? null);
  return {
    collect,
    resolve,
    valueFor,
    fieldType,
    questionFor,
    contextFor,
    disabled,
    safeWidgetClick,
    visible,
    setValue,
    blur,
    menus,
    menuOptions,
    hierarchical,
    text,
    label,
    cleanQuestion,
    sleep,
    blocked,
    coverOf,
    pageControls,
    classifyButton,
    directControl,
    markedDirect,
    activationTarget,
    submitsForm,
    unsafeActivation,
    applyLike: (value) => logic.applyLike(value),
    directSendHint: (value) => logic.directSendHint(value),
    finalSend: (value) => logic.finalSendCaption(value),
    neverPress: (value) => logic.neverPress(value, { board: onBoard() }),
    cookieChoice: (value) => logic.classifyCookieChoice(value),
    declineCookies,
    waitFor,
    workdayUploading,
  };
}
