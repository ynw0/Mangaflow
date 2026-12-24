import { z } from "zod";
import type { CanvasContext, MediaContext, QuestionContext, ToolDefinition, ToolFiles, ToolPlugin } from "@toonflow/tools-scaffold/runtime";

const configSchema = z.object({ readOnly: z.boolean().default(false) }).strict();
const downloadImageSchema = z.object({ url: z.string().trim().min(1).max(8192).describe("公开 HTTP(S) 图片直链") }).strict();
const findSchema = z.strictObject({
  path: z.string().max(4096).optional().describe("起始目录，相对工作区；省略则从工作区根目录查找"),
  extensions: z.array(z.string().trim().min(1).max(32)).max(20).optional().describe("扩展名列表，例如 mp4、json"),
  modifiedBefore: z.string().trim().min(1).max(64).optional().describe("只返回该时间之前修改的条目，使用 ISO 时间"),
  type: z.enum(["file", "directory", "all"]).optional().describe("默认 file；查找临时目录时用 directory 或 all"),
  cursor: z.number().int().min(0).optional().describe("上一页返回的 nextCursor"),
  limit: z.number().int().min(1).max(200).optional().describe("本页最多返回条数，默认 100"),
});
const removeSchema = z.strictObject({
  path: z.union([z.string().min(1).max(4096), z.array(z.string().min(1).max(4096)).min(1).max(50)]).describe("一个或多个工作区相对路径"),
  recursive: z.boolean().optional().describe("删除非空目录时传 true，执行前会向用户确认"),
});

const videoExtensions = new Set([".mp4", ".webm", ".mov", ".mkv", ".avi"]);
const activeJobPhases = new Set(["preparing", "submitting", "submitted", "saved"]);

type FindItem = { path: string; type: "file" | "directory"; size: number; mtime: string };

function relativePath(path: string) {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!normalized || normalized === ".") throw new Error("请提供工作区内的相对路径");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized) || normalized.split("/").includes("..")) {
    throw new Error("请使用工作区内的相对路径");
  }
  return normalized;
}

function extensionOf(path: string) {
  const name = path.split("/").at(-1) ?? path;
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index).toLowerCase() : "";
}

function normalizeExtension(value: string) {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

function isProtected(path: string) {
  return path === ".agent" || path.startsWith(".agent/") || path === "settings.json";
}

function pathMentioned(text: string, path: string) {
  const normalized = text.replaceAll("\\", "/");
  return normalized.includes(path);
}

async function collectFindItems(files: ToolFiles, directory: string) {
  const items: FindItem[] = [];
  const queue = [directory];
  while (queue.length) {
    const current = queue.shift()!;
    for (const name of await files.readdir(current, true)) {
      const path = current ? `${current}/${name}` : name;
      if (path === ".agent" || path.startsWith(".agent/")) continue;
      const info = await files.stat(path, true);
      const type = info.isDirectory() ? "directory" as const : "file" as const;
      items.push({ path, type, size: info.size, mtime: info.mtime.toISOString() });
      if (type === "directory") queue.push(path);
    }
  }
  return items;
}

async function canvasReferences(canvas: CanvasContext | undefined, path: string, signal?: AbortSignal) {
  if (!canvas) return false;
  let cursor: string | undefined;
  do {
    const page = await canvas.call({ name: "findCanvasNodes", args: { cursor, limit: 100 } }, signal) as {
      nodes?: { id: string }[]; hasMore?: boolean; nextCursor?: string;
    };
    const ids = (page.nodes ?? []).map(node => node.id);
    for (let index = 0; index < ids.length; index += 20) {
      const details = await canvas.call({
        name: "getCanvasNodes",
        args: { nodeIds: ids.slice(index, index + 20), fields: ["data", "outputs"] },
      }, signal);
      if (pathMentioned(JSON.stringify(details ?? {}), path)) return true;
    }
    cursor = page.hasMore ? page.nextCursor : undefined;
  } while (cursor);
  return false;
}

async function generationUses(media: MediaContext | undefined, path: string) {
  if (!media) return false;
  const jobs = await media.listGenerationJobs();
  return jobs.some(job => {
    if (!job.live && !activeJobPhases.has(job.phase)) return false;
    if (job.outputDirectory && (path === job.outputDirectory || path.startsWith(`${job.outputDirectory}/`))) return true;
    return (job.files ?? []).some(file => file.path.replaceAll("\\", "/") === path);
  });
}

async function videoBlockReason(media: MediaContext | undefined, path: string) {
  if (!media || !videoExtensions.has(extensionOf(path))) return;
  const status = await media.getVideoQcStatus(path);
  if (status.adoption || status.archivedPath === path) return "已采用成片受保护，不能删除";
  if (status.status === "queued" || status.status === "running" || status.status === "awaitingAgent") {
    return "成片仍在质检，不能删除";
  }
}

async function confirmRecursive(question: QuestionContext | undefined, id: string, paths: string[], signal?: AbortSignal) {
  if (!question) throw new Error("递归删除目录前需要用户确认，当前无法提问");
  const result = await question.ask(id, {
    title: "递归删除目录",
    question: `是否允许递归删除以下目录及其内容？\n${paths.join("\n")}`,
    options: ["允许删除", "拒绝"],
  }, signal);
  if (result.skipped || result.timedOut || result.answer !== "允许删除") throw new Error("用户未授权递归删除目录");
}

const plugin: ToolPlugin = {
  validateConfig: config => configSchema.parse(config),
  createTools({ cwd, config, files, sdk, canvas, media, question }) {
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
        description: "按目录、扩展名、类型和修改时间查找工作区文件或目录，返回路径、类型、大小和修改时间。结果分页，hasMore 为 true 时用 nextCursor 继续。用于找出待清理的不合格视频、过期 QC 文件和临时目录。",
        parameters: z.toJSONSchema(findSchema, { io: "input", target: "draft-07" }),
        async execute(_id, params, signal) {
          signal?.throwIfAborted();
          const request = findSchema.parse(params);
          const directory = request.path ? relativePath(request.path) : "";
          if (directory && isProtected(directory)) throw new Error("不能查找受保护目录");
          const extensions = request.extensions?.map(normalizeExtension);
          const before = request.modifiedBefore ? Date.parse(request.modifiedBefore) : undefined;
          if (request.modifiedBefore && Number.isNaN(before)) throw new Error("modifiedBefore 必须是有效时间");
          const type = request.type ?? "file";
          const limit = request.limit ?? 100;
          const offset = request.cursor ?? 0;
          const matched = (await collectFindItems(files, directory)).filter(item => {
            if (type !== "all" && item.type !== type) return false;
            if (extensions?.length && (item.type !== "file" || !extensions.includes(extensionOf(item.path)))) return false;
            if (before !== undefined && Date.parse(item.mtime) >= before) return false;
            return true;
          });
          const items = matched.slice(offset, offset + limit);
          const nextCursor = offset + items.length < matched.length ? offset + items.length : undefined;
          return {
            content: [{ type: "text", text: JSON.stringify({ items, hasMore: nextCursor !== undefined, nextCursor, total: matched.length }) }],
            details: { items, hasMore: nextCursor !== undefined, nextCursor, total: matched.length },
          };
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
        description: "删除工作区内已确认可清理的文件或目录。path 可以是一个路径或多个路径。空目录可直接删除；非空目录须传 recursive: true，并得到用户确认。已采用成片、质检中或生成中的文件、画布仍引用的文件、settings.json 和 .agent 会话记录不能删除。",
        parameters: z.toJSONSchema(removeSchema, { io: "input", target: "draft-07" }),
        executionMode: "sequential",
        async execute(id, params, signal) {
          signal?.throwIfAborted();
          const request = removeSchema.parse(params);
          const paths = [...new Set((Array.isArray(request.path) ? request.path : [request.path]).map(relativePath))];
          const recursiveDirectories: string[] = [];
          for (const path of paths) {
            if (isProtected(path)) throw new Error(`受保护路径不能删除：${path}`);
            const info = await files.stat(path);
            if (info.isDirectory()) {
              const children = await files.readdir(path);
              if (children.length && !request.recursive) throw new Error(`${path} 不是空目录，递归删除须传 recursive: true`);
              if (children.length) recursiveDirectories.push(path);
            }
            const blocked = await videoBlockReason(media, path);
            if (blocked) throw new Error(`${path}：${blocked}`);
            if (await generationUses(media, path)) throw new Error(`${path}：生成任务仍在使用该路径，不能删除`);
            if (await canvasReferences(canvas, path, signal)) throw new Error(`${path}：当前画布仍引用该文件，不能删除`);
          }
          if (recursiveDirectories.length) await confirmRecursive(question, id, recursiveDirectories, signal);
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
        "清理不合格视频、过期文件或临时文件时，先用 find 列出候选并核对采用、质检、生成任务和画布引用，再 remove。",
        ...(readOnly ? ["当前文件工具只支持读取，不能用它们写入或编辑文件；其他工具的能力以各自说明为准。"] : []),
      ],
    }));
  },
};

export default plugin;
