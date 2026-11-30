import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { emptyAnswerBank, putFact } from "../src/apply/answer-bank.js";

export const AT = "2026-01-01T00:00:00.000Z";
export const field = (question, extra = {}) => ({
  key: "f",
  question,
  type: "text",
  options: [],
  ...extra,
});
export function bankWith(input = {}) {
  return putFact(
    emptyAnswerBank(),
    {
      id: "synthetic",
      kind: "fact",
      valueType: "text",
      value: "Example",
      scope: "global",
      phrasings: ["Full name"],
      ...input,
    },
    { at: AT },
  );
}
export async function temporaryRoot(t) {
  const parent = path.resolve("agent-notes");
  // agent-notes is not in git, so a fresh checkout (CI) does not have it yet.
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(path.join(parent, "apply-test-"));
  t.after(async () => {
    if (path.dirname(dir) !== parent || !path.basename(dir).startsWith("apply-test-"))
      throw new Error("Unsafe test cleanup");
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}
