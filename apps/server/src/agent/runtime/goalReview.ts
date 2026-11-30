import { z } from "zod";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { goalContinueMark } from "@/agent/runtime/sessions";

export function createGoalReview(pending: ReadonlySet<string>) {
  let phase: "working" | "requested" | "reviewing" | "complete" = "working";
  const completion = z.strictObject({ summary: z.string().trim().min(1).max(4000).describe("列出用户要求的交付项及对应的实际验收证据") });
  const recovery = z.strictObject({ reason: z.string().trim().min(1).max(2000).describe("尚缺的交付项或需要重新核实的结果") });
  const tools: ToolDefinition[] = [{
    name: "completeGoal",
    label: "核对目标完成情况",
    description: "全部交付后申请收尾。收到单独的核对轮后，逐项查验当前产物与原目标；全部满足才再次调用。",
    parameters: z.toJSONSchema(completion),
    executionMode: "sequential",
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      const { summary } = completion.parse(params);
      if (pending.size) {
        phase = "working";
        throw new Error(`还有生成结果待核对：${[...pending].join("、")}。继续原目标。`);
      }
      if (phase === "working") phase = "requested";
      else if (phase === "reviewing") phase = "complete";
      const text = phase === "complete" ? "目标核对完成。发现遗漏时调用 resumeGoal。" : "已申请收尾。结束本轮以进入单独的目标核对轮。";
      return { content: [{ type: "text", text }], details: { phase, summary } };
    },
  }, {
    name: "resumeGoal",
    label: "继续原目标",
    description: "发现提前收尾或验收遗漏时立即调用，在当前会话继续同一目标。",
    parameters: z.toJSONSchema(recovery),
    executionMode: "sequential",
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      const { reason } = recovery.parse(params);
      phase = "working";
      return { content: [{ type: "text", text: "继续处理原目标的缺项。" }], details: { reason } };
    },
  }];
  return {
    tools,
    isComplete: () => phase === "complete" && pending.size === 0,
    beginReview(originalGoal: string) {
      // 只有宿主开启的新一轮才能确认完成，防止同轮重复调用直接结束目标。
      if (phase === "complete" && pending.size === 0) phase = "working";
      if (phase !== "requested" && phase !== "reviewing") return;
      phase = "reviewing";
      return `${goalContinueMark}\n核对原目标：${originalGoal}\n结合后续用户变更和所属工作流，逐项检查最新交付物、任务状态和验收证据。读取可查询的实际结果；发现缺项、待处理或无法证实时调用 resumeGoal 并继续处理。只有全部满足才能再次调用 completeGoal，列出对应证据。`;
    },
  };
}
