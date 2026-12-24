import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { lstat, readFile } from "@toonflow/file";
import { mediaEnvironment } from "@/utils/ffmpeg";

export async function readAudioResult(path: string, limit: number) {
  return readFile(path);
}

export function runAudioCommand(binary: string, args: string[], cwd: string, signal?: AbortSignal, timeout?: number) {
  signal?.throwIfAborted();
  const restricted = false;
  if (restricted && (!isAbsolute(binary) || !isAbsolute(cwd))) throw new Error("音频运行器路径无效");
  const env = restricted ? mediaEnvironment() : process.env;
  const child = spawn(binary, args, { cwd, env, signal, timeout, killSignal: "SIGKILL", windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  return new Promise<void>((resolve, reject) => {
    let failure: Error | undefined, detail = "";
    child.stderr.on("data", chunk => { detail = (detail + chunk.toString()).slice(-1024); });
    child.once("error", error => { failure = error; });
    // Windows 在 abort/error 后仍可能占用音频与运行器；等 close 再清理并结束任务。
    child.once("close", code => {
      if (signal?.aborted) reject(signal.reason);
      else if (restricted && (failure || code !== 0)) reject(Object.assign(new Error("音频处理失败，请检查文件格式和模型运行环境"), { status: 422 }));
      else if (failure || code !== 0) reject(failure ?? Object.assign(new Error("音频处理未完成：{0}"), { detail: detail.trim() || String(code) }));
      else resolve();
    });
  });
}
