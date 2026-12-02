import { videoQcContractSchema, type MediaGenerationRequest, type QcRequirement } from "@toonflow/tools-scaffold/runtime";

export type QcSource = Partial<Pick<MediaGenerationRequest, "prompt" | "generateAudio" | "qcContract">>;

// 成片按该镜的剧情验收，生成稿中的动作和对白只提供理解场景的上下文。
export async function readQcRequirements(_directory: string, request?: QcSource): Promise<QcRequirement[]> {
  if (request?.qcContract) {
    const { story } = videoQcContractSchema.parse(request.qcContract);
    return [{ id: "story", source: "story", text: story }];
  }
  return request?.prompt?.trim() ? [{ id: "prompt.visual", source: "prompt", text: "根据生成稿理解本镜剧情，核对事件、人物关系及对白传达的信息：" + request.prompt }] : [];
}
