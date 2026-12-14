<script setup lang="ts">
//! 文档标签栏（「文档」页与需求详情「需求文档」tab 共用）。
//!
//! **可关、可拖动排序、没有「新建」** —— 空标签没有意义（实测反馈：
//! 不允许新建 tab，只有点文件才开）。
//!
//! # 为什么不用 HTML5 拖放
//!
//! 先用的是 `draggable="true"` + `dragstart/dragover`，测试里能过，但**桌面端
//! 实际拖不动**（实测反馈：「tab 无法拖拽移动」）—— WKWebView 里元素拖放的
//! 启动条件比浏览器苛刻。改成**指针事件**：按下记起点，横向移动超过 4px 才算开始拖，
//! 落在哪个 tab 上就插到那个位置。不依赖浏览器的拖放实现，三端行为一致。
//!
//! # 点击 vs 拖动
//!
//! 拖动结束时浏览器还会补一个 `click`：用 `suppressClick` 吃掉它，否则一拖就把
//! 目标标签切过去了（不是用户要的）。
//!
//! # 右键菜单
//!
//! 关闭 / 关闭其它 / 关闭左侧 / 关闭右侧（实测反馈）。批量关闭的具体切片在
//! `lib/docTabs` 里，这里只把「关谁」发出去，由页面决定关完切到哪个标签。

import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { NDropdown } from "naive-ui";

export interface TabItem {
  id: string;
  label: string;
}

const props = defineProps<{ tabs: TabItem[]; active: string | null }>();
const emit = defineEmits<{
  (e: "activate", id: string): void;
  (e: "close", id: string): void;
  (e: "close-others", id: string): void;
  (e: "close-left", id: string): void;
  (e: "close-right", id: string): void;
  (e: "move", p: { from: number; to: number }): void;
}>();

const bar = ref<HTMLElement | null>(null);
/** 正在拖的那个（只用于样式：拖起来的那条淡一点）。 */
const draggingIndex = ref<number | null>(null);
let dragFrom: number | null = null;
let startX = 0;
let dragging = false;
let suppressClick = false;

/** 按下（关按钮上的按下不算；只认左键 —— 右键留给菜单）。 */
function onDown(e: MouseEvent, i: number) {
  if (e.button !== 0) return;
  if ((e.target as HTMLElement | null)?.closest(".tab-x")) return;
  dragFrom = i;
  startX = e.clientX;
  dragging = false;
}

/** 移动：超过阈值才算拖动，然后落到谁身上就插到哪儿。 */
function onMove(e: MouseEvent) {
  if (dragFrom === null) return;
  if (!dragging) {
    if (Math.abs(e.clientX - startX) < 4) return; // 阈值：点击不该被当成拖动
    dragging = true;
    draggingIndex.value = dragFrom;
  }
  // 用**事件目标**往上找 tab，而不是算坐标 —— 不依赖布局，测试里也能跑
  const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tab-index]");
  if (!el || !bar.value?.contains(el)) return;
  const to = Number(el.dataset.tabIndex);
  if (Number.isNaN(to) || to === dragFrom) return;
  emit("move", { from: dragFrom, to });
  dragFrom = to;
  draggingIndex.value = to;
}

/** 松手：结束拖动；刚拖过就吃掉紧随其后的 click。 */
function onUp() {
  suppressClick = dragging;
  dragFrom = null;
  dragging = false;
  draggingIndex.value = null;
}

function onClick(id: string) {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  emit("activate", id);
}

/**
 * 右键菜单：naive 的 `NDropdown` 没有 `contextmenu` 触发方式，得用
 * `trigger="manual"` + 自己在 `contextmenu` 时给出坐标（官方右键菜单示例就是这么做的）。
 */
const menu = ref<{ id: string; index: number; x: number; y: number } | null>(null);

function openMenu(e: MouseEvent, id: string, index: number) {
  if (suppressClick) return;
  menu.value = { id, index, x: e.clientX, y: e.clientY };
}

/** 菜单项（第一个/最后一个时，左/右关闭置灰）。 */
const menuOptions = computed(() => {
  const i = menu.value?.index ?? 0;
  return [
    { label: "关闭", key: "close" },
    { label: "关闭其它", key: "others", disabled: props.tabs.length <= 1 },
    { label: "关闭左侧", key: "left", disabled: i === 0 },
    { label: "关闭右侧", key: "right", disabled: i === props.tabs.length - 1 },
  ];
});

function onMenu(key: string) {
  const m = menu.value;
  menu.value = null;
  if (!m) return;
  if (key === "close") emit("close", m.id);
  else if (key === "others") emit("close-others", m.id);
  else if (key === "left") emit("close-left", m.id);
  else if (key === "right") emit("close-right", m.id);
}

// 移动监听挂在标签栏本身（模板里的 `@mousemove`）：指针在栏内移动时事件冒泡上来。
// 松手单独再挂 `document` —— 拖出标签栏再松手也要结束拖动，否则 `dragFrom`
// 会一直留着，下一次在栏里移动就被当成拖动。
onMounted(() => document.addEventListener("mouseup", onUp));
onBeforeUnmount(() => document.removeEventListener("mouseup", onUp));
</script>

<template>
  <div ref="bar" class="tabbar" @mousemove="onMove" @mouseup="onUp">
    <div
      v-for="(t, i) in props.tabs"
      :key="t.id"
      class="tab"
      :class="{ on: t.id === props.active, dragging: draggingIndex === i }"
      :data-tab-index="i"
      :title="t.label"
      @mousedown="onDown($event, i)"
      @click="onClick(t.id)"
      @contextmenu.prevent="openMenu($event, t.id, i)"
    >
      <span class="tab-name">{{ t.label }}</span>
      <button class="tab-x" title="关闭" @click.stop="emit('close', t.id)">×</button>
    </div>

    <!-- 右键菜单（手动定位；见 `openMenu` 的注释） -->
    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="menu?.x ?? 0"
      :y="menu?.y ?? 0"
      :show="!!menu"
      :options="menuOptions"
      @select="onMenu"
      @clickoutside="menu = null"
    />
  </div>
</template>

<style scoped>
/* 横向滚动，不换行（标签多了也不把阅读区挤下去） */
.tabbar {
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 4px 6px 0;
  border-bottom: 1px solid var(--xg-border);
  background: var(--xg-fill-soft);
  overflow-x: auto;
  flex: none;
  user-select: none;
}
.tab {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 220px;
  padding: 3px 6px 3px 10px;
  border: 1px solid var(--xg-border);
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  background: var(--sider-bg, #fff);
  font-size: 12px;
  cursor: pointer;
  flex: none;
}
.tab.on {
  background: rgba(37, 99, 235, 0.1);
  border-color: #2563eb;
  color: #2563eb;
  font-weight: 600;
}
/* 拖起来的那条：淡一点，跟目标位置区分开 */
.tab.dragging {
  opacity: 0.5;
}
.tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tab-x {
  border: none;
  background: none;
  color: inherit;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
  opacity: 0.6;
}
.tab-x:hover {
  opacity: 1;
}
</style>