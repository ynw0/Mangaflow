import { z } from "zod";

// 地址栏和 Agent 导航共用同一规则，回环地址允许省略协议。
export function normalizeBrowserUrl(value: string) {
  const input = value.trim();
  const address = /^(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(input) ? `http://${input}` : input;
  const url = new URL(address);
  if (url.protocol === "http:" || url.protocol === "https:" || (url.protocol === "file:" && !url.host)) return url.href;
  throw new Error("请输入 HTTP、HTTPS 或本机 file:// 文件地址");
}

const webUrl = z.string().transform((value, ctx) => {
  try { return normalizeBrowserUrl(value); }
  catch { ctx.addIssue({ code: "custom", message: "请输入有效的网址、localhost 或本机文件地址" }); return z.NEVER; }
});
const sessionFields = { browserSessionId: z.uuid().optional() };
const ref = z.string().min(1).max(100);

export const browserConfigSchema = z.strictObject({
  executablePath: z.string().trim().max(4096).default(""),
});

export const browserActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open"), ...sessionFields, url: webUrl.optional() }),
  z.strictObject({ action: z.literal("navigate"), ...sessionFields, url: webUrl }),
  z.strictObject({ action: z.literal("snapshot"), ...sessionFields, offset: z.number().int().min(0).default(0) }),
  z.strictObject({ action: z.literal("read"), ...sessionFields, offset: z.number().int().min(0).default(0) }),
  z.strictObject({ action: z.literal("click"), ...sessionFields, ref }),
  z.strictObject({ action: z.literal("hover"), ...sessionFields, ref }),
  z.strictObject({ action: z.literal("type"), ...sessionFields, ref, text: z.string().max(20000) }),
  z.strictObject({ action: z.literal("pressKey"), ...sessionFields, key: z.string().min(1).max(50) }),
  z.strictObject({ action: z.literal("scroll"), ...sessionFields, direction: z.enum(["up", "down", "left", "right"]), amount: z.number().int().min(1).max(10000).default(600) }),
  z.strictObject({ action: z.literal("screenshot"), ...sessionFields }),
  z.strictObject({ action: z.literal("tabs"), ...sessionFields, offset: z.number().int().min(0).default(0) }),
  z.strictObject({ action: z.literal("newTab"), ...sessionFields, url: webUrl.optional() }),
  z.strictObject({ action: z.literal("selectTab"), ...sessionFields, tabId: z.string().min(1).max(100) }),
  z.strictObject({ action: z.literal("closeTab"), ...sessionFields, tabId: z.string().min(1).max(100).optional() }),
  z.strictObject({ action: z.literal("close"), ...sessionFields }),
]);

export type BrowserAction = z.infer<typeof browserActionSchema>;
export type BrowserConfig = z.infer<typeof browserConfigSchema>;
const pointerFields = { x: z.number().min(0).max(100000), y: z.number().min(0).max(100000) };
const button = z.enum(["left", "right", "middle"]).default("left");
const clickCount = z.union([z.literal(1), z.literal(2)]).default(1);
const modifiers = z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).max(4).optional();
export const browserInputSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("mouse"), event: z.enum(["move", "down", "up"]), x: z.number().min(-100000).max(100000), y: z.number().min(-100000).max(100000), button, clickCount, modifiers }),
  z.strictObject({ type: z.literal("click"), ...pointerFields, button, clickCount, modifiers }),
  z.strictObject({ type: z.literal("wheel"), ...pointerFields, deltaX: z.number().min(-10000).max(10000), deltaY: z.number().min(-10000).max(10000), modifiers }),
  z.strictObject({ type: z.literal("key"), key: z.string().min(1).max(50), event: z.enum(["down", "up", "press"]).default("press"), modifiers }),
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(20000) }),
  z.strictObject({ type: z.literal("release") }),
  z.strictObject({ type: z.literal("navigate"), url: webUrl }),
  z.strictObject({ type: z.literal("back") }),
  z.strictObject({ type: z.literal("forward") }),
  z.strictObject({ type: z.literal("reload") }),
]);
export type BrowserInput = z.input<typeof browserInputSchema>;
export type BrowserSessionState = {
  browserSessionId: string;
  tabId: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  status: "running" | "closed";
};
export type BrowserStreamEvent =
  | { type: "state"; session: BrowserSessionState }
  | { type: "frame"; sessionId: string; tabId: string; data: string; mimeType: "image/jpeg"; width: number; height: number }
  | { type: "closed"; sessionId: string }
  | { type: "error"; message: string };
