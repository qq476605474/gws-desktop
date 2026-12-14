<script setup lang="ts">
//! 「需求文档」tab：左边目录树（有改动的标色），右边**就地预览**。
//!
//! # 为什么从弹窗搬进 tab
//!
//! 原来是一个「需求相关文档」弹窗：只列文件名，点一下**交给系统默认程序打开**。
//! 看一份文档要跳出应用、再回来，来回几次就烦（实测反馈）。搬进 tab 之后：
//! 左边点一下、右边直接看（Markdown 渲染、图片、Mermaid 都能显示），
//! 想用外部程序再点工具栏 —— 少一次跳转。
//!
//! # 分工
//!
//! - 这里：**这一期有什么文件**（`doc_view`：树 + 改动）、选中哪一份、整目录的操作
//! - `DocReader`：**一份文件怎么读**（渲染 / 源码 / 查找 / 打开方式）—— 「文档」页也用它
//!
//! # 几条实测反馈对应的设计
//!
//! - **默认不选任何文件**：右侧先空着，点哪份再看哪份
//! - **多标签**：点一份开一个标签，开过的切过去；可关、可拖动排序（实测反馈：
//!   单个需求里也要能同时看几份）
//! - **期次目录的操作放左上角**：打开目录 / 复制路径 / 用编辑器打开
//! - **有未提交改动的文档标色**：琥珀色 + 圆点；上级目录也带圆点
//! - **底部不留空**：高度按「到滚动容器底边」实测（见 [`measure`]）

import { computed, nextTick, onMounted, ref, watch } from "vue";
import { NAlert, NButton, NDropdown, NEmpty, NSpin, NTag, useMessage } from "naive-ui";
import type { DropdownOption } from "naive-ui";

import * as api from "../bridge";
import { openInFinder } from "../bridge";
import { useCopy } from "../lib/copy";
import { CUSTOM_ID, usableEditors } from "../lib/editors";
import { editorByMenuKey, editorSubmenu } from "../lib/notesEditorMenu";
import { useAppStore } from "../stores/app";
import { changedKeys, joinAbs, nodesFromFiles } from "../lib/docTree";
import { usePaneHeight } from "../lib/paneHeight";
import { dropLeft, dropRight, keepOnly } from "../lib/docTabs";
import { useDragWidth } from "../lib/dragWidth";
import type { DocFile, DocView } from "../types";
import DocTree from "./DocTree.vue";
import DocReader from "./DocReader.vue";
import DocTabs from "./DocTabs.vue";
import EditorButton from "./EditorButton.vue";

const props = withDefaults(
  defineProps<{
    branch: string;
    /**
     * 所在标签页是否可见。切走时停掉阅读器的自动刷新/查找热键；
     * 切回来时**只重读目录树**，已打开的标签不关（实测反馈）。
     */
    visible?: boolean;
  }>(),
  { visible: true },
);
const msg = useMessage();
const copy = useCopy();
const app = useAppStore();
const editors = computed(() => usableEditors(app.editors));

// ── 树行的右键菜单：用指定编辑器打开 ─────────────────────────────────
const menu = ref<{ abs: string; x: number; y: number } | null>(null);
const menuOptions = computed(
  () => editorSubmenu(editors.value, false) as unknown as DropdownOption[],
);

function onTreeMenu(p: { abs: string; x: number; y: number }) {
  menu.value = p;
}

function onMenuSelect(key: string) {
  const m = menu.value;
  menu.value = null;
  if (!m) return;
  const entry = editorByMenuKey(editors.value, key);
  if (entry) {
    void api.openInEditor(
      m.abs,
      entry.id,
      entry.id === CUSTOM_ID ? entry.command.trim() : "",
    );
  }
}

const doc = ref<DocView | null>(null);
const loading = ref(true);
const err = ref("");

/** 打开的文件标签（**默认空** —— 右侧先给提示，点哪份看哪份）。 */
interface PaneTab {
  abs: string;
  rel: string;
  name: string;
}
const tabs = ref<PaneTab[]>([]);
const active = ref<string | null>(null);
const activeTab = computed(() => tabs.value.find((t) => t.abs === active.value) ?? null);
const tabItems = computed(() => tabs.value.map((t) => ({ id: t.abs, label: t.name })));
/** 父组件「刷新」时 +1，让每个阅读器重读当前这份。 */
const refreshTick = ref(0);

/** 工具生成的脚手架 —— 不是人写的文档，不进树。 */
const DOC_SCAFFOLD = new Set(["meta.json", "CLAUDE.md", "AGENTS.md"]);

const treeFiles = computed<DocFile[]>(() =>
  (doc.value?.files ?? []).filter((f) => !DOC_SCAFFOLD.has(f.rel)),
);
const nodes = computed(() =>
  doc.value ? nodesFromFiles(treeFiles.value, doc.value.empty_dirs ?? [], doc.value.dir) : [],
);
/** 有未提交改动的节点（文件 + 上级目录）。 */
const changedSet = computed(() => {
  const d = doc.value;
  if (!d) return new Set<string>();
  return changedKeys(
    nodes.value,
    d.changed.map((rel) => joinAbs(d.dir, rel)),
  );
});
/** 改动落在**这一期**的数量（后端已按期次目录过滤）。 */
const changedCount = computed(() => doc.value?.changed.length ?? 0);

async function load(keepSelection = true) {
  loading.value = true;
  err.value = "";
  try {
    const d = await api.docView(props.branch);
    doc.value = d;
    const files = d.files.filter((f) => !DOC_SCAFFOLD.has(f.rel));
    if (!keepSelection) {
      tabs.value = [];
      active.value = null;
    } else {
      // 文件被删/改名 → 关掉它的标签；其余留着（刷新时别把人从正在看的文档上踢下来）
      tabs.value = tabs.value.filter((t) => files.some((f) => f.abs === t.abs));
      if (!tabs.value.some((t) => t.abs === active.value)) {
        active.value = tabs.value[0]?.abs ?? null;
      }
    }
  } catch (e) {
    // 没挂文档时这里会报错 —— 说清「没挂」，别给一片空白
    doc.value = null;
    tabs.value = [];
    active.value = null;
    err.value = api.errText(e);
  } finally {
    loading.value = false;
  }
}

/** 打开一份文件：没开过就新建标签，开过就切过去（实测反馈：不要重复开）。 */
function openFile(f: DocFile) {
  const same = tabs.value.find((t) => t.abs === f.abs);
  if (same) {
    active.value = f.abs;
    return;
  }
  tabs.value.push({ abs: f.abs, rel: f.rel, name: f.name });
  active.value = f.abs;
}

/** 树上点的是绝对路径 —— 换算回 `DocFile`。 */
function pickAbs(abs: string) {
  const f = treeFiles.value.find((x) => x.abs === abs);
  if (f) openFile(f);
}

function closeTab(abs: string) {
  const i = tabs.value.findIndex((t) => t.abs === abs);
  if (i < 0) return;
  tabs.value.splice(i, 1);
  if (active.value !== abs) return;
  active.value = tabs.value[i]?.abs ?? tabs.value[i - 1]?.abs ?? null;
}

function moveTab({ from, to }: { from: number; to: number }) {
  const moved = tabs.value.splice(from, 1)[0];
  if (moved) tabs.value.splice(to, 0, moved);
}

/** 右键批量关闭：关完如果当前标签没了，切到右键点的那一个。 */
function closeBatch(kind: "others" | "left" | "right", abs: string) {
  const i = tabs.value.findIndex((t) => t.abs === abs);
  if (i < 0) return;
  if (kind === "others") tabs.value = keepOnly(tabs.value, i);
  else if (kind === "left") tabs.value = dropLeft(tabs.value, i);
  else tabs.value = dropRight(tabs.value, i);
  if (!tabs.value.some((t) => t.abs === active.value)) active.value = abs;
}

/** 阅读器里的相对链接：树里有的就开标签，没有的交给系统。 */
function onNavigate(rel: string) {
  const d = doc.value;
  if (!d) return;
  const target = treeFiles.value.find((f) => f.rel === rel || f.abs === joinAbs(d.dir, rel));
  if (target) openFile(target);
  else void api.openPath(joinAbs(d.dir, rel));
}

/** 重读目录 + 每个标签的内容（父组件的「刷新」会调它）。 */
async function reload() {
  await load(true);
  refreshTick.value++;
}

/** 阅读器要的 `DocFile`（`rel` 相对期次目录）。 */
function fileOf(t: PaneTab): DocFile {
  return { name: t.name, rel: t.rel, abs: t.abs };
}

/** 左侧目录临时折叠（实测反馈：专心读文档时收起来，阅读区更大）。 */
const sideCollapsed = ref(false);
/** 左栏宽度：可拖拽调节，记住上次的。 */
const {
  width: sideW,
  dragging: sideDragging,
  startResize: startSideResize,
} = useDragWidth({
  key: "gws.docpane.leftW",
  fallback: 272,
  min: 200,
  max: () => (root.value?.clientWidth || window.innerWidth) - 320,
});

// ── 高度：填满「到滚动容器底边」，不留空（量法见 `lib/paneHeight`） ──
const root = ref<HTMLElement | null>(null);
const { height: paneHeight, measure } = usePaneHeight(root, { min: 360, reserve: 40 });

onMounted(() => {
  // **首帧就量好高度**：面板高度是固定的像素值，等内容/目录加载完再量会
  // 出现「先贴顶部、随后往下跳一点」的观感（实测反馈）。
  // 这里也不再 `scrollIntoView` —— 切 tab 时整页滚动本身就会让人觉得在动。
  measure();
  void load(false);
});

// 从别的 tab 切回来：只刷新目录树（`load(true)` 会保留已打开的标签），
// 并重新量高度；隐藏期间阅读器不轮询（`active` 传的是 visible && ...）。
watch(
  () => props.visible,
  async (v) => {
    if (!v) return;
    measure(); // 先恢复高度，避免切回来的第一帧是塌的
    await load(true);
    await nextTick();
    measure();
  },
);

/** 复制整份文档目录的路径（给同事/终端用）。 */
async function copyDir() {
  if (!doc.value) return;
  try {
    await copy(doc.value.dir, "文档目录");
  } catch (e) {
    msg.error(api.errText(e));
  }
}

defineExpose({ reload });
</script>

<template>
  <div ref="root" class="docpane" :style="{ height: paneHeight ? `${paneHeight}px` : undefined }">
    <!-- 左：期次信息 + 目录树 -->
    <aside v-if="!sideCollapsed" class="docside" :style="{ width: `${sideW}px` }">
      <!-- **整个期次目录**的操作放左上角（实测反馈）：打开 / 复制 / 编辑器。
           单份文件的操作在右侧工具栏 —— 两者针对的对象不一样，别混在一起。 -->
      <div class="sideacts">
        <NButton size="tiny" secondary :disabled="!doc" @click="openInFinder(doc?.dir ?? '')">
          打开目录
        </NButton>
        <NButton size="tiny" secondary :disabled="!doc" @click="copyDir">复制路径</NButton>
        <EditorButton v-if="doc" size="tiny" :path="doc.dir" />
        <span class="spacer" />
        <button class="foldbtn" title="收起目录（专心看文档）" @click="sideCollapsed = true">«</button>
      </div>

      <div v-if="doc" class="sidehead">
        <span class="mono small">{{ doc.meta.date }}</span>
        <NTag v-if="doc.meta.label" size="tiny" :bordered="false" type="info">{{ doc.meta.label }}</NTag>
        <span class="muted small">{{ treeFiles.length }} 份</span>
        <!-- 有未提交改动：琥珀色提示，跟树里的圆点同色 -->
        <NTag v-if="changedCount" size="tiny" :bordered="false" type="warning">
          {{ changedCount }} 处未提交
        </NTag>
      </div>

      <NSpin v-if="loading" size="small" />
      <NAlert v-else-if="err" type="warning" :bordered="false">
        这次需求还没有可看的文档目录。
        <div class="small">{{ err }}</div>
      </NAlert>
      <template v-else-if="doc">
        <DocTree
          v-if="nodes.length"
          :nodes="nodes"
          :changed="changedSet"
          :selected="active"
          @pick="pickAbs"
          @menu="onTreeMenu"
        />
        <p v-else class="muted small">
          这一期还没有文档。用上面「打开目录」把文件放进去，或让 AI 写到这个目录里。
        </p>
      </template>
    </aside>
    <!-- 折叠后只留一条窄栏，点一下展开 -->
    <button v-else class="foldstrip" title="展开目录" @click="sideCollapsed = false">»</button>
    <!-- 拖拽手柄：拉住调左栏宽度 -->
    <div
      v-if="!sideCollapsed"
      class="hdrag"
      :class="{ dragging: sideDragging }"
      title="拖动调节宽度"
      @mousedown="startSideResize"
    ></div>

    <!-- 右：多标签（每个标签一个阅读器；切回来内容还在） -->
    <section class="docmain">
      <DocTabs
        v-if="tabs.length"
        :tabs="tabItems"
        :active="active"
        @activate="active = $event"
        @close="closeTab"
        @close-others="(id) => closeBatch('others', id)"
        @close-left="(id) => closeBatch('left', id)"
        @close-right="(id) => closeBatch('right', id)"
        @move="moveTab"
      />
      <template v-if="doc && activeTab">
        <DocReader
          v-for="t in tabs"
          v-show="t.abs === active"
          :key="t.abs"
          :dir="doc.dir"
          :file="fileOf(t)"
          :changed="changedSet.has(t.abs)"
          :active="visible && t.abs === active"
          :refresh-tick="refreshTick"
          :live="true"
          @navigate="onNavigate"
        />
      </template>
      <NEmpty v-else-if="doc" description="在左侧点一份文档查看" class="pad" />
    </section>

    <!-- 树行右键：用指定编辑器打开 -->
    <NDropdown
      placement="bottom-start"
      trigger="manual"
      :x="menu?.x ?? 0"
      :y="menu?.y ?? 0"
      :show="!!menu"
      :options="menuOptions"
      @select="onMenuSelect"
      @clickoutside="menu = null"
    />
  </div>
</template>

<style scoped>
/* 左右两栏：左边固定宽度（目录树），右边吃掉剩余。高度由 `measure()` 实测给出
   （见脚本注释），两栏各自滚动 —— 这样底部不会空一块，也不会撑出双层滚动条。 */
.docpane {
  display: flex;
  gap: 0;
  min-height: 360px;
  margin-top: 4px;
}
/* 拖拽手柄：透明，悬停/拖动时显一条线 */
.hdrag {
  width: 12px;
  flex: none;
  cursor: col-resize;
  position: relative;
}
.hdrag::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 5px;
  width: 2px;
  border-radius: 1px;
  background: transparent;
}
.hdrag:hover::before,
.hdrag.dragging::before {
  background: #2563eb;
}
.docside {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--xg-border);
  border-radius: 8px;
  overflow: auto;
}
/* 折叠后的窄条：整条可点，垂直居中一个 » */
.foldstrip {
  width: 22px;
  flex: none;
  padding: 0;
  border: 1px solid var(--xg-border);
  border-radius: 8px;
  background: var(--xg-fill-soft);
  color: #666;
  cursor: pointer;
  font-size: 14px;
}
.foldstrip:hover {
  color: #2563eb;
  border-color: #2563eb;
}
.foldbtn {
  border: none;
  background: none;
  color: #888;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 0 2px;
}
.foldbtn:hover {
  color: #2563eb;
}
.spacer {
  flex: 1;
}
/* 左上角：**整份文档目录**的操作 */
.sideacts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 6px;
  border-bottom: 1px dashed var(--xg-border);
}
.sidehead {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.docmain {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--xg-border);
  border-radius: 8px;
  overflow: hidden;
}
.pad {
  padding: 16px;
}
</style>