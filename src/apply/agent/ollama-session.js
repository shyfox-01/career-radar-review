// An agent session on the model on this computer: Ollama's own tool calling, the same tools
// in this process. A small model sometimes writes a tool call as text instead of calling it;
// such a call is run like a real one (only for tools that exist), and a reply with neither is
// answered with a reminder, a few times, before the session ends.
import { textToolCalls } from "./text-calls.js";

export const OLLAMA_SESSION = Object.freeze({ maxTurns: 80, nudges: 3, numCtx: 16_384 });

// chat({ messages, tools, numCtx }) → Ollama's /api/chat reply; tools from tools.js.
export async function runOllamaSession({
  chat,
  system,
  prompt,
  tools,
  timeLeft = () => 300_000,
  signal,
}) {
  const specs = tools.specs().map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
  const names = tools.names();
  const messages = [
    { role: "system", content: system },
    { role: "user", content: prompt },
  ];
  let turns = 0;
  let nudges = 0;
  let textCalls = 0;
  let outcome = "stopped";
  while (!tools.ended.done && turns < OLLAMA_SESSION.maxTurns) {
    if (signal?.aborted) {
      outcome = "cancelled";
      break;
    }
    if (timeLeft() <= 0) {
      outcome = "time_limit";
      break;
    }
    turns++;
    const reply = await chat({ messages, tools: specs, numCtx: OLLAMA_SESSION.numCtx });
    const message = reply?.message ?? { role: "assistant", content: "" };
    messages.push({
      role: "assistant",
      content: String(message.content ?? ""),
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    });
    let calls = (message.tool_calls ?? []).map((c) => {
      let args = c.function?.arguments ?? {};
      if (typeof args === "string")
        try {
          args = JSON.parse(args);
        } catch {
          args = {};
        }
      return { name: c.function?.name, arguments: args, native: true };
    });
    if (!calls.length) {
      calls = textToolCalls(message.content, names);
      textCalls += calls.length;
    }
    if (!calls.length) {
      if (nudges++ >= OLLAMA_SESSION.nudges) {
        outcome = "no_tool_call";
        break;
      }
      messages.push({
        role: "user",
        content:
          "Call the tools through the tool-calling interface (not as text). When every open field is handled, call finish.",
      });
      continue;
    }
    for (const call of calls) {
      const out = await tools.call(call.name, call.arguments);
      messages.push(
        call.native
          ? { role: "tool", tool_name: call.name, content: out.text }
          : { role: "user", content: `Result of ${call.name}: ${out.text}` },
      );
      if (tools.ended.done) break;
    }
  }
  if (tools.ended.done) outcome = "success";
  return { turns, textCalls, outcome };
}
