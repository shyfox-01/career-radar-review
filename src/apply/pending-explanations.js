import { explanationInput } from "../ai/explain-question.js";

const localDay = (time) => {
  const date = new Date(time);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

// Polling may schedule work, but never waits for a model. Failed batches require a
// new question or an explicit retry after the third failure.
export function createPendingExplanations({ explain, now = Date.now, retryMs = 60000 }) {
  const values = new Map();
  const seen = new Set();
  let running = false;
  let failures = 0;
  let next = 0;
  let budgetPaused = false;
  let budgetPauseDay = null;
  let lastBatch = [];
  let generation = 0;
  function reset() {
    failures = 0;
    next = 0;
    budgetPaused = false;
    budgetPauseDay = null;
    generation++;
  }
  return {
    retry: reset,
    decorate(state) {
      if (budgetPaused && budgetPauseDay !== localDay(now())) reset();
      const pending = new Map();
      for (const item of state.todo) {
        if (!["question", "declaration"].includes(item.type) || item.explanation) continue;
        const id = explanationInput(item.field).id;
        if (values.has(id)) {
          item.explanation = values.get(id);
          continue;
        }
        pending.set(id, item.field);
      }
      // Once a batch stops, unseen work beyond its 50-item cap gets a turn. IDs
      // count as seen only when launched, and retries preserve the selected batch.
      const preferred =
        failures >= 3
          ? [...pending.keys()].filter((id) => !seen.has(id))
          : failures
            ? lastBatch
            : [];
      const ids = [...new Set([...preferred, ...pending.keys()])].filter((id) => pending.has(id));
      const batch = new Map(ids.slice(0, 50).map((id) => [id, pending.get(id)]));
      const newQuestion = [...batch.keys()].some((id) => !seen.has(id));
      // New work can unblock a failed batch, but cannot bypass the daily quota pause.
      if (newQuestion && !running && !budgetPaused) reset();
      if (batch.size && !running && !budgetPaused && failures < 3 && now() >= next) {
        running = true;
        lastBatch = [...batch.keys()];
        for (const id of lastBatch) seen.add(id);
        const startedGeneration = generation;
        const failed = (error) => {
          if (startedGeneration !== generation) return;
          if (error?.code === "ai_explanations_budget_low") {
            budgetPaused = true;
            budgetPauseDay = localDay(now());
            return;
          }
          failures++;
          next = now() + [retryMs, 5 * retryMs, 30 * retryMs][Math.min(failures - 1, 2)];
        };
        void Promise.resolve()
          .then(() => explain({ questions: [...batch.values()] }))
          .then((result) => {
            let complete = true;
            for (const id of batch.keys()) {
              const value = result?.explanations?.find((e) => e.id === id);
              if (value) values.set(id, value);
              else complete = false;
            }
            if (!complete) failed();
            else if (startedGeneration === generation) reset();
          })
          .catch(failed)
          .finally(() => {
            running = false;
          });
      }
      const status = !batch.size
        ? "idle"
        : running
          ? "pending"
          : budgetPaused
            ? "budget_paused"
            : failures >= 3
              ? "paused"
              : failures
                ? "retry_wait"
                : "pending";
      state.explanations = {
        status,
        failures,
        nextRetryAt: failures ? next : null,
        retryAvailable: ["paused", "retry_wait", "budget_paused"].includes(status),
        message:
          status === "budget_paused"
            ? "今天的 AI 额度留给筛选职位，说明稍后生成"
            : status === "paused"
              ? "题意解释连续失败三次，已停止自动重试；出现新问题或点击重试后再继续。"
              : status === "retry_wait"
                ? "题意解释暂时不可用，稍后会自动重试。"
                : "",
      };
      for (const item of state.todo) {
        if (["question", "declaration"].includes(item.type) && !item.explanation)
          item.explanationStatus = failures || budgetPaused ? "unavailable" : "pending";
      }
      return state;
    },
  };
}
