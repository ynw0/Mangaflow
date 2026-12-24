import { z } from "zod";
import { h3FastOptionsSchema, h3OptionsSchema, videoQcContractSchema } from "@toonflow/tools-scaffold/runtime";

export type { MediaModel, MediaReference, MediaGenerationRequest, GeneratedMedia, MediaContext } from "@toonflow/tools-scaffold/runtime";

const relativePath = z.string().min(1).max(2048).refine(
  path => !/^[\\/]|[:\u0000-\u001f]/.test(path) && path.split(/[\\/]/).every(part => part && part !== "." && part !== ".."),
  "路径必须是工作区内的相对路径，不能包含空路径段或 ..",
);
const imageReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) });
const videoReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/i) });
const audioReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^audio\/[a-z0-9.+-]+$/i) });
const sharedFields = {
  providerId: z.string().regex(/^[a-z][a-zA-Z0-9]{0,95}$/),
  modelId: z.string().trim().min(1).max(256),
  prompt: z.string().trim().min(1).max(100000),
  outputDirectory: relativePath.optional(),
  images: z.array(imageReference).max(64).optional(),
  ratio: z.string().regex(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/).optional(),
};
const referenceMode = z.templateLiteral([z.enum(["image", "video", "audio"]), "Reference:", z.number()])
  .refine(value => /Reference:(?:[1-9]\d?|1\d{2}|2[0-4]\d|25[0-6])$/.test(value), "参考数量必须在 1 到 256 之间");

export const listMediaModelsSchema = z.strictObject({});
export const qcOverrideSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("off") }),
  z.strictObject({
    mode: z.literal("custom"),
    qcMethod: z.enum(["agentFrames", "model", "agentFramesAndModel"]).optional(),
    qcLevel: z.enum(["video", "videoAudio", "none"]).optional(),
    qcTrigger: z.enum(["auto", "manual"]).optional(),
    videoQcModelId: z.string().trim().min(1).max(550).regex(/^[^\x00-\x1f]+$/).optional(),
    audioQcModelId: z.string().trim().min(1).max(550).regex(/^[^\x00-\x1f]+$/).optional(),
  }),
]);
export const qcVideoSchema = z.strictObject({
  contractRevision: z.strictObject({ contract: videoQcContractSchema, reason: z.string().trim().min(1) }).optional()
    .describe("原片复检所用的完整修订合同及修订依据。省略时沿用此片上次采用的合同。"),
  videoPath: relativePath,
  checklist: z.string().max(8000).optional(),
  qcOverride: qcOverrideSchema.nullable().optional(),
  qcModelCallAllowed: z.boolean().optional(),
});
export const videoQcStatusSchema = qcVideoSchema.pick({ videoPath: true });
export const qcRectificationPlanSchema = z.strictObject({
  videoPath: relativePath,
  qcRevision: z.string().regex(/^[a-f0-9]{64}$/),
  summary: z.string().trim().min(10).max(3000),
  needsRegeneration: z.boolean(),
  actions: z.array(z.strictObject({
    issueIds: z.array(z.string().trim().min(1).max(200)).min(1).max(128),
    rootCauseHypothesis: z.string().trim().min(5).max(1000),
    category: z.enum(["reference", "prompt", "workflow", "sampling", "camera", "audio", "verification", "contract", "other"]),
    change: z.string().trim().min(5).max(2000),
    acceptance: z.string().trim().min(5).max(1200),
  })).min(1).max(32),
});

export const agentVideoQcSubmissionSchema = z.strictObject({
  reportReview: z.strictObject({ result: z.enum(["pass", "fail", "unverified"]), evidence: z.string().trim().min(1) }).optional()
    .describe("组合模式下对照观看原文、抽帧和合同作出的整片结论及具体依据"),
  videoPath: relativePath, revision: z.uuid(),
  checks: z.array(z.strictObject({ requirementId: z.string().min(1).max(200).optional(),
    domain: z.enum(["video", "general"]), result: z.enum(["pass", "fail", "unverified"]),
    evidence: z.string().trim().min(1).max(3000), time: z.string().trim().min(1).max(200).optional() })).min(1).max(256),
});
export const imageGenerationSchema = z.strictObject({
  ...sharedFields,
  size: z.string().trim().min(1).max(64).optional(),
});
export const videoGenerationSchema = z.strictObject({
  ...sharedFields,
  outputBaseName: z.string().trim().min(1).max(180).regex(/^[^\\/:*?"<>|\u0000-\u001f]+EP\d{3}S\d{2,}V\d{2,}$/).optional()
    .describe("单镜头成片主文件名，不含扩展名，例如 咪咪EP001S02V01"),
  qcContract: videoQcContractSchema.optional().describe("本镜要表达的剧情，仅供成片质检，与生成提示词独立"),
  generationId: z.uuid().optional().describe("单次视频生成的固定任务 ID；用于重连与防止重复提交"),
  seedMode: z.enum(["fixed", "random", "last"]).optional(),
  videos: z.array(videoReference).max(64).optional(),
  audios: z.array(audioReference).max(64).optional(),
  firstFrame: imageReference.optional(),
  lastFrame: imageReference.optional(),
  resolution: z.string().trim().min(1).max(64).optional(),
  duration: z.number().finite().positive().max(3600).optional(),
  // 交给 ComfyUI 的种子；云视频组装参数时不用这个字段。
  seed: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  // 二采节点 8 的百万像素、节点 151 的放大倍率；云视频组装参数时不用。
  megapixels: z.number().finite().min(0.1).max(16).optional(),
  upscale: z.number().finite().min(1).max(4).optional(),
  // 二采节点 150 / 148 的步数，范围与目录里的 firstPassMin/Max 一致。云视频组装参数时不用。
  firstPassSteps: z.number().int().min(1).max(64).optional(),
  secondPassSteps: z.number().int().min(1).max(64).optional(),
  steps: z.number().int().min(1).max(64).optional(),
  sampler: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  scheduler: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  scaleOutput: z.boolean().optional(),
  outputFirstPass: z.boolean().optional(),
  loraName: z.string().max(512).refine(v => !/[\u0000-\u001f]/.test(v), "LoRA 文件名不能包含控制字符").optional(),
  checkpointName: z.string().trim().min(1).max(512).regex(/^[^\x00-\x1f]+$/)
    .describe("支持更换权重的 H3 工作流使用，填写当前 ComfyUI 返回的完整文件名").optional(),
  h3Options: h3OptionsSchema.optional(),
  h3FastOptions: h3FastOptionsSchema.optional(),
  qcOverride: qcOverrideSchema.optional(),
  qcModelCallAllowed: z.boolean().optional(),
  generateAudio: z.boolean().optional(),
  mode: z.union([
    z.enum(["singleImage", "startEndRequired", "endFrameOptional", "startFrameOptional", "text"]),
    z.array(referenceMode).min(1).max(3),
  ]).optional(),
});
export const audioGenerationSchema = z.strictObject({
  providerId: sharedFields.providerId,
  modelId: sharedFields.modelId,
  prompt: sharedFields.prompt,
  outputDirectory: sharedFields.outputDirectory,
  images: sharedFields.images,
  audios: z.array(audioReference).max(64).optional(),
  voice: z.string().trim().min(1).max(256).optional(),
  speed: z.number().finite().positive().optional(),
  volume: z.number().finite().optional(),
  pitch: z.number().finite().optional(),
  language: z.string().trim().min(1).max(64).optional(),
  format: z.string().trim().min(1).max(64).optional(),
  sampleRate: z.number().int().positive().optional(),
});
