// 扫描顺序是内置、数据目录、额外目录。同 id 使用先扫到的，后面的不覆盖；内容不同或版本更高时给出提示。
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "@toonflow/file";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseWorkflowBindings, type WorkflowBindings } from "@/utils/production/bindings";
import { readProduction, canonicalVideoWorkflowId, isRetiredWorkflowId, fail } from "@/utils/production/config";
import { resolveAppDirectory } from "@/resolveAppDirectory";
import { h3AdvancedCapability } from "@/utils/production/h3Advanced";
import { h3FastCapability } from "@/utils/production/h3Fast";
import { findH3Checkpoint, validateH3Workflow, videoAudioInputs } from "@/utils/production/h3Workflow";

export type WorkflowKind = "image" | "video" | "qc";

export type WorkflowEntry = {
  id: string;
  label: string;
  kind: WorkflowKind;
  root: string;
  bindings: WorkflowBindings;
  workflowPath: string;
  hasVideoAudio?: boolean;
  version?: number;
  /** 二采工作流 JSON 里现成的一采、二采步数，不在代码里另写默认值。 */
  stepDefaults?: { firstPass: number; secondPass: number };
  /** 原工作流内加载的 LoRA 文件名，保持旧画布默认行为。 */
  loraDefaultName?: string;
  /** 绑定节点上现成的百万像素、单次步数、采样器和调度器。 */
  samplingDefaults?: { megapixels?: number; steps?: number; sampler?: string; scheduler?: string };
  checkpoint?: ReturnType<typeof findH3Checkpoint>;
  h3Advanced?: ReturnType<typeof h3AdvancedCapability>;
  h3Fast?: ReturnType<typeof h3FastCapability>;
};

const labels: Record<string, string> = {
  "image/flux3KleinT2i": "Flux.3 Klein 文生图",
  "image/flux3KleinDistilledT2i": "Flux.3 Klein 蒸馏文生图",
  "image/flux3KleinEdit": "Flux.3 Klein 图像编辑",
  "image/flux3KleinDistilledEdit": "Flux.3 Klein 蒸馏图像编辑",
  "video/h3_ref2va_dual": "MiniMax H3 Ref2VA 双采",
  "video/h3_ref2va_fast": "MiniMax H3 Ref2VA Fast",
  "video/h3_ref2va_1080p": "全能参考 1080P",
  "video/h3_flf_repair": "H3 首尾帧",
  "qc/gemma4": "Gemma 4 成片质检",
};

/** 内置 workflows 目录（与 upload 共用，按仓库根解析）。 */
export function resolveBuiltinWorkflowsRoot() {
  return resolve(resolveAppDirectory(), "workflows");
}

function builtinRoots() {
  return [resolveBuiltinWorkflowsRoot()];
}

/** 用户数据下的自定义工作流目录（上传落盘处，不写仓库 workflows/）。 */
export function customWorkflowRoot() {
  const dataDirectory = process.env.TOONFLOW_DATA_DIR ?? resolve(resolveAppDirectory(), "data");
  return resolve(dataDirectory, "workflows");
}

async function isDirectory(path: string) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function walkBindings(root: string, dir = root): Promise<string[]> {
  const names = await readdir(dir);
  const found: string[] = [];
  for (const name of names) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    const info = await stat(full);
    if (info.isDirectory()) found.push(...await walkBindings(root, full));
    else if (info.isFile() && name.endsWith(".bindings.yaml")) {
      const id = relative(root, full).replace(/\\/g, "/").replace(/\.bindings\.yaml$/, "");
      found.push(id);
    }
  }
  return found;
}

function insideRoot(root: string, target: string) {
  const rel = relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

async function readEntry(root: string, id: string): Promise<WorkflowEntry> {
  const kind = id.startsWith("image/") ? "image" : id.startsWith("video/") ? "video" : id.startsWith("qc/") ? "qc" : undefined;
  if (!kind) fail(`工作流 ${id} 必须放在 image、video 或 qc 目录下`);
  const bindingsPath = join(root, `${id}.bindings.yaml`);
  const parsed = parseWorkflowBindings(await readFile(bindingsPath, "utf8"));
  const workflowPath = resolve(dirname(bindingsPath), parsed.workflow);
  if (!insideRoot(root, workflowPath)) fail(`工作流文件越出目录: ${id}`);
  const info = await stat(workflowPath).catch(() => undefined);
  if (!info?.isFile()) fail(`工作流 JSON 不存在: ${id}`);
  let hasVideoAudio: boolean | undefined;
  let checkpoint: WorkflowEntry["checkpoint"];
  let h3Advanced: WorkflowEntry["h3Advanced"];
  let h3Fast: WorkflowEntry["h3Fast"];
  if (kind === "video") {
    const workflow = JSON.parse(await readFile(workflowPath, "utf8")) as Record<string, unknown>;
    validateH3Workflow(workflow, parsed);
    hasVideoAudio = videoAudioInputs(workflow).length > 0;
    checkpoint = findH3Checkpoint(workflow, parsed);
    h3Advanced = h3AdvancedCapability(workflow, parsed);
    h3Fast = h3FastCapability(workflow, parsed);
  }
  return {
    id,
    label: parsed.label?.trim() || labels[id] || id.split("/").at(-1) || id,
    kind,
    root,
    bindings: parsed,
    workflowPath,
    hasVideoAudio,
    version: parsed.version,
    stepDefaults: await readStepDefaults(workflowPath, parsed),
    samplingDefaults: await readSamplingDefaults(workflowPath, parsed),
    loraDefaultName: await readLoraDefault(workflowPath, parsed),
    checkpoint,
    h3Advanced,
    h3Fast,
  };
}

// 只读 bindings 指向的整数。读不到就不上报步数，生成时保留 JSON 里的原值。
function readBoundInteger(source: unknown, path: string) {
  let current = source;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, part)) return;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "number" && Number.isInteger(current) && current >= 1 ? current : undefined;
}

async function readStepDefaults(workflowPath: string, bindings: WorkflowBindings) {
  const firstTarget = bindings.bindings.find(item => item.source === "first_pass_steps")?.target;
  const secondTarget = bindings.bindings.find(item => item.source === "second_pass_steps")?.target;
  if (!firstTarget || !secondTarget) return;
  const parsed = JSON.parse(await readFile(workflowPath, "utf8")) as unknown;
  const firstPass = readBoundInteger(parsed, firstTarget);
  const secondPass = readBoundInteger(parsed, secondTarget);
  if (firstPass == null || secondPass == null) return;
  return { firstPass, secondPass };
}

function readBoundValue(source: unknown, path: string) {
  let current = source;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, part)) return;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

async function readSamplingDefaults(workflowPath: string, bindings: WorkflowBindings) {
  const parsed = JSON.parse(await readFile(workflowPath, "utf8")) as unknown;
  const read = (source: string) => {
    const target = bindings.bindings.find(item => item.source === source)?.target;
    return target ? readBoundValue(parsed, target) : undefined;
  };
  const megapixels = read("megapixels");
  const steps = read("steps");
  const sampler = read("sampler");
  const scheduler = read("scheduler");
  const defaults: NonNullable<WorkflowEntry["samplingDefaults"]> = {};
  if (typeof megapixels === "number" && Number.isFinite(megapixels) && megapixels > 0) defaults.megapixels = megapixels;
  if (typeof steps === "number" && Number.isInteger(steps) && steps >= 1) defaults.steps = steps;
  if (typeof sampler === "string" && sampler.trim()) defaults.sampler = sampler;
  if (typeof scheduler === "string" && scheduler.trim()) defaults.scheduler = scheduler;
  return Object.keys(defaults).length ? defaults : undefined;
}

async function readLoraDefault(workflowPath: string, bindings: WorkflowBindings) {
  const id = bindings.optionalLoraNode;
  if (!id) return;
  const workflow = JSON.parse(await readFile(workflowPath, "utf8")) as Record<string, { inputs?: { lora_name?: unknown } }>;
  const name = workflow[id]?.inputs?.lora_name;
  if (typeof name !== "string") fail(`可选 LoRA 节点 ${id} 的模型文件名字段无效`);
  return name;
}

const warnedNotices = new Set<string>();

function rootLabel(root: string) {
  const current = resolve(root);
  if (current === resolve(resolveBuiltinWorkflowsRoot())) return "内置";
  if (current === resolve(customWorkflowRoot())) return "数据目录";
  return "额外目录";
}

async function fingerprint(entry: WorkflowEntry) {
  const hash = createHash("sha256");
  hash.update(await readFile(join(entry.root, `${entry.id}.bindings.yaml`)));
  hash.update("\0");
  hash.update(await readFile(entry.workflowPath));
  return hash.digest("hex");
}

export async function loadWorkflowCatalog(): Promise<{ entries: WorkflowEntry[]; notices: string[] }> {
  const roots: string[] = [];
  for (const candidate of builtinRoots()) {
    if (await isDirectory(candidate)) {
      roots.push(candidate);
      break;
    }
  }
  const custom = customWorkflowRoot();
  if (await isDirectory(custom) && !roots.some(root => resolve(root) === resolve(custom))) roots.push(custom);
  const extra = readProduction().workflowRoot;
  if (extra && await isDirectory(extra) && !roots.some(root => resolve(root) === resolve(extra))) roots.push(extra);

  const chosen = new Map<string, WorkflowEntry>();
  const notices: string[] = [];
  for (const root of roots) {
    for (const id of (await walkBindings(root)).sort((a, b) => a.localeCompare(b, "zh-CN"))) {
      // 在读取旧绑定前过滤，避免覆盖升级残留的文件重新出现或影响目录加载。
      if (isRetiredWorkflowId(id)) continue;
      const entry = await readEntry(root, id);
      const current = chosen.get(id);
      if (!current) {
        chosen.set(id, entry);
        continue;
      }
      if (await fingerprint(current) === await fingerprint(entry)) continue;
      const currentVersion = current.version ?? 0;
      const laterVersion = entry.version ?? 0;
      const message = laterVersion > currentVersion
        ? `${rootLabel(root)}里的 ${id} 版本 ${laterVersion} 高于${rootLabel(current.root)}版本 ${currentVersion || "未标注"}，当前仍使用${rootLabel(current.root)}。`
        : `${rootLabel(root)}里的 ${id} 与${rootLabel(current.root)}内容不同，当前使用${rootLabel(current.root)}。`;
      notices.push(message);
      if (!warnedNotices.has(message)) {
        warnedNotices.add(message);
        console.warn(message);
      }
    }
  }
  return { entries: [...chosen.values()], notices };
}

export async function listWorkflowCatalog(): Promise<WorkflowEntry[]> {
  return (await loadWorkflowCatalog()).entries;
}

export async function findWorkflow(id: string) {
  const entry = (await listWorkflowCatalog()).find(item => item.id === canonicalVideoWorkflowId(id));
  if (!entry) fail(`找不到工作流: ${id}`);
  return entry;
}

// 从实际槽位推导输入范围，目录展示和生成校验共用这一规则。
export function imageReferenceRange(entry: WorkflowEntry) {
  const slots = entry.bindings.bindings.flatMap(item => {
    const index = /^refs\.slot([1-9]\d*)$/.exec(item.source)?.[1];
    return item.kind === "image" && index ? [{ index: Number(index), required: item.required }] : [];
  });
  return { min: Math.max(0, ...slots.filter(item => item.required).map(item => item.index)), max: slots.length };
}

export function workflowSummary(entry: WorkflowEntry) {
  return { id: entry.id, label: entry.label, usage: entry.bindings.usage, ...(entry.kind === "image" ? { imageReferences: imageReferenceRange(entry) } : {}) };
}

// 有百万像素绑定就暴露采样尺寸。放大倍率、一二采步数只在对应绑定存在时出现。
function samplingFor(entry: WorkflowEntry) {
  const sources = new Set(entry.bindings.bindings.map(item => item.source));
  if (!sources.has("megapixels")) return;
  const dual = sources.has("upscale");
  const steps = entry.stepDefaults;
  const singleSteps = entry.samplingDefaults?.steps;
  const defaults = entry.samplingDefaults;
  return {
    megapixels: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.98, 1, 1.2, 1.5, 1.8, 2],
    multiple: 32,
    megapixelsDefault: defaults?.megapixels ?? (dual ? 0.2 : 0.5),
    ...(dual ? {
      upscaleMin: 1,
      upscaleMax: 4,
      upscaleStep: 0.05,
      upscaleDefault: 2,
    } : {}),
    // 统一 H3 双采未指定时默认一采 4、二采 4，避免与工作流 JSON 默认值不一致。
    ...(dual && steps ? {
      firstPassMin: 1,
      firstPassMax: 64,
      firstPassDefault: 4,
      secondPassMin: 1,
      secondPassMax: 64,
      secondPassDefault: 4,
    } : {}),
    ...(singleSteps != null && !dual ? {
      stepsMin: 1,
      stepsMax: 64,
      stepsDefault: singleSteps,
    } : {}),
    ...(!entry.h3Advanced && defaults?.sampler && defaults.scheduler ? {
      sampler: defaults.sampler,
      scheduler: defaults.scheduler,
    } : {}),
  };
}

export function toMediaModel(entry: WorkflowEntry) {
  const limits = entry.bindings.capabilities.durationSeconds;
  const durations = limits
    ? Array.from({ length: limits.max - limits.min + 1 }, (_, index) => limits.min + index)
    : [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const audioSlots = entry.bindings.bindings.filter(item => item.kind === "audio").length;
  const videoSlots = entry.bindings.bindings.filter(item => item.kind === "video").length;
  const frames = entry.bindings.bindings.some(item => item.source === "refs.first_frame");
  const imageReferences = imageReferenceRange(entry);
  if (entry.kind === "image") {
    const mode = [
      ...(imageReferences.min === 0 ? ["text"] : []),
      ...(imageReferences.min <= 1 && imageReferences.max >= 1 ? ["singleImage"] : []),
      ...(imageReferences.max >= 2 ? ["multiReference"] : []),
    ];
    return {
      providerId: "comfyui",
      providerLabel: "ComfyUI",
      modelId: entry.id,
      label: entry.label,
      type: "image" as const,
      supportsPrice: false,
      usage: entry.bindings.usage,
      imageReferences,
      mode,
      imageSizes: ["2048x768", "1024x1024", "1344x768", "768x1024", "768x1344", "1024x768", "1248x832", "832x1248", "1568x672"],
      imageRatios: ["8:3", "1:1", "16:9", "3:4", "9:16", "4:3", "3:2", "2:3", "21:9"],
    };
  }
  if (entry.kind !== "video") fail(`${entry.id} 不是出视频工作流`);
  const sampling = samplingFor(entry);
  const references = { image: imageReferences.max, video: videoSlots, audio: audioSlots };
  const referenceMode = Object.entries(references).flatMap(([kind, count]) => count ? [`${kind}Reference:${count}`] : []);
  return {
    providerId: "comfyui",
    providerLabel: "ComfyUI",
    modelId: entry.id,
    label: entry.label,
    usage: entry.bindings.usage,
    promptFormat: entry.bindings.promptFormat,
    supportsFirstPassOutput: Boolean(entry.bindings.firstPassOutputNode),
    supportsScaleOutput: Boolean(entry.bindings.scaleOutputNode),
    ...(entry.bindings.optionalLoraNode ? { lora: { defaultName: entry.loraDefaultName ?? "" } } : {}),
    ...(entry.checkpoint ? { checkpoint: { defaultName: entry.checkpoint.defaultName } } : {}),
    ...(entry.h3Advanced ? { h3Advanced: entry.h3Advanced } : {}),
    ...(entry.h3Fast ? { h3Fast: entry.h3Fast } : {}),
    supportsSeed: entry.bindings.bindings.some(item => item.source === "seed" && item.kind === "value"),
    references,
    type: "video" as const,
    supportsPrice: false,
    mode: frames
      ? ["startEndRequired"]
      : [
        ...(imageReferences.min === 0 ? ["text"] : []),
        ...(imageReferences.min <= 1 && imageReferences.max >= 1 ? ["singleImage"] : []),
        ...(referenceMode.length ? [referenceMode] : []),
      ],
    durationResolutionMap: [{ duration: durations, resolution: sampling ? [] : ["1080P"] }],
    sampling,
    audio: entry.hasVideoAudio ? "optional" as const : false,
  };
}
