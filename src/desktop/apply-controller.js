import path from "node:path";
import { createApplyStore } from "../apply/storage.js";
import { createApplyRunner, initialApplyState } from "../apply/runner.js";
import { siteOf } from "../apply/intake.js";
import { applicationUrl, createEntryResolver } from "../apply/entry.js";
import { createElectronApplySessions, hashResumeFile } from "./apply-sessions.js";
import { createQuestionExplanationCache } from "../ai/explain-question.js";
import { createPendingExplanations } from "../apply/pending-explanations.js";
import { createModelChooser } from "../apply/choices.js";
import { createDraftModel } from "../apply/drafts.js";
import { createQuestionTypes } from "../apply/question-types.js";
import { readFile } from "node:fs/promises";
import { createMemoryStore } from "../apply/memory/store.js";
import { createJobContextStore } from "../apply/job-context.js";
import { chunkResume } from "../apply/resume-chunks.js";
import { readingOrderText } from "../resume/layout.js";
import { redactResume } from "../domain/privacy.js";

export function createDesktopApplyController({
  BrowserWindow,
  session,
  shell,
  dialog,
  dataRoot,
  sourceSessionController,
}) {
  const sessions = createElectronApplySessions({ BrowserWindow, session, shell });
  let workspaceStore;
  let provider;
  let resumePreparation = null;
  let resumeGeneration = 0;
  let searchHosts = new Set();
  const explanationCache = createQuestionExplanationCache(dataRoot);
  // Every model call of the to-do layer goes to the person's local model only (chooseOne
  // refuses any other connection), so resume facts never leave this computer.
  const agentModels = () => {
    if (typeof provider?.agentModels !== "function") {
      const error = new Error("No AI connection");
      error.code = "ai_not_set";
      throw error;
    }
    return provider.agentModels();
  };
  const askLocal = (input) => {
    if (typeof provider?.chooseOne !== "function") {
      const error = new Error("No AI connection");
      error.code = "ai_not_set";
      throw error;
    }
    return provider.chooseOne(input);
  };
  const applyRoot = path.join(dataRoot, "apply");
  // One memory store for the helper (apply/memory.json); runtime.json and question-types.json
  // stay as its mirrors in this version. See src/apply/memory/store.js.
  const memory = createMemoryStore({ dataRoot: applyRoot });
  // The confirmed resume in chunks: a PDF read in column order when it has two columns (then
  // redacted the way the app redacts every resume), else the redacted text the app already
  // keeps. The local model is asked only for line numbers, and only when the rules' split fails.
  async function resumeChunker({ workspace, resume }) {
    let text = workspace?.resume?.redactedPreview ?? "";
    let twoColumn = false;
    if (resume?.path && /.pdf$/iu.test(resume.path)) {
      const ordered = await readingOrderText(await readFile(resume.path)).catch(() => null);
      if (ordered?.twoColumn) {
        text = redactResume(ordered.text).text;
        twoColumn = true;
      }
    }
    const result = await chunkResume(text, { ask: askLocal });
    return {
      ...result,
      layoutUncertain: result.layoutUncertain || (twoColumn && result.method === "whole"),
    };
  }
  const runner = createApplyRunner({
    repository: createApplyStore(applyRoot, "runtime.json", initialApplyState()),
    memory,
    jobContexts: createJobContextStore(applyRoot),
    resumeChunker,
    driverFactory: sessions.createDriver,
    resolveEntry: createEntryResolver({
      linkedin: (app) => sourceSessionController.resolveApplicationEntry(app),
    }),
    openSourcePage: (app) => sourceSessionController.openApplicationPage(app),
    boardApply: (app, options) => sourceSessionController.clickOnBoard(app, options),
    openBoardHome: (sourceId) => sourceSessionController.openBoardHome(sourceId),
    hashResume: hashResumeFile,
    getExplanations: async () => Object.values((await explanationCache.load()).entries ?? {}),
    getWorkspace: (id) => workspaceStore.loadWorkspace(id ?? "default"),
    siteBusy: (host) => searchHosts.has(siteOf(host)),
    markApplied: (app) => workspaceStore.updateJobStatus(app.workspaceId, app.jobId, "applied"),
    // The person's own model answers the rules' leftover questions; see src/apply/choices.js.
    chooser: createModelChooser({
      ask: askLocal,
      identity: () => provider?.choiceIdentity?.() ?? null,
    }),
    // Draft answers for the cards, and the person's own question types and templates, kept
    // beside the application state; see src/apply/drafts.js.
    drafter: createDraftModel({ ask: askLocal, timeoutMs: 30_000 }),
    questionTypes: createQuestionTypes(applyRoot, { memory }),
    // The application agent: it drives each page with its tools (src/apply/agent/), through
    // the person's tiers and wallets (src/apply/agent/models.js). Before an AI connection is
    // bound, or with no floor model, its sessions fail and the batch-1 layer above answers.
    agent: {
      models: {
        session: (input) => agentModels().session(input),
        ask: (input) => agentModels().ask(input),
        available: (tier, options) => agentModels().available(tier, options),
        escalationResult: (...args) => agentModels().escalationResult?.(...args),
      },
      enabled: async () => (await provider?.agentEnabled?.()) === true,
      limits: async () => (await provider?.agentLimits?.()) ?? null,
      tiers: async () => (await provider?.agentTiers?.()) ?? null,
    },
  });
  const pendingExplanations = createPendingExplanations({
    explain: (input) => provider?.explainQuestions?.(input),
  });
  return {
    ...runner,
    async state() {
      return pendingExplanations.decorate({ ...(await runner.state()), resumePreparation });
    },
    async retryExplanations() {
      pendingExplanations.retry();
      return pendingExplanations.decorate({ ...(await runner.state()), resumePreparation });
    },
    bind({ store, localModel }) {
      workspaceStore = store;
      provider = localModel;
    },
    // A batch from the person's own pick fails whole on a job it cannot use; a batch from a
    // source (投递清单, 已收藏, a table) skips such jobs and says how many (`skipInvalid`).
    async queue({
      ids,
      workspaceId = "default",
      origin,
      auto = false,
      readd = false,
      skipInvalid = false,
    } = {}) {
      if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string"))
        throw new TypeError("Job ids required / 需要职位编号列表");
      const workspace = await workspaceStore.loadWorkspace(workspaceId);
      let skipped = 0;
      const unusable = (error) => {
        if (!skipInvalid) throw error;
        skipped++;
        return null;
      };
      const jobs = ids.map((id) => {
        const job = workspace.jobs.find((value) => value.id === id);
        if (!job) return unusable(new RangeError("Unknown job / 未找到职位"));
        if (typeof job.company !== "string" || !job.company.trim())
          return unusable(new TypeError("Job company required / 职位缺少公司名称，整批未加入队列"));
        const rawUrl = [job.url, job.link].find(
          (value) => typeof value === "string" && value.trim(),
        );
        if (!rawUrl)
          return unusable(new TypeError("Job URL required / 职位缺少投递链接，整批未加入队列"));
        let entryUrl;
        try {
          entryUrl = applicationUrl(rawUrl.trim());
        } catch {
          return unusable(new TypeError("Job URL invalid / 职位投递链接无效，整批未加入队列"));
        }
        return {
          origin,
          auto,
          id: `${workspaceId}:${id}`,
          workspaceId,
          jobId: id,
          org: job.company,
          title: job.title,
          entryUrl,
          sourceId: job.sourceId,
          type: job.type ?? null,
          market: job.market ?? null,
          // For this application's working memory only; not kept with the application.
          job: { description: job.description, requirements: job.requirements, skills: job.skills },
        };
      });
      const usable = jobs.filter(Boolean);
      if (!usable.length) return { ok: true, added: 0, removedBefore: [], skipped };
      return { ...(await runner.queue(usable, { readd })), skipped };
    },
    // Hosts a search is reading now; applications on them wait (see the runner's siteBusy).
    setSearchHosts(hosts) {
      searchHosts = new Set((hosts ?? []).map(siteOf));
      if (!searchHosts.size) runner.siteFreed();
    },
    async resumeFile({ workspaceId = "default" } = {}) {
      const selection = await dialog.showOpenDialog({
        title: "Choose application resume / 选择投递简历",
        properties: ["openFile"],
        filters: [{ name: "Resume", extensions: ["pdf", "docx", "doc"] }],
      });
      if (selection.canceled || !selection.filePaths.length) return { cancelled: true };
      const filename = selection.filePaths[0];
      const resume = await runner.setResume({
        path: filename,
        filename: path.basename(filename),
        workspaceId,
      });
      const generation = ++resumeGeneration;
      resumePreparation = null;
      const workspace = await workspaceStore.loadWorkspace(workspaceId);
      if (workspace.resume?.redactedPreview && provider?.seedResume) {
        resumePreparation = {
          status: "pending",
          message: "正在整理简历信息，可继续处理其他申请。",
        };
        // The file selection finishes immediately; preparation has its own status
        // and must not keep the UI's action lock held while the model is running.
        void runner
          .prepareResume((bank, currentResume) =>
            provider.seedResume({
              workspace: {
                ...workspace,
                id: workspaceId,
                resume: { ...workspace.resume, sha256: currentResume.sha256 },
              },
              bank,
            }),
          )
          .then(() => {
            if (generation === resumeGeneration) resumePreparation = null;
          })
          .catch(() => {
            if (generation === resumeGeneration)
              resumePreparation = {
                status: "unavailable",
                message: "暂时无法整理简历信息，请重新选择简历后重试。",
              };
          });
        return { ...resume, reviewPending: true, reason: "resume_seed_pending" };
      }
      return resume;
    },
    async shutdown() {
      await runner.shutdown();
      await sessions.shutdown();
    },
  };
}
