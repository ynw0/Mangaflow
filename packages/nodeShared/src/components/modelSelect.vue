<template>
  <el-select v-bind="$attrs" :placeholder="missing ? '未知模型' : $attrs.placeholder as string | undefined">
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
  </el-select>
</template>

<script setup lang="ts">
import { ElSelect } from "element-plus";

defineOptions({ inheritAttrs: false });
defineProps<{ empty: boolean; missing?: boolean }>();
defineSlots<InstanceType<typeof ElSelect>["$slots"]>();
</script>
