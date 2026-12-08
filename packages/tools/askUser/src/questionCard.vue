<template>
  <el-card class="questionCard" shadow="never" @keydown.stop @keyup.stop>
    <div class="questionHeader">
      <icon-message-question :size="18" />
      <span class="questionTitle">{{ title }}</span>
      <el-tag size="small" :type="answer && !skipped && !timedOut ? 'success' : 'info'">{{ statusText }}</el-tag>
    </div>
    <template v-if="tool.status === 'error'">
      <p class="questionText">表单暂时未生成，请 AI 重新整理。</p>
      <details v-if="tool.result" class="errorDetails">
        <summary>查看错误详情</summary>
        <pre class="errorText">{{ tool.result }}</pre>
      </details>
    </template>
    <!-- 等待态：流内只留占位，表单只在弹窗中 -->
    <template v-else-if="waiting">
      <p v-if="question" class="questionText">{{ question }}</p>
      <button class="waitingHint" type="button" @click="collapsed = !collapsed">{{ collapsed ? "提问已收起，点击展开" : "请在弹窗中回答提问" }}</button>
    </template>
    <template v-else>
      <p v-if="question" class="questionText">{{ question }}</p>
      <p v-if="answer" class="answerText">{{ answer }}</p>
    </template>
  </el-card>

  <el-dialog
    class="questionDialog"
    :modelValue="waiting && !collapsed"
    width="min(560px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    :showClose="false"
    :closeOnClickModal="false"
    :closeOnPressEscape="false"
    :destroyOnClose="false"
    @keydown.stop
    @keyup.stop>
    <template #header="{ titleId }">
      <div class="questionDialogHeader">
        <span :id="titleId">{{ title }}</span>
        <el-button text @click="collapsed = true">收起</el-button>
      </div>
    </template>
    <p v-if="question" class="questionText">{{ question }}</p>
    <p v-if="tool.question?.timeoutMs" class="questionText">{{ tool.question.timeoutMs / 1000 }} 秒内未回答，Agent 将继续推进。</p>
    <form-create v-if="formRules.length" v-model="formValues" v-model:api="formApi" :rule="formRules" :option="formOptions" />
    <template v-else>
      <el-radio-group v-if="options.length" v-model="selected" class="questionOptions" :disabled="submitting" :aria-label="question">
        <el-radio v-for="option in options" :key="option" :value="option" border>{{ option }}</el-radio>
        <el-radio :value="topLevelCustomValue" border>其他（自定义）</el-radio>
      </el-radio-group>
      <el-input
        v-if="!options.length || selected === topLevelCustomValue"
        v-model="text"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 6 }"
        :disabled="submitting"
        :maxlength="8000"
        :placeholder="options.length ? '请输入这道题的自定义回答' : '输入你的回答'"
        aria-label="回答问题" />
      <el-text v-if="draftAnswer.length > 8000" type="danger">回答不能超过 8000 字</el-text>
    </template>
    <div class="questionActions">
      <el-button type="primary" :loading="submitting" :disabled="(!toolSessionId && !directory) || (formRules.length ? !formApi : !draftAnswer || draftAnswer.length > 8000)" @click="submitAnswer(false)">
        提交回答
      </el-button>
      <el-button :disabled="(!toolSessionId && !directory) || submitting" @click="submitAnswer(true)">跳过</el-button>
    </div>
  </el-dialog>
  <teleport to="body">
    <button v-if="waiting && collapsed" class="questionDock" type="button" aria-label="展开提问" @click="collapsed = false">
      <span>{{ title }}</span>
      <span>展开</span>
    </button>
  </teleport>
</template>

<script lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import axios from "axios";
import formCreate, { type Api, type Options, type Rule } from "@form-create/element-ui";
import {
  ElCard, ElTag, ElButton, ElText, ElDialog, ElMessage, ElForm, ElFormItem, ElRow, ElCol,
  ElInput, ElInputNumber, ElSwitch, ElSelect,
  ElOption, ElCheckbox, ElCheckboxGroup, ElRadio, ElRadioGroup,
} from "element-plus";
import "element-plus/es/components/base/style/css";
import "element-plus/es/components/card/style/css";
import "element-plus/es/components/tag/style/css";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/text/style/css";
import "element-plus/es/components/dialog/style/css";
import "element-plus/es/components/form/style/css";
import "element-plus/es/components/form-item/style/css";
import "element-plus/es/components/row/style/css";
import "element-plus/es/components/col/style/css";
import "element-plus/es/components/input/style/css";
import "element-plus/es/components/input-number/style/css";
import "element-plus/es/components/switch/style/css";
import "element-plus/es/components/select/style/css";
import "element-plus/es/components/option/style/css";
import "element-plus/es/components/checkbox/style/css";
import "element-plus/es/components/checkbox-group/style/css";
import "element-plus/es/components/radio/style/css";
import "element-plus/es/components/radio-group/style/css";
import { IconMessageQuestion } from "@tabler/icons-vue";
import type { ToolCall } from "@toonflow/tools-scaffold/runtime";

for (const component of [
  ElForm, ElFormItem, ElRow, ElCol, ElInput, ElInputNumber, ElSwitch,
  ElSelect, ElOption, ElCheckbox, ElCheckboxGroup, ElRadio, ElRadioGroup,
]) formCreate.component(component);
</script>

<script setup lang="ts">
const props = defineProps<{ tool: ToolCall; directory?: string; toolSessionId?: string }>();
const title = computed(() => props.tool.question?.title || (typeof props.tool.args?.title === "string" ? props.tool.args.title.trim() : "") || "请确认");
const selected = ref("");
const text = ref("");
const submitting = ref(false);
const collapsed = ref(false);
const submittedAnswer = ref("");
const submittedSkipped = ref(false);
const formApi = shallowRef<Api>();
const formValues = ref<Record<string, unknown>>({});
const formOptions = computed<Options>(() => ({ form: { labelPosition: "top", disabled: submitting.value }, submitBtn: false, resetBtn: false }));
const customField = (name: string) => `__custom_${name}`;
// 合同中的选择值是普通文本，保留一个不会与预设选项冲突的界面专用标记。
function customChoice(options: readonly string[]) {
  let value = "__askUser_custom__";
  while (options.includes(value)) value += "_";
  return value;
}
const formRules = computed<Rule[]>(() => (props.tool.question?.fields ?? []).flatMap(field => {
  const isChoice = ["radio", "checkbox", "select"].includes(field.type);
  const rule: Rule = {
    type: field.type === "textarea" ? "input" : field.type,
    field: field.field,
    title: field.title,
    value: field.type === "checkbox" ? [] : field.type === "switch" ? false : field.type === "inputNumber" ? undefined : "",
    props: {
      placeholder: field.placeholder,
      ...(field.type === "textarea" ? { type: "textarea", autosize: { minRows: 2, maxRows: 6 } } : {}),
      ...(["input", "textarea"].includes(field.type) ? { maxlength: 8000 } : {}),
      ...(field.type === "select" ? { clearable: true } : {}),
    },
    options: isChoice
      ? [...(field.options ?? []).map(value => ({ label: value, value })), { label: "其他（自定义）", value: customChoice(field.options ?? []) }]
      : field.options?.map(value => ({ label: value, value })),
    validate: field.required ? [{
      required: true,
      type: field.type === "checkbox" ? "array" : field.type === "inputNumber" ? "number" : field.type === "switch" ? "boolean" : "string",
      message: `请填写${field.title}`,
      ...(field.type === "checkbox" ? { min: 1 } : {}),
      ...(["input", "textarea"].includes(field.type) ? { whitespace: true } : {}),
    }] : [],
  };
  if (!isChoice) return [rule];
  return [rule, {
    type: "input",
    field: customField(field.field),
    title: "自定义回答（选择“其他”时填写）",
    value: "",
    props: { maxlength: 8000, placeholder: `如选择「${field.title}」的其他选项，请在这里输入` },
  }];
}));
const question = computed(() => props.tool.question?.question ?? (typeof props.tool.args?.question === "string" ? props.tool.args.question : ""));
const options = computed(() => {
  const values = props.tool.question?.options ?? props.tool.args?.options;
  return Array.isArray(values) ? [...new Set(values.filter((value): value is string => typeof value === "string" && value.trim().length > 0))] : [];
});
const topLevelCustomValue = computed(() => customChoice(options.value));
const toolResult = computed(() => {
  if (props.tool.status !== "success" || !props.tool.result) return;
  try {
    return JSON.parse(props.tool.result) as { answer?: unknown; skipped?: boolean; timedOut?: boolean };
  } catch { return; }
});
const skipped = computed(() => submittedSkipped.value || toolResult.value?.skipped === true);
const timedOut = computed(() => toolResult.value?.timedOut === true);
const answer = computed(() => {
  if (submittedAnswer.value) return submittedAnswer.value;
  if (props.tool.status !== "success") return "";
  return typeof toolResult.value?.answer === "string" ? toolResult.value.answer : props.tool.result ?? "";
});
const waiting = computed(() => props.tool.status === "running" && !!props.tool.question?.callId && !answer.value);
watch(() => props.tool.question?.callId, () => {
  collapsed.value = false;
  selected.value = "";
  text.value = "";
  formValues.value = {};
});
const draftAnswer = computed(() => options.value.length
  ? selected.value === topLevelCustomValue.value ? text.value.trim() : selected.value
  : text.value.trim());

function buildFormAnswer(): Record<string, unknown> | null {
  const data = formApi.value!.formData() as Record<string, unknown>;
  const values: Record<string, unknown> = {};
  for (const field of props.tool.question?.fields ?? []) {
    let value = data[field.field];
    const sentinel = customChoice(field.options ?? []);
    const isCustom = field.type === "checkbox"
      ? Array.isArray(value) && value.includes(sentinel)
      : ["radio", "select"].includes(field.type) && value === sentinel;
    if (isCustom) {
      const custom = data[customField(field.field)];
      const written = typeof custom === "string" ? custom.trim() : "";
      if (!written || written.length > 8000) {
        ElMessage.warning(`请填写「${field.title}」的自定义回答（最多 8000 字）`);
        return null;
      }
      value = field.type === "checkbox" && Array.isArray(value)
        ? [...value.filter(choice => choice !== sentinel), written]
        : written;
    }
    values[field.field] = value;
  }
  return values;
}
const statusText = computed(() => {
  if (props.tool.status === "error") return "待重新生成";
  if (timedOut.value) return "已超时";
  if (skipped.value) return "已跳过";
  if (answer.value) return "已回答";
  if (props.tool.status === "interrupted") return "已停止";
  return waiting.value ? "等待回答" : "提问记录";
});

async function submitAnswer(skip: boolean) {
  const callId = props.tool.question?.callId;
  const value = draftAnswer.value;
  const submitForm = formRules.value.length > 0;
  if (!waiting.value || submitting.value || (!props.toolSessionId && !props.directory) || !callId) return;
  if (!skip && !submitForm && (!value || value.length > 8000)) return;
  submitting.value = true;
  try {
    if (!skip && submitForm && !(await formApi.value?.validate().catch(() => false))) return;
    const values = !skip && submitForm ? buildFormAnswer() : undefined;
    if (!skip && submitForm && !values) return;
    const response = await axios.post(props.toolSessionId ? "/api/singleAgent/answer" : "/api/agent/answer", {
      ...(props.toolSessionId ? { sessionId: props.toolSessionId } : { directory: props.directory }),
      callId,
      ...(skip ? { skipped: true } : submitForm ? { values } : { answer: value }),
    }, { headers: { "x-toonflow-workspace": "1" } });
    if (response.data.code !== 200) throw new Error(response.data.message || "提交回答失败");
    submittedAnswer.value = response.data.data.answer;
    submittedSkipped.value = response.data.data.skipped === true;
  } catch (error) {
    const message = axios.isAxiosError(error) ? error.response?.data?.message : undefined;
    ElMessage.error(message || (error instanceof Error ? error.message : "提交回答失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<style scoped lang="scss">
.questionCard {
  .questionHeader {
    display: flex;
    align-items: center;
    gap: 8px;

    .questionTitle {
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .el-tag {
      margin-left: auto;
      flex-shrink: 0;
    }
  }

  .questionText,
  .answerText,
  .errorText {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .waitingHint {
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--el-text-color-secondary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    text-align: left;
  }

  .errorDetails {
    color: var(--el-text-color-secondary);
    font-size: 12px;

    summary {
      cursor: pointer;
    }

    .errorText {
      max-height: 240px;
      margin-bottom: 0;
      overflow: auto;
      font-family: var(--el-font-family);
    }
  }
}
</style>

<style lang="scss">
/* 弹窗挂到 body，样式不能 scoped */
.questionDialog.el-dialog {
  .questionDialogHeader {
    display: flex;
    align-items: center;
    gap: 12px;

    span {
      min-width: 0;
      overflow-wrap: anywhere;
      font-size: var(--el-dialog-title-font-size);
      font-weight: var(--el-dialog-title-font-weight, 600);
      line-height: var(--el-dialog-font-line-height);
    }

    .el-button {
      margin-left: auto;
      flex-shrink: 0;
    }
  }

  .questionText {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .questionOptions {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    margin-bottom: 12px;

    .el-radio {
      width: 100%;
      height: auto;
      margin: 0;
      padding: 8px 12px;

      .el-radio__label {
        white-space: normal;
        overflow-wrap: anywhere;
      }
    }
  }

  .questionActions {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 12px;

    .el-button {
      margin: 0;
    }
  }
}

.questionDock {
  position: fixed;
  z-index: 3000;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(320px, calc(100vw - 32px));
  padding: 8px 12px;
  border: 1px solid var(--el-border-color);
  border-radius: var(--el-border-radius-round);
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  box-shadow: var(--el-box-shadow-light);
  cursor: pointer;

  span:first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  span:last-child {
    flex-shrink: 0;
    color: var(--el-color-primary);
  }
}
</style>
