import { z } from "zod";
import type { QuestionAnswer, QuestionContext, QuestionRequest } from "@toonflow/tools-scaffold/runtime";
import type { AgentEvent } from "@/agent/runtime/types";

type PendingQuestion = { cwd: string; request: QuestionRequest; cancel(): void; finish(result: QuestionAnswer | Error): void };

// 提问随当前流存活；只有调用方指定等待时间时才启动计时。
const pendingQuestions = new Map<string, PendingQuestion>();

export function createQuestionContext(cwd: string, send: (event: Extract<AgentEvent, { type: "question" }>) => void, onCancel?: () => void) {
  const activeQuestions = new Set<string>();
  let disposed = false;
  const context: QuestionContext = {
    async ask(toolCallId, request, signal, timeoutMs) {
      if (disposed) throw new Error("提问所属对话已结束");
      signal?.throwIfAborted();
      const callId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: QuestionAnswer | Error) => {
          if (!pendingQuestions.delete(callId)) return;
          activeQuestions.delete(callId);
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          if (result instanceof Error) reject(result);
          else resolve(result);
        };
        const abort = () => finish(new Error("提问已取消"));
        pendingQuestions.set(callId, { cwd, request, finish, cancel() { onCancel?.(); abort(); } });
        activeQuestions.add(callId);
        signal?.addEventListener("abort", abort, { once: true });
        if (timeoutMs !== undefined) {
          timer = setTimeout(() => finish({ answer: "等待用户回复超时", timedOut: true }), timeoutMs);
        }
        try { send({ ...request, type: "question", toolCallId, callId, timeoutMs }); }
        catch (error) { finish(error instanceof Error ? error : new Error("发送提问失败")); }
      });
    },
  };
  return {
    context,
    dispose() {
      disposed = true;
      for (const callId of activeQuestions) pendingQuestions.get(callId)?.finish(new Error("提问所属对话已结束"));
    },
  };
}

export function answerQuestion(cwd: string, callId: string, response: { answer?: string; values?: unknown; cancelled?: boolean; skipped?: boolean }) {
  const pending = pendingQuestions.get(callId);
  if (!pending || pending.cwd !== cwd) throw Object.assign(new Error("提问不存在或已结束"), { status: 404 });
  if (response.cancelled) {
    pending.cancel();
    return;
  }
  if (response.skipped) {
    const result: QuestionAnswer = { answer: "用户跳过了本次提问", skipped: true };
    pending.finish(result);
    return result;
  }
  const fields = pending.request.fields;
  if (response.answer !== undefined && response.values !== undefined) {
    throw Object.assign(new Error("请选择一种回答方式"), { status: 400 });
  }
  let result: QuestionAnswer;
  // 用户可用自由文本回答整张表单，必填项只校验按表单提交的答复。
  if (fields?.length && response.answer === undefined) {
    const shape = Object.fromEntries(fields.map(field => {
      let schema: z.ZodType = z.string().trim().max(8000);
      if (field.type === "inputNumber") schema = z.number();
      else if (field.type === "switch") schema = z.boolean();
      // 选择题允许在预设选项之外填写一条自定义文本；多选可同时包含预设选项。
      else if (["radio", "select"].includes(field.type)) schema = z.string().trim().max(8000);
      else if (field.type === "checkbox") schema = z.array(z.string().trim().min(1).max(8000))
        .max(field.options!.length + 1)
        .refine(value => new Set(value).size === value.length, "选项不能重复")
        .refine(value => value.filter(item => !field.options!.includes(item)).length <= 1, "每道多选题最多填写一条自定义回答");
      if (field.required) schema = schema.refine(value => value !== "" && (!Array.isArray(value) || value.length > 0), `${field.title}不能为空`);
      else schema = z.preprocess(value => value === "" || value === null ? undefined : value, schema.optional());
      return [field.field, schema];
    }));
    const parsed = z.strictObject(shape).safeParse(response.values);
    if (!parsed.success) throw Object.assign(new Error("请按要求填写表单"), { status: 400 });
    const values = parsed.data as NonNullable<QuestionAnswer["values"]>;
    const answer = fields.filter(field => values[field.field] !== undefined).map(field => {
      const value = values[field.field];
      return `${field.title}：${Array.isArray(value) ? value.join("、") : typeof value === "boolean" ? value ? "是" : "否" : value}`;
    }).join("\n");
    result = { answer: answer || "未填写可选项", values };
  } else {
    const parsed = z.string().trim().min(1).max(8000).safeParse(response.answer);
    if (!parsed.success) throw Object.assign(new Error("请输入回答"), { status: 400 });
    result = fields?.length ? { answer: parsed.data, custom: true } : { answer: parsed.data };
  }
  pending.finish(result);
  return result;
}
