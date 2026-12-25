import logger from "morgan";
import express from "express";
import { resolve } from "node:path";
import { mkdir, readFile, writeAtomic } from "@toonflow/file";
import type { Request, Response, NextFunction } from "express";
import buildRoute from "@/core";
import { errorFromCause } from "@/lib/responseFormat";
import desktopRequest from "@/lib/desktop";
import { getRuntimePlatform } from "@/lib/platform";
import initializePlugins from "@/utils/plugins/initialize";
import { languageRequest, resolveRequestLocale, runWithLocale, setLocaleFallback, translateError, translateMessage } from "@/lib/i18n";
import { detectLocale, normalizeLocale } from "@toonflow/i18n";
import { isPublicRequest, requireAccessToken } from "@/lib/accessToken";

export async function createApp({
  webRoot,
  appVersion = "",
  dataDirectory,
  toolsRoot,
  nodesRoot,
  extRoot,
  providersRoot,
  skillsRoot,
  agentsRoot,
  pluginRevision,
}: {
  webRoot: string;
  appVersion?: string;
  dataDirectory?: string;
  toolsRoot?: string;
  nodesRoot?: string;
  extRoot?: string;
  providersRoot?: string;
  skillsRoot?: string;
  agentsRoot?: string;
  pluginRevision?: string;
}) {
  // conf 由下方的路由动态加载，必须先确定整个进程共用的数据目录。
  if (dataDirectory) process.env.TOONFLOW_DATA_DIR = resolve(dataDirectory);
  const { default: conf } = await import("@/utils/conf");
  const { configureModelRunners } = await import("@/utils/localModel/runners");
  configureModelRunners();
  setLocaleFallback(() => normalizeLocale((conf.get("settings", {}).ui as { language?: unknown } | undefined)?.language)
    ?? detectLocale([Intl.DateTimeFormat().resolvedOptions().locale]));
  if (dataDirectory && toolsRoot)
    await initializePlugins(resolve(dataDirectory, "tools"), toolsRoot, /^[a-z][a-zA-Z0-9]*\.tool\.js$/, pluginRevision);
  if (dataDirectory && nodesRoot) await initializePlugins(resolve(dataDirectory, "nodes"), nodesRoot, /^[a-z][a-zA-Z0-9]*\.umd\.js$/, pluginRevision);
  if (dataDirectory && extRoot) {
    const { default: initializeExt } = await import("@/utils/plugins/initializeExt");
    await initializeExt(resolve(dataDirectory, "ext"), extRoot, pluginRevision);
  }
  // 供应商文件可由用户编辑，启动时仅安装缺失的内置副本。
  if (dataDirectory && providersRoot) {
    const providersDirectory = resolve(dataDirectory, "providers");
    const source = await readFile(resolve(providersRoot, "media", "qwenImage.ts"));
    await mkdir(providersDirectory, { recursive: true });
    await writeAtomic(resolve(providersDirectory, "qwenImage.ts"), source, { exclusive: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  // 内置技能直接读发布包，自定义技能仍从数据目录加载。
  const { configureBundledDirectory } = await import("@/utils/skills/files");
  await configureBundledDirectory(skillsRoot);
  if (dataDirectory && agentsRoot) await initializePlugins(resolve(dataDirectory, "agents"), agentsRoot);
  const app = express();
  app.locals.appVersion = appVersion;

  if (getRuntimePlatform().development) {
    await buildRoute();
    app.use(logger("dev"));
  }
  app.use((request, response, next) => {
    const oauthPublic = /^\/api\/oauth\/(resource|metadata|register|token|revoke)\/?$/.test(request.path)
      || request.path.startsWith("/.well-known/oauth-");
    if (oauthPublic) {
      response.set("Access-Control-Allow-Origin", "*");
      response.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      response.set("Access-Control-Allow-Headers", "Content-Type,Authorization");
    }
    const origin = request.get("origin");
    if (origin && !oauthPublic) {
      let allowed = false;
      try {
        const url = new URL(origin);
        allowed = (url.protocol === "http:" || url.protocol === "https:") && url.host === request.get("host");
      } catch {
        allowed = false;
      }
      if (allowed) {
        response.set("Access-Control-Allow-Origin", origin);
        response.set("Vary", "Origin");
        response.set("Access-Control-Allow-Methods", "GET,HEAD,POST,PUT,PATCH,DELETE");
        const requested = request.get("access-control-request-headers");
        if (requested) response.set("Access-Control-Allow-Headers", requested);
      }
    }
    if (request.method === "OPTIONS") {
      response.sendStatus(204);
      return;
    }
    next();
  });
  app.use(languageRequest);
  // 标准发现地址与自动生成的 OAuth 路由共用同一个接口实现。
  app.use("/.well-known/oauth-authorization-server", (await import("@/routes/oauth/metadata")).default);
  app.use("/.well-known/oauth-protected-resource", (await import("@/routes/oauth/resource")).default);
  app.use(requireAccessToken);
  app.use("/a2a", express.json({ limit: "2mb" }));
  app.use(["/api/workspaces/files/write", "/api/assets/save", "/api/localModels/importFile"], express.raw({ type: "application/octet-stream", limit: "100mb" }));
  // 安装包、技能正文、带图片的生成上下文和设置快照单独放宽。其余 JSON 收紧到 2 MB。
  const largeJsonPaths = [
    "/api/settings/save", "/api/ai/generate", "/api/singleAgent/run", "/api/agent",
    "/api/skills/install", "/api/skills/save", "/api/nodes/install", "/api/nodes/save",
    "/api/tools/install", "/api/tools/save", "/api/ext/install", "/api/ext/save",
    "/api/agents/install", "/api/agents/save", "/api/providers/debug/run", "/api/providers/debug/inspect",
    "/api/desktop/clipboard/write", "/api/production/workflows/upload",
  ];
  app.use(largeJsonPaths, express.json({ limit: "40mb" }));
  // 插件推理请求携带 Base64 张量，上限与 localModelTensorBytes 的 64 MiB 对齐。
  app.use("/api/localModels/run", express.json({ limit: "90mb" }));
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));
  app.use("/api/desktop", desktopRequest);

  const { default: initializeProviderModels } = await import("@/utils/ai/initialize");
  await initializeProviderModels();
  const router = await import("@/router");
  router.default(app);
  const [{ createMcpRouter }, { getMcpTools }, { authorizeMcp, runWithMcpRequest }, { skillResources }] = await Promise.all([
    import("@toonflow/mcp"),
    import("@/utils/mcp/tools"),
    import("@/utils/mcp/control"),
    import("@/utils/mcp/resources"),
  ]);
  const { oauthChallenge, mcpSessionVersion } = await import("@/utils/mcp/oauth");
  app.use("/mcp", createMcpRouter({ getTools: getMcpTools, authorize: authorizeMcp, resources: skillResources,
    challenge: oauthChallenge, authorizationVersion: mcpSessionVersion,
    jsonResponse: isPublicRequest,
    runInRequest: (request, operation) => runWithMcpRequest(request,
      () => runWithLocale(resolveRequestLocale(request.get("accept-language")), operation)),
    translate: translateMessage,
    translateError,
  }));
  const { createA2aRouter } = await import("@/agent/a2a");
  app.use("/a2a", createA2aRouter());
  app.use(express.static(webRoot));

  // 错误处理
  app.use((err: Error & { status?: number }, request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) return next(err);
    console.error(err);
    const body = errorFromCause(err);
    response.status(body.code).json(body);
  });

  const { initializeMobileLinkRuntime } = await import("@/utils/mobileLink");
  initializeMobileLinkRuntime(app);
  const { resumePendingAutomaticQc } = await import("@/utils/production/videoRecords");
  void resumePendingAutomaticQc().then(count => {
    if (count) console.info(`已恢复 ${count} 条中断的自动视频 QC 任务`);
  }).catch(error => console.error("恢复自动视频 QC 任务失败", error));
  return app;
}
