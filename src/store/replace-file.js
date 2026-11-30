import { rename, rm, open } from "node:fs/promises";
import { dirname } from "node:path";

// Windows briefly refuses to replace a file that another program holds open, such as a virus
// scanner reading the previous save. npm retries the same codes; giving up after one refusal
// would abort a whole search for a few milliseconds of contention.
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

export async function replaceFile(
  temporary,
  target,
  {
    renameFile = rename,
    openFile = open,
    platform = process.platform,
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    attempts = 8,
  } = {},
) {
  const flush = async (name, flags = "r") => {
    const handle = await openFile(name, flags);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  };
  // A durable submission intent must survive machine loss, not just process loss.
  await flush(temporary, "r+");
  for (let attempt = 1; ; attempt += 1) {
    try {
      await renameFile(temporary, target);
    } catch (error) {
      if (!BUSY.has(error?.code) || attempt >= attempts) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
      await wait(Math.min(50 * 2 ** (attempt - 1), 1000));
      continue;
    }
    break;
  }
  try {
    await flush(dirname(target));
  } catch (error) {
    if (platform !== "win32") throw error;
  }
}
