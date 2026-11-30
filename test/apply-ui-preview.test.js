import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as preview from "../scripts/test-apply-ui.mjs";

test("R29 preview waits up to 30 seconds for fourteen cards", async () => {
  assert.equal(typeof preview.waitForApplyCards, "function");
  for (const readyAt of [25000, Infinity]) {
    let time = 0;
    const result = vm.runInNewContext(`(${preview.waitForApplyCards.toString()})()`, {
      document: { querySelectorAll: () => ({ length: time >= readyAt ? 14 : 13 }) },
      Date: { now: () => time },
      setTimeout: (fn, ms) => {
        time += ms;
        queueMicrotask(fn);
      },
    });
    if (Number.isFinite(readyAt)) {
      await result;
      assert.equal(time, 25000);
    } else {
      await assert.rejects(result, /30.*13\/14/u);
      assert.equal(time, 30000);
    }
  }
});

test("R29 preview measures actual primary button rectangles at each target width", () => {
  assert.equal(typeof preview.measureApplyLayout, "function");
  assert.equal(typeof preview.assertApplyLayout, "function");
  for (const width of [760, 1024, 1440]) {
    let height = 32;
    const button = {
      tagName: "BUTTON",
      className: "btn btn-primary",
      textContent: "提交",
      scrollWidth: 60,
      clientWidth: 60,
      getClientRects: () => [{ width: 60, height }],
      getBoundingClientRect: () => ({ height }),
      matches: (selector) => selector === ".btn-primary",
    };
    const context = {
      innerWidth: width,
      document: {
        documentElement: { scrollWidth: width },
        querySelectorAll: () => [button],
      },
    };
    const measure = () =>
      vm.runInNewContext(`(${preview.measureApplyLayout.toString()})()`, context);
    assert.equal(measure().primaryButtons[0].height, 32);
    // Normalize cross-realm arrays before calling the Node assertion helper.
    const validate = () => preview.assertApplyLayout(JSON.parse(JSON.stringify(measure())), width);
    validate();
    height = 29;
    assert.throws(validate, /primary button/u);
    height = 30;
    validate();
    button.scrollWidth = 80;
    assert.throws(validate, /overflow/u);
    button.scrollWidth = 60;
    context.document.documentElement.scrollWidth = width + 10;
    assert.throws(validate);
    context.document.documentElement.scrollWidth = width;
    button.getClientRects = () => [];
    assert.throws(validate, /primary button/u);
  }
});
