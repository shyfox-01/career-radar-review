import path from "node:path";
import { createJsonFileRepository } from "../store/json-file.js";
import { createKeyedSerial } from "../../public/serial.js";

// One queue per file for the whole process, so separate instances for the same file share it.
const queues = createKeyedSerial({
  key: (filename) => (process.platform === "win32" ? filename.toLowerCase() : filename),
});

// Serialize read-modify-write, including separate instances for the same file.
// This is a single-process store; the future runtime must have one owning process.
export function createApplyStore(dataRoot, name, initial) {
  const filename = path.resolve(dataRoot, name);
  const repository = createJsonFileRepository(filename);
  const serial = (action) => queues(filename, action);
  async function load() {
    const value = await repository.load();
    return Object.keys(value).length ? value : structuredClone(initial);
  }
  return {
    load: () => serial(load),
    update: (change) =>
      serial(async () => {
        const next = await change(await load());
        if (
          !next ||
          typeof next !== "object" ||
          Array.isArray(next) ||
          Object.entries(initial).some(
            ([key, value]) => !(key in next) || (Array.isArray(value) && !Array.isArray(next[key])),
          )
        )
          throw new TypeError("Store update must return a valid object");
        await repository.save(next);
        return structuredClone(next);
      }),
  };
}
