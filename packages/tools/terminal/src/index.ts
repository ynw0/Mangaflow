import { spawn } from "node:child_process";
import { access } from "@toonflow/file";
import { z } from "zod";
import type { QuestionContext, ToolDefinition, ToolPlugin } from "@toonflow/tools-scaffold/runtime";

const configSchema = z.object({ autoRun: z.boolean().default(false) }).strict();
const commandSchema = z.object({
  command: z.string().trim().min(1).max(8000).describe("要执行的完整命令"),
  timeout: z.number().positive().max(3600).optional().describe("前台命令超时秒数；后台启动时忽略"),
  background: z.boolean().optional().describe("为 true 时后台启动并立即返回 pid，用于 ComfyUI 等长驻程序"),
}).strict();

type ShellKind = "bash" | "powershell";

async function canExecute(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function resolveBash() {
  if (process.platform !== "win32") return process.env.SHELL && await canExecute(process.env.SHELL) ? process.env.SHELL : "bash";
  const candidates = [
    `${process.env.ProgramFiles ?? "C:\\Program Files"}\\Git\\bin\\bash.exe`,
    `${process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)"}\\Git\\bin\\bash.exe`,
    `${process.env.LOCALAPPDATA ?? ""}\\Programs\\Git\\bin\\bash.exe`,
  ];
  for (const path of candidates) if (path && await canExecute(path)) return path;
  throw new Error("未找到 Git Bash，无法运行 bash 命令");
}

async function resolvePowerShell() {
  const candidates = [
    `${process.env.ProgramFiles ?? "C:\\Program Files"}\\PowerShell\\7\\pwsh.exe`,
    `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
  ];
  for (const path of candidates) if (await canExecute(path)) return path;
  return "powershell.exe";
}

async function confirmCommand(
  question: QuestionContext | undefined,
  autoRun: boolean,
  toolCallId: string,
  shell: ShellKind,
  command: string,
  background: boolean,
  signal?: AbortSignal,
) {
  if (autoRun) return;
  if (!question) throw new Error("当前无法询问是否运行命令。请在终端工具配置中开启自动执行，或在可提问的对话中重试");
  const result = await question.ask(toolCallId, {
    title: "运行命令",
    question: `是否允许用 ${shell} ${background ? "在后台" : ""}执行以下命令？\n${command}`,
    options: ["允许执行", "拒绝"],
  }, signal);
  if (result.skipped || result.timedOut || result.answer !== "允许执行") {
    throw new Error("用户未授权运行该命令");
  }
}

async function startBackground(shell: ShellKind, command: string, cwd: string) {
  const executable = shell === "bash" ? await resolveBash() : await resolvePowerShell();
  const args = shell === "bash"
    ? ["-lc", command]
    : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command];
  const child = spawn(executable, args, {
    cwd,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: process.env,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
  if (!child.pid) throw new Error("后台命令已启动，但没有返回进程号");
  return child.pid;
}

function wrapShellTool(
  tool: ToolDefinition<any, any, any>,
  shell: ShellKind,
  cwd: string,
  autoRun: boolean,
  question: QuestionContext | undefined,
): ToolDefinition {
  const execute = tool.execute;
  return {
    ...tool,
    parameters: z.toJSONSchema(commandSchema, { io: "input", target: "draft-07" }),
    executionMode: "sequential",
    async execute(id, params, signal, onUpdate, ctx) {
      signal?.throwIfAborted();
      const request = commandSchema.parse(params);
      await confirmCommand(question, autoRun, id, shell, request.command, Boolean(request.background), signal);
      signal?.throwIfAborted();
      if (request.background) {
        const pid = await startBackground(shell, request.command, cwd);
        return {
          content: [{ type: "text", text: `已在后台启动 ${shell} 命令，pid ${pid}。进程会继续运行，不会随本次工具调用结束。` }],
          details: { pid, background: true, shell },
        };
      }
      return execute(id, { command: request.command, timeout: request.timeout }, signal, onUpdate, ctx);
    },
  };
}

const plugin: ToolPlugin = {
  validateConfig: config => configSchema.parse(config),
  createTools({ cwd, config, question, sdk }) {
    const { autoRun } = configSchema.parse(config);
    const tools: ToolDefinition[] = [
      wrapShellTool(sdk.createBashToolDefinition(cwd) as ToolDefinition<any, any, any>, "bash", cwd, autoRun, question),
    ];
    if (process.platform === "win32") {
      tools.push(wrapShellTool(sdk.createPowerShellToolDefinition(cwd) as ToolDefinition<any, any, any>, "powershell", cwd, autoRun, question));
    }
    return tools.map(tool => ({
      ...tool,
      promptGuidelines: [
        ...(tool.promptGuidelines ?? []),
        autoRun
          ? "当前已开启自动执行，调用命令工具后会直接运行。"
          : "当前每条命令都要先得到用户明确允许；用户拒绝、跳过或未回答时不要执行。",
        "启动 ComfyUI 或其他长驻服务时设置 background 为 true，再用服务地址确认是否就绪。",
      ],
    }));
  },
};

export default plugin;
