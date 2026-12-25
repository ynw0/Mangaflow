// 对话访问模式：按用户选择决定外部文件和互联网是否先询问。
import conf from "@/utils/conf";
import type { QuestionAnswer, QuestionRequest } from "@toonflow/tools-scaffold/runtime";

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
  risky: boolean,
) {
  const mode = readAccessMode();
  if (mode === "full") return;
  if (mode === "assist" && !risky) return;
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
