// Register or sign in (PRD 9.18, 9.19): decided by the program from this computer's records.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_SCOPE,
  ROUTE_NOTICES,
  accountKeyFor,
  accountRecordContent,
  accountScope,
  routeAccount,
  routeAfterResponse,
} from "../src/apply/account-route.js";

test("who an account belongs to, by platform", () => {
  assert.equal(accountScope("workday"), "tenant");
  assert.equal(accountScope("Lever"), "none");
  assert.equal(accountScope("mycareersfuture"), "global");
  assert.equal(accountScope("someats"), "unknown");
  assert.equal(accountScope("someats", "global"), "global");
  assert.ok(Object.isFrozen(ACCOUNT_SCOPE));
  assert.equal(
    accountKeyFor({ siteKey: "ocbc.wd102:ocbc", platform: "workday", scope: "tenant" }),
    "ocbc.wd102:ocbc",
  );
  assert.equal(accountKeyFor({ platform: "jobstreet", scope: "global" }), "platform:jobstreet");
  assert.equal(accountKeyFor({ siteKey: "x", scope: "none" }), null);
});

test("no record means register; a record means sign in; the page decides the special cases", () => {
  const route = (pageState, extra = {}) => routeAccount({ scope: "tenant", pageState, ...extra });
  assert.equal(route("unknown"), "register");
  assert.equal(route("login_form"), "register");
  assert.equal(route("login_form", { account: { exists: true } }), "login");
  assert.equal(route("register_form", { session: { valid: true } }), "login");
  assert.equal(route("email_first"), "follow_site");
  assert.equal(route("sso_only", { account: { exists: true } }), "sso_person");
  assert.equal(route("verification"), "verification");
  assert.equal(route("signed_in"), "signed_in");
  assert.equal(route("no_account_needed"), "no_account");
  // Lever, Greenhouse, Ashby: no account at all.
  assert.equal(routeAccount({ scope: "none", pageState: "unknown" }), "no_account");
});

test("'already registered' turns a registration into a sign-in; 'check your e-mail' waits", () => {
  assert.deepEqual(routeAfterResponse("register", "exists"), {
    route: "login",
    existedBefore: true,
    notice: "exists",
  });
  assert.deepEqual(routeAfterResponse("register", "check_email"), {
    route: "register",
    notice: "check_email",
  });
  assert.deepEqual(routeAfterResponse("login", "unknown"), { route: "login", notice: null });
  for (const text of Object.values(ROUTE_NOTICES)) {
    // The window's title bar holds 120 characters.
    assert.ok(text.length <= 120, text);
    assert.match(text, /[一-鿿]/u);
  }
  assert.match(ROUTE_NOTICES.exists, /已注册过此网站/u);
});

test("the account record keeps no password and no e-mail value", () => {
  const content = accountRecordContent({
    platform: "workday",
    scope: "tenant",
    accountKey: "ocbc",
    registeredVia: "made up",
    at: "2026-11-22T00:00:00.000Z",
  });
  assert.deepEqual(Object.keys(content).sort(), [
    "accountKey",
    "lastSignedInAt",
    "platform",
    "registeredVia",
    "scope",
    "verifiedAt",
  ]);
  assert.equal(content.registeredVia, "unknown");
});
