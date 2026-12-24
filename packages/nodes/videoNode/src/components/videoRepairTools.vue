<template>
  <mediaToolMenu
    ref="toolMenu"
    :tools="tools"
    :source="file"
    sourceKind="video"
    :disabled="disabled || processing"
    @select="openTool" />
  <mediaToolDialog
    ref="toolDialog"
    :file="file"
    :src="src"
    :disabled="disabled || processing"
    :run="runRepairTool" />
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { IconEraser } from "@tabler/icons-vue";
import mediaToolMenu from "@toonflow/node-shared/mediaToolMenu";
import mediaToolDialog from "@toonflow/node-shared/mediaToolDialog";
import type { MediaToolSelection } from "@toonflow/node-shared/mediaTools";
import type { NodeMediaValue } from "@toonflow/nodes-scaffold/runtime";
import { productionModelTools } from "../videoProductionTools";
import { runVideoModel } from "../videoInterpolation";
import { withControls } from "../videoToolMenu";
import videoRegionEditor from "./videoRegionEditor.vue";

const props = defineProps<{ file?: NodeMediaValue; src?: string; disabled?: boolean }>();
const toolMenu = ref<InstanceType<typeof mediaToolMenu>>();
const toolDialog = ref<InstanceType<typeof mediaToolDialog>>();
const processing = computed(() => !!toolDialog.value?.busy);
const tools = productionModelTools
  .filter(tool => tool.id === "eraseObject" || tool.id === "restoreSubtitles")
  .map(tool => withControls({ ...tool, icon: IconEraser, editor: videoRegionEditor }));

function openTool(choice: MediaToolSelection) {
  toolDialog.value?.open(choice);
}

async function runRepairTool(toolId: string, context: Parameters<typeof runVideoModel>[1]) {
  const tool = tools.find(item => item.id === toolId);
  if (!tool) throw new Error("请选择擦除物体或擦除字幕");
  return runVideoModel(tool, context);
}

defineExpose({ processing, tools, openTool, toolMenu });
</script>
