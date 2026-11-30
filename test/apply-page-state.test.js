// What an account page shows (PRD 9.19): the rules first, a model only from fixed labels,
// the program's check last.
import test from "node:test";
import assert from "node:assert/strict";
import {
  PAGE_STATES,
  accountResponseFor,
  pageStateFor,
  recognizeAccountResponse,
  recognizePageState,
  verifyAccountResponse,
  verifyPageState,
} from "../src/apply/page-state.js";

const box = (question, type = "text") => ({ key: question, question, type, value: "" });
const page = (extra = {}) => ({
  title: "",
  step: "",
  mainText: "",
  fields: [],
  errors: [],
  blockers: {},
  navigation: {},
  ...extra,
});

test("the rules read the page's own signals", () => {
  const cases = [
    ["verification", page({ blockers: { captcha: true } })],
    ["register_form", page({ account: { passwords: 2 }, fields: [box("Email", "email")] })],
    [
      "register_form",
      page({ account: { passwords: 1, confirmPassword: true }, fields: [box("Email", "email")] }),
    ],
    [
      "register_form",
      page({
        account: { passwords: 1, createAccount: true },
        fields: [box("First name"), box("Email", "email")],
      }),
    ],
    ["login_form", page({ account: { passwords: 1 }, fields: [box("Email", "email")] })],
    ["signed_in", page({ accountMarker: true })],
    ["sso_only", page({ account: { sso: 2 } })],
    [
      "email_first",
      page({
        fields: [box("Email address", "email")],
        navigation: { next: { buttons: [{ text: "Continue" }] } },
      }),
    ],
    // A non-tech application form: the form itself, no account needed.
    [
      "no_account_needed",
      page({ fields: [box("Nursing registration number"), box("Ward preference")] }),
    ],
    ["no_account_needed", page({ fields: [box("Full name"), box("Years of kitchen experience")] })],
  ];
  for (const [expected, input] of cases)
    assert.equal(recognizePageState(input), expected, expected);
  // Nothing to go on: the rules say they cannot tell.
  assert.equal(recognizePageState(page()), null);
  assert.equal(recognizePageState(page({ blockers: { loginRequired: true } })), null);
});

test("a model picks only a fixed label, and a label the page does not bear out is unknown", async () => {
  const blank = page({
    mainText: "Welcome to our careers site",
    blockers: { loginRequired: true },
  });
  const asked = [];
  const ask = (state) => async (input) => {
    asked.push(input);
    return { text: JSON.stringify({ state }) };
  };
  assert.deepEqual(await pageStateFor(blank, { ask: ask("login_form") }), {
    state: "login_form",
    by: "model",
  });
  // "Signed in" needs an account marker or the form itself; the model's word is not enough.
  assert.deepEqual(await pageStateFor(blank, { ask: ask("signed_in") }), {
    state: "unknown",
    by: "model",
  });
  assert.equal((await pageStateFor(blank, { ask: ask("hacked") })).state, "unknown");
  assert.equal(
    (await pageStateFor(blank, { ask: async () => Promise.reject(new Error("down")) })).state,
    "unknown",
  );
  // The model is shown page words and buttons only, and offered exactly the fixed labels.
  assert.deepEqual(asked[0].schema.properties.state.enum, [...PAGE_STATES]);
  // The rules settle it without a model when they can.
  let called = false;
  const known = await pageStateFor(page({ account: { passwords: 1 } }), {
    ask: async () => {
      called = true;
      return { text: "{}" };
    },
  });
  assert.deepEqual([known.state, called], ["login_form", false]);
  assert.equal(verifyPageState("sso_only", page({ account: { sso: 1 } })), "sso_only");
  assert.equal(verifyPageState("sso_only", page()), "unknown");
});

test("what a site said after register or sign in, in English and Chinese", async () => {
  const said = (mainText, errors = []) => page({ mainText, errors });
  assert.equal(
    recognizeAccountResponse(said("An account with this email already exists.")),
    "exists",
  );
  assert.equal(recognizeAccountResponse(said("该邮箱已被注册，请直接登录")), "exists");
  assert.equal(
    recognizeAccountResponse(said("Please check your email to verify your account")),
    "check_email",
  );
  assert.equal(recognizeAccountResponse(said("我们已发送确认邮件，请查收邮箱")), "check_email");
  assert.equal(recognizeAccountResponse(said("Your account has been created")), "registered");
  assert.equal(recognizeAccountResponse(said("", ["Something went wrong"])), "error");
  assert.equal(recognizeAccountResponse(said("Thanks!")), null);
  // A model's "exists" on an empty page proves nothing.
  assert.equal(verifyAccountResponse("exists", page()), "unknown");
  const odd = said("Hmm, it looks like you have been here before with that address.");
  assert.deepEqual(
    await accountResponseFor(odd, { ask: async () => ({ text: '{"response":"exists"}' }) }),
    { response: "exists", by: "model" },
  );
});
