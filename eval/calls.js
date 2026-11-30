// Record at the client boundary so retries and failures remain visible even when the
// app ultimately recovers, or throws before returning its own aggregate usage.
export function recordCalls(client, { onCall, clock = () => Date.now() } = {}) {
  const calls = [];
  return {
    calls,
    client: {
      ...client,
      async complete(request) {
        const started = clock();
        let reply;
        let failure;
        try {
          reply = await client.complete(request);
        } catch (error) {
          failure = error;
        }
        const record = {
          call: calls.length + 1,
          prompt: request.prompt,
          system: request.system,
          maxOutputTokens: request.maxOutputTokens,
          text: reply?.text ?? null,
          usage: reply?.usage ?? failure?.usage ?? null,
          truncated: Boolean(reply?.truncated || failure?.code === "ai_output_truncated"),
          error: failure ? { code: failure.code ?? "ai_failed", message: failure.message } : null,
          seconds: (clock() - started) / 1_000,
        };
        calls.push(record);
        await onCall?.(record);
        if (failure) throw failure;
        return reply;
      },
    },
  };
}

export function callTotals(calls) {
  return {
    calls: calls.length,
    inputTokens: calls.reduce((sum, call) => sum + (Number(call.usage?.inputTokens) || 0), 0),
    outputTokens: calls.reduce((sum, call) => sum + (Number(call.usage?.outputTokens) || 0), 0),
    unknownUsage: calls.filter((call) => !call.usage).length,
    truncated: calls.filter((call) => call.truncated).length,
    failures: calls.filter((call) => call.error).length,
  };
}

export const markdownCell = (value) =>
  String(value ?? "—")
    .replace(/\|/gu, "\\|")
    .replace(/[\r\n]+/gu, " ");

export function callTable(calls) {
  return [
    "| 调用 | 输入 token | 输出 token | 秒 | 截断 | 调用错误 |",
    "|---|---|---|---|---|---|",
    ...calls.map(
      (call, index) =>
        `| ${markdownCell(call.label ?? index + 1)} | ${call.usage?.inputTokens ?? "未知"} | ${call.usage?.outputTokens ?? "未知"} | ${call.seconds.toFixed(3)} | ${call.truncated ? "是" : "否"} | ${markdownCell(call.error?.code ?? "无")} |`,
    ),
  ];
}
