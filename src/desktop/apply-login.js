import { siteKey, sitePlatform } from "../apply/todo.js";

export function loginComplete(page, currentUrl, { platform = page.platform } = {}) {
  if (page.blockers?.captcha || page.humanRequired || page.emailConfirmation) return false;
  // A Workday job page and its "Start your application" chooser show no password field and
  // no login words in the path, so only a signed-in marker proves the account is open.
  if (platform === "workday")
    return (
      page.blockers?.loginRequired === false &&
      (page.signedIn === true || page.accountMarker === true)
    );
  const signals = [
    page.blockers?.loginRequired === false,
    Boolean(page.fields?.length || page.accountMarker),
    !/\b(login|signin|sign-in|signup|register|auth|saml|verify|verification)\b/iu.test(
      new URL(currentUrl).pathname,
    ),
  ];
  // A negative login reading is mandatory; a password page cannot pass on URL alone.
  return signals[0] && signals.filter(Boolean).length >= 2;
}

// route: register, login, follow_site, sso_person or verification (apply/account-route.js),
// the way the person is helped in the window. No password is ever part of a queue item.
export function enqueueLogin(queue, application, reason = "login_required", route = null) {
  const key = application.siteKey ?? siteKey(application.entryUrl);
  const existing = queue.find((item) => item.siteKey === key);
  if (existing) {
    if (!existing.applicationIds.includes(application.id))
      existing.applicationIds.push(application.id);
    if (route && !existing.route) existing.route = route;
  } else {
    const firstDeferred = queue.findIndex((item) => item.status === "deferred");
    queue.splice(firstDeferred < 0 ? queue.length : firstDeferred, 0, {
      siteKey: key,
      applicationIds: [application.id],
      reason,
      status: "pending",
      ...(route ? { route } : {}),
    });
  }
  return queue;
}

// Owned by the runner's command queue: only this manager can display a login window.
export function createApplyLogin({
  getDriver,
  getApplication,
  queue,
  save,
  onComplete,
  onDetected = () => {},
  canOpen = () => true,
  onDrained = async () => {},
  // After a login window was shown: the program may fill the e-mail and name of a sign-up or
  // e-mail-first page and say what the person does next. It never clicks or types a password.
  onOpened = async () => {},
  // A check that did not see the sign-in: what the site said may change the route.
  onUnverified = async () => {},
  // Some sites (Workday) sign in inside a dialog without any page change, so an open login
  // window is also read again on this interval. Reading never fills or clicks anything.
  recheckMs = 3000,
}) {
  let active = null;
  async function openNext() {
    if (active || !queue().length || !canOpen()) return;
    const item = queue().find((value) => value.status !== "deferred");
    if (!item) return;
    const application = getApplication(item.applicationIds[0]);
    const check = () => onDetected(item.siteKey);
    let driver = null;
    let stopChange = null;
    let timer = null;
    const opening = (active = {
      item,
      driver: null,
      applicationId: application?.id ?? null,
      stop: () => {
        stopChange?.();
        if (timer) clearInterval(timer);
      },
    });
    try {
      // Getting or loading the window can fail as well as showing it.
      driver = await getDriver(application);
      opening.driver = driver;
      stopChange = driver.onPageChange?.(check);
      timer = recheckMs > 0 ? setInterval(check, recheckMs) : null;
      timer?.unref?.();
      await driver.show({ login: true });
      item.status = "open";
      await save();
      try {
        await onOpened(item, driver);
      } catch {
        // A help in the window, never a reason the login cannot open.
      }
    } catch (error) {
      // A window that could not be shown is not the open login: it is closed, and the site
      // waits in the queue as before.
      opening.stop();
      if (active === opening) active = null;
      item.status = "pending";
      try {
        await driver?.close();
      } catch {
        /* Already gone. */
      }
      throw error;
    }
    // Already signed in (a session kept from before): no page change will come.
    if (timer) setTimeout(check, 0).unref?.();
  }
  // After a site left the open login: the next site's window opens, and when none is open
  // the batch ends and filling goes on, whatever happened. A site whose window cannot be
  // shown waits as deferred (asked again at the next preparation) and the next one is tried.
  async function openFollowing() {
    let unavailable = 0;
    try {
      for (let tries = queue().length; tries > 0; tries--) {
        try {
          await openNext();
          break;
        } catch {
          // A site's exception text is never passed on.
          const failed = queue().find((value) => value.status === "pending");
          if (!failed) break;
          failed.status = "deferred";
          failed.reason = "window_unavailable";
          queue().splice(queue().indexOf(failed), 1);
          queue().push(failed);
          unavailable++;
          await save();
        }
      }
    } finally {
      if (!active) await onDrained();
    }
    return unavailable ? { unavailable } : {};
  }
  async function closeDriver(driver) {
    try {
      await driver?.close();
    } catch {
      /* Already gone. */
    }
  }
  async function complete(item) {
    const page = await active.driver.read();
    const platform = sitePlatform(item.siteKey) ?? page.platform;
    if (!loginComplete(page, await active.driver.currentUrl(), { platform })) {
      try {
        await onUnverified(item, active.driver, page);
      } catch {
        // What the site said is a hint only.
      }
      return { ok: false, reason: "login_unverified" };
    }
    const done = active;
    let following = {};
    try {
      await onComplete(item.applicationIds, {
        hosts: done.driver.getLoginHosts?.() ?? [],
        activeApplicationId: done.applicationId,
        route: item.route ?? null,
        existedBefore: item.existedBefore === true,
      });
    } finally {
      // The sign-in was seen: whatever the follow-up did, this site leaves the queue and the
      // next login opens (or the batch ends), so filling is never left on hold.
      done.stop?.();
      if (active === done) active = null;
      await closeDriver(done.driver);
      const index = queue().indexOf(item);
      if (index >= 0) queue().splice(index, 1);
      await save();
      following = await openFollowing();
    }
    return { ok: true, ...following };
  }
  async function close() {
    const closing = active;
    active = null;
    closing?.stop?.();
    if (closing) await closeDriver(closing.driver);
  }
  return {
    openNext,
    openFollowing,
    async detect(key) {
      if (active?.item.siteKey !== key) return { ok: false, reason: "login_not_open" };
      return complete(active.item);
    },
    async action(key, { action, reason } = {}) {
      const item = queue().find((value) => value.siteKey === key);
      if (!item) throw new RangeError("Unknown login / 未找到登录项");
      if (!["open", "done", "later", "skip"].includes(action))
        throw new TypeError("Invalid login action / 登录操作无效");
      if (action === "open") {
        const previous = active;
        active = null;
        previous?.stop?.();
        if (previous && previous.item !== item) {
          await closeDriver(previous.driver);
          if (previous.item.status === "open") previous.item.status = "pending";
        }
        queue().splice(queue().indexOf(item), 1);
        queue().unshift(item);
        item.status = "pending";
        try {
          await openNext();
        } finally {
          // The same site opened again in a new window: its earlier window is not left behind.
          if (previous?.item === item && previous.driver !== active?.driver)
            await closeDriver(previous.driver);
        }
        return { ok: true };
      }
      if (active?.item !== item) throw new TypeError("Open this login first / 请先打开此登录窗口");
      if (action === "done") {
        return complete(item);
      }
      const leaving = active;
      leaving.stop?.();
      active = null;
      await closeDriver(leaving.driver);
      queue().splice(queue().indexOf(item), 1);
      item.status = "deferred";
      // "Skip" leaves the site for the next login preparation; "later" is the per-card choice.
      item.reason =
        action === "skip" ? "skipped" : reason === "email_confirmation" ? reason : "later";
      queue().push(item);
      await save();
      return { ok: true, ...(await openFollowing()) };
    },
    async closeIfRemoved() {
      if (!active) return;
      const remaining = queue().find((item) => item.siteKey === active.item.siteKey);
      if (!remaining) await close();
      else active.item = remaining;
    },
    ownsDriver: (driver) => Boolean(driver && active?.driver === driver),
    isActive: () => Boolean(active),
    close,
  };
}
