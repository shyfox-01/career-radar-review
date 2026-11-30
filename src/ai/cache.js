import { createSerial } from "../../public/serial.js";

// Verdicts the model already gave, per resume and listing. The same listing turns up
// again in later searches and under other roles; screening it again would pay twice
// for the same answer. A changed resume or a changed listing gets a new key.
export function createScreeningCache({
  repository,
  clock = () => new Date(),
  maxEntries = 5_000,
  maxAgeDays = 21,
}) {
  let entries = null;
  const serial = createSerial();

  async function load() {
    if (entries) return entries;
    const saved = await repository.load();
    entries = new Map(
      Object.entries(saved?.entries && typeof saved.entries === "object" ? saved.entries : {}),
    );
    return entries;
  }

  function fresh(entry) {
    return entry && clock().getTime() - Date.parse(entry.at ?? 0) < maxAgeDays * 86_400_000;
  }

  return {
    async get(resumeId, key) {
      await load();
      const entry = entries.get(`${resumeId}:${key}`);
      return fresh(entry) ? entry : null;
    },
    putMany(resumeId, decisions) {
      return serial(async () => {
        await load();
        const at = clock().toISOString();
        for (const [key, decision] of decisions)
          entries.set(`${resumeId}:${key}`, { ...decision, at });
        const kept = [...entries].filter(([, entry]) => fresh(entry));
        kept.sort((left, right) => Date.parse(right[1].at) - Date.parse(left[1].at));
        entries = new Map(kept.slice(0, maxEntries));
        await repository.save({ entries: Object.fromEntries(entries) });
      });
    },
    clear() {
      return serial(async () => {
        entries = new Map();
        await repository.save({ entries: {} });
      });
    },
  };
}
