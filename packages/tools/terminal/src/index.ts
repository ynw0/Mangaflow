import { spawn } from "node:child_process";
import { access } from "@toonflow/file";
import { z } from "zod";
import type { QuestionContext, ToolDefinition, ToolPlugin } from "@toonflow/tools-scaffold/runtime";
import {
  getBackgroundProcess,
  listBackgroundProcesses,
  readBackgroundLog,
  startBackgroundProcess,
  stopBackgroundProcess,
  type ShellKind,
} from "./processRegistry";

const configSchema = z.object({ autoRun: z.boolean().default(false) }).strict();
const commandSchema = z.object({
  command: z.string().trim().min(1).max(8000).describe("要执行的完整命令"),
  timeout: z.number().positive().max(3600).optional().describe("前台命令超时秒数；后台启动时忽略"),
  background: z.boolean().optional().describe("为 true 时后台启动并立即返回 pid，用于 ComfyUI 等长驻程序"),
}).strict();
const pidSchema = z.object({
  pid: z.number().int().positive().describe("后台启动时返回的进程号"),
}).strict();
const logSchema = pidSchema.extend({
  maxBytes: z.number().int().min(1024).max(1024 * 1024).optional().describe("最多读取的日志字节数，默认 65536"),
}).strict();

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

async function confirmAction(
  question: QuestionContext | undefined,
  autoRun: boolean,
  toolCallId: string,
  title: string,
  text: string,
  allowLabel: string,
  signal?: AbortSignal,
) {
  if (autoRun) return;
  if (!question) throw new Error("当前无法询问是否执行该操作。请在终端工具配置中开启自动执行，或在可提问的对话中重试");
  const result = await question.ask(toolCallId, {
    title,
    question: text,
    options: [allowLabel, "拒绝"],
  }, signal);
  if (result.skipped || result.timedOut || result.answer !== allowLabel) {
    throw new Error("用户未授权该操作");
  }
}

async function startBackground(shell: ShellKind, command: string, cwd: string) {
  const executable = shell === "bash" ? await resolveBash() : await resolvePowerShell();
  const args = shell === "bash"
    ? ["-lc", command]
    : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command];
  const child = spawn(executable, args, {
    cwd,
    // Windows 上 detached 会让 PowerShell 立刻退出，日志也收不到。
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: process.env,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  return startBackgroundProcess(child, shell, command, cwd);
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
      await confirmAction(
        question,
        autoRun,
        id,
        "运行命令",
        `是否允许用 ${shell} ${request.background ? "在后台" : ""}执行以下命令？\n${request.command}`,
        "允许执行",
        signal,
      );
      signal?.throwIfAborted();
      if (request.background) {
        const started = await startBackground(shell, request.command, cwd);
        return {
          content: [{ type: "text", text: `已在后台启动 ${shell} 命令，pid ${started.pid}。可用 processStatus、processLogs 查看状态和日志，用 stopProcess 停止。` }],
          details: started,
        };
      }
      return execute(id, { command: request.command, timeout: request.timeout }, signal, onUpdate, ctx);
    },
  };
}

function processTools(autoRun: boolean, question: QuestionContext | undefined): ToolDefinition[] {
  return [
    {
      name: "listProcesses",
      label: "列出后台进程",
      description: "列出本工具启动过的后台进程，包含 pid、命令、是否仍在运行和退出码。",
      parameters: z.toJSONSchema(z.object({}).strict(), { io: "input", target: "draft-07" }),
      async execute() {
        const items = listBackgroundProcesses();
        return { content: [{ type: "text", text: JSON.stringify({ items }) }], details: { items } };
      },
    },
    {
      name: "processStatus",
      label: "查看后台进程",
      description: "查看本工具启动的某个后台进程是否仍在运行，以及退出码和日志路径。",
      parameters: z.toJSONSchema(pidSchema, { io: "input", target: "draft-07" }),
      async execute(_id, params) {
        const entry = getBackgroundProcess(pidSchema.parse(params).pid);
        return { content: [{ type: "text", text: JSON.stringify(entry) }], details: entry };
      },
    },
    {
      name: "processLogs",
      label: "读取后台进程日志",
      description: "读取本工具启动的后台进程最近输出。日志过长时只返回末尾一段。",
      parameters: z.toJSONSchema(logSchema, { io: "input", target: "draft-07" }),
      async execute(_id, params) {
        const request = logSchema.parse(params);
        const result = await readBackgroundLog(request.pid, request.maxBytes);
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
      },
    },
    {
      name: "stopProcess",
      label: "停止后台进程",
      description: "停止本工具启动的后台进程及其子进程。只能停止本工具登记过的 pid。",
      parameters: z.toJSONSchema(pidSchema, { io: "input", target: "draft-07" }),
      executionMode: "sequential",
      async execute(id, params, signal) {
        signal?.throwIfAborted();
        const { pid } = pidSchema.parse(params);
        const current = getBackgroundProcess(pid);
        await confirmAction(
          question,
          autoRun,
          id,
          "停止后台进程",
          `是否停止后台进程 ${pid}？\n${current.command}`,
          "允许停止",
          signal,
        );
        signal?.throwIfAborted();
        const stopped = await stopBackgroundProcess(pid);
        return { content: [{ type: "text", text: JSON.stringify(stopped) }], details: stopped };
      },
    },
  ];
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
    tools.push(...processTools(autoRun, question));
    return tools.map(tool => ({
      ...tool,
      promptGuidelines: [
        ...(tool.promptGuidelines ?? []),
        autoRun
          ? "当前已开启自动执行，调用命令工具后会直接运行。"
          : "当前每条命令和停止后台进程都要先得到用户明确允许；用户拒绝、跳过或未回答时不要执行。",
        "启动 ComfyUI 或其他长驻服务时设置 background 为 true，再用 processStatus、processLogs 和服务地址确认是否就绪。需要结束时调用 stopProcess。",
      ],
    }));
  },
};

export default plugin;
