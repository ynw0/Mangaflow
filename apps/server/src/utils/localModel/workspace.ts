import type { Request } from "express";

/** 单机直接在当前工作区处理，路径边界由调用方的 resolveWorkspace 保证。 */
export async function withModelFile<T>(req: Request, root: string, signal: AbortSignal,
  run: (directory: string, source: string, signal: AbortSignal) => Promise<T>, _output?: string) {
  return run(root, req.body.source, signal);
}
