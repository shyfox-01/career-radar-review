import { abortError, AiCallError, httpError } from "../errors.js";

export function postJson(url, { headers, body, ...options }) {
  return requestJson(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    ...options,
  });
}

// Reading the model list checks the address and the key without spending any tokens.
export function getJson(url, { headers, ...options }) {
  return requestJson(url, { method: "GET", headers, ...options });
}

function requestFailure(error, signal) {
  if (signal?.aborted) return abortError(signal);
  if (error?.name === "TimeoutError")
    return new AiCallError("ai_timeout", "The AI service did not answer in time / AI 服务响应超时");
  return new AiCallError("ai_unreachable", "The AI service is unreachable / 无法连接 AI 服务");
}

async function requestJson(url, { method, headers, body, fetchImpl, timeoutMs, signal }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw requestFailure(error, signal);
  }
  // The time limit or a stop can also end the request while its answer is still arriving.
  // Any other break then is a lost connection after the model answered: paid, and not a
  // reason to give up on the service.
  let text;
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted || error?.name === "TimeoutError") throw requestFailure(error, signal);
    throw new AiCallError(
      "ai_failed",
      "The connection broke while the answer arrived / 接收回答时连接中断",
    );
  }
  if (!response.ok) {
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message ?? parsed?.error?.code ?? parsed?.message ?? text;
    } catch {}
    const error = httpError(response.status, detail);
    const wait = retryAfterMs(response.headers?.get?.("retry-after"));
    if (wait !== null) error.retryAfterMs = wait;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AiCallError(
      "ai_bad_output",
      "The AI service sent a reply that is not JSON / AI 服务返回格式错误",
    );
  }
}

// How long a busy service asks callers to wait: seconds, or a date.
export function retryAfterMs(value, now = Date.now()) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/u.test(text)) return Math.round(Number(text) * 1_000);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

// https only, except a server on this computer (for example LM Studio or a local proxy).
export function checkedBaseUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? "").trim());
  } catch {
    throw new TypeError("The API address is not a valid URL / API 地址无效");
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new TypeError("The API address must use https / API 地址必须是 https");
  if (url.username || url.password)
    throw new TypeError("Put the key in the key field, not the address / 不要把密钥写进地址");
  return url.href.replace(/\/+$/u, "");
}
