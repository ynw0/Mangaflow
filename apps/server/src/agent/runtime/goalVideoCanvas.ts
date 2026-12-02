import { z } from "zod";
import type { CanvasContext, CanvasToolCall, VideoQcReport } from "@toonflow/tools-scaffold/runtime";
import { readProduction } from "@/utils/production/config";
import { generationJobStatus } from "@/utils/production/generationJobs";
import { getVideoQcStatus } from "@/utils/production/videoRecords";

const timeline = z.object({ revision: z.string(), clips: z.array(z.object({ path: z.string() })) });
const nodeStatus = z.object({ status: z.string(), outputs: z.object({ video: z.object({ value: z.object({ url: z.string() }) }).optional() }) });

// 只限制目标模式中的提交与导出。其他节点操作（包括准备下一镜）照常执行。
export function goalVideoCanvas(canvas: CanvasContext | undefined, cwd: string, child: boolean) {
  let last: { args: CanvasToolCall["args"]; generationId?: string; paths?: string[] } | undefined;
  let submitting = false;

  function needsAcceptance(report: VideoQcReport) {
    const policy = report.qcPolicy ?? report.requestedQcPolicy ?? readProduction();
    if (policy.qcLevel === "none" || policy.qcTrigger !== "auto") return false;
    return !(report.status === "completed" && (report.archivedPath || report.result.status === "ok"));
  }

  async function checkPrevious(args: CanvasToolCall["args"], signal?: AbortSignal) {
    if (!last) return;
    let reports: (VideoQcReport & { path: string })[];
    if (last.paths) {
      reports = await Promise.all(last.paths.map(async path => ({ ...await getVideoQcStatus(cwd, path), path })));
    } else if (last.generationId) {
      const job = await generationJobStatus(cwd, last.generationId);
      if (["failed", "cancelled", "abandoned"].includes(job.phase)) return;
      if (!("videoQc" in job)) throw new Error("当前镜头尚未出片，可继续准备文字或查询原任务。");
      reports = job.videoQc;
    } else {
      if (!canvas) throw new Error("请打开当前视频节点后继续");
      const result = nodeStatus.parse(await canvas.call({ name: "nodeTools", args: { ...last.args, name: "node:getGenerationStatus", args: {} } }, signal));
      if (result.status === "failed") return;
      const path = result.outputs.video?.value.url;
      if (result.status !== "succeeded" || !path) throw new Error("当前镜头尚未出片，请查询该节点的生成状态。");
      reports = [{ ...await getVideoQcStatus(cwd, path), path }];
    }
    if (!reports.length) throw new Error("当前镜头尚无可核对的成片。");
    if (reports.some(report => !needsAcceptance(report))) return;
    const sameNode = last.paths ? args.direct === true : args.canvasId === last.args.canvasId && args.nodeId === last.args.nodeId;
    if (reports.every(report => report.status === "completed" && (report.result.status === "rejected" || sameNode))) return;
    throw new Error("请先完成当前镜头的验收或在原节点返修：" + reports.map(report => report.path).join("、"));
  }

  async function submit<T>(args: CanvasToolCall["args"], signal: AbortSignal | undefined, run: () => Promise<T>, remember: (result: T) => NonNullable<typeof last>) {
    if (child || submitting) throw new Error("目标模式由主 Agent 逐镜提交视频。");
    submitting = true;
    try {
      await checkPrevious(args, signal);
      const result = await run();
      last = remember(result);
      return result;
    } finally {
      submitting = false;
    }
  }

  const context: CanvasContext | undefined = canvas && { ...canvas, async call(request, signal) {
    const args = request.args;
    if (request.name !== "nodeTools") return canvas.call(request, signal);
    if (args.name === "node:renderTimeline") {
      if (child) throw new Error("目标模式的成片导出由主 Agent 负责。");
      const selected = timeline.parse(await canvas.call({ ...request, args: { ...args, name: "node:getTimeline", args: {} } }, signal));
      for (const path of new Set(selected.clips.map(clip => clip.path))) {
        if (needsAcceptance(await getVideoQcStatus(cwd, path))) throw new Error(`片段尚未通过当前版本验收：${path}`);
      }
      return canvas.call({ ...request, args: { ...args, args: { expectedRevision: selected.revision } } }, signal);
    }
    if (args.name !== "node:generateVideo") return canvas.call(request, signal);
    return submit(args, signal, () => canvas.call(request, signal), result => {
      const { generationId } = z.object({ generationId: z.string().nullish() }).parse(result);
      return { args, generationId: generationId ?? undefined };
    });
  } };
  return { context, submitDirect<T extends { details: unknown }>(signal: AbortSignal | undefined, run: () => Promise<T>) {
    return submit({ direct: true }, signal, run, result => ({
      args: {}, paths: z.array(z.object({ path: z.string() })).parse(result.details).map(file => file.path),
    }));
  } };
}
