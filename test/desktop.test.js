import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { macMenuTemplate } from "../src/desktop/app-menu.js";
import { attachLoginHealth } from "../src/desktop/login-health.js";
import { classifyNavigation } from "../src/desktop/navigation.js";
import { resolveDesktopDataRoot } from "../src/desktop/paths.js";

test("classifyNavigation keeps the app origin internal", () => {
  assert.equal(
    classifyNavigation("http://127.0.0.1:4317/api/health", "http://127.0.0.1:4317"),
    "internal",
  );
});

test("classifyNavigation sends ordinary web links to the system browser", () => {
  assert.equal(
    classifyNavigation("https://example.test/job/42", "http://127.0.0.1:4317"),
    "external",
  );
});

test("classifyNavigation blocks local files, scripts, and invalid URLs", () => {
  for (const target of ["file:///C:/private.txt", "javascript:alert(1)", "not a URL"]) {
    assert.equal(classifyNavigation(target, "http://127.0.0.1:4317"), "blocked");
  }
});

// Absolute paths of the platform the tests run on, so they pass on Windows and macOS.
const userData = path.resolve("user-data");

test("desktop data uses an explicit override before every default", () => {
  const configured = path.resolve("private-data");
  assert.equal(
    resolveDesktopDataRoot({
      configuredRoot: configured,
      portableDirectory: path.resolve("portable"),
      userDataDirectory: userData,
    }),
    configured,
  );
});

test("portable builds keep their data beside the portable executable", () => {
  const portable = path.resolve("CareerRadar");
  assert.equal(
    resolveDesktopDataRoot({ portableDirectory: portable, userDataDirectory: userData }),
    path.join(portable, "CareerRadarData"),
  );
});

test("installed builds use the per-user application data directory", () => {
  assert.equal(
    resolveDesktopDataRoot({ userDataDirectory: userData }),
    path.join(userData, "data"),
  );
});

test("the macOS app menu keeps editing shortcuts and reaches the focused site window", () => {
  const recovered = [];
  const window = { webContents: { on() {} }, on() {}, isDestroyed: () => false };
  attachLoginHealth({
    window,
    source: { id: "sg-linkedin", evidenceUrl: "https://www.linkedin.com/jobs/" },
    onFailure: async () => {},
    recover: async (target) => recovered.push(target),
  });
  const template = macMenuTemplate(() => window);
  assert.ok(template.some((menu) => menu.role === "editMenu"));
  const help = template.find((menu) => menu.label === "Sign-in Help / 登录帮助");
  help.submenu[0].click();
  help.submenu[1].click();
  assert.deepEqual(recovered, ["https://www.linkedin.com/login", null]);
  const other = macMenuTemplate(() => null).find((menu) => menu.submenu?.length === 2);
  assert.doesNotThrow(() => other.submenu[0].click());
});
