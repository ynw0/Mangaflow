import { createToolConfig } from "@toonflow/tools-scaffold";

await createToolConfig({
  name: "workspace",
  displayName: "工作区文件",
  description: "读取、查找、列出、编辑和删除当前工作区内的文件，下载远程图片到工作区。",
  prompt: `路径相对于当前工作区解析。文件修改不得越出工作区；全局技能目录只允许读取技能及其附带资料。
修改已有文件前先读取相关内容，避免覆盖用户已有修改。
清理不合格视频、过期文件或临时文件时，先用 find 列出候选，核对采用状态、质检、生成任务和画布引用后再 remove。find 结果若 hasMore 为 true，用 nextCursor 继续取完。
存在与任务匹配的可用技能时，先阅读技能目录中的 SKILL.md，再按需读取其引用的本地资料；不要一次加载全部技能，也不要只凭名称猜测技能内容。`,
  author: "MangaFlow",
  github: "",
  configRules: [
    { type: "switch", field: "readOnly", title: "只读模式", value: false, info: "开启后只允许读取、查找文件和列出目录。" },
  ],
}, import.meta.url);
