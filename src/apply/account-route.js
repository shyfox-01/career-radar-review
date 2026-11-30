// Register or sign in: decided by the program from this computer's own records and what the
// page shows (PRD 9.18, 9.19), never guessed by a model. A site the program has no record of
// is registered with (the default); a sign-in comes only from a record, or from a site saying
// the e-mail is already registered. In this version the person types the password and presses
// the site's own button; the program opens the page and fills the e-mail and name only.

export const ACCOUNT_SCOPE = Object.freeze({
  // One account per company: the site key is already per tenant.
  workday: "tenant",
  successfactors: "tenant",
  oracle: "tenant",
  taleo: "tenant",
  icims: "tenant",
  // No account at all: the form is filled straight away.
  lever: "none",
  greenhouse: "none",
  ashby: "none",
  // One account for every company on the site.
  linkedin: "global",
  mycareersfuture: "global",
  jobstreet: "global",
});
export const ROUTES = Object.freeze([
  "no_account",
  "signed_in",
  "verification",
  "sso_person",
  "login",
  "follow_site",
  "register",
]);
// What happened before this program saw the account.
export const REGISTERED_VIA = Object.freeze(["this_app", "existed_before", "unknown"]);

export function accountScope(platform, learned = null) {
  return learned ?? ACCOUNT_SCOPE[String(platform ?? "").toLowerCase()] ?? "unknown";
}

// Which account a record is about: the tenant's site key, the platform for one shared
// account, none when no account is needed.
export function accountKeyFor({ siteKey, platform, scope }) {
  if (scope === "none") return null;
  if (scope === "global") return `platform:${platform}`;
  return siteKey ?? null;
}

// pageState: a page-state.js label. account: this program's record of the account (or
// null). session: { valid } as last seen.
export function routeAccount({ scope = "unknown", account = null, session = null, pageState }) {
  if (pageState === "no_account_needed" || (scope === "none" && pageState !== "login_form"))
    return "no_account";
  if (pageState === "signed_in") return "signed_in";
  if (pageState === "verification") return "verification";
  if (pageState === "sso_only") return "sso_person";
  if (account?.exists || session?.valid) return "login";
  if (pageState === "email_first") return "follow_site";
  return "register";
}

// After the person pressed the site's button: "already registered" turns a registration into
// a sign-in; a request to confirm by e-mail waits for the person.
export function routeAfterResponse(route, response) {
  if (response === "exists") return { route: "login", existedBefore: true, notice: "exists" };
  if (response === "check_email") return { route, notice: "check_email" };
  return { route, notice: null };
}

export const ROUTE_NOTICES = Object.freeze({
  register: "待注册：已代填邮箱和姓名，设置密码后点网站上的「注册」",
  login: "待登录：登录后自动继续",
  follow_site: "已代填邮箱，点网站上的「继续」",
  sso_person: "待授权：用领英、谷歌等账号登录",
  verification: "待验证：完成后自动继续",
  exists: "已注册过此网站，请登录；忘记密码可在网站上重设",
  check_email: "待邮箱确认：点邮件中的确认链接后自动继续",
});

// The record kept after a sign-in the program saw (procedure/account): no password and no
// e-mail value, only which account it is and how it came about.
export function accountRecordContent({ platform, scope, accountKey, registeredVia, at }) {
  return {
    platform: platform ?? null,
    scope,
    accountKey,
    registeredVia: REGISTERED_VIA.includes(registeredVia) ? registeredVia : "unknown",
    verifiedAt: at,
    lastSignedInAt: at,
  };
}
