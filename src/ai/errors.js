// One error type for every model backend, so the budget and the search can tell a full
// quota (stop) from a busy server (try later) without knowing which backend it was.
export class AiCallError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AiCallError";
    this.code = code;
  }
}

// A call ended by its signal. A time limit the caller set is a timeout, not a stop: the service
// may already have done (and billed) the work, so it is counted as used, never refunded.
export function abortError(signal) {
  return signal?.reason?.name === "TimeoutError"
    ? new AiCallError("ai_timeout", "The AI service did not answer in time / AI 服务响应超时")
    : new AiCallError("ai_cancelled", "Stopped / 已停止");
}

// Keys, tokens and long secrets are cut out of anything that might be shown or logged.
export function redactSecrets(text) {
  return String(text ?? "")
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/gu, "[key]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/gu, "[key]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, "Bearer [key]")
    .slice(0, 300);
}

export function httpError(status, detail = "") {
  const text = redactSecrets(detail);
  if (status === 401 || status === 403)
    return new AiCallError(
      "ai_auth_failed",
      `The key was refused (HTTP ${status}) / API key 被拒绝${text ? `: ${text}` : ""}`,
    );
  if (status === 402 || /quota|insufficient|balance|credit|spend.?limit|billing/iu.test(text))
    return new AiCallError(
      "ai_quota_exhausted",
      `The account is out of credit or quota (HTTP ${status}) / 账户余额或额度已用完${text ? `: ${text}` : ""}`,
    );
  if (status === 429)
    return new AiCallError("ai_rate_limited", `Too many requests (HTTP 429) / 请求太频繁`);
  // A server error is usually over in a moment, so it is told apart from a refused request.
  if (status >= 500)
    return new AiCallError(
      "ai_server_error",
      `The AI service had an error (HTTP ${status}) / AI 服务暂时出错${text ? `: ${text}` : ""}`,
    );
  return new AiCallError(
    "ai_failed",
    `The AI service returned HTTP ${status} / AI 服务返回错误${text ? `: ${text}` : ""}`,
  );
}
