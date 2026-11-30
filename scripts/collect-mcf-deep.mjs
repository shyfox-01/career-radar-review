// Dependencies are supplied so pagination and backoff can be checked without a site or Electron.
export async function collectMcfDeep({ terms, search, completed, save, gap, pause, log }) {
  let failures = 0;
  for (const term of terms) {
    for (let page = 0; page < 5; page += 1) {
      const taskId = `sg-mcf-deep:${term}:${page}`;
      if (completed.has(taskId)) {
        failures = 0;
        if (completed.get(taskId) < 100) break;
        continue;
      }
      let result;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          result = await search.search({ query: term, page, limit: 100, details: false });
          break;
        } catch (error) {
          log(
            taskId,
            attempt ? "failed after retry" : "failed; retrying in 60 seconds",
            error.code ?? error.message,
          );
          if (!attempt) await pause(60_000);
        }
      }
      if (!result) {
        failures += 1;
        if (failures === 3) {
          log("sg-mcf-deep stopped: 3 consecutive pages failed after retry");
          return;
        }
      } else {
        failures = 0;
        await save({ taskId, term, resultCount: result.resultCount, listings: result.listings });
        completed.set(taskId, result.resultCount);
        log(taskId, result.listings.length, "cards", result.resultCount, "search results");
      }
      await gap();
      if (result && result.resultCount < 100) break;
    }
  }
}
