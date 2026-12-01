<template>
  <el-button :icon="IconFolder" :loading="revealing" :disabled="disabled || !path || revealing"
    title="在本机文件管理器中定位成片（远程访问请下载）" @click.stop="revealOutput">
    <slot />
  </el-button>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { ElButton } from "element-plus";
import { IconFolder } from "@tabler/icons-vue";
import { showNodeError } from "../showNodeError";

const props = defineProps<{
  path?: string;
  disabled?: boolean;
  getWorkspace: () => { reveal?: (path: string) => Promise<void> };
}>();
const revealing = ref(false);

async function revealOutput() {
  // 点击时固定当前所选版本，使用工作区宿主定位实际文件。
  const path = props.path;
  if (!path || props.disabled || revealing.value) return;
  revealing.value = true;
  try {
    const workspace = props.getWorkspace();
    if (!workspace.reveal) throw new Error("当前宿主不支持定位文件，请下载视频后查看。");
    await workspace.reveal(path);
  } catch (error) {
    showNodeError(error, "打开文件位置失败");
  } finally {
    revealing.value = false;
  }
}
</script>
