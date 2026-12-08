import { createToolConfig } from "@toonflow/tools-scaffold";

await createToolConfig({
  name: "askUser",
  displayName: "提问器",
  description: "一次向用户提出一个或多个问题，支持回答或跳过本次提问。",
  author: "MangaFlow",
  github: "",
  prompt: `问题简短具体，相关问题合并提问。问题默认允许留空，不必把每项都设为 required。
参数校验失败表示表单尚未生成，读取工具返回的错误，修正参数并重新调用 askUser；不要让用户排查技术错误，也不要把失败当作已回答、已跳过或已授权。
等待工具返回用户回答、跳过或超时。返回 skipped: true 表示用户主动跳过，timedOut: true 表示等待超时；多问题的 values 只包含已提交的答案。普通补充信息被跳过、超时或部分未回答时，可按本轮规则基于已有信息和合理假设继续；缺少不可推断的必要信息时说明具体限制。阶段确认被跳过或超时时保留当前成果，暂停依赖该决定的后续制作，不自动通过该阶段，也不循环追问。跳过、取消或未回答都不表示同意或授权。不为可合理推断的细节反复中断工作。每个问题只对应一个尚未明确的决定，选项遵守用户已确认的范围。每道单选、多选或下拉选择题都有“其他（自定义）”入口；用户可以为某一道题自行填写，不必改用整张表单的自由回答。多选允许预设选项与一条自定义回答同时提交。自定义文本直接出现在该题的 values 中；旧版 custom: true 回答仍按用户实际说明理解。未明确的决定仍待确认。`,
  configRules: [],
  components: { askUser: "src/questionCard.vue" },
}, import.meta.url);

