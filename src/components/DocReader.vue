<script setup lang="ts">
//! 文档的**阅读器**：文件头 + Markdown 预览 / 源码 + 文档内查找。
//!
//! # 为什么单独抽出来
//!
//! 「需求文档」tab 与「文档」页（含它里面的多标签）都要**同一套**阅读体验：
//! Markdown 渲染（图片 / Mermaid）、预览/源码切换、`Cmd/Ctrl+F` 查找、打开所在
//! 目录、用编辑器打开。各写一份必然漂（之前 `mdPaint` 就是这么抽出来的）。
//!
//! 阅读器**只负责"这一份文件"**：内容由它自己读（`browseRead(dir, rel)`），
//! 树与「当前文件是谁」由调用方决定 —— 需求详情是单选树，文档页是可拖动的多标签。
//!
//! 站内相对链接不自己处理：发 `navigate` 出去，由调用方决定是「在树里选中它」
//! 还是「在新标签里打开」（两处的期望不一样）。
//!
//! # 自动重渲染（Typora 式，`live`）
//!
//! 需求文档是 AI 在写，文件会**反复变**（实测反馈：想边写边看）。这里用最朴素的
//! 办法：当前可见的阅读器**每隔一小段时间重读一次**，内容真的变了才重渲染。
//!
//! 为什么不用文件系统监听（`notify`）：要加依赖、每份文件一个 watcher、
//! 还要处理「编辑器先写临时文件再 rename」这类事件合并；而重读一份 Markdown
//! 只是本地一次读，代价可以忽略，跨平台（含网络盘）行为也一致。
//!
//! 重渲染时按**滚动比例**还原位置 —— 内容变长变短都不会把人弹回顶部；查找条
//! 开着的话，既有逻辑会在内容变化后自动重算命中。
//!
//! 轮询只在**窗口聚焦**时进行（实测反馈：失焦时后台写文件，界面一直重绘很浪费）；
//! 重新聚焦时**立刻检查一次**，不用等下一个 1.2s。

import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { NAlert, NButton, NSpin, NTag } from "naive-ui";

import * as api from "../bridge";
import { openInFinder, openUrl } from "../bridge";
import { useCopy } from "../lib/copy";
import {
  decodeRef,
  isExternalLink,
  isMarkdownPath,
  renderMarkdown,
  resolveAssetPath,
} from "../lib/markdown";
import { paintMarkdown } from "../lib/mdPaint";
import { useFindInDom } from "../lib/findInDom";
import { useDragWidth } from "../lib/dragWidth";
import { buildOutline, type OutlineItem } from "../lib/outline";
import { tocCollapsed } from "../lib/outlineState";
import type { DocFile } from "../types";
import EditorButton from "./EditorButton.vue";
import FindBar from "./FindBar.vue";

// ⚠️ `withDefaults` 不能省：**布尔类型的 prop 缺省时 Vue 会当成 `false`**
//    （typeof Boolean 的 casting 规则），而不是 `undefined`。所以「不传 = 可见」
//    这种语义必须显式给默认值，否则需求详情里那个阅读器的 `Cmd+F` 会失灵。
const props = withDefaults(
  defineProps<{
    /** 文件所在目录的绝对路径（读文件 / 读图片都按它） */
    dir: string;
    /** 当前这份文件（`rel` 相对 `dir`） */
    file: DocFile;
    /** 有未提交改动（需求详情传；文档页没有这个概念）。 */
    changed?: boolean;
    /**
     * 是不是**当前可见**的那一个（文档页一个标签一个阅读器，只有可见的响应
     * `Cmd/Ctrl+F`）。不传 = 可见（需求详情只有一个阅读器）。
     */
    active?: boolean;
    /**
     * 父组件每「刷新」一次就 +1 —— 每个阅读器据此重读当前这份文件。
     * 文档页一个标签一个阅读器，需要一起刷；需求详情只有一个。
     */
    refreshTick?: number;
    /**
     * 文件变了就自动重渲染（需求文档用；文档页的归档内容不需要）。
     * 只对**当前可见**的那一个生效，窗口在后台时也不轮询。
     */
    live?: boolean;
  }>(),
  { active: true, live: false },
);

const emit = defineEmits<{ (e: "navigate", rel: string): void }>();

const copy = useCopy();

const content = ref("");
const fileErr = ref("");
const loading = ref(false);
/** Markdown 用预览还是看源码；打开 md 时默认预览。 */
const mdView = ref<"preview" | "source">("preview");

const isMd = computed(() => isMarkdownPath(props.file.rel));
const mdRender = computed(() =>
  isMd.value ? renderMarkdown(content.value) : { html: "", mermaid: [] },
);
const mdBox = ref<HTMLElement | null>(null);
const docSrc = ref<HTMLElement | null>(null);
const body = ref<HTMLElement | null>(null);
/** 每次换文件就换令牌，防止旧的异步结果（图片 / mermaid）回填到新文档。 */
let mdToken = 0;

// ── 大纲（Markdown 预览时的左侧导航；**默认折叠**成窄条，可展开） ──────
// 展开/折叠状态跨文档共享：上一篇是展开的，下一篇也保持展开。
const readerUid = getCurrentInstance()?.uid ?? 0;
const outline = ref<OutlineItem[]>([]);
const mainRef = ref<HTMLElement | null>(null);
/** 只在「Markdown + 预览」时才有大纲；其他文件/源码视图不显示。 */
const showToc = computed(() => isMd.value && mdView.value === "preview");
const {
  width: tocW,
  dragging: tocDragging,
  startResize: startTocResize,
} = useDragWidth({
  key: "gws.docreader.tocW",
  fallback: 220,
  min: 160,
  max: () => (mainRef.value?.clientWidth || window.innerWidth) - 280,
});

/** 从标题往上找**真正在滚**的祖先（`.md-body` 自己就是 overflow:auto）。 */
function scrollParentOf(el: HTMLElement): HTMLElement | null {
  let p = el.parentElement;
  while (p && p !== document.body) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
    p = p.parentElement;
  }
  return null;
}

/**
 * 跳到大纲标题。
 *
 * 之前固定滚 `.reader-body`，但预览容器 `.md-body` 自己就是 `overflow:auto`
 * —— 真正滚的是它，滚外层所以「没反应」。这里从标题往上找真正的滚动祖先。
 * 标题 id 可能在重渲染后丢了 —— 再按大纲里的顺序从当前 DOM 重新取一次。
 */
function jumpTo(id: string) {
  const box = mdBox.value;
  if (!box) return;
  let el = box.querySelector(`[id="${id.replace(/"/g, '\\"')}"]`) as HTMLElement | null;
  if (!el) {
    const idx = outline.value.findIndex((h) => h.id === id);
    const all = box.querySelectorAll("h1, h2, h3, h4, h5, h6");
    if (idx >= 0 && idx < all.length) {
      el = all[idx] as HTMLElement;
      el.id = id;
    }
  }
  if (!el) return;
  const scroller = scrollParentOf(el) ?? body.value;
  if (!scroller) return;
  const top =
    el.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top +
    scroller.scrollTop -
    8;
  scroller.scrollTo?.({ top: Math.max(0, top), behavior: "smooth" });
}

// ── 文档内查找（Cmd/Ctrl+F） ─────────────────────────────────────────
const {
  open: findOpen,
  q: findQ,
  cur: findCur,
  total: findTotal,
  refresh: refreshFind,
  step: stepFind,
  openFind,
  close: closeFind,
  onHotkey: onFindHotkey,
  dispose: disposeFind,
} = useFindInDom({
  enabled: () => props.active && !!props.file,
  roots: () => {
    if (isMd.value && mdView.value === "preview") return mdBox.value ? [mdBox.value] : [];
    return docSrc.value ? [docSrc.value] : [];
  },
});

/** 轮询间隔：够快（AI 写文档时肉眼跟得上），又不会一秒几十次读盘。 */
const LIVE_MS = 1200;
let liveTimer: number | null = null;
let liveBusy = false;
/** 窗口是否聚焦：失焦时不轮询，聚焦时立刻补一次检查。 */
let focused = true;

function onWindowFocus() {
  focused = true;
  if (props.live && props.active) void checkLive();
}

function onWindowBlur() {
  focused = false;
}

/**
 * 自动重渲染：内容**真的变了**才更新。
 *
 * 按滚动比例还原位置：AI 往往从文末往上补内容，停在原来看的地方比回顶部有用。
 */
async function checkLive() {
  if (!props.live || !props.active || !focused) return;
  if (document.visibilityState === "hidden") return;
  if (liveBusy || loading.value) return;
  liveBusy = true;
  try {
    const next = await api.browseRead(props.dir, props.file.rel);
    if (next === content.value) return;
    const el = body.value;
    const max = el ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;
    const ratio = max > 0 ? (el?.scrollTop ?? 0) / max : 0;
    content.value = next;
    fileErr.value = ""; // 之前读不到、现在能读了：把错误提示撤掉
    await nextTick();
    if (el) el.scrollTop = ratio * Math.max(0, el.scrollHeight - el.clientHeight);
  } catch {
    // 文件可能正被原子替换（写临时文件 → rename），这一轮读不到就等下一轮
  } finally {
    liveBusy = false;
  }
}

function startLive() {
  stopLive();
  if (!props.live) return;
  liveTimer = window.setInterval(() => void checkLive(), LIVE_MS);
}

function stopLive() {
  if (liveTimer !== null) {
    window.clearInterval(liveTimer);
    liveTimer = null;
  }
}

/** 读正文（换文件、或父组件让重读时调）。 */
async function reload() {
  loading.value = true;
  fileErr.value = "";
  try {
    content.value = await api.browseRead(props.dir, props.file.rel);
    mdView.value = isMd.value ? "preview" : "source";
    await nextTick();
    body.value?.scrollTo?.({ top: 0 });
  } catch (e) {
    content.value = "";
    fileErr.value = api.errText(e);
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  window.addEventListener("keydown", onFindHotkey);
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("blur", onWindowBlur);
  void reload();
  startLive();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onFindHotkey);
  window.removeEventListener("focus", onWindowFocus);
  window.removeEventListener("blur", onWindowBlur);
  disposeFind();
  stopLive();
});

// 切到某个标签（或从别的 tab 切回来）时，立刻检查一次
watch(
  () => props.active,
  (v) => {
    if (v && props.live) void checkLive();
  },
);

// `live` 可能变（需求文档 → 文档页复用），跟着起停
watch(
  () => props.live,
  () => startLive(),
);

// 换了文件：重读、并让查找条跟着重算（查找条开着的时候）
watch(
  () => props.file.abs,
  () => {
    closeFind();
    void reload();
  },
);

// 父组件「刷新」：换文件之外的改动（比如在编辑器里改了这一份）也要重读到
watch(
  () => props.refreshTick,
  (v, prev) => {
    if (prev === undefined || v === prev) return;
    void reload();
  },
);

/** 内容 / 视图变了就补完预览（图片、Mermaid 都要等 DOM 出来），并刷新查找。 */
// `loading` 也要监听：加载中模板渲染的是转圈（mdBox 还不在 DOM 里），
// 只在 content 变化时收集大纲会拿到空 DOM —— 于是必须切一次源码/预览才出来。
watch([content, mdView, isMd, loading], async () => {
  if (loading.value) return;
  if (isMd.value && mdView.value === "preview") {
    await nextTick();
    const box = mdBox.value;
    if (box) {
      const token = ++mdToken;
      await paintMarkdown({
        box,
        filePath: props.file.rel,
        dir: props.dir,
        mermaid: mdRender.value.mermaid,
        isCurrent: () => token === mdToken,
        // 跟 FileBrowser 的预览分开命名，同页面两处预览不会撞 id
        idPrefix: "gws-doc-md",
      });
      if (token === mdToken) outline.value = buildOutline(box, `gws-md-${readerUid}`);
    }
  }
  if (findOpen.value && findQ.value.trim()) refreshFind(false);
});

// 输入即查（跟编辑器一致）
watch(findQ, () => {
  if (findOpen.value) refreshFind(true);
});

/** 预览里的链接：外链给系统浏览器；锚点就地滚；站内相对路径交给调用方。 */
function onMdClick(e: MouseEvent) {
  const a = (e.target as HTMLElement | null)?.closest("a");
  const href = a?.getAttribute("href") ?? "";
  if (!a || !href) return;
  e.preventDefault();
  if (href.startsWith("#")) {
    const id = decodeRef(href.slice(1));
    const el = id ? mdBox.value?.querySelector(`[id="${id.replace(/"/g, '\\"')}"]`) : null;
    el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    return;
  }
  if (isExternalLink(href)) {
    void openUrl(href);
    return;
  }
  const rel = resolveAssetPath(props.file.rel, decodeRef(href));
  if (rel) emit("navigate", rel);
}

defineExpose({ reload, openFind });
</script>

<template>
  <div class="reader">
    <div class="mainhead">
      <span class="mono small fname" :title="file.rel">{{ file.rel }}</span>
      <NTag v-if="changed" size="tiny" :bordered="false" type="warning">未提交改动</NTag>
      <div class="spacer" />
      <!-- 只有 Markdown 才有预览/源码两种看法的区分 -->
      <div v-if="isMd" class="view-toggle">
        <button :class="{ on: mdView === 'preview' }" @click="mdView = 'preview'">预览</button>
        <button :class="{ on: mdView === 'source' }" @click="mdView = 'source'">源码</button>
      </div>
      <NButton size="tiny" secondary @click="openFind">查找</NButton>
      <NButton size="tiny" secondary @click="copy(file.abs, '文档路径')">复制路径</NButton>
      <NButton size="tiny" secondary @click="openInFinder(file.abs)">打开所在目录</NButton>
      <EditorButton size="tiny" :path="file.abs" />
    </div>

    <!-- 文档内查找（Cmd/Ctrl+F 也能开关） -->
    <FindBar
      v-if="findOpen"
      v-model:q="findQ"
      :cur="findCur"
      :total="findTotal"
      class="findbar"
      @step="stepFind"
      @close="closeFind"
    />

    <div ref="mainRef" class="reader-main">
      <template v-if="showToc">
        <aside v-if="!tocCollapsed" class="toc" :style="{ width: `${tocW}px` }">
          <div class="toc-head">
            <span class="muted small">大纲</span>
            <span class="spacer" />
            <button class="foldbtn" title="收起大纲" @click="tocCollapsed = true">«</button>
          </div>
          <div class="toc-list">
            <p v-if="!outline.length" class="muted small toc-empty">没有标题</p>
            <button
              v-for="h in outline"
              :key="h.id"
              class="toc-item"
              :style="{ paddingLeft: `${6 + (h.level - 1) * 10}px` }"
              :title="h.text"
              @click="jumpTo(h.id)"
            >
              {{ h.text }}
            </button>
          </div>
        </aside>
        <button v-else class="tocstrip" title="展开大纲" @click="tocCollapsed = false">»</button>
        <div
          v-if="!tocCollapsed"
          class="vdrag"
          :class="{ dragging: tocDragging }"
          title="拖动调节大纲宽度"
          @mousedown="startTocResize"
        ></div>
      </template>
      <div ref="body" class="reader-body">
      <NSpin v-if="loading" size="small" class="pad" />
      <NAlert v-else-if="fileErr" type="error" :bordered="false" class="pad">
        {{ fileErr }}
      </NAlert>
      <template v-else>
        <div
          v-if="isMd && mdView === 'preview'"
          ref="mdBox"
          class="md-body"
          v-html="mdRender.html"
          @click="onMdClick"
        ></div>
        <pre v-else ref="docSrc" class="doc-src">{{ content }}</pre>
      </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 阅读器占满调用方给的那块高度：头 + 查找条固定，正文自己滚 */
.reader {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.mainhead {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--xg-border);
  background: var(--xg-fill-soft);
  flex: none;
}
.fname {
  max-width: 40ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.spacer {
  flex: 1;
}
.findbar {
  padding: 4px 10px;
  border-bottom: 1px solid var(--xg-border);
  flex: none;
}
/* 大纲 + 正文：横向两块；正文自己滚 */
.reader-main {
  flex: 1;
  min-height: 0;
  display: flex;
}
.reader-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
}
.toc {
  flex: none;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--xg-border);
  background: var(--xg-fill-soft);
}
.toc-head {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px 4px 10px;
  border-bottom: 1px solid var(--xg-border);
  flex: none;
}
.toc-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 4px 0;
}
.toc-empty {
  margin: 6px 10px;
}
.toc-item {
  display: block;
  width: 100%;
  border: none;
  background: none;
  text-align: left;
  color: inherit;
  font-size: 12px;
  line-height: 1.9;
  padding-right: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.toc-item:hover {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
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
.tocstrip {
  width: 22px;
  flex: none;
  padding: 0;
  border: none;
  border-right: 1px solid var(--xg-border);
  background: var(--xg-fill-soft);
  color: #666;
  cursor: pointer;
  font-size: 14px;
}
.tocstrip:hover {
  color: #2563eb;
}
.vdrag {
  width: 8px;
  flex: none;
  cursor: col-resize;
  position: relative;
}
.vdrag::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  background: transparent;
}
.vdrag:hover::before,
.vdrag.dragging::before {
  background: #2563eb;
}
.pad {
  padding: 16px;
}
/* 预览占满；`.md-body` 是全局样式（FileBrowser 也用），这里去掉它自带的边框
   —— 外层容器已经有框了，不然两层框叠在一起 */
.reader-body :deep(.md-body) {
  border: none;
  border-radius: 0;
}
/* 源码视图：等宽、保留缩进、换行（文档里常有长行，不换行要横滚很久） */
.doc-src {
  margin: 0;
  padding: 12px 14px;
  font-family: var(--mono);
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* 预览 / 源码切换：跟「对比代码」那边同一套观感 */
.view-toggle {
  display: inline-flex;
  border: 1px solid var(--xg-border);
  border-radius: 6px;
  overflow: hidden;
}
.view-toggle button {
  padding: 2px 10px;
  font-size: 12px;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.view-toggle button.on {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
}
</style>