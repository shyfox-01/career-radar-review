export function createUnavailableApplyController() {
  const unavailable = async () => ({
    ok: false,
    code: "desktop_required",
    message: "Application helper requires the desktop app / 申请助手仅桌面版可用",
  });
  return Object.fromEntries(
    [
      "state",
      "queue",
      "drop",
      "autoRun",
      "answer",
      "approve",
      "run",
      "pause",
      "login",
      "startLogins",
      "withdraw",
      "getAnswerBank",
      "putAnswerBank",
      "resumeFile",
      "showWindow",
      "recordOutcome",
      "selfApply",
      "retryExplanations",
      "retryAgent",
      "confirmReview",
      "confirmFormPreview",
      "handFill",
      "undoHand",
      "board",
    ].map((key) => [key, unavailable]),
  );
}

// Kept outside /api/workspaces: browser actions must never wait for the search lock.
export async function routeApply({ method, pathname, readJson, controller }) {
  const path = pathname.slice("/api/apply/".length);
  if (method === "GET" && path === "state") return controller.state();
  if (method === "GET" && path === "answer-bank") return controller.getAnswerBank();
  if (method === "PUT" && path === "answer-bank") {
    const body = await readJson();
    return controller.putAnswerBank(body.facts, body.deleteIds);
  }
  if (method !== "POST") return null;
  if (path === "explanations/retry") return controller.retryExplanations();
  if (path === "queue") return controller.queue(await readJson());
  if (path === "approve") {
    const body = await readJson();
    return body.digests ? controller.approve(body.ids, body.digests) : controller.approve(body.ids);
  }
  if (path === "run" || path === "pause") return controller[path]();
  if (path === "resume-file") return controller.resumeFile(await readJson());
  if (path === "login-prep/start") return controller.startLogins();
  const match = path.match(
    /^(todo|login|withdraw|window|outcome|self|retry|review|form-preview|hand|undo-hand|board)\/([^/]+)$/u,
  );
  if (!match) return null;
  const id = decodeURIComponent(match[2]);
  // A job board's resume check and stop notice, or a board application's page: never a press.
  if (match[1] === "board") return controller.board(id, await readJson());
  if (match[1] === "todo") return controller.answer(id, await readJson());
  if (match[1] === "login") return controller.login(id, await readJson());
  if (match[1] === "window") return controller.showWindow(id);
  if (match[1] === "outcome") return controller.recordOutcome(id, await readJson());
  if (match[1] === "self") return controller.selfApply(id, await readJson());
  if (match[1] === "retry") return controller.retryAgent(id);
  // The review list's one confirm: answers its questions, never approves or submits.
  if (match[1] === "review") return controller.confirmReview(id, await readJson());
  // 去填写: the window opens at that field and the program reads it back by itself.
  if (match[1] === "hand") return controller.handFill(id, (await readJson())?.key);
  if (match[1] === "undo-hand") return controller.undoHand(id, (await readJson())?.key);
  if (match[1] === "form-preview")
    return controller.confirmFormPreview(id, (await readJson())?.digest);
  return controller.withdraw(id);
}
