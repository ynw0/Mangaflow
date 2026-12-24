// 单机桌面允许当前媒体任务调用本地模型。
export function requireMediaModelAccess() {}

export async function withModelJob<T>(signal: AbortSignal, run: (active: AbortSignal) => Promise<T>) {
  return run(signal);
}
