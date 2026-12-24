import { existsSync } from "@toonflow/file";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 源码运行找同目录 TS；server / 桌面构建后找主程序旁的 JS。找不到就明确报错。 */
export function resolveRuntimeEntry(fromUrl: string, baseName: string) {
  const directory = dirname(fileURLToPath(fromUrl));
  const candidates = [
    join(directory, `${baseName}.ts`),
    join(directory, `${baseName}.js`),
    join(directory, "ffmpeg", `${baseName}.js`),
    join(dirname(process.execPath), `${baseName}.js`),
  ];
  const found = candidates.find(path => existsSync(path));
  if (!found) throw new Error(`找不到 ${baseName} 工作进程，已检查：${candidates.join("；")}`);
  return found;
}
