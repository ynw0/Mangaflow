import { captureQcPolicy } from "@/utils/production/qcPolicy";
import { readProduction } from "@/utils/production/config";
import { settingsRevision } from "@/lib/settingsRevision";
import u from "@/utils";
import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { leakedSettingsFields, redactSettings, restoreSettingsSecrets } from "@/lib/secrets";
import { error, success } from "@/lib/responseFormat";
import { maxSystemPromptLength } from "@/agent/runtime/prompt";
import { agentProfilesInputSchema } from "@/agent/runtime/profiles";
import { goalQuestionModeSchema } from "@/agent/runtime/goalContinuation";
import { t } from "@/lib/i18n";
import { mediaBudgetSchema } from "@/utils/media/budget";

const router = Router();

export default router.put("/", validateFields({ settings: z.record(z.string(), z.json()).and(z.object({
  compactionPercent: z.number().int().min(1).max(100).optional(),
  goalQuestionMode: goalQuestionModeSchema.optional(),
  accessMode: z.enum(["ask", "assist", "full"]).optional(),
  agentSystemPrompt: z.string().max(maxSystemPromptLength, { error: () => t`系统提示词不能超过 ${maxSystemPromptLength} 个字符` }).optional(),
  desktopUpdateSource: z.enum(["official", "github", "custom"]).optional(),
  desktopUpdateCustomUrl: z.string().max(2048).refine(value => !value || u.desktop.isValidUpdateUrl(value),
    "自定义更新源必须是不含账号、查询参数或锚点的 HTTP(S) 地址").optional(),
  mcp: u.mcpOauth.mcpSettingsSchema.optional(),
  agentProfiles: agentProfilesInputSchema.optional(),
  mediaBudget: mediaBudgetSchema.optional(),
  production: z.object({ qcMethod: z.enum(["agentFrames", "model", "agentFramesAndModel"]).optional(), qcLevel: z.enum(["video","videoAudio","none"]).optional(), qcTrigger: z.enum(["auto","manual"]).optional(), gemmaQcHost: z.enum(["local","autodl"]).optional(), videoQcModelId: z.string().max(550).optional(), audioQcModelId: z.string().max(550).optional(), enabledGemmaQcModels: z.record(z.string().regex(/^[a-f0-9]{64}$/), z.array(z.string().min(1).max(512).regex(/^[^\x00-\x1f]+$/)).max(500)).optional() }).passthrough().optional(),
})).refine(value => value.desktopUpdateSource !== "custom" || !!value.desktopUpdateCustomUrl, {
  path: ["desktopUpdateCustomUrl"], message: "选择自定义更新源前，请先填写有效地址",
}) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { settings } = req.body;
  const leakedFields = leakedSettingsFields(settings);
  if (leakedFields.length) {
    res.status(400).json(error("该凭证已公开泄露，请在服务商处更换后再保存", { fields: leakedFields }));
    return;
  }
  const previousSettings = u.conf.get("settings", {});
  if (req.get("x-settings-revision") !== settingsRevision(previousSettings)) {
    res.status(409).json(error("设置版本已变化，请刷新页面后重新应用修改"));
    return;
  }
  if (settings.production) captureQcPolicy(undefined, readProduction(settings.production));
  const previousMcp = previousSettings.mcp as { publicUrl?: string } | undefined;
  if (settings.mcp?.publicUrl !== previousMcp?.publicUrl) u.mcpTunnel.useManualPublicUrl();
  u.removeLegacySettings(settings);
  u.cleanNodeMenuSettings(settings);
  const nextSettings = restoreSettingsSecrets(settings, previousSettings) as Record<string, unknown>;
  u.conf.set("settings", nextSettings);
  const [models] = await Promise.all([u.ai.refreshProviderModels(previousSettings), u.mcpRuntime.reloadMcpRuntime()]);
  // 返回本次响应所代表的快照，不能把并发写入的其他设置认作本页已读。
  res.set("x-settings-revision", settingsRevision(models.customProviders
    ? { ...nextSettings, customProviders: models.customProviders } : nextSettings));
  res.json(success(redactSettings({ ...models, nodeMenu: u.conf.get("settings.general.nodeMenu") ?? null }), "设置已保存"));
});
