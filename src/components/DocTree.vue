<script setup lang="ts">
//! 文档目录树 —— 用 Naive UI 的 `NTree`，默认全展开。
//!
//! # 为什么换成 NTree
//!
//! 原来是手搓的 `<div>` 列表：缩进、行距、层级感全靠自己调，调了几轮还是
//! 「说不出的丑」（实测反馈），而且**没有展开箭头、没有整行 hover、没有引导线**
//! —— 这些 NTree 本来就自带，还跟界面其它部分观感一致。
//!
//! 默认全展开：每个分支的文档本来就不多，但都很重要 —— 收起来反而要多点几下。
//!
//! # 点文件 = 选中它（不再直接调系统程序打开）
//!
//! 原来是 `openPath()`（用系统默认程序打开）。「需求文档」tab 改成**左右两栏**：
//! 左边点一下、右边就地预览（Markdown 渲染、图片、Mermaid 都能看），
//! 想用外部程序再点右边工具栏的按钮 —— 少一次跳转。
//!
//! # 有改动的文件要能一眼看出来
//!
//! 实测反馈：「有改动过的文档要有颜色区别」。`changed` 是 `changedKeys()` 算好的
//! 集合（文件 + 它的**所有上级目录**）：文件用琥珀色 + 圆点，目录只加圆点
//! （改动藏在 `原型/`、`sql/` 里时，一眼知道往哪钻）。

import { computed, h } from "vue";
import { NTree } from "naive-ui";
import type { TreeOption } from "naive-ui";

import type { DocNode } from "../types";
import { isEmptyDir, isLeafNode } from "../lib/docTree";

const props = defineProps<{
  nodes: DocNode[];
  /** 有未提交改动的节点（含上级目录），键是 `abs`。 */
  changed?: Set<string>;
  /** 当前选中的文件（`abs`）。 */
  selected?: string | null;
}>();

const emit = defineEmits<{
  (e: "pick", abs: string): void;
  /** 右键某一行（文件或目录）—— 由调用方弹菜单 */
  (e: "menu", p: { abs: string; x: number; y: number }): void;
}>();

/** `DocNode` → `NTree` 的 `TreeOption`。`key` 用绝对路径（天然唯一）。 */
function toOptions(nodes: DocNode[]): TreeOption[] {
  return nodes.map((n) => ({
    key: n.abs,
    label: n.name,
    // **空目录也必须是叶子**，否则 NTree 把它当成「异步待加载」节点，
    // 展开时转圈且**永不结束**（判定与原因见 `lib/docTree`，那里有测试）。
    isLeaf: isLeafNode(n),
    children: n.dir && n.children?.length ? toOptions(n.children) : undefined,
    prefix: n.dir ? () => h("span", "📁") : undefined,
    // 空目录标一下：否则看不出它是"空的"还是"没读出来"
    suffix: isEmptyDir(n) ? () => h("span", { class: "empty" }, "（空）") : undefined,
  }));
}

const data = computed(() => toOptions(props.nodes));

/** 右键菜单挂在整行上（文件/目录都要能右键「用编辑器打开」）。 */
function nodeProps({ option }: { option: TreeOption }) {
  return {
    onContextmenu: (e: MouseEvent) => {
      e.preventDefault();
      emit("menu", { abs: String(option.key), x: e.clientX, y: e.clientY });
    },
  };
}

/**
 * 文件名渲染成可点的文字（目录保持普通文字 —— 点它是展开/收起）。
 *
 * `selectable: false` + 自己处理点击：否则选中态会把整行染蓝（列宽也跟着变），
 * 而这里只需要把**当前文件**标出来 —— 自己给 span 上色更可控。
 */
function renderLabel({ option }: { option: TreeOption }) {
  const abs = String(option.key);
  const changed = props.changed?.has(abs) ?? false;
  if (!option.isLeaf) {
    // 目录：有改动就往前面加个圆点（内容不染色，避免整棵树花花绿绿）
    return h("span", { class: "dir-name" }, [
      changed ? h("span", { class: "dot" }, "●") : null,
      String(option.label),
    ]);
  }
  const cls = [
    "file-link",
    changed ? "is-changed" : "",
    props.selected === abs ? "is-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return h("span", { class: cls, onClick: () => emit("pick", abs) }, [
    changed ? h("span", { class: "dot" }, "●") : null,
    String(option.label),
  ]);
}
</script>

<template>
  <NTree
    :data="data"
    :selectable="false"
    block-line
    default-expand-all
    :render-label="renderLabel"
    :node-props="nodeProps"
  />
</template>

<style scoped>
/* 文件名做成链接的样子 —— 点它就地预览 */
:deep(.file-link) {
  color: #2563eb;
  cursor: pointer;
  padding: 1px 4px;
  border-radius: 4px;
}
:deep(.file-link:hover) {
  text-decoration: underline;
}
/* 当前选中的那份：底色 + 加粗（只标文字，不整行染蓝） */
:deep(.file-link.is-selected) {
  background: rgba(37, 99, 235, 0.12);
  font-weight: 600;
}
/* 有未提交改动：琥珀色 + 圆点。**跟选中态叠加时仍看得出**（颜色不退回蓝色） */
:deep(.file-link.is-changed) {
  color: #b45309;
}
:deep(.file-link.is-changed.is-selected) {
  background: rgba(217, 119, 6, 0.14);
}
:deep(.dot) {
  margin-right: 4px;
  font-size: 10px;
  color: #d97706;
}
:deep(.dir-name) {
  color: #666;
}
:deep(.empty) {
  color: #aaa;
  font-size: 12px;
}
</style>