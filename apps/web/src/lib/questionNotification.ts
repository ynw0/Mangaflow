import axios from "axios";
import { isDesktop } from "./platform";

// 不等待通知接口返回，不影响提问卡片和对话流。
export function notifyPendingQuestion(callId: string, timeoutMs?: number) {
  if (!isDesktop) return;
  void axios.post("/api/desktop/questionNotification", { callId, timeoutMs }, {
    headers: { "x-toonflow-desktop": "1" },
    timeout: 5000,
  }).catch(error => console.warn("发送提问通知失败：", error));
}
