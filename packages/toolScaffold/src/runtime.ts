import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Rule } from "@form-create/element-ui";
import type { FfmpegFactory } from "@toonflow/ffmpeg/types";
import type { Stats } from "@toonflow/file";
import { z } from "zod";

export type { ToolDefinition } from "@earendil-works/pi-coding-agent";
export type { FfmpegFactory, FfmpegCommand, FfprobeData } from "@toonflow/ffmpeg/types";

export const toolNameSchema = z.string().max(96).regex(/^[a-z][a-zA-Z0-9]*$/);
export const toolMetadataSchema = z.object({
  name: toolNameSchema,
  version: z.string().trim().min(1).max(100).default(""),
  displayName: z.string().trim().min(1).max(100),
  description: z.string().max(2000),
  prompt: z.string().max(20000).default(""),
  readme: z.string().max(200000).default(""),
  components: z.array(z.string().max(96).regex(/^[a-z][a-zA-Z0-9_]*$/)).max(100)
    .refine(names => new Set(names).size === names.length, "工具组件名称不能重复").default([]),
  author: z.string().max(100),
  github: z.string().refine(value => !value || (URL.canParse(value) && new URL(value).origin === "https://github.com" && !new URL(value).username && !new URL(value).password)),
  configRules: z.array(z.record(z.string(), z.json())).max(100),
});

export interface ToolMetadata {
  name: string;
  version?: string;
  displayName: string;
  description: string;
  prompt?: string;
  readme?: string;
  components?: string[];
  author: string;
  github: string;
  configRules: Rule[];
}

export interface NodeToolInfo {
  nodeId: string;
  name: `node:${string}`;
  nodeLabel?: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface NodeToolCall {
  nodeId: string;
  name: `node:${string}`;
  args: Record<string, unknown>;
}

export interface NodeToolsContext {
  readonly tools: NodeToolInfo[];
  readonly version: number;
  list(nodeIds: string[], names?: string[]): IterableIterator<NodeToolInfo>;
  call(request: NodeToolCall, signal?: AbortSignal): Promise<unknown>;
}

export interface CanvasToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface CanvasInfo {
  id: string;
  tools: NodeToolInfo[];
}

export interface CanvasContext extends CanvasInfo {
  getNodeLabel?(nodeId: string): string | undefined;
  call(request: CanvasToolCall, signal?: AbortSignal): Promise<unknown>;
}

/** 新字段省略时保留原工作流。附加 LoRA 按列表顺序连接。 */
export const h3FastOptionsSchema = z.strictObject({
  solEnabled: z.boolean().optional(),
  solTau: z.number().finite().min(0).max(10).optional(),
  solMinTokens: z.number().int().min(1).max(1_000_000).optional(),
  solStrict: z.boolean().optional(),
  solThreshType: z.enum(["diag", "exact"]).optional(),
  solInt8Qk: z.boolean().optional(),
  solInt8Pv: z.boolean().optional(),
  solSinkConditioning: z.enum(["exact_kv", "exact_kv_and_rows", "off"]).optional(),
  solDenseBlocks: z.string().max(256).regex(/^[0-9,\-\s]*$/).optional(),
  fusedEnabled: z.boolean().optional(),
  chunkEnabled: z.boolean().optional(),
  chunkCount: z.number().int().min(1).max(64).optional(),
  chunkMinTokens: z.number().int().min(1).max(1_000_000).optional(),
  easyCacheThreshold: z.number().finite().min(0).max(3).optional(),
  easyCacheStart: z.number().finite().min(0).max(1).optional(),
  easyCacheEnd: z.number().finite().min(0).max(1).optional(),
  easyCacheVerbose: z.boolean().optional(),
});
export type H3FastOptions = z.infer<typeof h3FastOptionsSchema>;
export type H3FastCapability = Required<H3FastOptions>;

export const h3OptionsSchema = z.strictObject({
  loraStrength: z.number().finite().min(0.01).max(2).optional(),
  extraLoras: z.array(z.strictObject({
    name: z.string().min(1).max(512).regex(/^[^\x00-\x1f]+$/).refine(name => name.trim() === name),
    strength: z.number().finite().min(0.01).max(2),
  })).max(3).refine(items => new Set(items.map(item => item.name.replaceAll("\\", "/"))).size === items.length, "附加 LoRA 文件不得重复").optional(),
  sampler: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  scheduler: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  videoShift: z.number().finite().min(0.1).max(30).optional(),
  audioShift: z.number().finite().min(0.1).max(30).optional(),
  /** 省略时沿用旧版分段采样；预设会明确选择采样方式。 */
  samplingMode: z.enum(["split", "independent"]).optional(),
  secondPassDenoise: z.number().finite().min(0.05).max(1).optional(),
  /** 独立双采：省略沿用一采全部 LoRA；空数组关闭全部；非空数组独立加载。 */
  secondPassLoras: z.array(z.strictObject({
    name: z.string().min(1).max(512).regex(/^[^\x00-\x1f]+$/).refine(name => name.trim() === name),
    strength: z.number().finite().min(0.01).max(2),
  })).max(3).refine(items => new Set(items.map(item => item.name.replaceAll("\\", "/"))).size === items.length, "二采 LoRA 文件不得重复").optional(),
  secondPassSampler: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  secondPassScheduler: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
});
export type H3Options = z.infer<typeof h3OptionsSchema>;
export type H3AdvancedCapability = { loraStrength: number; sampler: string; scheduler: string; videoShift: number; audioShift: number; maxExtraLoras: number };

export interface MediaModel {
  supportsPrice?: boolean;
  providerId: string;
  providerLabel: string;
  modelId: string;
  label: string;
  type: "image" | "video" | "audio";
  mode?: unknown;
  usage?: string;
  imageReferences?: { min: number; max: number };
  promptFormat?: "h3Ref2va" | "h3Frames";
  supportsSeed?: boolean;
  /** 二采工作流允许单独保存一采 MP4，默认关闭。 */
  supportsFirstPassOutput?: boolean;
  /** 二采工作流可选择 LoRA 或完全关闭；defaultName 来自当前工作流。 */
  lora?: { defaultName: string };
  checkpoint?: { defaultName: string };
  h3Advanced?: H3AdvancedCapability;
  h3Fast?: H3FastCapability;
  references?: { image: number; video: number; audio: number };
  imageSizes?: string[];
  imageRatios?: string[];
  durationResolutionMap?: { duration: number[]; resolution: string[] }[];
  /** 有像素放大裁切节点时，可关闭并直接输出采样尺寸。 */
  supportsScaleOutput?: boolean;
  /** 百万像素必有。放大倍率和一二采只在工作流绑了对应节点时出现；单次采样使用 steps 与采样器。有此字段时界面不使用分辨率。 */
  sampling?: {
    megapixels: number[];
    multiple: number;
    megapixelsDefault?: number;
    upscaleMin?: number;
    upscaleMax?: number;
    upscaleStep?: number;
    upscaleDefault?: number;
    firstPassMin?: number;
    firstPassMax?: number;
    firstPassDefault?: number;
    secondPassMin?: number;
    secondPassMax?: number;
    secondPassDefault?: number;
    stepsMin?: number;
    stepsMax?: number;
    stepsDefault?: number;
    sampler?: string;
    scheduler?: string;
  };
  audio?: boolean | "optional";
  voices?: { title: string; voice: string }[];
}

export interface MediaReference {
  path: string;
  mimeType: string;
}

export type NodeQcOverride = { mode: "off" } | {
  mode: "custom"; qcMethod?: "agentFrames" | "model" | "agentFramesAndModel";
  qcLevel?: "video" | "videoAudio" | "none"; qcTrigger?: "auto" | "manual";
  videoQcModelId?: string; audioQcModelId?: string;
};

export interface MediaGenerationRequest {
  providerId: string;
  modelId: string;
  prompt: string;
  outputDirectory?: string;
  /** 单镜头成片主文件名，不含扩展名：项目名 + EP*** + S** + V**。 */
  outputBaseName?: string;
  images?: MediaReference[];
  videos?: MediaReference[];
  audios?: MediaReference[];
  firstFrame?: MediaReference;
  lastFrame?: MediaReference;
  ratio?: string;
  size?: string;
  resolution?: string;
  duration?: number;
  /** ComfyUI 工作流种子；云视频可忽略 */
  seed?: number;
  /** 已确认的剧情验收依据，仅供成片质检，不发送给生成模型。 */
  qcContract?: VideoQcContract;
  /** 同一次 ComfyUI 视频任务的唯一 ID。重连必须沿用原始参数与 ID。 */
  generationId?: string;
  /** 固定上次随机使用 seed 中的具体值 */
  seedMode?: "fixed" | "random" | "last";
  /** 二采节点 8 的百万像素；云视频可忽略 */
  megapixels?: number;
  /** 二采节点 151 的放大倍率；云视频可忽略 */
  upscale?: number;
  /** 二采节点 150 的一采步数；云视频可忽略 */
  firstPassSteps?: number;
  /** 二采节点 148 的二采步数；总步数由工作流 a+b 计算。云视频可忽略 */
  secondPassSteps?: number;
  /** 单次采样步数。 */
  steps?: number;
  /** 单次采样的采样器、调度器。省略则保留工作流原值。 */
  sampler?: string;
  scheduler?: string;
  /** 关闭时成片保持采样尺寸，不再放大裁切到 1080P。省略视为开启。 */
  scaleOutput?: boolean;
  /** 只决定是否额外保存一采视频，不跳过或改变一采采样。 */
  outputFirstPass?: boolean;
  /** 省略沿用工作流默认 LoRA；空字符串完全旁路；非空为 ComfyUI 已安装的 LoRA 名称。 */
  loraName?: string;
  checkpointName?: string;
  h3Options?: H3Options;
  h3FastOptions?: H3FastOptions;
  qcOverride?: NodeQcOverride;
  /** MCP 入口注入；false 时禁止提交未经授权的自动专用 QC。 */
  qcModelCallAllowed?: boolean;
  generateAudio?: boolean;
  voice?: string;
  speed?: number;
  volume?: number;
  pitch?: number;
  language?: string;
  format?: string;
  sampleRate?: number;
  mode?: "singleImage" | "startEndRequired" | "endFrameOptional" | "startFrameOptional" | "text"
    | (`${"image" | "video" | "audio"}Reference:${number}`)[];
}

export interface GeneratedMedia {
  path: string;
  mimeType: string;
  mediaType: "image" | "video" | "audio";
}

/** 成片质检入参。模型与档位由设置决定，调用方只提供工作区视频。 */
export interface QcVideoRequest {
  contractRevision?: QcContractRevision;
  videoPath: string;
  checklist?: string;
  qcOverride?: NodeQcOverride | null;
  qcModelCallAllowed?: boolean;
}

export type QcCheck = {
  requirementId?: string;
  requirement?: string;
  domain: "video" | "audio" | "general";
  result: "pass" | "fail" | "unverified";
  evidence: string;
  time?: string;
  /** 实际观察到的问题；失败项建议填写。 */
  problem?: string;
  /** QC 只指出需要检查的方向，具体整改由主 Agent 制定。 */
  fixHint?: string;
};

export type QcIssue = {
  id: string;
  requirementId?: string;
  domain: "video" | "audio" | "general";
  kind: "defect" | "needsEvidence";
  expected?: string;
  observed: string;
  problem: string;
  time?: string;
  fixHint?: string;
};

export type VideoQcRectificationPlan = {
  qcRevision: string;
  createdAt: string;
  summary: string;
  actions: {
    issueIds: string[];
    rootCauseHypothesis: string;
    category: "reference" | "prompt" | "workflow" | "sampling" | "camera" | "audio" | "verification" | "contract" | "other";
    change: string;
    acceptance: string;
  }[];
  /** 计划本身并不授权或执行新的视频生成。 */
  needsRegeneration: boolean;
};

export const videoQcContractSchema = z.object({
  story: z.string().trim().min(1).max(6000),
});
export type VideoQcContract = z.infer<typeof videoQcContractSchema>;

export type QcContractRevision = { contract: VideoQcContract; reason: string };

export type QcRequirement = { id: string; source: string; text: string; domain?: "video" | "audio" };

export interface AgentVideoQcEvidence {
  revision: string;
  frames: { path: string; time: number; digest: string }[];
  requirements: QcRequirement[];
  technical: NonNullable<QcVideoResult["technical"]>;
  timelineCoverage: boolean;
  audioExpected: boolean;
}

export interface QcVideoResult {
  assessments?: { agent?: Pick<QcVideoResult, "status" | "checks" | "findings">; model?: Pick<QcVideoResult, "status" | "checks" | "findings"> };
  /** 本次 Gemma 工作流实际提交的输出 Token 预算 */
  maxOutputTokens?: number;
  status: "ok" | "rejected" | "unverified" | "reported";
  checks: QcCheck[];
  technical?: { width?: number; height?: number; duration?: number; fps?: number; frameCount?: number; hasAudio: boolean };
  findings: { domain: "video" | "audio" | "general"; text: string }[];
  /** QC 自身生成的证据化问题清单，非 Agent 编造的根因。 */
  issues?: QcIssue[];
  videoModelId: string;
  audioModelId: string;
  merged: boolean;
  /** 质检模型作为观众写下的原文，不要求固定字段。 */
  notes?: string;
}

export type VideoQcState =
  | { status: "notRequested" | "queued" | "running" | "interrupted" }
  | { status: "failed"; message: string }
  | { status: "awaitingAgent"; agent: AgentVideoQcEvidence; modelResult?: QcVideoResult; modelError?: string }
  | { status: "completed"; result: QcVideoResult };

export type VideoExecution = {
  promptId: string; host: string; seed?: number; megapixels?: number; upscale?: number;
  firstPassSteps?: number; secondPassSteps?: number;
  h3Options?: H3Options;
  h3Checkpoint?: string;
  h3Loras?: { name: string; strength: number }[];
};

export type VideoQcPolicyInfo = { qcMethod: "agentFrames" | "model" | "agentFramesAndModel"; qcLevel: "video" | "videoAudio" | "none"; qcTrigger?: "auto" | "manual"; videoQcModelId: string; audioQcModelId: string; gemmaQcHost: string; gemmaTargetId?: string; contractVersion: number };
export type VideoAdoption = { qcRevision: string; reason: string };

export type VideoQcReport = VideoQcState & {
  adoption?: VideoAdoption;
  archivedPath?: string;
  contractRevision?: QcContractRevision;
  sourceVideoPath?: string;
  qcPolicy?: VideoQcPolicyInfo;
  requestedQcPolicy?: VideoQcPolicyInfo;
  agentResult?: QcVideoResult;
  qcRevision?: string;
  rectificationPlan?: VideoQcRectificationPlan;
  generation?: { providerId: string; modelId: string; duration?: number; ratio?: string; execution?: VideoExecution };
  /** 已保存的质检观看原文。 */
  notes?: string;
};

export type VideoQcActionResult = QcVideoResult | Extract<VideoQcState, { status: "awaitingAgent" }>;
export interface AgentVideoQcSubmission { videoPath: string; revision: string; checks: QcCheck[]; reportReview?: Pick<QcCheck, "result" | "evidence">; }

export interface MediaContext {
  listModels(): Promise<MediaModel[]>;
  generateImage(request: MediaGenerationRequest, signal?: AbortSignal): Promise<GeneratedMedia[]>;
  generateVideo(request: MediaGenerationRequest, signal?: AbortSignal): Promise<GeneratedMedia[]>;
  generateAudio(request: MediaGenerationRequest, signal?: AbortSignal): Promise<GeneratedMedia[]>;
  /** 按设置里的质检模型和档位验收一条工作区视频。 */
  qcVideo(request: QcVideoRequest, signal?: AbortSignal): Promise<VideoQcActionResult>;
  archiveAcceptedVideo(path: string, target: string, adoption?: VideoAdoption): Promise<string>;
  getVideoQcStatus(videoPath: string): Promise<VideoQcReport>;
  listGenerationJobs(): Promise<{ generationId: string; phase: string; live: boolean; outputDirectory?: string; files?: { path: string }[] }[]>;
  getAgentVideoQcEvidence(videoPath: string): Promise<{ evidence: AgentVideoQcEvidence; notes?: string; images: { data: string; mimeType: string }[] }>;
  submitAgentVideoQc(request: AgentVideoQcSubmission): Promise<VideoQcReport>;
  saveVideoQcRectificationPlan(request: {
    videoPath: string;
    qcRevision: string;
    summary: string;
    actions: VideoQcRectificationPlan["actions"];
    needsRegeneration: boolean;
  }): Promise<VideoQcReport>;
}

export interface QuestionField {
  field: string;
  title: string;
  type: "input" | "textarea" | "radio" | "checkbox" | "select" | "inputNumber" | "switch";
  required?: boolean;
  options?: string[];
  placeholder?: string;
}

export interface QuestionRequest {
  title: string;
  question: string;
  options?: string[];
  fields?: QuestionField[];
}

export interface QuestionAnswer {
  answer: string;
  values?: Record<string, string | number | boolean | string[]>;
  custom?: true;
  skipped?: boolean;
  timedOut?: true;
}

export type ToolCall = {
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: "running" | "success" | "error" | "interrupted";
  result?: string;
  question?: QuestionRequest & { callId: string; timeoutMs?: number };
};

export interface QuestionContext {
  ask(toolCallId: string, request: QuestionRequest, signal?: AbortSignal, timeoutMs?: number): Promise<QuestionAnswer>;
}

export type SkillScope = "workspace" | "global";
export type SkillLocation = { name: string; scope?: SkillScope; path?: string };
export type SkillDocument = { name: string; scope: SkillScope; path: string; content: string };

export interface SkillContext {
  list(scope?: SkillScope): { name: string; description: string; scope: SkillScope; filePath: string; disableModelInvocation: boolean }[];
  read(request: SkillLocation, signal?: AbortSignal): Promise<SkillDocument>;
  create(request: SkillLocation & { content: string }, signal?: AbortSignal): Promise<Omit<SkillDocument, "content">>;
  update(request: SkillLocation & { content: string }, signal?: AbortSignal): Promise<Omit<SkillDocument, "content">>;
}

export interface ToolFiles {
  readFile(path: string, readOnly?: boolean, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<Buffer>;
  access(path: string, readOnly?: boolean): Promise<void>;
  stat(path: string, readOnly?: boolean): Promise<Stats>;
  readdir(path: string, readOnly?: boolean): Promise<string[]>;
  detectImageMimeType(path: string, readOnly?: boolean): Promise<string | null>;
  writeFile(path: string, content: string | Uint8Array, exclusive?: boolean): Promise<void>;
  mkdir(path: string, recursive?: boolean): Promise<void>;
  rename(path: string, target: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  remove(path: string, recursive?: boolean): Promise<void>;
  copyFile(path: string, target: string, exclusive?: boolean): Promise<void>;
  importImage(url: string): Promise<{ path: string; mimeType: string }>;
}

export interface ToolContext {
  assets?: { execute: ToolDefinition["execute"] };
  browser?: {
    execute(sessionId: string, args: Record<string, unknown>, config: Record<string, unknown>, signal?: AbortSignal,
      onUpdate?: Parameters<ToolDefinition["execute"]>[3]): ReturnType<ToolDefinition["execute"]>;
  };
  ffmpeg(signal?: AbortSignal): Promise<FfmpegFactory>;
  media?: MediaContext;
  canvas?: CanvasContext;
  question?: QuestionContext;
  skills?: SkillContext;
  cwd: string;
  config: Record<string, unknown>;
  files: ToolFiles;
  resolvePath(path: string, readOnly?: boolean): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  sdk: Pick<typeof import("@earendil-works/pi-coding-agent"),
    "defineTool" | "createReadToolDefinition" | "createWriteToolDefinition" |
    "createEditToolDefinition" | "createLsToolDefinition" | "createBashToolDefinition" |
    "createPowerShellToolDefinition" | "detectSupportedImageMimeTypeFromFile">;
}

export interface ToolPlugin {
  validateConfig(config: Record<string, unknown>): Record<string, unknown>;
  createTools(context: ToolContext): ToolDefinition[] | Promise<ToolDefinition[]>;
}
