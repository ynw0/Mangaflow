import { z } from "zod";
import type { ToolDefinition, ToolFiles, ToolPlugin } from "@toonflow/tools-scaffold/runtime";

const configSchema = z.object({ readOnly: z.boolean().default(false) }).strict();
const downloadImageSchema = z.object({ url: z.string().trim().min(1).max(8192).describe("公开 HTTP(S) 图片直链") }).strict();
const findSchema = z.strictObject({
  path: z.string().max(4096).optional().describe("起始目录，相对工作区；省略则从工作区根目录查找"),
  extension: z.string().trim().min(1).max(32).optional().describe("扩展名，例如 mp4 或 .mp4"),
  modifiedBefore: z.string().trim().min(1).max(64).optional().describe("只返回该时间之前修改的文件，使用 ISO 时间"),
});
const removeSchema = z.strictObject({
  path: z.union([z.string().min(1).max(4096), z.array(z.string().min(1).max(4096)).min(1).max(50)]).describe("一个或多个工作区相对路径"),
  recursive: z.boolean().optional().describe("删除非空目录时传 true"),
});

function relativePath(path: string) {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!normalized || normalized === ".") throw new Error("请提供工作区内的相对路径");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized) || normalized.split("/").includes("..")) {
    throw new Error("请使用工作区内的相对路径");
  }
  if (normalized === ".agent" || normalized.startsWith(".agent/")) throw new Error("不能操作系统会话目录");
  return normalized;
}

function extensionOf(path: string) {
  const name = path.split("/").at(-1) ?? path;
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index).toLowerCase() : "";
}

async function findFiles(files: ToolFiles, directory: string, extension: string | undefined, before: number | undefined) {
  const items: { path: string; size: number; mtime: string }[] = [];
  const queue = [directory];
  while (queue.length && items.length < 200) {
    const current = queue.shift()!;
    for (const name of await files.readdir(current, true)) {
      const path = current ? `${current}/${name}` : name;
      if (path === ".agent" || path.startsWith(".agent/")) continue;
      const info = await files.stat(path, true);
      if (info.isDirectory()) {
        queue.push(path);
        continue;
      }
      if (extension && extensionOf(path) !== extension) continue;
      if (before !== undefined && info.mtime.getTime() >= before) continue;
      items.push({ path, size: info.size, mtime: info.mtime.toISOString() });
      if (items.length >= 200) break;
    }
  }
  return items;
}

const plugin: ToolPlugin = {
  validateConfig: config => configSchema.parse(config),
  createTools({ cwd, config, files, sdk }) {
    const { readOnly } = configSchema.parse(config);
    const tools: ToolDefinition[] = [
      sdk.defineTool(sdk.createReadToolDefinition(cwd, { operations: {
        readFile: path => files.readFile(path, true),
        access: path => files.access(path, true),
        detectImageMimeType: path => files.detectImageMimeType(path, true),
      } })),
      sdk.defineTool(sdk.createLsToolDefinition(cwd, { operations: {
        exists: async path => {
          try { await files.access(path, true); return true; }
          catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
        },
        stat: path => files.stat(path, true),
        readdir: path => files.readdir(path, true),
      } })),
      {
        name: "find",
        label: "查找工作区文件",
        description: "按目录、扩展名和修改时间查找工作区文件，返回路径、大小和修改时间。用于找出待清理的视频、过期文件和临时文件。",
        parameters: z.toJSONSchema(findSchema, { io: "input", target: "draft-07" }),
        async execute(_id, params, signal) {
          signal?.throwIfAborted();
          const request = findSchema.parse(params);
          const directory = request.path ? relativePath(request.path) : "";
          const extension = request.extension ? (request.extension.startsWith(".") ? request.extension.toLowerCase() : `.${request.extension.toLowerCase()}`) : undefined;
          const before = request.modifiedBefore ? Date.parse(request.modifiedBefore) : undefined;
          if (request.modifiedBefore && Number.isNaN(before)) throw new Error("modifiedBefore 必须是有效时间");
          const items = await findFiles(files, directory, extension, before);
          return { content: [{ type: "text", text: JSON.stringify(items) }], details: { items } };
        },
      },
    ];
    if (!readOnly) {
      tools.splice(1, 0,
        sdk.defineTool(sdk.createWriteToolDefinition(cwd, { operations: {
          writeFile: files.writeFile,
          mkdir: path => files.mkdir(path, true),
        } })),
        sdk.defineTool(sdk.createEditToolDefinition(cwd, { operations: { readFile: files.readFile, access: files.access, writeFile: files.writeFile } })),
      );
      tools.push({
        name: "remove", label: "删除工作区文件",
        description: "删除工作区内的文件或目录。path 可以是一个路径或多个路径。非空目录须传 recursive: true。用于清理已确认无用的不合格视频、过期文件和临时文件。",
        parameters: z.toJSONSchema(removeSchema, { io: "input", target: "draft-07" }),
        executionMode: "sequential",
        async execute(_id, params, signal) {
          signal?.throwIfAborted();
          const request = removeSchema.parse(params);
          const paths = (Array.isArray(request.path) ? request.path : [request.path]).map(relativePath);
          for (const path of paths) {
            signal?.throwIfAborted();
            const info = await files.stat(path);
            if (info.isFile()) await files.removeFile(path);
            else await files.remove(path, Boolean(request.recursive));
          }
          return { content: [{ type: "text", text: `已删除：${paths.join("、")}` }], details: { paths } };
        },
      });
      tools.push({
        name: "downloadImage",
        label: "下载图片",
        description: "下载公开 HTTP(S) 图片并保存到当前工作区，返回工作区相对路径和 MIME 类型。支持 PNG、JPEG、WebP、GIF、AVIF、BMP，单张不超过 20 MB；不支持需要登录的图片、SVG、本机和内网地址。输出路径由宿主决定，无需指定目录。",
        promptSnippet: "将远程图片下载到工作区，返回可用于本地预览和参考素材的相对路径。",
        promptGuidelines: ["保存远程图片时使用 downloadImage，不用 web_fetch、write 或 FFmpeg 下载；成功后使用返回的工作区相对路径展示 Markdown 图片，例如 ![图片](<assets/chatImages/文件名.jpg>)。"],
        parameters: z.toJSONSchema(downloadImageSchema, { io: "input", target: "draft-07" }),
        executionMode: "sequential",
        async execute(toolCallId, params, signal) {
          signal?.throwIfAborted();
          const { url } = downloadImageSchema.parse(params);
          const result = await files.importImage(url);
          signal?.throwIfAborted();
          return {
            content: [{ type: "text", text: `图片已保存到工作区：${result.path}\nMIME 类型：${result.mimeType}\n![下载图片](<${result.path}>)` }],
            details: result,
          };
        },
      });
    }
    return tools.map(tool => ({
      ...tool,
      promptGuidelines: [
        ...(tool.promptGuidelines ?? []),
        "清理文件前先用 find 列出路径，确认后再 remove。",
        ...(readOnly ? ["当前文件工具只支持读取，不能用它们写入或编辑文件；其他工具的能力以各自说明为准。"] : []),
      ],
    }));
  },
};

export default plugin;
