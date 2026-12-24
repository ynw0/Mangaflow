<template>
  <span class="modelLabel">
    <span class="labelText">{{ label }}</span>
    <el-tag v-for="(tag, index) in tags" :key="index" class="labelTag" type="info" size="small" effect="plain">{{ tag.text }}</el-tag>
  </span>
</template>

<script setup lang="ts">
import { ElTag } from "element-plus";

defineProps<{ label: string; providerId?: string; modelId?: string; tags?: { text: string; style: string }[]; icon?: string }>();
</script>

<style scoped lang="scss">
.modelLabel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  vertical-align: middle;

  .labelText {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .labelTag {
    flex-shrink: 0;
    height: 16px;
    padding: 0 4px;
    background: transparent;
    font-size: 11px;
    font-weight: 400;
  }
}
</style>
