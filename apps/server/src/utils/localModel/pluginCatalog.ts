import type { LocalModelDefinition, LocalModelOwner } from "@toonflow/plugin-server/localModels";

/** Mangaflow 第一期只使用内置本地模型目录，不读取插件自定义模型清单。 */
export async function getPluginModelOwner(_owner: LocalModelOwner): Promise<{ owner: LocalModelOwner; revision: string; declared: LocalModelDefinition[] }> {
  throw Object.assign(new Error("当前版本不支持插件自定义本地模型"), { status: 404 });
}

export async function listPluginModelOwners() {
  return [] as Awaited<ReturnType<typeof getPluginModelOwner>>[];
}
