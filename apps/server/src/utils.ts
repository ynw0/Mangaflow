import * as assets from "@/utils/assets";
import * as browser from "@/utils/browser";
import * as singleAgent from "@/utils/singleAgent";
import * as desktop from "@/utils/desktop";
import * as providerDebug from "@/utils/media/debug";
import * as mediaGeneration from "@/utils/media/generation";
import * as mediaProvider from "@/utils/media/provider";
import * as mediaBilling from "@/utils/media/billing";
import { processWorkspaceMedia } from "@/utils/media/processing";
import * as ffmpeg from "@/utils/ffmpeg";
import * as localModels from "@/utils/localModel";
import * as localModelInference from "@/utils/localModel/inference";
import { processWorkspaceAudio } from "@/utils/localModel/audio/separation";
import { processWorkspaceImage } from "@/utils/localModel/image/upscale";
import { withModelFile } from "@/utils/localModel/workspace";
import { previewSourceFrame, previewSubtitleFrame, processWorkspaceVideo } from "@/utils/localModel/video/processing";
import * as pluginInstall from "@/utils/plugins/install";
import conf, { cleanNodeMenuSettings, removeLegacySettings } from "@/utils/conf";
import * as ai from "@/utils/ai";
import * as plugins from "@/utils/plugins/tools";
import * as nodePlugins from "@/utils/plugins/nodes";
import * as extPlugins from "@/utils/plugins/ext";
import * as agent from "@/agent";
import * as canvas from "@/agent/bridge/canvas";
import * as question from "@/agent/bridge/question";
import * as workspace from "@/utils/workspace";
import * as workspaceFile from "@/utils/workspace/files";
import * as chatImages from "@/utils/workspace/chatImages";
import * as skillFile from "@/utils/skills/files";
import * as mcpControl from "@/utils/mcp/control";
import * as mcpRuntime from "@/utils/mcp/runtime";
import * as mcpOauth from "@/utils/mcp/oauth";
import * as mcpTunnel from "@/utils/mcp/tunnel";
import * as mobileLink from "@/utils/mobileLink";
import * as teams from "@/utils/teams";
import * as a2aSettings from "@/agent/a2a/settings";
import * as personalization from "@/utils/personalization";
import * as mentionFiles from "@/agent/mentionFiles";
import * as production from "@/utils/production";

export default {
  assets,
  browser,
  singleAgent,
  desktop,
  providerDebug,
  mediaGeneration,
  mediaProvider,
  mediaBilling,
  processWorkspaceMedia,
  ffmpeg,
  localModels,
  localModelInference,
  processWorkspaceAudio,
  processWorkspaceImage,
  processWorkspaceVideo,
  withModelFile,
  previewSourceFrame,
  previewSubtitleFrame,
  pluginInstall,
  conf,
  cleanNodeMenuSettings,
  removeLegacySettings,
  ai,
  plugins,
  nodePlugins,
  extPlugins,
  agent,
  canvas,
  question,
  workspace,
  workspaceFile,
  chatImages,
  skillFile,
  mcpControl,
  mcpRuntime,
  mcpOauth,
  mcpTunnel,
  mobileLink,
  teams,
  a2aSettings,
  personalization,
  mentionFiles,
  production,
};
