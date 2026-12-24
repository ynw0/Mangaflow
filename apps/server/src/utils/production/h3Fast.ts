import { h3FastOptionsSchema, type H3FastCapability, type H3FastOptions } from "@toonflow/tools-scaffold/runtime";
import type { WorkflowBindings } from "@/utils/production/bindings";
import { fail } from "@/utils/production/config";

type Node = { class_type?: string; inputs?: Record<string, unknown> };
const get = (graph: Record<string, unknown>, id: string) => graph[id] as Node | undefined;
const text = (value: unknown): value is string => typeof value === "string";
const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const bool = (value: unknown): value is boolean => typeof value === "boolean";

function findClass(graph: Record<string, unknown>, classType: string) {
  const hits = Object.entries(graph).flatMap(([id, node]) => (node as Node)?.class_type === classType && (node as Node).inputs ? [id] : []);
  return hits.length === 1 ? hits[0] : undefined;
}

// 只识别带齐 Fast 加速节点的单采拓扑，避免把双采或 1080P 误当成 Fast。
export function h3FastCapability(graph: Record<string, unknown>, bindings: WorkflowBindings): H3FastCapability | undefined {
  if (bindings.promptFormat !== "h3Ref2va") return;
  const solId = findClass(graph, "MiniMaxH3MemoryEfficientSolAttentionPatch");
  const fusedId = findClass(graph, "MiniMaxH3FusedModulation");
  const chunkId = findClass(graph, "MiniMaxH3ChunkFeedForward");
  const cacheId = findClass(graph, "EasyCache");
  if (!solId || !fusedId || !chunkId || !cacheId) return;
  const sol = get(graph, solId)!.inputs!, fused = get(graph, fusedId)!.inputs!;
  const chunk = get(graph, chunkId)!.inputs!, cache = get(graph, cacheId)!.inputs!;
  if (!bool(sol.enabled) || !num(sol.tau) || !num(sol.min_tokens) || !bool(sol.strict) || !text(sol.thresh_type)
    || !bool(sol.int8_qk) || !bool(sol.int8_pv) || !text(sol.sink_conditioning) || !text(sol.dense_blocks)
    || !bool(fused.enabled) || !bool(chunk.enabled) || !num(chunk.chunks) || !num(chunk.min_tokens)
    || !num(cache.reuse_threshold) || !num(cache.start_percent) || !num(cache.end_percent) || !bool(cache.verbose)) return;
  if (sol.thresh_type !== "diag" && sol.thresh_type !== "exact") return;
  if (sol.sink_conditioning !== "exact_kv" && sol.sink_conditioning !== "exact_kv_and_rows" && sol.sink_conditioning !== "off") return;
  return {
    solEnabled: sol.enabled, solTau: sol.tau, solMinTokens: sol.min_tokens, solStrict: sol.strict,
    solThreshType: sol.thresh_type, solInt8Qk: sol.int8_qk, solInt8Pv: sol.int8_pv,
    solSinkConditioning: sol.sink_conditioning, solDenseBlocks: sol.dense_blocks,
    fusedEnabled: fused.enabled, chunkEnabled: chunk.enabled, chunkCount: chunk.chunks, chunkMinTokens: chunk.min_tokens,
    easyCacheThreshold: cache.reuse_threshold, easyCacheStart: cache.start_percent, easyCacheEnd: cache.end_percent,
    easyCacheVerbose: cache.verbose,
  };
}

export function applyH3FastOptions(graph: Record<string, unknown>, bindings: WorkflowBindings, raw: H3FastOptions) {
  const spec = h3FastCapability(graph, bindings);
  if (!spec) fail("当前工作流不支持 H3 Fast 加速参数");
  const options = h3FastOptionsSchema.parse(raw);
  const sol = get(graph, findClass(graph, "MiniMaxH3MemoryEfficientSolAttentionPatch")!)!.inputs!;
  const fused = get(graph, findClass(graph, "MiniMaxH3FusedModulation")!)!.inputs!;
  const chunk = get(graph, findClass(graph, "MiniMaxH3ChunkFeedForward")!)!.inputs!;
  const cache = get(graph, findClass(graph, "EasyCache")!)!.inputs!;
  if (options.solEnabled !== undefined) sol.enabled = options.solEnabled;
  if (options.solTau !== undefined) sol.tau = options.solTau;
  if (options.solMinTokens !== undefined) sol.min_tokens = options.solMinTokens;
  if (options.solStrict !== undefined) sol.strict = options.solStrict;
  if (options.solThreshType !== undefined) sol.thresh_type = options.solThreshType;
  if (options.solInt8Qk !== undefined) sol.int8_qk = options.solInt8Qk;
  if (options.solInt8Pv !== undefined) sol.int8_pv = options.solInt8Pv;
  if (options.solSinkConditioning !== undefined) sol.sink_conditioning = options.solSinkConditioning;
  if (options.solDenseBlocks !== undefined) sol.dense_blocks = options.solDenseBlocks;
  if (options.fusedEnabled !== undefined) fused.enabled = options.fusedEnabled;
  if (options.chunkEnabled !== undefined) chunk.enabled = options.chunkEnabled;
  if (options.chunkCount !== undefined) chunk.chunks = options.chunkCount;
  if (options.chunkMinTokens !== undefined) chunk.min_tokens = options.chunkMinTokens;
  if (options.easyCacheThreshold !== undefined) cache.reuse_threshold = options.easyCacheThreshold;
  if (options.easyCacheStart !== undefined) cache.start_percent = options.easyCacheStart;
  if (options.easyCacheEnd !== undefined) cache.end_percent = options.easyCacheEnd;
  if (options.easyCacheVerbose !== undefined) cache.verbose = options.easyCacheVerbose;
  if (sol.int8_pv === true && sol.int8_qk !== true) fail("Sol-Attention 的 INT8 PV 需要同时开启 INT8 QK");
  if (typeof cache.start_percent === "number" && typeof cache.end_percent === "number" && cache.start_percent > cache.end_percent) {
    fail("EasyCache 起始比例不能大于结束比例");
  }
}
