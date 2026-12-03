import { createBrowserRuntime } from "@toonflow/tool-browser/host";
import type { ToolContext } from "@toonflow/tools-scaffold/runtime";
import { file } from "@toonflow/file/bun";
import { realpath, stat } from "@toonflow/file";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveWorkspacePath } from "@/utils/workspace/files";
import { getRuntimePlatform } from "@/lib/platform";

export const browserRuntime = createBrowserRuntime(async (cwd, url) => {
  if (url.host) throw new Error("仅支持本机文件");
  const root = await realpath(cwd);
  const { path } = await resolveWorkspacePath(root, relative(root, fileURLToPath(url)));
  if (!(await stat(path)).isFile()) throw new Error("请选择工作区内的文件");
  const local = file(path);
  return { body: new Uint8Array(await local.arrayBuffer()), contentType: local.type || "application/octet-stream" };
});

export function createBrowserContext(cwd: string): ToolContext["browser"] {
  const platform = getRuntimePlatform();
  if (!platform.desktop && !platform.development) return;
  return { execute: (sessionId, args, config, signal, onUpdate) => browserRuntime.execute(cwd, sessionId, args, config, signal, onUpdate) };
}

export function closeBrowsers() {
  return browserRuntime.closeAll();
}
