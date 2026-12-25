import { createToolConfig } from "@toonflow/tools-scaffold";

await createToolConfig({
  name: "terminal",
  displayName: "终端命令",
  description: "让 Agent 在本机运行 bash 或 PowerShell 命令，可后台启动 ComfyUI 等长驻程序，并查看、停止这些后台进程。",
  prompt: `需要在本机执行命令时使用 bash 或 powershell。工作目录默认是当前工作区。
启动 ComfyUI 这类不会自行退出的程序时，必须把 background 设为 true，确认返回 pid 后再继续；不要用前台命令一直等待服务进程。
后台启动后用 processStatus 和 processLogs 查看是否就绪或失败，需要结束时用 stopProcess。只能查看和停止本工具启动的后台进程。
命令会改动本机环境，执行前遵守对话栏的访问权限。用户拒绝、跳过或未回答时，不要改用其他方式偷偷执行。`,
  author: "MangaFlow",
  github: "",
  configRules: [
    { type: "switch", field: "autoRun", title: "自动执行命令", value: false, info: "命令是否询问由对话栏的访问权限决定，不再按这个开关逐条确认。" },
  ],
}, import.meta.url);
