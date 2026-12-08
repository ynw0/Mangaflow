import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { getDesktopRuntime } from "@/utils/desktop";
import { createQuestionNotifier } from "@/utils/desktop/questionNotification";
import type { DesktopRuntime } from "@/types/desktop";

const notifiers = new WeakMap<DesktopRuntime, ReturnType<typeof createQuestionNotifier>>();
export default Router().post("/", validateFields({
  callId: z.uuid(),
  timeoutMs: z.number().int().positive().max(2147483647).optional(),
}), (req, res) => {
  const desktop = getDesktopRuntime(req);
  let notify = notifiers.get(desktop);
  if (!notify) {
    notify = createQuestionNotifier((title, body) => desktop.showQuestionNotification(title, body));
    notifiers.set(desktop, notify);
  }
  try {
    notify(req.body.callId, req.body.timeoutMs);
  } catch (error) {
    // 通知失败不影响当前提问的等待、超时或回答。
    console.warn("发送提问通知失败：", error);
  }
  res.sendStatus(204);
});
