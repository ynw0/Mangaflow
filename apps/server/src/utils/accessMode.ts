// 对话访问模式：按用户选择决定外部文件和互联网是否先询问。
import { homedir } from "node:os";
import { resolve } from "node:path";
import conf from "@/utils/conf";
import type { QuestionAnswer, QuestionRequest } from "@toonflow/tools-scaffold/runtime";
import { approveWorkspaceBoundary, currentBoundary, isSystemPath, type BoundaryAction } from "@/utils/workspace/boundary";
import { isWithin } from "@/utils/workspace/files";
import { judgeAccessLowRisk } from "@/agent/runtime/approval";

export type AccessMode = "ask" | "assist" | "full";

export function readAccessMode(): AccessMode {
  const settings = conf.get("settings", {}) as Record<string, unknown>;
  return settings.accessMode === "assist" || settings.accessMode === "full" ? settings.accessMode : "ask";
}

function isPrivateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(".localhost")) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  return /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
}

/** 帮我批准时，只把本机、内网、本地文件和带账号的地址当成风险互联网操作。 */
export function isRiskyInternetTarget(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "file:" || url.username || url.password) return true;
    return isPrivateHost(url.hostname);
  } catch {
    return false;
  }
}

export function internetRequest(toolName: string, params: unknown): { target: string; risky: boolean } | undefined {
  const record = params && typeof params === "object" ? params as Record<string, unknown> : {};
  if (toolName === "web_search") {
    const query = typeof record.query === "string" ? record.query : "";
    return { target: query || "联网搜索", risky: false };
  }
  if (toolName === "web_fetch") {
    const url = typeof record.url === "string" ? record.url : "";
    return { target: url || "读取网页", risky: isRiskyInternetTarget(url) };
  }
  if (toolName !== "browser") return;
  const action = typeof record.action === "string" ? record.action : "";
  if (!["open", "navigate", "newTab"].includes(action)) return;
  const url = typeof record.url === "string" ? record.url : "";
  if (!url) return action === "open" || action === "newTab" ? { target: "打开浏览器", risky: false } : undefined;
  return { target: url, risky: isRiskyInternetTarget(url) };
}

export async function approveInternet(
  ask: ((request: QuestionRequest) => Promise<QuestionAnswer>) | undefined,
  target: string,
) {
  const mode = readAccessMode();
  if (mode === "full") return;
  // 帮我批准：互联网交给审批 Agent，未通过再询问用户。
  if (mode === "assist") {
    const store = currentBoundary();
    if (!store) throw new Error("使用互联网前需要用户确认，当前无法提问");
    const low = await judgeAccessLowRisk(
      { kind: "internet", target, cwd: store.cwd },
      { cwd: store.cwd, primaryModel: store.primaryModel, signal: store.signal },
    );
    if (low) return;
  }
  if (!ask) throw new Error("使用互联网前需要用户确认，当前无法提问");
  const answer = await ask({
    title: "使用互联网",
    question: `是否允许访问以下地址？\n${target}`,
    options: ["允许", "拒绝"],
  });
  if (answer.skipped || answer.timedOut || answer.answer.split("\n")[0] !== "允许") {
    throw new Error("用户未授权使用互联网");
  }
}

function expandHome(path: string) {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return resolve(homedir(), path.slice(2));
  return path;
}

function gitBashPath(path: string) {
  const match = path.match(/^\/([A-Za-z])\/(.*)$/);
  if (process.platform === "win32" && match) return `${match[1].toUpperCase()}:\\${match[2].replace(/\//g, "\\")}`;
  return path;
}

function looksLikePath(value: string) {
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/|~|\.\.[\\/])/.test(value) || value.includes("\\") || value.includes("/");
}

function shellAction(command: string): BoundaryAction {
  if (/\b(rm|rmdir|del|erase|Remove-Item|rd|unlink)\b/i.test(command)) return "delete";
  if (/(^|[\s])>>?|\b(tee|Set-Content|Add-Content|Out-File|New-Item|Move-Item|Copy-Item|mv|cp|copy|move|ren|Rename-Item)\b/i.test(command)) return "write";
  return "read";
}

/** 从命令文本里取出能直接看见的路径和网址。ACT: 变量拼接、编码后的路径看不见，上限是只处理明文。 */
export function shellCommandTargets(cwd: string, command: string) {
  const urls = [...command.matchAll(/\b(?:https?|file):\/\/[^\s"'<>]+/gi)].map(match => match[0]);
  const raw = new Set<string>();
  for (const match of command.matchAll(/"([^"]+)"|'([^']+)'/g)) {
    const value = match[1] ?? match[2] ?? "";
    if (looksLikePath(value) && !/^(?:https?|file):\/\//i.test(value)) raw.add(value);
  }
  for (const match of command.matchAll(/(?:^|[\s"'=])((?:[A-Za-z]:[\\/]|\\\\|~(?:[\\/]|$)|\/|\.\.[\\/])[^\s"']*)/g)) {
    const value = match[1] ?? "";
    if (value && !/^(?:https?|file):\/\//i.test(value)) raw.add(value);
  }
  const action = shellAction(command);
  const paths = [...raw].map(value => resolve(cwd, gitBashPath(expandHome(value))));
  return { urls, paths, action };
}

export function shellCommandText(toolName: string, params: unknown) {
  if (toolName !== "bash" && toolName !== "powershell") return;
  const record = params && typeof params === "object" ? params as Record<string, unknown> : {};
  return typeof record.command === "string" ? record.command : "";
}

/** 终端命令按访问模式处理外部文件和互联网；系统目录直接拒绝。 */
export async function approveShellCommand(
  ask: ((request: QuestionRequest) => Promise<QuestionAnswer>) | undefined,
  cwd: string,
  command: string,
) {
  const { urls, paths, action } = shellCommandTargets(cwd, command);
  for (const path of paths) {
    if (isSystemPath(path)) throw Object.assign(new Error(`禁止操作系统目录：${path}`), { status: 403 });
  }
  const mode = readAccessMode();
  if (mode === "full") return;
  if (mode === "assist") {
    const store = currentBoundary();
    const low = await judgeAccessLowRisk(
      { kind: "shell", command, cwd, paths, urls },
      { cwd, primaryModel: store?.primaryModel, signal: store?.signal },
    );
    if (low) return;
    if (!ask) throw new Error("执行命令前需要用户确认，当前无法提问");
    const answer = await ask({
      title: "运行命令",
      question: `审批 Agent 认为这条命令需要确认。\n${command}`,
      options: ["允许", "拒绝"],
    });
    if (answer.skipped || answer.timedOut || answer.answer.split("\n")[0] !== "允许") {
      throw new Error("用户未授权执行该命令");
    }
    return;
  }
  for (const path of paths) {
    if (!isWithin(cwd, path)) await approveWorkspaceBoundary(action, path);
  }
  for (const url of urls) await approveInternet(ask, url);
}
