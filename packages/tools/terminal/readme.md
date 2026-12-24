# 终端命令

让 Agent 在本机运行命令，例如启动已经安装的 ComfyUI。

## 使用方式

直接说明要执行的操作。Windows 可用 `powershell`，各平台可用 `bash`。启动不会自行退出的服务时，要求后台运行。

## 支持的功能

- `bash`：运行 bash 命令。Windows 使用已安装的 Git Bash。
- `powershell`：在 Windows 上运行 PowerShell 命令。
- `background: true`：后台启动进程并立即返回 pid，适合启动 ComfyUI。后台进程不会因为当前对话结束而被关掉。
- `listProcesses`：列出本工具启动过的后台进程。
- `processStatus`：查看指定 pid 是否仍在运行。
- `processLogs`：读取该进程最近的输出日志。
- `stopProcess`：停止本工具启动的后台进程及其子进程。

## 配置

在“设置 → 插件市场 → 已安装”找到“终端命令”，点击“配置”。
“自动执行命令”默认关闭。关闭后，每条命令和停止后台进程都会先询问；拒绝、跳过或未回答都不会执行。开启后不再逐条确认。
