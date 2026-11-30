import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { pageCall } from "../src/apply/page/page-call.js";
import {
  readApplicationPage,
  fillApplicationPage,
  clickNavigation,
  installShadowObserver,
} from "../src/apply/page/form-script.js";

function emptyPage() {
  const window = {
    location: { href: "https://fixture.invalid/application", hostname: "fixture.invalid" },
  };
  const document = {
    nodeType: 9,
    defaultView: window,
    URL: window.location.href,
    title: "Synthetic page",
    body: { innerText: "" },
    querySelectorAll: () => [],
  };
  window.Element = class {
    attachShadow() {
      return {};
    }
  };
  return vm.createContext({ document, window });
}

test("all page exports compile and run without module bindings in a fresh window/document realm", async () => {
  const cases = [
    [readApplicationPage, [{}]],
    [
      fillApplicationPage,
      [
        [
          {
            locator: { version: 1, scope: [], target: { by: "id", value: "missing" } },
            type: "text",
            value: "x",
          },
        ],
        {},
      ],
    ],
    [clickNavigation, ["next", "Next"]],
    [installShadowObserver, []],
  ];
  for (const [fn, args] of cases) {
    const context = emptyPage();
    const script = new vm.Script(pageCall(fn, ...args));
    const output = await script.runInContext(context, { timeout: 1000 });
    assert.ok(output, fn.name);
  }
  const snapshot = await vm.runInContext(pageCall(readApplicationPage), emptyPage());
  assert.equal(snapshot.platform, "generic");
  assert.equal(snapshot.fields.length, 0);
  assert.equal(snapshot.shadowObservation.complete, false);
});

test("pageCall treats hostile-looking strings as data and preserves nested JSON", () => {
  const value = {
    text: '" ); window.pwned = true; //\n${notCode}\u2028',
    nested: [true, null, { value: "中文" }],
  };
  const context = emptyPage();
  const result = vm.runInContext(
    pageCall(function (data) {
      return data;
    }, value),
    context,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(result)), value);
  assert.equal(context.window.pwned, undefined);
  assert.equal(
    vm.runInContext(
      pageCall(function (value) {
        return value;
      }, undefined),
      context,
    ),
    null,
  );
});

test("shadow observer counts only closed roots created after install and is idempotent", () => {
  const context = emptyPage();
  vm.runInContext(pageCall(installShadowObserver), context);
  vm.runInContext(pageCall(installShadowObserver), context);
  vm.runInContext(
    `new window.Element().attachShadow({mode:"open"}); new window.Element().attachShadow({mode:"closed"});`,
    context,
  );
  assert.equal(context.window.__careerRadarShadowObservation.count(), 1);
  assert.deepEqual(Object.keys(context.window.__careerRadarShadowObservation), ["count"]);
});
