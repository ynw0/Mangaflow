import { createHash } from "node:crypto";
import { copyFile, constants, createReadStream, mkdir, readFile, readdir, realpath, stat, unlink, writeAtomic } from "@toonflow/file";
import { extname, dirname, join, relative } from "node:path";
import type { GeneratedMedia, MediaGenerationRequest, QcVideoResult, VideoExecution, VideoQcReport, VideoQcState } from "@toonflow/tools-scaffold/runtime";
import conf from "@/utils/conf";
import { assertQcCallAllowed, captureQcPolicy, productionForQc, type QcPolicySnapshot } from "@/utils/production/qcPolicy";
import type { NodeQcOverride, QcContractRevision, VideoAdoption } from "@toonflow/tools-scaffold/runtime";
import { releaseQcFrames, prepareAgentVideoQc, runProductionQc } from "@/utils/production/qc";
import { parseQcPayload, summarizeQc, validateRectificationCoverage } from "@/utils/production/qcResult";
import { lockWorkspaceFiles, resolveWorkspacePath } from "@/utils/workspace/files";
import { readQcRequirements } from "@/utils/production/qcRequirements";
import type { AgentVideoQcSubmission, QcRequirement, VideoQcActionResult, VideoQcRectificationPlan } from "@toonflow/tools-scaffold/runtime";

type VideoIdentity = { digest: string; directory: string; videoPath: string; size: number; mtimeMs: number; recordPath: string };
type VideoRecord = {
  workspaceDirectory?: string; // 新版记录持久化工作区，供服务重启后重新入队 QC
  videoPath: string;
  sourceVideoPath?: string;
  adoption?: VideoAdoption;
  archivedPath?: string;
  size: number;
  mtimeMs: number;
  createdAt: string;
  generation?: { request: MediaGenerationRequest; execution?: VideoExecution };
  qc: VideoQcState;
  checklist?: string;
  contractRevision?: QcContractRevision;
  rawQc?: string[];
  requirements?: QcRequirement[];
  qcPolicy?: QcPolicySnapshot;
  requestedQcPolicy?: QcPolicySnapshot;
  qcAttemptId?: string;
  /** 显式重新质检时保留原完成结论与原始证据；不在默认状态接口中返回大段历史。 */
  qcHistory?: { archivedAt: string; policy?: QcPolicySnapshot; attemptId?: string; contractRevision?: QcContractRevision; result: QcVideoResult; checklist?: string; rawQc?: string[]; rectificationPlan?: VideoQcRectificationPlan }[];
  agentResult?: QcVideoResult;
  agentDeliveredRevision?: string;
  rectificationPlan?: VideoQcRectificationPlan;
};

const active = new Map<string, { contractRevision?: QcContractRevision; checklist?: string; policy: QcPolicySnapshot; running: boolean; promise: Promise<VideoQcActionResult> }>();
const submissions = new Set<string>();
let queue: Promise<unknown> = Promise.resolve();

// 元数据只用于复用本进程算过的摘要，持久化的验收身份取决于路径和成片内容。
const recentDigests = new Map<string, { stamp: string; digest: string }>();
function fileStamp(info: NonNullable<Awaited<ReturnType<typeof stat>>>) {
  return JSON.stringify([String(info.dev), String(info.ino), String(info.size), String(info.mtimeMs), String(info.ctimeMs)]);
}

async function videoIdentity(cwd: string, path: string) {
  const directory = await realpath(cwd);
  const target = await resolveWorkspacePath(directory, path);
  const info = await stat(target.path);
  if (!info.isFile()) throw new Error("成片路径不是文件");
  const videoPath = relative(directory, target.path).replaceAll("\\", "/");
  const identity = process.platform === "win32" ? target.path.toLowerCase() : target.path;
  const stamp = fileStamp(info);
  const cached = recentDigests.get(identity);
  let digest = cached?.stamp === stamp ? cached.digest : undefined;
  const computeIdentity = !digest;
  if (!digest) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(target.path)) hash.update(chunk);
    if (fileStamp(await stat(target.path)) !== stamp) throw new Error("读取质检视频期间文件发生变化");
    digest = hash.digest("hex");
  }
  const key = createHash("sha256").update(JSON.stringify([identity, digest])).digest("hex");
  const video = { directory, videoPath, digest, size: info.size, mtimeMs: info.mtimeMs, recordPath: join(dirname(conf.path), "videoRecords", key + ".json") };
  if (computeIdentity && !await loadRecord(video)) {
    // 上一版的完整文件标识仍匹配时迁移记录。仅凭路径、大小和时间不能转移验收结论。
    const priorKey = createHash("sha256").update(JSON.stringify([identity, info.size, info.mtimeMs, info.ctimeMs, info.ino])).digest("hex");
    const previous = await loadRecord({ ...video, recordPath: join(dirname(video.recordPath), priorKey + ".json") });
    if (previous && previous.size === video.size && previous.mtimeMs === video.mtimeMs) {
      await saveRecord(video, previous, true).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
  }
  if (computeIdentity) {
    if (recentDigests.size >= 128) recentDigests.delete(recentDigests.keys().next().value!);
    recentDigests.set(identity, { stamp, digest });
  }
  return video;
}

async function loadRecord(video: VideoIdentity) {
  const text = await readFile(video.recordPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return;
    throw error;
  });
  if (!text) return;
  const record = JSON.parse(text) as VideoRecord;
  // 已保存的观看原文沿用当前展示语义；旧组合结论若只核对了画面，仍需核对报告。
  if (record.qc.status === "completed") {
    const result = record.qc.result;
    if (record.qcPolicy?.qcMethod === "model" && result.status === "unverified" && result.notes && !result.checks.length) {
      result.status = "reported";
    }
    // 观看原文不产生结构化问题，查询旧报告时也省略这个字段。
    if (result.status === "reported") delete result.issues;
    if (record.qcPolicy?.qcMethod === "agentFramesAndModel" && result.status === "ok" && result.notes
      && !result.checks.some(check => check.requirementId === "viewerReport")) {
      Object.assign(result, summarizeQc([...result.checks, { domain: "general", result: "unverified", evidence: "此前只核验了画面，需结合观看报告复检原片。" }]));
    }
  }
  return record;
}

function newRecord(video: VideoIdentity, qc: VideoQcState): VideoRecord {
  return { workspaceDirectory: video.directory, videoPath: video.videoPath, size: video.size, mtimeMs: video.mtimeMs, createdAt: new Date().toISOString(), qc };
}

async function saveRecord(video: VideoIdentity, record: VideoRecord, exclusive = false) {
  await mkdir(dirname(video.recordPath), { recursive: true });
  await writeAtomic(video.recordPath, JSON.stringify(record), { mode: 0o600, exclusive });
}

// 独占归档已通过质检的视频，同时保存当时的生成参数和验收结论。
export async function archiveAcceptedVideo(cwd: string, path: string, target: string, adoption?: VideoAdoption) {
  const directory = await realpath(cwd);
  const source = await resolveWorkspacePath(directory, path);
  const destination = await resolveWorkspacePath(directory, target);
  if (extname(path).toLowerCase() !== extname(target).toLowerCase()) throw new Error("归档必须保留视频扩展名");
  const release = lockWorkspaceFiles([source.path, destination.path]);
  let reserved: string | undefined;
  try {
    const video = await videoIdentity(directory, path);
    if (active.has(video.recordPath) || submissions.has(video.recordPath)) throw new Error("成片质检记录正在更新，请稍后归档");
    submissions.add(video.recordPath);
    reserved = video.recordPath;
    const record = await loadRecord(video);
    if (record?.qc.status !== "completed") throw new Error("成片质检尚未完成");
    const result = record.qc.result;
    if (adoption && adoption.qcRevision !== qcRevision(video, result, record)) throw new Error("质检版本已变化，请重新读取观看报告");
    if (result.status !== "ok") {
      const viewerReport = record.qcPolicy?.qcMethod === "model" && result.status === "reported"
        && result.checks.length === 0 && result.notes?.trim();
      if (!viewerReport) throw new Error("当前质检结果不满足归档条件");
      if (!adoption?.reason.trim()) throw new Error("请对照观看报告与合同确认采用，并提交采用理由");
    }
    await copyFile(source.path, destination.path, constants.COPYFILE_EXCL);
    let createdRecordPath: string | undefined;
    try {
      const archived = await videoIdentity(directory, target);
      if (archived.digest !== video.digest || (await videoIdentity(directory, path)).recordPath !== video.recordPath) {
        throw new Error("归档期间源文件发生变化");
      }
      await saveRecord(archived, { ...record, adoption, archivedPath: archived.videoPath, sourceVideoPath: record.sourceVideoPath ?? video.videoPath, videoPath: archived.videoPath, size: archived.size, mtimeMs: archived.mtimeMs }, true);
      createdRecordPath = archived.recordPath;
      // 副本及其 QC 记录落盘后才在原片标记采用。
      await saveRecord(video, { ...record, adoption, archivedPath: archived.videoPath });
      return archived.videoPath;
    } catch (error) {
      if (createdRecordPath) await unlink(createdRecordPath);
      await unlink(destination.path);
      throw error;
    }
  } finally {
    if (reserved) submissions.delete(reserved);
    release();
  }
}

export async function recordVideoOutputs(directory: string, assets: GeneratedMedia[], request: MediaGenerationRequest, execution?: VideoExecution, snapshot?: QcPolicySnapshot) {
  const videos = await Promise.all(assets.map(asset => videoIdentity(directory, asset.path)));
  // 旧持久化生成任务没有可信的提交时 QC 策略，禁止恢复时新增一次自动调用。
  const policy = snapshot ?? { ...captureQcPolicy(request.qcOverride), qcTrigger: "manual" as const };
  const auto = policy.qcTrigger === "auto" && policy.qcLevel !== "none";
  const written: string[] = [];
  const pendingQc: VideoIdentity[] = [];
  try {
    for (const video of videos) {
      const previous = await loadRecord(video);
      if (previous) {
        // 已保存成片的 QC 记录可能早于任务完成标记；相同任务恢复时不可覆盖 QC 结论。
        if (!request.generationId || previous.generation?.request.generationId !== request.generationId
          || previous.generation?.execution?.promptId !== execution?.promptId
          || JSON.stringify(previous.generation?.request) !== JSON.stringify(request)) {
          throw new Error("成片已存在其他生成或质检记录，禁止覆盖");
        }
        // 崩溃后可能已登记视频，却尚未启动自动 QC；恢复只重排未完成的记录。
        if (auto && (previous.qc.status === "queued" || previous.qc.status === "running")) pendingQc.push(video);
        continue;
      }
      await saveRecord(video, { ...newRecord(video, { status: auto ? "queued" : "notRequested" }), generation: { request, execution }, requestedQcPolicy: policy, ...(auto ? { qcPolicy: policy } : {}) }, true);
      written.push(video.recordPath);
      if (auto) pendingQc.push(video);
    }
  } catch (error) {
    await Promise.all(written.map(path => unlink(path)));
    throw error;
  }
  if (auto) for (const video of pendingQc) {
    // 成片已落盘，自动质检独立于发起生成的画布或对话。
    void scheduleQc(video, undefined, policy).catch(error => console.error("自动成片质检失败", video.videoPath, error));
  }
}

function scheduleQc(video: VideoIdentity, checklist: string | undefined, policy: QcPolicySnapshot, signal?: AbortSignal, contractRevision?: QcContractRevision) {
  if (submissions.has(video.recordPath)) throw Object.assign(new Error("主 Agent 正在提交此成片质检结论"), { status: 409 });
  const existing = active.get(video.recordPath);
  if (existing) {
    if (JSON.stringify(contractRevision) !== JSON.stringify(existing.contractRevision) || (checklist !== undefined && checklist !== existing.checklist) || JSON.stringify(policy) !== JSON.stringify(existing.policy)) {
      throw Object.assign(new Error("此成片正在质检，请完成后再使用新的验收要点"), { status: 409 });
    }
    return existing.promise;
  }
  const job = queue.then(async () => {
    const current = await videoIdentity(video.directory, video.videoPath);
    if (current.recordPath !== video.recordPath) throw new Error("成片在等待质检期间已变化");
    const saved = await loadRecord(video) ?? newRecord(video, { status: "notRequested" });
    const rawQc: string[] = [];
    const history = saved.qc.status === "completed" ? [...(saved.qcHistory ?? []), { archivedAt: new Date().toISOString(), policy: saved.qcPolicy, attemptId: saved.qcAttemptId, contractRevision: saved.contractRevision, result: saved.qc.result, checklist: saved.checklist, rawQc: saved.rawQc, rectificationPlan: saved.rectificationPlan }] : saved.qcHistory;
    const record = { ...saved, adoption: undefined, archivedPath: undefined, contractRevision: contractRevision ?? saved.contractRevision, qcHistory: history, qcAttemptId: crypto.randomUUID(), agentResult: undefined, agentDeliveredRevision: undefined, rectificationPlan: undefined, checklist, rawQc, qcPolicy: policy };
    await saveRecord(video, { ...record, qc: { status: "running" } });
    if (saved.qc.status === "awaitingAgent") await releaseQcFrames(video.directory, saved.qc.agent);
    let captured: Awaited<ReturnType<typeof prepareAgentVideoQc>> | undefined;
    const task = active.get(video.recordPath);
    if (task) task.running = true;
    try {
      signal?.throwIfAborted();
      const production = productionForQc(policy);
      // 复检只替换本次验收依据，原生成请求继续记录当时使用的合同和拍法。
      const source = record.contractRevision ? { qcContract: record.contractRevision.contract } : saved.generation?.request;
      const requirements = await readQcRequirements(video.directory, source);
      record.requirements = requirements;
      captured = production.qcMethod !== "model" && production.qcLevel !== "none"
        ? await prepareAgentVideoQc(video.directory, video.videoPath, requirements, production.qcLevel === "videoAudio",
          production.qcMethod === "agentFramesAndModel" && production.qcLevel === "videoAudio", signal) : undefined;
      if (captured && production.qcMethod === "agentFrames") {
        const waiting = { status: "awaitingAgent" as const, agent: captured.agent };
        await saveRecord(video, { ...record, qc: waiting });
        return waiting;
      }
      let result: QcVideoResult;
      try {
        result = await runProductionQc({
          directory: video.directory,
          videoPath: video.videoPath,
          checklist,
          production,
          generation: source,
          requirements,
          evidence: captured?.raw,
          onRawOutput: text => rawQc.push(text),
          signal: signal ?? AbortSignal.timeout(45 * 60_000),
        });
      } catch (error) {
        if (!captured || signal?.aborted) throw error;
        const waiting = { status: "awaitingAgent" as const, agent: captured.agent,
          modelError: error instanceof Error ? error.message : "专用 QC 执行失败" };
        await saveRecord(video, { ...record, qc: waiting });
        return waiting;
      }
      const completed = await videoIdentity(video.directory, video.videoPath);
      if (completed.recordPath !== video.recordPath) throw new Error("成片在质检期间已变化");
      if (captured) {
        const waiting = { status: "awaitingAgent" as const, agent: captured.agent, modelResult: result };
        await saveRecord(video, { ...record, qc: waiting });
        return waiting;
      }
      await saveRecord(video, { ...record, qc: { status: "completed", result } });
      return result;
    } catch (error) {
      if (captured) await releaseQcFrames(video.directory, captured.agent);
      const message = error instanceof Error ? error.message : "质检未完成";
      await saveRecord(video, { ...record, qc: signal?.aborted ? { status: "interrupted" } : { status: "failed", message } });
      throw error;
    }
  }).finally(() => active.delete(video.recordPath));
  active.set(video.recordPath, { contractRevision, checklist, policy, running: false, promise: job });
  // 共享质检资源按队列执行，单条失败不阻断后续成片。
  queue = job.catch(() => undefined);
  return job;
}

/** 只恢复已获准自动 QC、并在重启前处于排队/运行中的成片；绝不重新生成视频。 */
export async function resumePendingAutomaticQc() {
  const root = join(dirname(conf.path), "videoRecords");
  const entries = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  let scheduled = 0;
  for (const entry of entries) {
    if (!/^[a-f0-9]{64}\.json$/i.test(entry)) continue;
    try {
      const recordPath = join(root, entry);
      const saved = JSON.parse(await readFile(recordPath, "utf8")) as VideoRecord;
      if (!saved.workspaceDirectory || !["queued", "running"].includes(saved.qc.status)) continue;
      const video = await videoIdentity(saved.workspaceDirectory, saved.videoPath);
      const current = await loadRecord(video);
      if (!current || !["queued", "running"].includes(current.qc.status) || active.has(video.recordPath)) continue;
      const policy = current.qcPolicy ?? current.requestedQcPolicy;
      if (policy?.contractVersion !== 4 || policy.qcTrigger !== "auto" || policy.qcLevel === "none") continue;
      void scheduleQc(video, current.checklist, policy, undefined, current.contractRevision).catch(error =>
        console.error("重启后自动质检失败", video.videoPath, error));
      scheduled++;
    } catch (error) {
      console.warn("跳过无法恢复的成片 QC 记录", entry, error);
    }
  }
  return scheduled;
}

function qcRevision(video: VideoIdentity, result: QcVideoResult, record?: VideoRecord) {
  const identity: unknown[] = [record?.size ?? video.size, record?.mtimeMs ?? video.mtimeMs, result.status, result.checks];
  // 观看报告没有结构化检查项，版本还要绑定实际视频和报告原文。
  if (result.notes && !result.checks.length) identity.push(video.digest, result.notes);
  if (record?.qcPolicy?.contractVersion === 4) identity.push(record.qcPolicy, record.qcAttemptId);
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export async function getVideoQcStatus(directory: string, videoPath: string): Promise<VideoQcReport> {
  const video = await videoIdentity(directory, videoPath);
  const record = await loadRecord(video);
  const task = active.get(video.recordPath);
  const state = record?.qc ?? { status: "notRequested" as const };
  const generation = record?.generation;
  const parameters = generation ? {
    providerId: generation.request.providerId, modelId: generation.request.modelId,
    duration: generation.request.duration, ratio: generation.request.ratio, execution: generation.execution,
  } : undefined;
  const policyInfo = { contractRevision: task?.contractRevision ?? record?.contractRevision, sourceVideoPath: record?.sourceVideoPath, qcPolicy: task?.policy ?? record?.qcPolicy, requestedQcPolicy: record?.requestedQcPolicy };
  if (task && !task.running) return { status: "queued", generation: parameters, ...policyInfo };
  if (!task && (state.status === "queued" || state.status === "running")) return { status: "interrupted", generation: parameters, ...policyInfo };
  const revision = state.status === "completed" ? qcRevision(video, state.result, record) : undefined;
  const rectificationPlan = record && revision && record.rectificationPlan?.qcRevision === revision ? record.rectificationPlan : undefined;
  const result = state.status === "completed" ? {
    ...state.result,
    ...(state.result.status !== "reported" && !state.result.issues ? { issues: summarizeQc(state.result.checks).issues } : {}),
  } : undefined;
  const notes = state.status === "completed" ? state.result.notes
    : state.status === "awaitingAgent" ? state.modelResult?.notes
    : undefined;
  const savedNotes = notes || record?.rawQc?.map(item => item.trim()).filter(Boolean).join("\n\n") || undefined;
  return { ...state, ...(result ? { result } : {}), generation: parameters, ...policyInfo,
    archivedPath: record?.archivedPath, adoption: record?.adoption, agentResult: record?.agentResult, qcRevision: revision, rectificationPlan, ...(savedNotes ? { notes: savedNotes } : {}) };
}

async function waitForQc(job: Promise<VideoQcActionResult>, signal?: AbortSignal) {
  if (!signal) return job;
  signal.throwIfAborted();
  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([job, cancelled]); }
  finally { signal.removeEventListener("abort", abort); }
}

export async function checkRecordedVideo(directory: string, videoPath: string, checklist?: string, signal?: AbortSignal, override?: NodeQcOverride | null, modelCallAllowed?: boolean, contractRevision?: QcContractRevision) {
  const video = await videoIdentity(directory, videoPath);
  signal?.throwIfAborted();
  const saved = await loadRecord(video);
  const normalized = checklist?.trim() || undefined;
  const policy = override !== undefined ? captureQcPolicy(override ?? undefined) : saved?.qcPolicy?.contractVersion === 4 ? saved.qcPolicy : saved?.requestedQcPolicy?.contractVersion === 4 ? saved.requestedQcPolicy : captureQcPolicy();
  const sameContract = !contractRevision || JSON.stringify(contractRevision) === JSON.stringify(saved?.contractRevision);
  if (sameContract && saved?.qc.status === "awaitingAgent" && normalized === undefined && !active.has(video.recordPath)
    && JSON.stringify(saved.qcPolicy) === JSON.stringify(policy)) return saved.qc;
  if (sameContract && saved?.qc.status === "completed" && normalized === undefined && !active.has(video.recordPath)
    && JSON.stringify(saved.qcPolicy) === JSON.stringify(policy)) return saved.qc.result;
  assertQcCallAllowed(policy, modelCallAllowed, false);
  return waitForQc(scheduleQc(video, normalized, policy, signal, contractRevision ?? saved?.contractRevision), signal);
}

export async function getAgentVideoQcEvidence(directory: string, videoPath: string) {
  const video = await videoIdentity(directory, videoPath);
  if (submissions.has(video.recordPath)) throw Object.assign(new Error("质检证据正在更新"), { status: 409 });
  submissions.add(video.recordPath);
  try {
    const record = await loadRecord(video);
    if (record?.qc.status !== "awaitingAgent") throw new Error("该成片当前没有待主 Agent 验收的抽帧任务");
    if (record.qcPolicy?.contractVersion !== 4) throw new Error("旧版质检证据未绑定实际策略，请重新发起质检");
    const images: { data: string; mimeType: string }[] = [];
    for (const frame of record.qc.agent.frames) {
      const bytes = await readFile((await resolveWorkspacePath(video.directory, frame.path)).path);
      if (createHash("sha256").update(bytes).digest("hex") !== frame.digest) throw new Error(`质检帧 ${frame.path} 已被修改，请重新发起质检`);
      images.push({ data: bytes.toString("base64"), mimeType: "image/jpeg" });
    }
    record.agentDeliveredRevision = record.qc.agent.revision;
    await saveRecord(video, record);
    return { evidence: record.qc.agent, notes: record.qc.modelResult?.notes, images };
  } finally { submissions.delete(video.recordPath); }
}

export async function submitAgentVideoQc(directory: string, input: AgentVideoQcSubmission): Promise<VideoQcReport> {
  const video = await videoIdentity(directory, input.videoPath);
  if (active.has(video.recordPath) || submissions.has(video.recordPath)) throw Object.assign(new Error("该成片质检任务正在更新，请稍后提交"), { status: 409 });
  submissions.add(video.recordPath);
  try {
    const record = await loadRecord(video);
    if (!record || record.qc.status !== "awaitingAgent") throw new Error("该成片当前没有待主 Agent 验收的任务");
    const pending = record.qc;
    if (pending.agent.revision !== input.revision) throw Object.assign(new Error("抽帧版本已变化，请重新读取画面证据"), { status: 409 });
    if (record.agentDeliveredRevision !== input.revision) throw new Error("必须先调用 getVideoQcFrames 读取实际图片，再提交主 Agent 结论");
    if (record.qcPolicy?.contractVersion !== 4) throw new Error("旧版质检证据未绑定实际策略，请重新发起质检");
    const parsed = parseQcPayload(JSON.stringify({ checks: input.checks }), "video", false, pending.agent.requirements, pending.agent.timelineCoverage, false);
    const agentResult: QcVideoResult = { ...parsed, technical: pending.agent.technical, videoModelId: "mainAgent", audioModelId: "", merged: false };
    if (pending.agent.audioExpected && !pending.modelResult) {
      Object.assign(agentResult, summarizeQc([...agentResult.checks, { domain: "audio", result: "unverified", evidence: "主 Agent 只收到画面帧，未听辨声音内容。" }]));
    }
    record.agentResult = agentResult;
    if (pending.modelError) {
      await saveRecord(video, { ...record, qc: { status: "failed", message: `主 Agent 结论已保存；专用 QC 失败：${pending.modelError}` } });
    } else {
      const model = pending.modelResult;
      const review = input.reportReview;
      if (model?.notes && !review) throw new Error("组合质检须结合观看报告提交整片结论及依据");
      const reportChecks: QcVideoResult["checks"] = model?.notes && review
        ? [{ requirementId: "viewerReport", domain: "general", result: review.result, evidence: review.evidence }] : [];
      const result: QcVideoResult = model ? { ...model, ...summarizeQc([...agentResult.checks, ...model.checks, ...reportChecks]),
        assessments: { agent: agentResult, model } } : { ...agentResult, assessments: { agent: agentResult } };
      await saveRecord(video, { ...record, qc: { status: "completed", result } });
    }
    await releaseQcFrames(video.directory, pending.agent);
    return getVideoQcStatus(directory, input.videoPath);
  } finally { submissions.delete(video.recordPath); }
}

/** 主 Agent 基于当前 QC 问题制定并保存方案。只保存文字计划，不调用生成或更改画布。 */
export async function saveVideoQcRectificationPlan(directory: string, input: {
  videoPath: string;
  qcRevision: string;
  summary: string;
  actions: VideoQcRectificationPlan["actions"];
  needsRegeneration: boolean;
}): Promise<VideoQcReport> {
  const video = await videoIdentity(directory, input.videoPath);
  if (active.has(video.recordPath) || submissions.has(video.recordPath)) {
    throw Object.assign(new Error("该成片质检记录正在更新，请稍后重新读取"), { status: 409 });
  }
  submissions.add(video.recordPath);
  try {
    const record = await loadRecord(video);
    if (!record || record.qc.status !== "completed" || record.qc.result.status === "ok") {
      throw Object.assign(new Error("只有已完成且存在问题的 QC 结果才能制定整改计划"), { status: 409 });
    }
    const revision = qcRevision(video, record.qc.result, record);
    if (input.qcRevision !== revision) {
      throw Object.assign(new Error("质检证据版本已变化，请重新读取问题后制定方案"), { status: 409 });
    }
    validateRectificationCoverage(record.qc.result.checks, input.actions);
    const plan: VideoQcRectificationPlan = {
      qcRevision: revision,
      createdAt: new Date().toISOString(),
      summary: input.summary,
      actions: input.actions,
      needsRegeneration: input.needsRegeneration,
    };
    await saveRecord(video, { ...record, rectificationPlan: plan });
    return getVideoQcStatus(directory, input.videoPath);
  } finally {
    submissions.delete(video.recordPath);
  }
}
