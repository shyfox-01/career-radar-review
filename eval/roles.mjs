import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR } from "./dataset.js";
import { evalConnection, evalOptions, resultFolderName } from "./connection.js";
import { roleReport, roleResumes, runRoleEval } from "./role-harness.js";

const options = evalOptions(process.argv.slice(2), { resumes: { type: "string" } });
const resumes = roleResumes(
  options.resumes ? JSON.parse(await readFile(options.resumes, "utf8")) : [],
);
const { client, ...metadata } = await evalConnection(options);
const folder = path.join(RESULTS_DIR, resultFolderName(metadata, "roles-"));
await mkdir(folder, { recursive: true });
console.log(`${resumes.length} resumes × ${options.runs} runs -> ${folder}`);
const result = await runRoleEval({ client, resumes, ...metadata, runs: options.runs });
const output = { ...metadata, runs: options.runs, ...result };
await writeFile(path.join(folder, "results.json"), JSON.stringify(output, null, 2));
await writeFile(path.join(folder, "report.md"), roleReport(output));
console.log(`EVAL_OK ${path.join(folder, "report.md")}`);
