<script setup lang="ts">
//! 文档：**分类 → 需求（期次）→ 文档**合成一棵树，右边按标签页读。
//!
//! # 读什么、什么时候读
//!
//! 1. 进页面 → **一次读齐分类和期次**（`doc_families`）—— 必须知道期次才能判断
//!    这一族/这一期是不是空的（实测反馈：空分类太多，要**一开始就隐藏**）；
//! 2. **展开期次** → 才读这一期的文档树（需求多了不卡）。
//!
//! 可见性规则跟以前的文档页一致（`lib/docVisibility`）：空文档 / 本机打不开的
//! 期次不显示，整族为空则分类也不显示；开发中在前、各自时间倒序。
//! 默认**全部折叠**（实测反馈：不要一进来就展开）。
//!
//! # 右侧：多标签
//!
//! 点一份文档开一个标签；已经开过就切过去（不重复开）；标签可关、可拖动排序，
//! **不能新建空标签**。每个标签一个 `DocReader`（切回来内容还在）。
//!
//! # 这里**不做**「改动标色」
//!
//! 这一页跨期次，而且优先展示生产环境（main）那份 —— 归档内容没有"未提交"的概念。
//! 需求详情里的「需求文档」tab 才标改动。
//!
//! # 自动重渲染：只给**工作区**那份
//!
//! 已上线的读的是 main 上的归档内容，不会变，没必要轮询；还没上线的读的是
//! `ws/<分支>/<文档库>/...`，AI 正在写，跟「需求文档」tab 一样自动刷新
//! （实测反馈：「有些不是归档内容，也刷新一下」）。
//!
//! # 踩过的坑
//!
//! NTree（treemate）判定叶子：`isLeaf` 没写且没有 `children` → **就是叶子**，
//! 连展开箭头都不给，`onLoad` 永远不会被调。所以「期次 → 文档」这个异步节点
//! 必须显式写 `isLeaf: false`，否则展开期次点不动。**空目录**反过来要标成叶子
//! （见 `lib/docTree::isLeafNode`）。

import { computed, h, nextTick, onMounted, ref, watch } from "vue";
import {
  NAlert,
  NButton,
  NEmpty,
  NInput,
  NModal,
  NDropdown,
  NPopover,
  NRadioButton,
  NRadioGroup,
  NTag,
  NTree,
  useMessage,
} from "naive-ui";
import type { DropdownOption, TreeOption } from "naive-ui";

import * as api from "../bridge";
import { openInFinder } from "../bridge";
import { useAppStore } from "../stores/app";
import { visiblePeriods } from "../lib/docVisibility";
import { docDirCandidates, docWhereLabel, type DocDir } from "../lib/docPath";
import { dropLeft, dropRight, keepOnly } from "../lib/docTabs";
import { useDragWidth } from "../lib/dragWidth";
import { isLeafNode, joinAbs } from "../lib/docTree";
import { walkDocTree } from "../lib/docWalk";
import { usePaneHeight } from "../lib/paneHeight";
import { NO_AUTO } from "../lib/inputs";
import { useCopy } from "../lib/copy";
import { CUSTOM_ID, usableEditors } from "../lib/editors";
import { editorByMenuKey, editorSubmenu } from "../lib/notesEditorMenu";
import EditorButton from "../components/EditorButton.vue";
import DocReader from "../components/DocReader.vue";
import DocTabs, { type TabItem } from "../components/DocTabs.vue";
import FileBrowser from "../components/FileBrowser.vue";
import NotesPane from "../components/NotesPane.vue";
import type { DocFile, DocNode, Family, PeriodWithState } from "../types";

const app = useAppStore();
/** 文档库目录名（从 hub 配置推导，不能写死）。 */
const docName = computed(() => app.hub?.dochub_name ?? "doc-hub");
const msg = useMessage();
const copy = useCopy();

/**
 * 分类 + 它们的期次（进页面**一次读齐**）。
 *
 * # 为什么期次不再"点分类才读"
 *
 * 实测反馈：空的分类/需求太多，必须**一开始就隐藏**，不能点开才发现空。
 * 要判断空不空就得知道每一族的期次（`has_content` / `available`），所以先读齐；
 * **文档内容仍然懒加载** —— 展开期次才去列目录，需求多了不会卡。
 */
const families = ref<Family[]>([]);
/**
 * 页面的两种模式：需求文档（分类树）/ 本地笔记（普通文件夹）。
 *
 * 笔记一开始塞进分类树里当伪分类，查看顺手但管理动作没地方挂、笔记多了还挤占
 * 真实分类（实测反馈）。分开放之后，分类树完全不受影响（见 `NotesPane`）。
 */
const mode = ref<"docs" | "notes">("docs");
/** 期次分支 → 这一期文档的树（展开期次才读） */
const periodTrees = ref(new Map<string, DocNode[]>());
/** 期次分支 → 实际解析出的那一份目录 */
const periodDirs = ref(new Map<string, DocDir>());

const q = ref("");
const syncing = ref(false);
const err = ref("");
const loading = ref(true);

/** 打开的标签页。**不能新建空标签** —— 只有点文件才开。 */
interface DocTab {
  abs: string;
  rel: string;
  name: string;
  dir: string;
  branch: string;
  family: string;
}
const tabs = ref<DocTab[]>([]);
const active = ref<string | null>(null);
const activeTab = computed(() => tabs.value.find((t) => t.abs === active.value) ?? null);
const openSet = computed(() => new Set(tabs.value.map((t) => t.abs)));
const tabItems = computed<TabItem[]>(() => tabs.value.map((t) => ({ id: t.abs, label: t.name })));

const browse = ref<{ dir: string; repo: string; label: string } | null>(null);

// ── 文件行右键：用指定编辑器打开 ─────────────────────────────────────
const editors = computed(() => usableEditors(app.editors));
const menu = ref<{ abs: string; x: number; y: number } | null>(null);
const menuOptions = computed(
  () => editorSubmenu(editors.value, false) as unknown as DropdownOption[],
);

/** 只有真实文件/目录行（不是分类/期次这类伪节点）才给右键菜单。 */
function nodeProps({ option }: { option: TreeOption }) {
  const o = option as DocsOption;
  if (o.kind) return {};
  return {
    onContextmenu: (e: MouseEvent) => {
      e.preventDefault();
      menu.value = { abs: String(o.key), x: e.clientX, y: e.clientY };
    },
  };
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

onMounted(() => void load());

// 注意：**这里不跟 `app.refreshTick`（窗口聚焦）自动刷新** —— 实测反馈：文档页
// 打开着时切出去再回来，整棵树重扫一遍很烦（还要重读已展开的期次）。其它页面
// 照旧自动刷新；文档页要最新内容用右上角「刷新 / 同步最新文档」。
// 页面切走会被销毁、切回来重新挂载，所以不会永远停在旧内容上。

/**
 * 并发去重：`onMounted` 与窗口聚焦触发的 `refreshTick` 很容易撞在一起，
 * 撞上就会对同一个 doc-hub 跑两遍扫描（几十个 git 子进程）。
 */
let loadingPromise: Promise<void> | null = null;
function load(): Promise<void> {
  if (loadingPromise) return loadingPromise;
  loadingPromise = doLoad().finally(() => {
    loadingPromise = null;
  });
  return loadingPromise;
}

async function doLoad() {
  loading.value = true;
  try {
    families.value = await api.docFamilies();
    err.value = "";
    // 已经展开过的期次重新读文档树（撤销改动 / 同步之后文件变了）
    const branches = [...periodTrees.value.keys()];
    periodTrees.value = new Map();
    periodDirs.value = new Map();
    for (const b of branches) {
      const meta = periodMeta(b);
      if (meta) await ensurePeriodTree(meta);
    }
    // 同一期可能换了一份拷贝（工作区 ↔ 生产环境）：把打开的标签重新指向，
    // 否则它停在旧路径上，读出来是空的（"同步完还是看不到"那类反馈）
    for (const t of tabs.value) {
      const dir = periodDirs.value.get(t.branch)?.dir;
      if (!dir) continue;
      t.dir = dir;
      t.abs = joinAbs(dir, t.rel);
    }
    if (!tabs.value.some((t) => t.abs === active.value)) {
      active.value = tabs.value[0]?.abs ?? null;
    }
    await nextTick();
    measure();
  } catch (e) {
    err.value = api.errText(e);
  } finally {
    loading.value = false;
  }
}

async function syncFromRemote() {
  syncing.value = true;
  try {
    await api.dochubEnsure();
    await load();
    msg.success("文档库已更新到线上最新");
  } catch (e) {
    msg.error(api.errText(e));
  } finally {
    syncing.value = false;
  }
}

async function ensureLibrary() {
  try {
    await api.dochubEnsure();
    await load();
    msg.success("文档库已就绪");
  } catch (e) {
    msg.error(api.errText(e));
  }
}

/**
 * 过滤后的分类。
 *
 * 跟以前的文档页同一个规则（`lib/docVisibility`）：**空文档、本机打不开的期次
 * 不显示**，整族没有可看的期次时分类也不显示；搜索按分类名/分支/需求名筛；
 * 开发中在前、各自时间倒序（最新的在最上面）。
 */
const shownFamilies = computed(() =>
  families.value
    .map((f) => ({ name: f.name, periods: visiblePeriods(f, q.value) }))
    .filter((f) => f.periods.length > 0),
);

// ── 树 ────────────────────────────────────────────────────────────────

interface PeriodMetaForTree {
  family: string;
  branch: string;
  name: string;
  date: string;
  merged: boolean;
  repos: string[];
  summary: string;
  available: boolean;
}
type DocsOption = TreeOption & {
  kind?: "family" | "period";
  family?: string;
  period?: PeriodMetaForTree;
};

/** 期次的文档树 → NTree 的节点（**空目录必须是叶子**，否则一直转圈）。 */
function fileOptions(nodes: DocNode[]): TreeOption[] {
  return nodes.map((n) => ({
    key: n.abs,
    label: n.name,
    isLeaf: isLeafNode(n),
    prefix: n.dir ? () => h("span", "📁") : undefined,
    children: n.dir && n.children?.length && !isLeafNode(n) ? fileOptions(n.children) : undefined,
  }));
}

/** 按分支找期次。 */
function periodMeta(branch: string): PeriodMetaForTree | null {
  for (const f of families.value) {
    const p = f.periods.find((x) => x.branch === branch);
    if (p) return toPeriodMeta(f.name, p);
  }
  return null;
}

function toPeriodMeta(family: string, p: PeriodWithState): PeriodMetaForTree {
  return {
    family,
    branch: p.branch,
    name: p.name || p.branch,
    date: p.date,
    merged: p.merged,
    repos: p.repos,
    summary: p.summary,
    available: p.available,
  };
}

function periodOption(family: string, p: PeriodWithState): DocsOption {
  const meta = toPeriodMeta(family, p);
  const cached = periodTrees.value.get(p.branch);
  return {
    key: `per:${p.branch}`,
    label: meta.name,
    kind: "period",
    period: meta,
    children: cached ? fileOptions(cached) : undefined,
    // 本机没有这一期的目录：当叶子，不给展开箭头；有目录但还没读文档：
    // `isLeaf: false` 才是异步节点（见文件头注释）
    isLeaf: cached ? cached.length === 0 : !p.available,
    prefix: () =>
      h(
        "span",
        { class: meta.merged ? "dot done" : "dot dev", title: meta.merged ? "已上线" : "开发中" },
        "●",
      ),
    suffix: () =>
      h("span", { class: "per-meta" }, [
        h("span", { class: meta.merged ? "per-tag done" : "per-tag dev" }, meta.merged ? "已上线" : "开发中"),
        h("span", { class: "per-date" }, meta.date),
      ]),
  };
}

/**
 * 树的第一层：**分类**（期次已经读齐，默认全折叠；文档仍懒加载）。
 *
 * 空族不会出现在这里（`shownFamilies` 已过滤），所以分类一定有可看的期次。
 */
const treeData = computed<DocsOption[]>(() =>
  shownFamilies.value.map((f) => ({
    key: `fam:${f.name}`,
    label: f.name,
    kind: "family",
    family: f.name,
    prefix: () => h("span", "📁"),
    children: f.periods.map((p) => periodOption(f.name, p)),
  })),
);

/**
 * 展开一个期次：解析出实际那一份目录，递归列出文档树。
 *
 * **按优先级逐个试**：优先生产环境那份（已上线的那份），取不到再退工作区那份。
 * 只试一个路径的话，那一份恰好没同步下来时界面就是空的 —— 而另一份明明有内容。
 */
async function ensurePeriodTree(meta: PeriodMetaForTree): Promise<DocNode[]> {
  const cached = periodTrees.value.get(meta.branch);
  if (cached) return cached;
  const root = app.hub?.root ?? "";
  for (const c of docDirCandidates(root, docName.value, meta.family, meta.branch, meta.merged)) {
    const entries = await api.listEntries(c.dir).catch(() => null);
    if (entries === null) continue;
    const tree = await walk(c.dir);
    periodTrees.value.set(meta.branch, tree);
    periodDirs.value.set(meta.branch, c);
    return tree;
  }
  periodTrees.value.set(meta.branch, []);
  return [];
}


/** NTree 懒加载：期次 → 文档树。 */
async function onLoadPeriod(node: TreeOption) {
  const meta = (node as DocsOption).period;
  if (!meta) return;
  const tree = await ensurePeriodTree(meta);
  node.children = fileOptions(tree);
}

/** NTree 懒加载：展开期次才读文档树（分类的期次已经读齐）。 */
async function onLoadNode(node: TreeOption) {
  if ((node as DocsOption).period) await onLoadPeriod(node);
}

/** 递归读一棵目录树（上限与提示见 `lib/docWalk`）。 */
function walk(dir: string): Promise<DocNode[]> {
  return walkDocTree(dir, (d, n) => msg.warning(`${d} 下条目过多（${n}），只列前 500 条`));
}

/**
 * 树节点的标签渲染：分类 / 期次是普通文字（点整行 = 展开），
 * 文件是可点的蓝字（点 = 开标签），**已打开**的加粗（跟标签页呼应）。
 */
function renderLabel({ option }: { option: TreeOption }) {
  const o = option as DocsOption;
  if (o.kind) return String(o.label);
  return h(
    "span",
    {
      class: ["file-link", openSet.value.has(String(o.key)) ? "is-open" : ""],
      onClick: () => openFile(String(o.key)),
    },
    String(o.label),
  );
}

// ── 标签页 ────────────────────────────────────────────────────────────

function findNode(nodes: DocNode[], abs: string): DocNode | null {
  for (const n of nodes) {
    if (n.abs === abs) return n;
    if (n.children) {
      const hit = findNode(n.children, abs);
      if (hit) return hit;
    }
  }
  return null;
}

function relTo(n: DocNode): string {
  for (const dir of periodDirs.value.values()) {
    if (n.abs.startsWith(dir.dir + "/") || n.abs.startsWith(dir.dir + "\\")) {
      return n.abs.slice(dir.dir.length + 1).replace(/\\/g, "/");
    }
  }
  return n.name;
}

/** 点树上的文件：没开过就新建一个标签，开过就切过去。 */
function openFile(abs: string) {
  const same = tabs.value.find((t) => t.abs === abs);
  if (same) {
    active.value = abs;
    return;
  }
  const hit = fileOwner(abs);
  if (!hit) return;
  tabs.value.push({ abs, rel: relTo(hit.node), name: hit.node.name, dir: hit.dir.dir, branch: hit.meta.branch, family: hit.meta.family });
  active.value = abs;
}

/** 这个文件属于哪一期（按目录前缀判断）。 */
function fileOwner(abs: string): { node: DocNode; dir: DocDir; meta: PeriodMetaForTree } | null {
  for (const tree of periodTrees.value.values()) {
    const node = findNode(tree, abs);
    if (!node || node.dir) continue;
    for (const [branch, dir] of periodDirs.value) {
      if (abs.startsWith(dir.dir + "/") || abs.startsWith(dir.dir + "\\")) {
        const meta = periodMeta(branch);
        if (meta) return { node, dir, meta };
      }
    }
  }
  return null;
}

/**
 * 这份内容还会不会变：工作区那份（开发中）会；main 上那份（已归档）不会。
 * 归档内容轮询没有意义，只会白读盘。
 */
function liveTab(t: DocTab): boolean {
  return periodDirs.value.get(t.branch)?.where === "ws";
}

/** 阅读器里的相对链接：这一期树里有的就开标签，没有的交给系统。 */
function onNavigate(rel: string, tab: DocTab) {
  const tree = periodTrees.value.get(tab.branch) ?? [];
  const abs = joinAbs(tab.dir, rel);
  const hit = findNode(tree, abs);
  if (hit && !hit.dir) {
    openFile(hit.abs);
    return;
  }
  void api.openPath(abs);
}

function closeTab(id: string) {
  const i = tabs.value.findIndex((t) => t.abs === id);
  if (i < 0) return;
  tabs.value.splice(i, 1);
  if (active.value !== id) return;
  active.value = tabs.value[i]?.abs ?? tabs.value[i - 1]?.abs ?? null;
}

function moveTab({ from, to }: { from: number; to: number }) {
  const moved = tabs.value.splice(from, 1)[0];
  if (moved) tabs.value.splice(to, 0, moved);
}

/** 右键批量关闭：关完如果当前标签没了，切到右键点的那一个。 */
function closeBatch(kind: "others" | "left" | "right", id: string) {
  const i = tabs.value.findIndex((t) => t.abs === id);
  if (i < 0) return;
  if (kind === "others") tabs.value = keepOnly(tabs.value, i);
  else if (kind === "left") tabs.value = dropLeft(tabs.value, i);
  else tabs.value = dropRight(tabs.value, i);
  if (!tabs.value.some((t) => t.abs === active.value)) active.value = id;
}

/** 当前标签所在期次，内容来自哪一份（生产环境 / 工作区）。 */
const activeMeta = computed(() => (activeTab.value ? periodMeta(activeTab.value.branch) : null));
const activeWhere = computed(() => {
  const t = activeTab.value;
  if (!t) return "";
  const d = periodDirs.value.get(t.branch);
  return d ? docWhereLabel(d.where) : "";
});

function fileOf(t: DocTab): DocFile {
  return { name: t.name, rel: t.rel, abs: t.abs };
}

function browseTab() {
  const t = activeTab.value;
  if (!t) return;
  browse.value = {
    dir: t.dir,
    repo: docName.value,
    label: `${activeMeta.value?.family ?? ""} · ${t.branch}`,
  };
}

/** 左侧树临时折叠（实测反馈：只想专心读文档时把树收起来，阅读区更大）。 */
const listCollapsed = ref(false);
/** 左栏宽度：可拖拽调节，记住上次的（实测反馈：想自己拉宽/拉窄）。 */
const {
  width: leftW,
  dragging: leftDragging,
  startResize: startLeftResize,
} = useDragWidth({
  key: "gws.docs.leftW",
  fallback: Math.round(window.innerWidth * 0.21),
  min: 200,
  max: () => (splitEl.value?.clientWidth || window.innerWidth) - 360,
});
/** 折叠时只有「窄条 + 阅读区」两列，展开时中间多一列拖拽手柄。 */
const splitCols = computed(() =>
  listCollapsed.value ? "22px 1fr" : `${leftW.value}px 8px 1fr`,
);

// ── 高度：两栏都填到窗口底部（底部不留空），量法见 `lib/paneHeight` ──
const splitEl = ref<HTMLElement | null>(null);
const { height: paneHeight, measure } = usePaneHeight(splitEl, { min: 380, reserve: 40 });
onMounted(async () => {
  await nextTick();
  measure();
});
// 从「本地笔记」切回来时，文档区的可见高度可能变了
watch(mode, async () => {
  await nextTick();
  measure();
});

function statusType(merged: boolean): "default" | "success" {
  return merged ? "default" : "success";
}
</script>

<template>
  <div class="page">
    <div class="head">
      <div class="head-left">
        <h2 class="title">文档</h2>
        <NRadioGroup v-model:value="mode" size="small">
          <NRadioButton value="docs">需求文档</NRadioButton>
          <NRadioButton value="notes">本地笔记</NRadioButton>
        </NRadioGroup>
      </div>
      <div v-if="mode === 'docs'" class="tools">
        <NInput
          v-model:value="q"
          size="small"
          clearable
          placeholder="筛选分类 / 需求…"
          class="search"
          :input-props="NO_AUTO"
        />
        <NButton size="small" @click="load">刷新</NButton>
        <NButton size="small" type="primary" :loading="syncing" @click="syncFromRemote">
          同步最新文档
        </NButton>
        <NButton size="small" @click="openInFinder(`${app.hub?.root}/repos/${docName}`)">
          打开文档库
        </NButton>
      </div>
    </div>

    <template v-if="mode === 'docs'">
    <NAlert v-if="err" type="warning" :bordered="false" class="mb">
      <div>{{ err }}</div>
      <div class="alert-actions">
        <NButton size="tiny" text type="primary" @click="ensureLibrary">拉取文档库</NButton>
      </div>
    </NAlert>

    <p class="muted small mb">
      <strong>已上线</strong>（绿色）的是已并入主干的历史文档，是背景资料，<strong>不要修改</strong>；
      新文档写在当前需求的 <code>ws/&lt;分支&gt;/&lt;文档库&gt;/</code> 里。
    </p>

    <div
      ref="splitEl"
      class="split"
      :class="{ collapsed: listCollapsed }"
      :style="{
        height: paneHeight ? `${paneHeight}px` : undefined,
        gridTemplateColumns: splitCols,
      }"
    >
      <!-- ── 左：分类 → 期次 → 文档，一棵树（两级懒加载，默认全折叠） ── -->
      <div v-if="!listCollapsed" class="list">
        <div class="list-head">
          <span class="muted small">{{ shownFamilies.length }} 个需求分类</span>
          <span class="spacer" />
          <button class="foldbtn" title="收起文档列表（专心看文档）" @click="listCollapsed = true">
            «
          </button>
        </div>
        <NTree
          v-if="treeData.length"
          :data="treeData"
          :selectable="false"
          :expand-on-click="true"
          block-line
          :on-load="onLoadNode"
          :render-label="renderLabel"
          :node-props="nodeProps"
        />
        <p v-else-if="!loading" class="muted pad">
          {{ q ? "没有匹配的分类" : "文档库还没有内容。新建需求时会自动建期次目录。" }}
        </p>
      </div>
      <!-- 折叠后只留一条窄栏，点一下展开 -->
      <button
        v-else
        class="foldstrip"
        title="展开文档列表"
        @click="listCollapsed = false"
      >
        »
      </button>

      <!-- 拖拽手柄：拉住调左栏宽度 -->
      <div
        v-if="!listCollapsed"
        class="vdrag"
        :class="{ dragging: leftDragging }"
        title="拖动调节宽度"
        @mousedown="startLeftResize"
      ></div>

      <!-- ── 右：标签页 + 元信息一行 + 阅读器 ── -->
      <div class="reader-pane">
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

        <div v-if="activeTab" class="metabar">
          <span class="dot" :class="activeMeta?.merged ? 'done' : 'dev'">●</span>
          <span class="meta-name">{{ activeMeta?.family ?? activeTab.family }}</span>
          <NTag size="tiny" :bordered="false" :type="statusType(!!activeMeta?.merged)">
            {{ activeMeta?.merged ? "已上线" : "开发中" }}
          </NTag>
          <span class="muted small">{{ activeMeta?.date }}</span>
          <code class="mono small meta-branch">{{ activeTab.branch }}</code>
          <NTag v-if="activeWhere" size="tiny" :bordered="false" class="where">
            来自{{ activeWhere }}
          </NTag>
          <div class="spacer" />
          <NPopover trigger="click" placement="bottom-end">
            <template #trigger>
              <NButton size="tiny" secondary>详情</NButton>
            </template>
            <div class="meta-pop">
              <div class="kv"><span class="k">需求名</span><span>{{ activeMeta?.name ?? activeTab.name }}</span></div>
              <div class="kv"><span class="k">分支</span><span class="mono small">{{ activeTab.branch }}</span></div>
              <div class="kv"><span class="k">日期</span><span>{{ activeMeta?.date }}</span></div>
              <div class="kv">
                <span class="k">状态</span>
                <span>{{ activeMeta?.merged ? "已上线（已并入主干）" : "开发中（还没并主干）" }}</span>
              </div>
              <div v-if="activeMeta?.summary" class="kv">
                <span class="k">说明</span><span>{{ activeMeta.summary }}</span>
              </div>
              <div v-if="activeMeta?.repos.length" class="kv">
                <span class="k">涉及模块</span>
                <span class="mono small">{{ activeMeta.repos.join("、") }}</span>
              </div>
              <div v-if="activeWhere" class="kv">
                <span class="k">内容来自</span><span>{{ activeWhere }}</span>
              </div>
              <div class="pop-acts">
                <NButton size="tiny" secondary @click="copy(activeTab.dir, '目录')">复制目录</NButton>
                <NButton size="tiny" secondary @click="browseTab">浏览文件（差异/历史）</NButton>
              </div>
            </div>
          </NPopover>
          <NButton size="tiny" secondary @click="openInFinder(activeTab.dir)">打开目录</NButton>
          <EditorButton size="tiny" :path="activeTab.dir" />
        </div>

        <div class="reader-body">
          <template v-if="tabs.length">
            <!-- 每个标签一个阅读器：挂载后内容缓存在里面，切回来不用重读、滚动位置也在。
                 只有**当前可见**的那个响应 Cmd/Ctrl+F（`active`）。 -->
            <DocReader
              v-for="t in tabs"
              v-show="t.abs === active"
              :key="t.abs"
              :dir="t.dir"
              :file="fileOf(t)"
              :active="t.abs === active"
              :live="liveTab(t)"
              @navigate="(rel: string) => onNavigate(rel, t)"
            />
          </template>
          <NEmpty v-else description="左边展开一个需求，点一份文档" class="pad" />
        </div>
      </div>
    </div>
    </template>

    <!-- 本地笔记：普通文件夹树 + 同一套多标签阅读器 -->
    <NotesPane v-else />

    <!-- 文档文件行右键：用指定编辑器打开 -->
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

    <NModal
      v-if="browse"
      :show="true"
      @update:show="(v: boolean) => !v && (browse = null)"
      preset="card"
      :title="`浏览文件 · ${browse.label}`"
      style="width: 92vw; height: 88vh"
      @close="browse = null"
    >
      <FileBrowser :dir="browse.dir" :repo="browse.repo" :label="browse.label" default-mode="tree" />
    </NModal>
  </div>
</template>

<style scoped>
.page {
  padding: 20px 24px 40px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.head-left {
  display: flex;
  align-items: center;
  gap: 12px;
}
.title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.tools {
  display: flex;
  align-items: center;
  gap: 8px;
}
.search {
  width: 220px;
}
.mb {
  margin-bottom: 10px;
}
.muted {
  color: #888;
  font-size: 12px;
}
.small {
  font-size: 12px;
}
.pad {
  padding: 16px;
}

/* 两栏（展开时中间多一列拖拽手柄）：左树 / 右标签+阅读器。
   高度由 `measure()` 实测（底部不留空）；列宽由 `useDragWidth` 内联给出。 */
.split {
  display: grid;
  align-items: stretch;
  min-height: 380px;
}
.split.collapsed {
  grid-template-columns: 22px 1fr;
}
/* 拖拽手柄：透明，悬停/拖动时显一条线 */
.vdrag {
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
  border-radius: 1px;
  background: transparent;
}
.vdrag:hover::before,
.vdrag.dragging::before {
  background: #2563eb;
}
/* 折叠后的窄条：整条可点，垂直居中一个 » */
.foldstrip {
  width: 22px;
  padding: 0;
  border: 1px solid var(--xg-border);
  border-radius: 6px;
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
.list {
  border: 1px solid var(--xg-border);
  border-radius: 6px;
  overflow: auto;
  min-height: 0;
}
.list-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px 4px 10px;
  border-bottom: 1px solid var(--xg-border);
  position: sticky;
  top: 0;
  background: var(--sider-bg, #fff);
  z-index: 1;
}

/* 行内的名字区域：占满剩余宽度，太长就省略号 —— 不能把右侧的「已上线 + 日期」挤换行 */
:deep(.n-tree-node-content__text) {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
/* 树里的文件：可点，已打开的加粗（跟标签页呼应） */
:deep(.file-link) {
  color: #2563eb;
  cursor: pointer;
}
:deep(.file-link:hover) {
  text-decoration: underline;
}
:deep(.file-link.is-open) {
  font-weight: 600;
}
/* 期次行右侧：状态 + 日期。
   **不参与压缩、不换行**（实测反馈：左栏窄的时候「已上线」会被挤成两行）；
   名字区域负责吃掉剩余宽度并在太长时省略。日期用等宽数字，排起来齐。 */
:deep(.per-meta) {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  white-space: nowrap;
  margin-left: 6px;
}
:deep(.per-tag) {
  flex: none;
  white-space: nowrap;
  font-size: 11px;
  line-height: 18px;
  padding: 0 5px;
  border-radius: 3px;
}
/* **已上线 = 绿色**（实测反馈：原来灰/白不好认）；开发中用琥珀色 */
:deep(.per-tag.done) {
  color: #18a058;
  background: rgba(24, 160, 88, 0.12);
}
:deep(.per-tag.dev) {
  color: #b45309;
  background: rgba(217, 119, 6, 0.12);
}
:deep(.per-date) {
  flex: none;
  white-space: nowrap;
  color: #999;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
:deep(.dot) {
  margin-right: 2px;
}
:deep(.dot.done) {
  color: #18a058;
}
:deep(.dot.dev) {
  color: #d97706;
}

/* ── 右侧 ── */
.reader-pane {
  border: 1px solid var(--xg-border);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
/* 元信息：**一行**（状态 / 分类 / 日期 / 分支 / 来源），不占阅读高度 */
.metabar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--xg-border);
  flex: none;
  overflow: hidden;
  white-space: nowrap;
}
.meta-name {
  font-weight: 600;
  font-size: 13px;
}
.meta-branch {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 32ch;
}
.metabar .dot.done {
  color: #18a058;
}
.metabar .dot.dev {
  color: #d97706;
}
.metabar .where {
  flex: none;
}
.spacer {
  flex: 1;
}
.meta-pop {
  max-width: 380px;
}
.meta-pop .kv {
  display: grid;
  grid-template-columns: 5em 1fr;
  gap: 8px;
  padding: 3px 0;
  font-size: 13px;
}
.meta-pop .k {
  color: #888;
}
.pop-acts {
  display: flex;
  gap: 6px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--xg-border);
}
/* 阅读器容器：给它剩余高度，内部自己滚 */
.reader-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>