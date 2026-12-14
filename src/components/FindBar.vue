<script setup lang="ts">
//! 文档内查找的**查找条**（`Ctrl/Cmd+F` 打开）。
//!
//! 「浏览文件 / 对比代码」与「需求文档」tab 共用这一套 —— 观感一致，
//! 计数与跳转的逻辑在 `lib/findInDom`（那里有注释说明为什么这么实现）。
//!
//! 挂出来就自动聚焦：它只在「要用」的时候渲染（`v-if`），所以挂载 = 打开。

import { nextTick, onMounted, ref } from "vue";
import { NButton, NInput } from "naive-ui";

import { NO_AUTO } from "../lib/inputs";

const props = defineProps<{
  /** 关键字（`v-model:q`）。 */
  q: string;
  /** 当前第几个（0 起）与总数。 */
  cur: number;
  total: number;
}>();

const emit = defineEmits<{
  (e: "update:q", v: string): void;
  (e: "step", delta: number): void;
  (e: "close"): void;
}>();

const input = ref<{ focus: () => void } | null>(null);

/** 组件 ref 的回调写法 —— 模板里不能写 TS 类型注解（模板表达式按 JS 编译）。 */
function setInput(el: unknown) {
  input.value = (el as { focus: () => void } | null) ?? null;
}

onMounted(async () => {
  await nextTick();
  input.value?.focus();
});

/** 回车 / Shift+回车 是「下一处 / 上一处」，Esc 关掉 —— 跟本地编辑器一样。 */
function onKey(e: KeyboardEvent) {
  if (e.key === "Enter") {
    e.preventDefault();
    emit("step", e.shiftKey ? -1 : 1);
  } else if (e.key === "Escape") {
    e.preventDefault();
    emit("close");
  }
}
</script>

<template>
  <div class="find-bar">
    <div class="find-input" @keydown="onKey">
      <NInput
        :ref="setInput"
        :value="props.q"
        :input-props="NO_AUTO"
        size="tiny"
        clearable
        placeholder="在本文档中查找…"
        @update:value="(v: string) => emit('update:q', v)"
      />
    </div>
    <span class="find-count">{{ props.q.trim() ? `${props.total ? props.cur + 1 : 0}/${props.total}` : "0/0" }}</span>
    <NButton size="tiny" text :disabled="!props.total" title="上一个（Shift+Enter）" @click="emit('step', -1)">
      上一个
    </NButton>
    <NButton size="tiny" text :disabled="!props.total" title="下一个（Enter）" @click="emit('step', 1)">
      下一个
    </NButton>
    <NButton size="tiny" text @click="emit('close')">关闭</NButton>
  </div>
</template>

<style scoped>
.find-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 2px 4px;
}
.find-input {
  width: 240px;
}
.find-count {
  min-width: 48px;
  text-align: right;
  color: #666;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
</style>