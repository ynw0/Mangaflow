import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendFile, mkdir, readFile, stat } from "@toonflow/file";

export type ShellKind = "bash" | "powershell";

export type BackgroundProcess = {
  pid: number;
  shell: ShellKind;
  command: string;
  cwd: string;
  startedAt: string;
  logPath: string;
  running: boolean;
  exitCode: number | null;
};

const processes = new Map<number, BackgroundProcess>();
const logTails = new Map<number, string>();
const logDirectory = join(tmpdir(), "mangaflowTerminal");
const defaultLogBytes = 64 * 1024;

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function refresh(entry: BackgroundProcess) {
  if (entry.running && !isAlive(entry.pid)) {
    entry.running = false;
    if (entry.exitCode === null) entry.exitCode = -1;
  }
  return entry;
}

export function listBackgroundProcesses() {
  return [...processes.values()].map(entry => ({ ...refresh(entry) }));
}

export function getBackgroundProcess(pid: number) {
  const entry = processes.get(pid);
  if (!entry) throw new Error(`没有由本工具启动的后台进程：${pid}`);
  return { ...refresh(entry) };
}

export async function readBackgroundLog(pid: number, maxBytes = defaultLogBytes) {
  const entry = getBackgroundProcess(pid);
  const info = await stat(entry.logPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return { ...entry, log: "", truncated: false };
  const size = Number(info.size);
  const start = Math.max(0, size - maxBytes);
  // 运行中日志文件仍被追加写入，先读内存尾部，避免和写入排队互相卡住。
  const live = logTails.get(pid);
  if (entry.running && live !== undefined) {
    const truncated = live.length > maxBytes;
    return { ...entry, log: truncated ? live.slice(-maxBytes) : live, truncated };
  }
  const buffer = await readFile(entry.logPath);
  const slice = buffer.subarray(start);
  return { ...entry, log: slice.toString("utf8"), truncated: start > 0 };
}

async function killProcessTree(pid: number) {
  if (process.platform === "win32") {
    await new Promise<void>((resolve, reject) => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", reject);
      killer.once("exit", code => code === 0 || code === 128 ? resolve() : reject(new Error(`停止进程失败，退出码 ${code}`)));
    });
    return;
  }
  try { process.kill(-pid, "SIGTERM"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export async function stopBackgroundProcess(pid: number) {
  const entry = getBackgroundProcess(pid);
  if (!entry.running) return entry;
  await killProcessTree(pid);
  const current = processes.get(pid);
  if (current) {
    current.running = isAlive(pid);
    if (!current.running && current.exitCode === null) current.exitCode = -1;
    return { ...current };
  }
  return { ...entry, running: false, exitCode: -1 };
}

export async function startBackgroundProcess(
  child: ChildProcess,
  shell: ShellKind,
  command: string,
  cwd: string,
) {
  if (!child.pid) throw new Error("后台命令已启动，但没有返回进程号");
  await mkdir(logDirectory, { recursive: true });
  const logPath = join(logDirectory, `${child.pid}-${Date.now()}.log`);
  await appendFile(logPath, "");
  logTails.set(child.pid, "");
  const write = (chunk: Buffer | string) => {
    const text = String(chunk);
    logTails.set(child.pid!, `${logTails.get(child.pid!) ?? ""}${text}`.slice(-defaultLogBytes));
    void appendFile(logPath, text);
  };
  child.stdout?.on("data", write);
  child.stderr?.on("data", write);
  const entry: BackgroundProcess = {
    pid: child.pid,
    shell,
    command,
    cwd,
    startedAt: new Date().toISOString(),
    logPath,
    running: true,
    exitCode: null,
  };
  processes.set(child.pid, entry);
  child.once("exit", code => {
    entry.running = false;
    entry.exitCode = code;
  });
  child.once("error", error => {
    entry.running = false;
    write(`\n${error.message}\n`);
  });
  child.unref();
  return { ...entry };
}
