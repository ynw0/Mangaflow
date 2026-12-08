type Notify = (title: string, body: string) => void;

// 在桌面宿主内按提问 ID 去重，避免重连或重复接收事件时反复提醒。
export function createQuestionNotifier(notify: Notify) {
  const notified = new Set<string>();
  return (callId: string, timeoutMs?: number) => {
    if (notified.has(callId)) return;
    notified.add(callId);
    if (notified.size > 2048) notified.delete(notified.values().next().value!);
    const body = timeoutMs === undefined
      ? "有新的提问，请返回 MangaFlow 回答。"
      : `有新的提问，等待时限为 ${Math.ceil(timeoutMs / 1000)} 秒，请及时返回 MangaFlow 回答。`;
    notify("MangaFlow 等待你回答", body);
  };
}
