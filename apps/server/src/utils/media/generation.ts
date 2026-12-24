import { t, translateMessage } from "@/lib/i18n";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, stat, unlink } from "@toonflow/file";
import { join, relative } from "node:path";
import { mediaProviders, type Provider } from "@toonflow/providers";
import type { GeneratedMedia, MediaGenerationRequest, MediaModel, MediaReference } from "@toonflow/tools-scaffold/runtime";
import conf from "@/utils/conf";
import { getMediaProvider, listMediaProviders, loadMediaProviderSource } from "@/utils/media/provider";
import { runComfyWorkflow, toMediaModel, listWorkflowCatalog, readProduction } from "@/utils/production";
import { loadVideoModelProvider, readVideoModel, requireVideoModel, videoModelAsMediaModel } from "@/utils/videoModel";
import { lockWorkspaceFiles, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { getProviderPrice } from "@/utils/media/billing";
import { detectMimeType, readPriceReference } from "@/utils/media/priceReference";
import { assertQcCallAllowed, captureQcPolicy } from "@/utils/production/qcPolicy";
import { recordVideoOutputs } from "@/utils/production/videoRecords";
import { getStoredGenerationRequest, runGenerationJob } from "@/utils/production/generationJobs";
import { reserveMediaBudget } from "@/utils/media/budget";
import { openTaskLog } from "@/utils/media/taskLog";

const maxMediaSize = 100 * 1024 * 1024;
const shotBaseName = /^[^\\/:*?"<>|\u0000-\u001f]+EP\d{3}S\d{2,}V\d{2,}$/;
const mediaExtensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "image/bmp": "bmp", "image/tiff": "tiff",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm",
  "audio/flac": "flac", "audio/aac": "aac", "audio/mp4": "m4a", "audio/opus": "opus", "audio/pcm": "pcm",
};

function invalid(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

function checksum(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function videoFileName(baseName: string | undefined, index: number, suffix: string, fallback: string) {
  if (!baseName) return `${fallback}.${suffix}`;
  if (!shotBaseName.test(baseName)) invalid("视频文件名必须是项目名、EP 集号、S 镜号和 V 版本，例如 咪咪EP001S02V01");
  const stem = index === 0 ? baseName : `${baseName}-${index}`;
  return `${stem}.${suffix}`;
}

async function placeFile(directory: string, outputDirectory: string, fileName: string, bytes: Uint8Array, replace: boolean) {
  const resolved = await resolveWorkspacePath(directory, join(outputDirectory, fileName), true);
  const previous = await readFile(resolved.path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (previous) {
    if (checksum(previous) === checksum(bytes)) return resolved.path;
    if (!replace) throw new Error("已存在同名生成文件但内容不同，禁止覆盖");
    await writeWorkspaceFile(resolved.path, bytes);
  } else {
    await writeWorkspaceFile(resolved.path, bytes, true);
  }
  return resolved.path;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function imageOptions(value: unknown, pattern: RegExp) {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length <= 64 && item === item.trim() && pattern.test(item)))] : undefined;
}

export async function listMediaModels(): Promise<MediaModel[]> {
  const installedProviders = await listMediaProviders();
  const production = readProduction();
  // 设置里关掉的工作流不进入画布模型列表。
  const disabled = new Set(production.disabledWorkflowIds);
  const workflows = (await listWorkflowCatalog())
    .filter(item => !disabled.has(item.id))
    .filter(item => item.kind === "video" || (item.kind === "image" && production.imageSource === "comfyui"))
    .map(item => toMediaModel(item) as MediaModel);
  const installed = installedProviders.flatMap(provider => provider.models.flatMap(model => {
    if (model.type !== "image" && model.type !== "video" && model.type !== "audio") return [];
    const builtIn = (mediaProviders as readonly Provider[]).find(item => item.id === provider.id)?.models.find(item => item.id === model.id);
    return [{
      providerId: provider.id, providerLabel: provider.label, modelId: model.id, label: model.label, type: model.type,
      supportsPrice: "supportsPrice" in provider && provider.supportsPrice === true,
      mode: model.mode, durationResolutionMap: model.durationResolutionMap, audio: model.audio,
      ...(model.type === "audio" ? { voices: model.voices } : {}),
      ...(model.type === "image" ? {
        imageSizes: imageOptions(Array.isArray(model.imageSizes) ? model.imageSizes : builtIn?.imageSizes, /^[^\u0000-\u001f\u007f]+$/),
        imageRatios: imageOptions(Array.isArray(model.imageRatios) ? model.imageRatios : builtIn?.imageRatios, /^[1-9]\d{0,3}:[1-9]\d{0,3}$/),
      } : {}),
    } as MediaModel];
  }));
  // ACT: 云视频走独立 videoModel，不把 apiMart 整包塞进媒体列表。
  const cloudVideo = videoModelAsMediaModel(readVideoModel());
  const models = [...installed, ...workflows, cloudVideo];
  const visible = production.imageSource === "comfyui"
    ? models.filter(item => item.type !== "image" || item.providerId === "comfyui")
    : models;
  const ordered = preferModel(
    production.imageSource === "comfyui" ? preferModel(visible, "image", "comfyui", production.imageEditWorkflow) : visible,
    "image",
    production.imageSource === "comfyui" ? "comfyui" : production.imageProviderId,
    production.imageSource === "comfyui" ? production.imageT2iWorkflow : production.imageModelId,
  );
  if (production.videoProviderId === "videoModel") {
    return preferModel(ordered, "video", "videoModel", cloudVideo.modelId);
  }
  return preferModel(ordered, "video", "comfyui", production.videoWorkflow);
}

function preferModel(models: MediaModel[], type: MediaModel["type"], providerId: string, modelId: string) {
  const index = models.findIndex(item => item.type === type && item.providerId === providerId && item.modelId === modelId);
  if (index <= 0) return models;
  const next = models.slice();
  const chosen = next.splice(index, 1)[0];
  if (!chosen) return models;
  const insertAt = next.findIndex(item => item.type === type);
  next.splice(insertAt < 0 ? next.length : insertAt, 0, chosen);
  return next;
}

export async function readReference(cwd: string, reference: MediaReference, mediaType: string, signal?: AbortSignal): Promise<Extract<MediaInput, { type: "base64" }>> {
  signal?.throwIfAborted();
  const { path } = await resolveWorkspacePath(cwd, reference.path);
  const info = await stat(path);
  if (!info.isFile() || info.size > maxMediaSize) invalid("参考媒体须为不超过 100 MB 的文件");
  const bytes = await readFile(path, { signal });
  if (!bytes.length || bytes.length > maxMediaSize) invalid("参考媒体为空或超过 100 MB");
  const mimeType = detectMimeType(bytes, reference.mimeType);
  if (!mimeType.startsWith(`${mediaType}/`)) invalid(t`参考媒体类型须为 ${mediaType}`);
  return { type: "base64", data: bytes.toString("base64"), mimeType, name: reference.path };
}

async function downloadAsset(url: string, signal?: AbortSignal) {
  if (!/^https?:\/\//i.test(url)) invalid("生成结果必须使用 HTTP 或 HTTPS 地址");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(t`下载生成结果失败（HTTP ${response.status}）`);
  if (Number(response.headers.get("content-length")) > maxMediaSize) {
    await response.body?.cancel();
    invalid("生成文件不能超过 100 MB");
  }
  const reader = response.body?.getReader();
  if (!reader) invalid("生成结果为空");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxMediaSize) invalid("生成文件不能超过 100 MB");
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return { bytes: Buffer.concat(chunks, size), mimeType: response.headers.get("content-type") ?? "" };
}

async function assetBytes(asset: MediaAsset, mediaType: "image" | "video" | "audio", signal?: AbortSignal) {
  if (!asset || asset.mediaType !== mediaType) invalid("供应商返回的媒体类型不正确");
  let bytes: Uint8Array;
  let mimeType = asset.mimeType ?? "";
  if (asset.type === "url") {
    const result = await downloadAsset(asset.url, signal);
    bytes = result.bytes;
    const responseMimeType = result.mimeType.split(";")[0].trim().toLowerCase();
    mimeType = responseMimeType && responseMimeType !== "application/octet-stream" ? result.mimeType : mimeType;
  } else if (asset.type === "base64") {
    const data = /^data:([^;,]+);base64,([\s\S]+)$/.exec(asset.data);
    const content = (data?.[2] ?? asset.data).replace(/\s/g, "");
    if (content.length > Math.ceil(maxMediaSize / 3) * 4 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(content) || content.length % 4 === 1) invalid("生成结果的 base64 内容无效或超过 100 MB");
    bytes = Buffer.from(content, "base64");
    mimeType = data?.[1] ?? mimeType;
  } else if (asset.type === "binary" && ArrayBuffer.isView(asset.data) && asset.data.BYTES_PER_ELEMENT === 1) {
    bytes = asset.data;
  } else { return invalid("供应商返回了无效的媒体结果"); }
  if (!bytes.byteLength || bytes.byteLength > maxMediaSize) invalid("生成文件为空或超过 100 MB");
  mimeType = detectMimeType(bytes, mimeType);
  if (!mimeType.startsWith(`${mediaType}/`) || !mediaExtensions[mimeType]) invalid("生成结果不是支持的图片、视频或音频格式");
  return { bytes, mimeType };
}

async function prepareRequest<T>(directory: string | undefined, mediaType: "image" | "video" | "audio", request: MediaGenerationRequest,
  read: (cwd: string, reference: MediaReference, type: string, signal?: AbortSignal) => Promise<T>, signal?: AbortSignal) {
  const references = async (items: MediaReference[] | undefined, type: string) => {
    if (!items?.length) return items ? [] : undefined;
    if (!directory) invalid("参考媒体需要工作目录");
    // ACT: 单次请求顺序处理引用，避免数十个参考媒体同时启动探测进程。
    const result: T[] = [];
    for (const item of items) result.push(await read(directory, item, type, signal));
    return result;
  };
  const images = await references(request.images, "image");
  if (mediaType === "audio") return {
    type: "audio" as const, model: request.modelId, text: request.prompt, images, audios: await references(request.audios, "audio"),
    voice: request.voice, speed: request.speed, volume: request.volume, pitch: request.pitch, language: request.language, format: request.format, sampleRate: request.sampleRate,
  };
  if (mediaType === "image") return { type: "image" as const, model: request.modelId, prompt: request.prompt, images, ratio: request.ratio, size: request.size };
  return {
    type: "video" as const, model: request.modelId, prompt: request.prompt, images,
    videos: await references(request.videos, "video"), audios: await references(request.audios, "audio"),
    firstFrame: (await references(request.firstFrame ? [request.firstFrame] : undefined, "image"))?.[0],
    lastFrame: (await references(request.lastFrame ? [request.lastFrame] : undefined, "image"))?.[0],
    ratio: request.ratio, resolution: request.resolution, duration: request.duration, generateAudio: request.generateAudio, mode: request.mode,
  };
}

async function configuredProvider(request: MediaGenerationRequest, mediaType: "image" | "video" | "audio", signal?: AbortSignal, directory?: string) {
  const info = await getMediaProvider(request.providerId);
  if (!info.models.some(model => model.id === request.modelId && model.type === mediaType)) invalid("所选媒体模型不存在或类型不匹配，请重新选择");
  const configurations = record(conf.get("settings", {}).mediaProviderConfigs);
  return loadMediaProviderSource(info.source, record(configurations[info.id]), signal, undefined, directory);
}

async function preparePriceRequest(directory: string | undefined, mediaType: "image" | "video" | "audio", request: MediaGenerationRequest, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(5000);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try { return await prepareRequest(directory, mediaType, request, readPriceReference, combined); }
  catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error("读取参考媒体信息超时，请稍后重试");
    throw error;
  }
}

export async function getMediaPrice(directory: string | undefined, mediaType: "image" | "video" | "audio", request: MediaGenerationRequest, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (request.providerId === "comfyui" || request.providerId === "videoModel") return null;
  const provider = await configuredProvider(request, mediaType, signal, directory);
  if (!provider.getPrice) return null;
  const prepared = await preparePriceRequest(directory, mediaType, request, signal);
  signal?.throwIfAborted();
  return getProviderPrice(provider, prepared);
}

async function writeGenerated(directory: string, outputDirectory: string, mediaType: "image" | "video", bytes: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<GeneratedMedia[]> {
  if (!mediaExtensions[mimeType]) invalid("生成结果不是支持的图片或视频格式");
  const written: string[] = [];
  try {
    signal?.throwIfAborted();
    const output = await resolveWorkspacePath(directory, outputDirectory, true);
    const release = lockWorkspaceFiles([output.path]);
    try {
      await mkdir(output.path, { recursive: true });
      const file = join(outputDirectory, `${mediaType}${crypto.randomUUID()}.${mediaExtensions[mimeType]}`);
      const { path } = await resolveWorkspacePath(directory, file);
      signal?.throwIfAborted();
      await writeWorkspaceFile(path, bytes, true);
      written.push(path);
      return [{ path: relative(directory, path).replace(/\\/g, "/"), mimeType, mediaType }];
    } finally { release(); }
  } catch (err) {
    await Promise.all(written.map(path => unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; })));
    throw err;
  }
}


async function writeTrackedVideos(directory: string, outputDirectory: string,
  id: string, baseName: string | undefined, files: { bytes: Uint8Array; mimeType: string }[], signal: AbortSignal) {
  const output = await resolveWorkspacePath(directory, outputDirectory, true);
  const release = lockWorkspaceFiles([output.path]);
  const saved: GeneratedMedia[] = [];
  try {
    await mkdir(output.path, { recursive: true });
    for (const [index, file] of files.entries()) {
      signal.throwIfAborted();
      const suffix = mediaExtensions[file.mimeType];
      if (!suffix || !file.mimeType.startsWith("video/") || !file.bytes.length) invalid("ComfyUI 返回了无效视频");
      const fileName = videoFileName(baseName, index, suffix, `video${id}-${index}`);
      const path = await placeFile(directory, outputDirectory, fileName, file.bytes, false);
      saved.push({ path: relative(directory, path).replaceAll("\\", "/"), mimeType: file.mimeType, mediaType: "video" });
    }
    return saved;
  } finally { release(); }
}

/** 只依据受工作区保护的持久化请求恢复已有任务，绝不重建随机种子或参考图。 */
export async function resumeStoredVideoGeneration(cwd: string, id: string, manual = false): Promise<GeneratedMedia[]> {
  const request = await getStoredGenerationRequest(cwd, id);
  return generateMedia(cwd, "video", request, undefined, manual);
}

export async function generateMedia(
  cwd: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  signal?: AbortSignal,
  manual = false,
): Promise<GeneratedMedia[]> {
  signal?.throwIfAborted();
  if (!request.prompt.trim()) invalid("请输入生成提示词");
  if (request.h3Options !== undefined && (mediaType !== "video" || request.providerId !== "comfyui")) invalid("H3 高级设置仅适用于支持该选项的 ComfyUI 视频工作流");
  if (request.h3FastOptions !== undefined && (mediaType !== "video" || request.providerId !== "comfyui")) invalid("H3 Fast 加速参数仅适用于支持该选项的 ComfyUI 视频工作流");
  if (request.checkpointName !== undefined && (mediaType !== "video" || request.providerId !== "comfyui")) {
    invalid("模型权重选择仅适用于支持该选项的 ComfyUI 视频工作流");
  }
  // 明确选择的出图后端和工作流直接执行，输入不匹配由工作流校验返回。
  const directory = await realpath(cwd);
  const capturePolicy = () => {
    const policy = captureQcPolicy(request.qcOverride);
    assertQcCallAllowed(policy, request.qcModelCallAllowed, true);
    return policy;
  };
  const immediateQcPolicy = mediaType === "video" && request.providerId !== "comfyui" ? capturePolicy() : undefined;
  const outputDirectory = request.outputDirectory ?? "assets/generated";
  await resolveWorkspacePath(directory, outputDirectory, true);
  if (request.providerId === "comfyui") {
    if (mediaType === "audio") invalid("ComfyUI 工作流用于出视频");
    if (mediaType === "video") {
      const tracked = { ...request, generationId: request.generationId ?? crypto.randomUUID() };
      const log = await openTaskLog({
        cwd: directory, outputDirectory, mediaType, taskId: tracked.generationId,
        providerId: tracked.providerId, modelId: tracked.modelId ?? "", startedAt: Date.now(), detailed: true,
      });
      log.enter("prepare");
      try {
        const files = await runGenerationJob({
          directory, request: tracked, manual, captureQcPolicy: capturePolicy,
          generate: async (job) => {
            log.enter("submit");
            const output = await runComfyWorkflow({ directory, mediaType, request: tracked, signal: job.signal, resume: job.resume, manual: job.manual,
              onTargetResolved: job.targetResolved, onSubmitting: job.submitting, onSubmitted: job.submitted });
            log.enter("generating");
            return output;
          },
          save: (files, id, jobSignal) => {
            log.enter("saving");
            return writeTrackedVideos(directory, outputDirectory, id, tracked.outputBaseName, files, jobSignal);
          },
          record: (files, { target: _target, ...execution }, _manual, policy) => recordVideoOutputs(
            directory, files, tracked, execution, policy),
        });
        await log.finish("succeeded");
        return files;
      } catch (error) {
        await log.finish(signal?.aborted ? "cancelled" : "failed", error instanceof Error ? error.message : String(error));
        throw error;
      }
    }
    const { files, execution } = await runComfyWorkflow({ directory, mediaType, request, signal });
    const result: GeneratedMedia[] = [];
    try {
      for (const file of files) result.push(...await writeGenerated(directory, outputDirectory, mediaType, file.bytes, file.mimeType, signal));
      return result;
    } catch (error) {
      await Promise.all(result.map(item => unlink(join(directory, item.path)).catch((cause: NodeJS.ErrnoException) => { if (cause.code !== "ENOENT") throw cause; })));
      throw error;
    }
  }
  if (request.providerId === "videoModel") {
    if (mediaType !== "video") invalid("视频模型仅用于出视频");
    const videoModel = requireVideoModel();
    if (request.modelId !== videoModel.modelId) invalid("所选云视频模型与设置「视频模型」不一致，请重新选择");
    const provider = await loadVideoModelProvider(videoModel, signal, directory);
    if (typeof provider.generateVideo !== "function") invalid("云视频适配器不支持视频生成");
    const prepared = await prepareRequest(directory, mediaType, request, readReference, signal);
    signal?.throwIfAborted();
    const written: string[] = [];
    const result: GeneratedMedia[] = [];
    const log = await openTaskLog({
      cwd: directory, outputDirectory, mediaType, taskId: request.generationId ?? crypto.randomUUID(),
      providerId: request.providerId, modelId: request.modelId ?? "", startedAt: Date.now(), detailed: true,
    });
    log.enter("prepare");
    try {
      signal?.throwIfAborted();
      const { type, ...parameters } = prepared;
      if (type !== "video") invalid("云视频请求类型错误");
      await reserveMediaBudget(directory, mediaType, request.duration, signal);
      log.enter("submit");
      const assets = await provider.generateVideo!(parameters as VideoRequest);
      log.enter("generating");
      if (!Array.isArray(assets) || !assets.length) invalid("供应商未返回生成结果");
      for (const asset of assets) {
        signal?.throwIfAborted();
        const { bytes, mimeType } = await assetBytes(asset, mediaType, signal);
        signal?.throwIfAborted();
        const output = await resolveWorkspacePath(directory, outputDirectory, true);
        const release = lockWorkspaceFiles([output.path]);
        try {
          await mkdir(output.path, { recursive: true });
          const suffix = mediaExtensions[mimeType];
          if (!suffix) invalid("生成结果不是支持的视频格式");
          const fileName = videoFileName(request.outputBaseName, result.length, suffix, `${mediaType}${crypto.randomUUID()}`);
          signal?.throwIfAborted();
          const path = await placeFile(directory, outputDirectory, fileName, bytes, false);
          written.push(path);
          result.push({ path: relative(directory, path).replace(/\\/g, "/"), mimeType, mediaType });
        } finally { release(); }
      }
      signal?.throwIfAborted();
      log.enter("saving");
      await recordVideoOutputs(directory, result, request, undefined, immediateQcPolicy);
      await log.finish("succeeded");
      return result;
    } catch (err) {
      await log.finish(signal?.aborted ? "cancelled" : "failed", err instanceof Error ? err.message : String(err));
      await Promise.all(written.map(path => unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; })));
      throw err;
    }
  }
  const provider = await configuredProvider(request, mediaType, signal, directory);
  const generate = mediaType === "image" ? provider.generateImage : mediaType === "video" ? provider.generateVideo : provider.generateAudio;
  if (typeof generate !== "function") invalid(t`此供应商不支持${translateMessage({ image: "图片", video: "视频", audio: "音频" }[mediaType])}生成`);
  const rules = Array.isArray(provider.rules) ? provider.rules : [];
  if (rules.some(rule => rule.field === "apiKey") && (typeof provider.config.apiKey !== "string" || !provider.config.apiKey.trim())) invalid("请先在媒体模型设置中配置供应商 API Key");
  const prepared = await prepareRequest(directory, mediaType, request, readReference, signal);
  signal?.throwIfAborted();
  const written: string[] = [];
  const result: GeneratedMedia[] = [];
  const log = mediaType === "video" ? await openTaskLog({
    cwd: directory, outputDirectory, mediaType, taskId: request.generationId ?? crypto.randomUUID(),
    providerId: request.providerId, modelId: request.modelId ?? "", startedAt: Date.now(), detailed: true,
  }) : undefined;
  log?.enter("prepare");
  try {
    signal?.throwIfAborted();
    const { type, ...parameters } = prepared;
    await reserveMediaBudget(directory, mediaType, request.duration, signal);
    log?.enter("submit");
    const assets = type === "audio" ? await provider.generateAudio!(parameters as AudioRequest)
      : type === "image" ? await provider.generateImage!(parameters as ImageRequest) : await provider.generateVideo!(parameters as VideoRequest);
    log?.enter("generating");
    if (!Array.isArray(assets) || !assets.length) invalid("供应商未返回生成结果");
    for (const asset of assets) {
      signal?.throwIfAborted();
      const { bytes, mimeType } = await assetBytes(asset, mediaType, signal);
      signal?.throwIfAborted();
      const output = await resolveWorkspacePath(directory, outputDirectory, true);
      const release = lockWorkspaceFiles([output.path]);
      try {
        await mkdir(output.path, { recursive: true });
        const suffix = mediaExtensions[mimeType];
        if (!suffix) invalid("生成结果不是支持的媒体格式");
        const fileName = mediaType === "video"
          ? videoFileName(request.outputBaseName, result.length, suffix, `${mediaType}${crypto.randomUUID()}`)
          : `${mediaType}${crypto.randomUUID()}.${suffix}`;
        signal?.throwIfAborted();
        const path = await placeFile(directory, outputDirectory, fileName, bytes, false);
        written.push(path);
        result.push({ path: relative(directory, path).replace(/\\/g, "/"), mimeType, mediaType });
      } finally { release(); }
    }
    signal?.throwIfAborted();
    log?.enter("saving");
    if (mediaType === "video") await recordVideoOutputs(directory, result, request, undefined, immediateQcPolicy);
    await log?.finish("succeeded");
    return result;
  } catch (err) {
    await log?.finish(signal?.aborted ? "cancelled" : "failed", err instanceof Error ? err.message : String(err));
    // ACT: 只回滚本次创建的文件，保留目录中已有的节点资源。
    await Promise.all(written.map(path => unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; })));
    throw err;
  }
}
