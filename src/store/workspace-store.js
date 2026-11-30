import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { replaceFile } from "./replace-file.js";
import { checkJobFreshness } from "../domain/job-freshness.js";
import { updateReminder } from "../domain/search-history.js";
import { JOB_STATUSES as SHARED_JOB_STATUSES } from "../../public/job-labels.js";
import { createKeyedSerial } from "../../public/serial.js";

const WORKSPACE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const JOB_STATUSES = new Set(SHARED_JOB_STATUSES);

function validateWorkspaceId(id) {
  if (typeof id !== "string" || !WORKSPACE_ID.test(id)) {
    throw new TypeError("Invalid workspace id");
  }
}

export class WorkspaceStore {
  constructor({ root }) {
    if (!root) throw new TypeError("A data root is required");
    this.root = path.resolve(root);
    this.mutations = createKeyedSerial();
  }

  // Covers the entire read-modify-write operation, not just the final rename. An invalid id
  // is refused before it queues, as a rejection.
  async runExclusive(id, operation) {
    validateWorkspaceId(id);
    return this.mutations(id, operation);
  }

  async updateWorkspace(id, mutate) {
    return this.runExclusive(id, async () => {
      const workspace = await this.loadWorkspace(id);
      return this.saveWorkspace(id, await mutate(workspace));
    });
  }

  workspacePath(id) {
    validateWorkspaceId(id);
    return path.join(this.root, `${id}.json`);
  }

  async loadWorkspace(id) {
    const filename = this.workspacePath(id);
    try {
      const workspace = checkJobFreshness(JSON.parse(await readFile(filename, "utf8")));
      return { ...workspace, updateReminder: updateReminder(workspace) };
    } catch (error) {
      if (error?.code === "ENOENT") {
        return { id, profile: {}, searchPlan: [], jobs: [], updatedAt: null };
      }
      throw error;
    }
  }

  async saveWorkspace(id, workspace) {
    const filename = this.workspacePath(id);
    await mkdir(this.root, { recursive: true });
    const payload = {
      ...checkJobFreshness(workspace),
      id,
      updateReminder: updateReminder(workspace),
      updatedAt: new Date().toISOString(),
    };
    // These are recalculated for the current preferences and rules on every response.
    delete payload.shortlistSummary;
    payload.jobs = (payload.jobs ?? []).map(
      ({ shortlist, shortlistPoints, shortlistEvidence, ruledOut, ...job }) => job,
    );
    const temporary = path.join(this.root, `.${id}.${randomUUID()}.tmp`);
    await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    await replaceFile(temporary, filename);
    return payload;
  }

  async updateJobStatus(workspaceId, jobId, status, { onlyIfNew = false, expected, restore } = {}) {
    if (!JOB_STATUSES.has(status)) throw new TypeError("Invalid job status");
    return this.updateWorkspace(workspaceId, async (workspace) => {
      const index = workspace.jobs.findIndex((job) => job.id === jobId);
      if (index < 0) throw new RangeError("Job not found");
      const previous = workspace.jobs[index];
      if (
        expected &&
        ["status", "statusUpdatedAt", "statusRevision"].some(
          (key) => expected[key] !== previous[key],
        )
      )
        throw new TypeError("Stale undo / 撤销已过期，职位状态已再次更改");
      // Opening an old link must not regress a status changed in another tab.
      if (onlyIfNew && (status !== "viewed" || (workspace.jobs[index].status ?? "new") !== "new"))
        return workspace;
      if (onlyIfNew) {
        workspace.jobs[index] = { ...workspace.jobs[index], status };
        return workspace;
      }

      workspace.jobs[index] = {
        ...workspace.jobs[index],
        status,
        everTracked:
          workspace.jobs[index].everTracked ||
          (workspace.jobs[index].status ?? "new") !== "new" ||
          status !== "new",
        statusUpdatedAt: new Date().toISOString(),
        statusRevision: randomUUID(),
      };
      if (expected && restore) {
        for (const key of ["everTracked", "statusUpdatedAt"]) {
          if (restore[key] == null) delete workspace.jobs[index][key];
          else if (
            (key === "everTracked" && typeof restore[key] === "boolean") ||
            (key === "statusUpdatedAt" && typeof restore[key] === "string")
          )
            workspace.jobs[index][key] = restore[key];
        }
      }
      return workspace;
    });
  }
}

export const ALLOWED_JOB_STATUSES = Object.freeze([...JOB_STATUSES]);
