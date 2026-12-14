<script setup lang="ts">
//! 「本地笔记」模式：左侧是**普通文件夹树**，右侧仍是多标签阅读器。
//!
//! # 为什么不是一个分类节点
//!
//! 第一版把笔记塞进「文档」页的分类树里（伪分类），查看顺手但**没法管理**：
//! 重命名/删除/建文件夹没有地方挂，笔记一多还挤占真实分类（实测反馈）。
//! 现在跟需求文档用顶部分段切换分开：分类树完全不受影响，笔记这边按
//! 资源管理器的方式管（建文件夹/文件、改名、删除、打开目录、复制路径）。
//! **没有「新建笔记」这种特殊入口**：新文件夹就是普通文件夹，不生成 README；
//! 往里面写什么由人/AI 决定。
//!
//! # 数据在哪
//!
//! `<hub>/notes/`，普通目录、不进 git。所有增删改都走 core::notes 的命令：
//! 父目录必须在 notes 根内（解掉 `..` 与符号链接），删除后还要校验目标真的消失。
//!
//! # 阅读
//!
//! 和需求文档完全共用 `DocTabs` + `DocReader`：多标签、可关、可拖、`Cmd/Ctrl+F`、
//! Markdown/Mermaid/图片都一致；本地文件全部 `live`（AI 边写边看）。

import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  NAlert,
  NButton,
  NDropdown,
  NEmpty,
  NInput,
  NModal,
  NSelect,
  NSpin,
  NTree,
  useMessage,
} from "naive-ui";
import type { DropdownOption, TreeOption } from "naive-ui";

import * as api from "../bridge";
import { openInFinder } from "../bridge";
import { useCopy } from "../lib/copy";
import { usableEditors, CUSTOM_ID } from "../lib/editors";
import { editorByMenuKey, editorSubmenu } from "../lib/notesEditorMenu";
import { dropLeft, dropRight, keepOnly } from "../lib/docTabs";
import { useDragWidth } from "../lib/dragWidth";
import { joinAbs } from "../lib/docTree";
import { walkDocTree } from "../lib/docWalk";
import { sortDocNodes, type SortMode } from "../lib/docSort";
import { NO_AUTO } from "../lib/inputs";
import { usePaneHeight } from "../lib/paneHeight";
import { useAppStore } from "../stores/app";
import type { DocFile, DocNode } from "../types";
import DocReader from "./DocReader.vue";
import DocTabs, { type TabItem } from "./DocTabs.vue";

const msg = useMessage();
const copy = useCopy();
const app = useAppStore();
const editors = computed(() => usableEditors(app.editors));

const paneRef = ref<HTMLElement | null>(null);
const { height: paneHeight, measure } = usePaneHeight(paneRef, { min: 360, reserve: 40 });
const {
  width: leftW,
  dragging: leftDragging,
  startResize: startLeftResize,
} = useDragWidth({
  key: "gws.notes.leftW",
  fallback: 280,
  min: 200,
  max: () => (paneRef.value?.clientWidth || window.innerWidth) - 320,
});

const rootPath = ref("");
const nodes = ref<DocNode[]>([]);
/** 按文件名过滤（清空即恢复整棵树）。 */
const q = ref("");
const findRef = ref<InstanceType<typeof NInput> | null>(null);
/** 左侧面板临时折叠（跟「文档」页一样，专心看文档时用）。 */
const sideCollapsed = ref(false);
/** 排序：默认 / 名称 / 修改时间，升降序。 */
const sortMode = ref<SortMode>("default");
const sortOptions = [
  { label: "默认", value: "default" },
  { label: "名称 ↑", value: "name-asc" },
  { label: "名称 ↓", value: "name-desc" },
  { label: "修改时间（新→旧）", value: "time-desc" },
  { label: "修改时间（旧→新）", value: "time-asc" },
];
/** 内部剪贴板（复制/剪切后用 ⌘V 或右键「粘贴」）。 */
const clip = ref<{ paths: string[]; cut: boolean } | null>(null);

// ── 「移动到…」弹窗：树形选文件夹（默认折叠，逐层展开） ──────────────
const movePaths = ref<string[] | null>(null);
const moveStep = ref<"pick" | "confirm">("pick");
const moveTarget = ref("");
const moveExpanded = ref<Array<string | number>>([]);
const loading = ref(true);
const err = ref("");
const expanded = ref<Array<string | number>>([]);
/**
 * 多选：Ctrl/⌘ + 点选（实测反馈：不用复选框，像资源管理器一样）。
 * 选中的项可以「批量删除」，也可以拖到某个文件夹里移动。
 */
const selected = ref(new Set<string>());
/** Shift 连选的起点（最近一次普通/Ctrl 点选的那一项）。 */
const anchor = ref<string | null>(null);
/** 拖拽时指针下的目标文件夹（高亮用）。 */
const dragTarget = ref<string | null>(null);
let drag: { x: number; y: number; paths: string[] } | null = null;
let dragging = false;
let lastPoint: { x: number; y: number } | null = null;
/** 拖拽结束后浏览器补的 click 要吃掉（否则会顺手打开文件/收起文件夹）。 */
let suppressClick = false;
/** 上次普通按下（判双击用）：单击只选中，双击才打开/展开（像访达）。 */
let lastClick: { key: string; at: number } | null = null;
const DOUBLE_MS = 350;
/** 按在多选项里的某一项上：先别收窄，等松手（没拖动）再收窄成这一项。 */
let pendingSelect: string | null = null;
/** 再次按已选中的唯一一项：松手（没拖动）时取消选中。 */
let pendingDeselect: string | null = null;
/** 这一下是双击里的第二下：click 时打开/展开。 */
let dblClickKey: string | null = null;

/** 批量操作的目标：父目录和子项都选中时只留父目录（子项会一起删/移）。 */
/** 弹窗里显示「当前在哪个目录」：相对 notes 根，便于确认位置。 */
function showDir(target: string): string {
  if (!target || target === rootPath.value) return "notes/（根目录）";
  const rel = relOf(target);
  return `notes/${rel ? `${rel}/` : ""}`;
}

function selTargets(): string[] {
  const picked = [...selected.value];
  return picked.filter((abs) => !picked.some((other) => other !== abs && isUnder(abs, other)));
}

function toggleSel(key: string) {
  const next = new Set(selected.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selected.value = next;
}

// ── 标签页（跟文档页同一套交互） ──────────────────────────────────────
interface NoteTab {
  abs: string;
  rel: string;
  name: string;
}
const tabs = ref<NoteTab[]>([]);
const active = ref<string | null>(null);
const activeTab = computed(() => tabs.value.find((t) => t.abs === active.value) ?? null);
const openSet = computed(() => new Set(tabs.value.map((t) => t.abs)));
const tabItems = computed<TabItem[]>(() => tabs.value.map((t) => ({ id: t.abs, label: t.name })));

// ── 路径小工具（Windows 上是 `\`，不能只认 `/`） ───────────────────────
function dirOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
}
function baseOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}
function isUnder(p: string, base: string): boolean {
  return p === base || p.startsWith(base + "/") || p.startsWith(base + "\\");
}
function relOf(abs: string): string {
  if (isUnder(abs, rootPath.value) && abs !== rootPath.value) {
    return abs.slice(rootPath.value.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
  }
  return baseOf(abs);
}

// ── 树 ────────────────────────────────────────────────────────────────
const dirSet = computed(() => {
  const set = new Set<string>();
  const visit = (list: DocNode[]) => {
    for (const n of list) {
      if (n.dir) {
        set.add(n.abs);
        visit(n.children ?? []);
      }
    }
  };
  visit(nodes.value);
  return set;
});
const fileSet = computed(() => {
  const set = new Set<string>();
  const visit = (list: DocNode[]) =>
    list.forEach((n) => (n.dir ? visit(n.children ?? []) : set.add(n.abs)));
  visit(nodes.value);
  return set;
});

/** 按名字过滤：保留命中项及其祖先目录；目录名命中则整棵子树保留。 */
function filterTree(list: DocNode[], needle: string): DocNode[] {
  const out: DocNode[] = [];
  for (const n of list) {
    if (!n.dir) {
      if (n.name.toLowerCase().includes(needle)) out.push(n);
      continue;
    }
    if (n.name.toLowerCase().includes(needle)) {
      out.push(n);
    } else {
      const kids = filterTree(n.children ?? [], needle);
      if (kids.length) out.push({ ...n, children: kids });
    }
  }
  return out;
}

const filtering = computed(() => q.value.trim().length > 0);
const filteredNodes = computed(() => {
  const needle = q.value.trim().toLowerCase();
  return needle ? filterTree(nodes.value, needle) : nodes.value;
});

/** 过滤时把命中的目录都展开，否则结果藏在折叠的目录里看不见。 */
function collectDirs(list: DocNode[], out: string[]) {
  for (const n of list) {
    if (!n.dir) continue;
    out.push(n.abs);
    collectDirs(n.children ?? [], out);
  }
}
const filterExpanded = computed(() => {
  const out: string[] = [];
  collectDirs(filteredNodes.value, out);
  return out;
});
// 过滤掉的项目不该还处于选中状态（否则删除按钮会删到看不见的文件）
watch(q, () => {
  selected.value = new Set();
});

function toOptions(list: DocNode[]): TreeOption[] {
  return list.map((n) => ({
    key: n.abs,
    label: n.name,
    // ⚠️ **空文件夹必须是叶子**：treemate 把「没有 children 又不是叶子」当成
    // 待异步加载，会一直转圈（需求文档树踩过同一个坑）。
    isLeaf: !n.dir || !n.children?.length,
    children: n.dir && n.children?.length ? toOptions(n.children) : undefined,
  }));
}
const treeData = computed(() =>
  toOptions(
    sortMode.value === "default"
      ? filteredNodes.value
      : sortDocNodes(filteredNodes.value, sortMode.value),
  ),
);

/** 文件夹图标；文件是可点的蓝字（已打开的加粗，跟标签页呼应）。 */
function renderLabel({ option }: { option: TreeOption }) {
  const key = String(option.key);
  const isDir = dirSet.value.has(key);
  const sel = selected.value.has(key);
  return h(
    "span",
    {
      class: [
        isDir ? "folder-node" : "file-link",
        sel ? "is-selected" : "",
        !isDir && openSet.value.has(key) ? "is-open" : "",
      ],
      onClick: () => onLabelClick(key, isDir),
    },
    isDir ? ["📁 ", String(option.label)] : String(option.label),
  );
}

/**
 * 点名字：Ctrl/⌘ 多选；普通点文件打开、点文件夹展开（并清掉多选）。
 * 展开不再交给 NTree 的 `expand-on-click` —— 否则 Ctrl 点文件夹也会展开。
 */
function onLabelClick(key: string, isDir: boolean) {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  // 选中/取消都发生在 mousedown（见 `onRowDown`）；click 只负责双击的打开/展开
  if (dblClickKey === key) {
    dblClickKey = null;
    if (isDir) toggleExpand(key);
    else openAbs(key);
  }
}

/** 树上当前可见的节点顺序（含展开目录的子项）—— Shift 连选按这个顺序。 */
const flatKeys = computed(() => {
  const out: string[] = [];
  const exp = new Set(expanded.value.map(String));
  const visit = (list: DocNode[]) => {
    for (const n of list) {
      out.push(n.abs);
      if (n.dir && exp.has(n.abs)) visit(n.children ?? []);
    }
  };
  visit(nodes.value);
  return out;
});

function toggleExpand(key: string) {
  const set = new Set(expanded.value.map(String));
  if (set.has(key)) set.delete(key);
  else set.add(key);
  expanded.value = [...set];
}

/** 右键菜单挂在每一行上（NTree 的 `nodeProps`）。 */
function nodeProps({ option }: { option: TreeOption }) {
  const abs = String(option.key);
  const isDir = dirSet.value.has(abs);
  return {
    // 拖拽时靠 `elementFromPoint` 找回目标行（不依赖布局坐标）
    "data-note-key": abs,
    "data-note-dir": isDir ? "1" : "0",
    class: [
      selected.value.has(abs) ? "row-sel" : "",
      dragTarget.value === abs ? "row-drop" : "",
    ],
    onContextmenu: (e: MouseEvent) => {
      e.preventDefault();
      menu.value = { abs, isDir, x: e.clientX, y: e.clientY };
    },
    onMousedown: (e: MouseEvent) => onRowDown(e, abs),
  };
}

/**
 * 按下某一行：**左键或右键按下就改选中项**（实测反馈：按下去就应该把已选的
 * 换成当前这一项）。多选仍靠 Ctrl/⌘、Shift。
 */
function onRowDown(e: MouseEvent, abs: string) {
  if (e.button !== 0 && e.button !== 2) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest("[data-switcher]")) return; // 展开箭头不改选中

  const startDrag = () => {
    drag = selected.value.has(abs)
      ? { x: e.clientX, y: e.clientY, paths: selTargets() }
      : { x: e.clientX, y: e.clientY, paths: [abs] };
  };

  if (e.button === 2) {
    // 右键：不在选中项里就改成当前项；已经是多选的一员时**保留整组**
    // （这样右键菜单里的「删除（N）」才能一次删掉多份）
    lastClick = null;
    dblClickKey = null;
    pendingSelect = pendingDeselect = null;
    if (!selected.value.has(abs)) selected.value = new Set([abs]);
    anchor.value = abs;
    return;
  }

  // Shift 连选
  if (e.shiftKey) {
    lastClick = null;
    dblClickKey = null;
    pendingSelect = pendingDeselect = null;
    const flat = flatKeys.value;
    const from = anchor.value ? flat.indexOf(anchor.value) : -1;
    const to = flat.indexOf(abs);
    if (from >= 0 && to >= 0) {
      const [lo, hi] = from < to ? [from, to] : [to, from];
      selected.value = new Set(flat.slice(lo, hi + 1));
      startDrag();
    }
    return;
  }

  // Ctrl / ⌘ 切换
  if (e.metaKey || e.ctrlKey) {
    lastClick = null;
    dblClickKey = null;
    pendingSelect = pendingDeselect = null;
    anchor.value = abs;
    toggleSel(abs);
    startDrag();
    return;
  }

  // 左键普通按下
  const now = Date.now();
  const double = lastClick?.key === abs && now - lastClick.at < DOUBLE_MS;
  pendingSelect = pendingDeselect = null;
  if (double) {
    dblClickKey = abs;
    lastClick = null;
    selected.value = new Set([abs]);
    anchor.value = abs;
    drag = { x: e.clientX, y: e.clientY, paths: [abs] };
    return;
  }
  lastClick = { key: abs, at: now };
  dblClickKey = null;

  if (selected.value.size > 1 && selected.value.has(abs)) {
    // 多选里的一项：按住可能是要拖多份；松手没拖再收窄
    pendingSelect = abs;
  } else if (selected.value.size === 1 && selected.value.has(abs)) {
    // 已选中的唯一一项：松手没拖就取消选中
    pendingDeselect = abs;
  } else {
    selected.value = new Set([abs]);
  }
  anchor.value = abs;
  startDrag();
}

function onRowMove(e: MouseEvent) {
  if (!drag) return;
  if (!dragging) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    dragging = true;
    document.body.classList.add("note-dragging");
  }
  lastPoint = { x: e.clientX, y: e.clientY };
  const under = (
    document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null }
  ).elementFromPoint?.(e.clientX, e.clientY);
  const row = under?.closest?.("[data-note-key]") as HTMLElement | null;
  const key = row?.getAttribute("data-note-key") ?? null;
  const isDir = row?.getAttribute("data-note-dir") === "1";
  dragTarget.value =
    key && isDir && !drag.paths.some((p) => isUnder(key, p)) ? key : null;
}

function onRowUp() {
  const d = drag;
  const wasDragging = dragging;
  let to = dragTarget.value;
  // 松手在树区域的空白处（不在任何行上）→ 移动到根目录
  if (!to && d && lastPoint) {
    const under = (
      document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null }
    ).elementFromPoint?.(lastPoint.x, lastPoint.y);
    const row = under?.closest?.("[data-note-key]");
    if (!row && under?.closest?.(".note-list")) to = rootPath.value;
  }
  lastPoint = null;
  drag = null;
  dragging = false;
  dragTarget.value = null;
  document.body.classList.remove("note-dragging");

  // 只按下、没拖动：把「多选收窄」或「再次点击取消」补上
  if (!wasDragging) {
    if (pendingSelect) {
      selected.value = new Set([pendingSelect]);
      anchor.value = pendingSelect;
    } else if (pendingDeselect) {
      selected.value = new Set();
    }
  }
  pendingSelect = pendingDeselect = null;

  if (!d) return;
  if (wasDragging) {
    suppressClick = true;
    if (to) void moveInto(d.paths, to);
  }
}

/** 快捷键（焦点在输入框/弹窗里时不抢）：F2/Enter 改名、⌘⌫ 删除、⌘N 新建、⌘C/X/V。 */
function onKeyDown(e: KeyboardEvent) {
  const t = e.target instanceof Element ? e.target : null;
  if (t?.closest("input, textarea, [contenteditable='true'], .n-modal, .n-dropdown")) return;
  const meta = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const one = [...selected.value];

  if (meta && key === "c" && one.length) {
    e.preventDefault();
    copySelection(false);
    return;
  }
  if (meta && key === "x" && one.length) {
    e.preventDefault();
    copySelection(true);
    return;
  }
  if (meta && key === "v" && clip.value) {
    e.preventDefault();
    void pasteTo(pasteTarget());
    return;
  }
  if (meta && key === "n") {
    e.preventDefault();
    ask("mkdir", rootPath.value);
    return;
  }
  // 没有打开文档时 ⌘F 聚焦树搜索；打开着文件时留给阅读器的文档内查找
  if (meta && key === "f" && !activeTab.value) {
    e.preventDefault();
    findRef.value?.focus();
    return;
  }
  if ((e.key === "F2" || e.key === "Enter") && one.length === 1) {
    e.preventDefault();
    ask("rename", one[0]);
    return;
  }
  if (meta && (e.key === "Backspace" || e.key === "Delete") && one.length) {
    e.preventDefault();
    if (one.length > 1) ask("batch");
    else ask("delete", one[0]);
  }
}

/** 从访达拖文件进来：复制到指针下的文件夹（不在文件夹上就放根目录）。 */
let unlistenDrop: (() => void) | null = null;
async function setupDrop() {
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    unlistenDrop = await getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload as unknown as {
        type: string;
        paths?: string[];
        position?: { x: number; y: number };
      };
      if (p.type !== "drop" || !p.paths?.length) return;
      const dpr = window.devicePixelRatio || 1;
      const pos = p.position;
      const el = pos ? document.elementFromPoint(pos.x / dpr, pos.y / dpr) : null;
      const row = el?.closest?.("[data-note-key]") as HTMLElement | null;
      const key = row?.getAttribute("data-note-key");
      const target =
        key && row?.getAttribute("data-note-dir") === "1" ? key : rootPath.value;
      void api
        .notesImport(p.paths, target)
        .then(async (imported) => {
          await reload();
          msg.success(`已导入 ${imported.length} 项`);
        })
        .catch((err) => msg.error(api.errText(err)));
    });
  } catch {
    // 浏览器预览里没有 Tauri，忽略即可
  }
}

/** 点空白/界面其他位置：取消选中（工具栏、输入框、弹层除外）。 */
function onDocDown(e: MouseEvent) {
  // `target` 可能是 document（测试里直接 dispatch / 真实点空白也最终冒泡到 document）
  const t = e.target instanceof Element ? e.target : null;
  if (
    t?.closest(
      "[data-note-key], button, input, textarea, select, [contenteditable='true'], .n-dropdown, .n-modal",
    )
  )
    return;
  if (selected.value.size) selected.value = new Set();
}

function copySelection(cut: boolean) {
  const paths = selTargets();
  if (!paths.length) return;
  clip.value = { paths, cut };
  msg.success(cut ? "已剪切" : "已复制");
}

/** 粘贴目标：选中的唯一文件夹；否则根目录。 */
function pasteTarget(): string {
  const one = [...selected.value];
  return one.length === 1 && dirSet.value.has(one[0]) ? one[0] : rootPath.value;
}

async function pasteTo(target: string) {
  const c = clip.value;
  if (!c) return;
  try {
    if (c.cut) {
      const moved = await api.notesMove(c.paths, target);
      for (const m of moved) retarget(m.from, m.to);
      clip.value = null;
    } else {
      await api.notesCopy(c.paths, target);
    }
    selected.value = new Set();
    await reload();
    msg.success(c.cut ? `已移动 ${c.paths.length} 项` : `已粘贴 ${c.paths.length} 项`);
  } catch (e) {
    msg.error(api.errText(e));
  }
}

/** 拖动移动：后端整批校验后再动；成功后把标签/展开路径换到新位置。 */
async function moveInto(paths: string[], target: string) {
  try {
    const moved = await api.notesMove(paths, target);
    for (const m of moved) retarget(m.from, m.to);
    selected.value = new Set();
    await reload();
    msg.success(moved.length ? `已移动 ${moved.length} 项` : "已经在目标文件夹里");
  } catch (e) {
    msg.error(api.errText(e));
  }
}

// ── 右键菜单 ──────────────────────────────────────────────────────────
const menu = ref<{
  abs: string;
  isDir: boolean;
  /** 右键点在树的空白处（不是某一行）：菜单针对根目录 */
  blank?: boolean;
  x: number;
  y: number;
} | null>(null);
function editorMenuItems(multi: boolean) {
  return editorSubmenu(editors.value, multi);
}

/** 移动目标是否合法：不能是自身/自身子目录；根目录永远合法。 */
function moveTargetValid(): boolean {
  const t = moveTarget.value;
  const paths = movePaths.value ?? [];
  return !!t && !paths.some((p) => isUnder(t, p));
}

/** 「移动到…」的树：根目录 + 所有文件夹（默认全折叠，一层层展开）。 */
const moveTree = computed<TreeOption[]>(() => {
  const paths = movePaths.value ?? [];
  const dirOptions = (list: DocNode[]): TreeOption[] =>
    list
      .filter((n) => n.dir)
      .map((n) => {
        const kids = dirOptions(n.children ?? []);
        return {
          key: n.abs,
          label: n.name,
          // 自身和它的子目录不能作为目标
          disabled: paths.some((p) => isUnder(n.abs, p)),
          isLeaf: kids.length === 0,
          children: kids.length ? kids : undefined,
        };
      });
  const kids = dirOptions(nodes.value);
  return [
    {
      key: rootPath.value,
      label: "根目录（notes/）",
      isLeaf: kids.length === 0,
      children: kids.length ? kids : undefined,
    },
  ];
});

function openMoveDialog(paths: string[]) {
  if (!paths.length) return;
  movePaths.value = paths;
  moveStep.value = "pick";
  moveTarget.value = rootPath.value;
  moveExpanded.value = [];
}

function closeMove() {
  movePaths.value = null;
}

/** 弹窗「取消」：确认步骤只是退回选择，不关整个弹窗。 */
function moveCancel() {
  if (moveStep.value === "confirm") {
    moveStep.value = "pick";
    return false;
  }
  closeMove();
  return true;
}

async function movePositive() {
  if (moveStep.value === "pick") {
    if (!moveTargetValid()) return false;
    moveStep.value = "confirm";
    return false; // 保持弹窗，切到确认步骤
  }
  const paths = movePaths.value ?? [];
  const target = moveTarget.value;
  closeMove();
  await moveInto(paths, target);
  return true;
}

const menuOptions = computed(() => {
  const m = menu.value;
  if (!m) return [];
  if (m.blank) {
    return [
      { label: "新建文件", key: "newfile" },
      { label: "新建文件夹", key: "newdir" },
      { label: "粘贴", key: "pasteroot", disabled: !clip.value },
    ] as DropdownOption[];
  }
  // 多选时只允许「删除（N）/ 取消选中」，单行语义的操作一律置灰
  const multi = selected.value.size > 1;
  return [
    ...(m.isDir
      ? [
          { label: "新建文件", key: "newfile", disabled: multi },
          { label: "新建文件夹", key: "newdir", disabled: multi },
        ]
      : [{ label: "打开", key: "openfile", disabled: multi }]),
    ...editorMenuItems(multi),
    ...(selected.value.size
      ? [
          { label: `复制${multi ? `（${selTargets().length}）` : ""}`, key: "clipcopy" },
          { label: `剪切${multi ? `（${selTargets().length}）` : ""}`, key: "clipcut" },
        ]
      : []),
    {
      label: `移动到…${multi ? `（${selTargets().length}）` : ""}`,
      key: "moveto",
    },
    ...(m.isDir
      ? [{ label: "粘贴", key: "paste", disabled: multi || !clip.value }]
      : []),
    { label: "重命名", key: "rename", disabled: multi },
    {
      label:
        selected.value.has(m.abs) && multi
          ? `删除（${selTargets().length}）`
          : "删除",
      key: "delete",
    },
    ...(selected.value.size
      ? [{ label: "取消选中", key: "deselect" }]
      : []),
    { label: m.isDir ? "打开目录" : "打开所在目录", key: "reveal", disabled: multi },
    { label: "复制路径", key: "copypath", disabled: multi },
  ] as DropdownOption[];
});

/** 树区域空白处右键：新建文件/文件夹、粘贴（都针对根目录）。 */
function onListContextMenu(e: MouseEvent) {
  const t = e.target as HTMLElement | null;
  if (
    t?.closest(
      "[data-note-key], button, input, textarea, [contenteditable='true'], .n-select, .n-tree-node-switcher, .n-base-selection",
    )
  )
    return;
  e.preventDefault();
  menu.value = {
    abs: rootPath.value,
    isDir: true,
    blank: true,
    x: e.clientX,
    y: e.clientY,
  };
}

function onMenuSelect(key: string) {
  const m = menu.value;
  menu.value = null;
  if (!m) return;
  const abs = m.abs;
  const isDir = m.isDir;

  const editor = editorByMenuKey(editors.value, key);
  if (editor) {
    void api.openInEditor(
      abs,
      editor.id,
      editor.id === CUSTOM_ID ? editor.command.trim() : "",
    );
    return;
  }
  if (key === "openfile") return openAbs(abs);
  if (key === "clipcopy") return copySelection(false);
  if (key === "clipcut") return copySelection(true);
  if (key === "paste") return void pasteTo(abs);
  if (key === "pasteroot") return void pasteTo(rootPath.value);
  if (key === "moveto") {
    return openMoveDialog(selected.value.size ? selTargets() : [abs]);
  }
  if (key === "newfile") return ask("file", abs);
  if (key === "newdir") return ask("mkdir", abs);
  if (key === "rename") return ask("rename", abs);
  if (key === "delete")
    return selected.value.has(abs) && selected.value.size > 1
      ? ask("batch")
      : ask("delete", abs);
  if (key === "deselect") {
    selected.value = new Set();
    return;
  }
  if (key === "reveal") return void openInFinder(isDir ? abs : dirOf(abs));
  if (key === "copypath") return void copy(abs, "路径");
}

// ── 增删改的弹窗 ──────────────────────────────────────────────────────
type EditKind = "file" | "mkdir" | "rename" | "delete" | "batch";
interface EditState {
  kind: EditKind;
  /** 新建时的父目录 / 改删时的目标 */
  target: string;
  value: string;
  title: string;
  hint?: string;
  placeholder: string;
  positive: string;
  danger?: boolean;
}
const edit = ref<EditState | null>(null);
const busy = ref(false);

function ask(kind: EditKind, target = "") {
  if (kind === "batch")
    edit.value = {
      kind,
      target: "",
      value: "",
      title: `删除选中的 ${selTargets().length} 项？`,
      hint: "会移到系统回收站（访达的废纸篓），需要时可以在那里恢复。",
      placeholder: "",
      positive: "删除",
      danger: true,
    };
  else if (kind === "mkdir")
    edit.value = {
      kind,
      target,
      value: "",
      title: "新建文件夹",
      hint: `位置：${showDir(target)}`,
      placeholder: "文件夹名",
      positive: "创建",
    };
  else if (kind === "file")
    edit.value = {
      kind,
      target,
      value: "",
      title: "新建文件",
      hint: `位置：${showDir(target)}`,
      placeholder: "文件名（必须带后缀，如 记录.md）",
      positive: "创建",
    };
  else if (kind === "rename")
    edit.value = {
      kind,
      target,
      value: baseOf(target),
      title: `重命名「${baseOf(target)}」`,
      placeholder: "新名字",
      positive: "保存",
    };
  else
    edit.value = {
      kind,
      target,
      value: "",
      title: `删除「${baseOf(target)}」？`,
      hint: "会移到系统回收站（访达的废纸篓），需要时可以在那里恢复。",
      placeholder: "",
      positive: "删除",
      danger: true,
    };
}

/**
 * 弹窗的「确定」。**失败时返回 `false`**：naive 的 dialog 只有拿到 false
 * 才保持打开 —— 名字不合法/重名时直接关掉弹窗，人还得重新点开、重新输入
 * （实测反馈：应该能改个名字接着试）。
 */
async function applyEdit() {
  const e = edit.value;
  if (!e) return false;
  if (e.kind !== "delete" && e.kind !== "batch") {
    const name = e.value.trim();
    if (!name) {
      msg.warning("名字不能为空");
      return false;
    }
    if (e.kind === "file") {
      const dot = name.lastIndexOf(".");
      if (dot <= 0 || dot === name.length - 1) {
        msg.warning("文件名要带后缀，例如 记录.md");
        return false;
      }
    }
  }
  if (busy.value) return false;
  busy.value = true;
  try {
    if (e.kind === "batch") {
      // 父目录和子项都选中时只删父目录（子项会一起删掉）
      const targets = selTargets();
      for (const t of targets) {
        await api.notesDelete(t);
        closeUnder(t);
        dropExpandedUnder(t);
      }
      selected.value = new Set();
      edit.value = null;
      await reload();
      msg.success(`已删除 ${targets.length} 项`);
    } else if (e.kind === "delete") {
      await api.notesDelete(e.target);
      closeUnder(e.target);
      dropExpandedUnder(e.target);
      edit.value = null;
      await reload();
      msg.success("已删除");
    } else if (e.kind === "mkdir") {
      const p = await api.notesMkdir(e.target, e.value.trim());
      edit.value = null;
      await reload();
      expandPaths([e.target, p]);
    } else if (e.kind === "file") {
      const p = await api.notesCreateFile(e.target, e.value.trim());
      edit.value = null;
      await reload();
      expandPaths([e.target]);
      openAbs(p);
    } else {
      const np = await api.notesRename(e.target, e.value.trim());
      retarget(e.target, np);
      edit.value = null;
      await reload();
    }
  } catch (err) {
    msg.error(api.errText(err));
    return false;
  } finally {
    busy.value = false;
  }
  // 新建/改名/删除做完就取消选中：例如在选中的 A 下建了 B，A 不该还亮着
  selected.value = new Set();
  anchor.value = null;
  return true;
}

// ── 标签操作 ──────────────────────────────────────────────────────────
function openAbs(abs: string) {
  const same = tabs.value.find((t) => t.abs === abs);
  if (same) {
    active.value = abs;
    return;
  }
  tabs.value.push({ abs, rel: relOf(abs), name: baseOf(abs) });
  active.value = abs;
}

function closeTab(id: string) {
  const i = tabs.value.findIndex((t) => t.abs === id);
  if (i < 0) return;
  tabs.value.splice(i, 1);
  if (active.value !== id) return;
  active.value = tabs.value[i]?.abs ?? tabs.value[i - 1]?.abs ?? null;
}

/** 关掉 `path` 本身及其下面所有已打开的标签（删除/改名时用）。 */
function closeUnder(path: string) {
  tabs.value = tabs.value.filter((t) => !isUnder(t.abs, path));
  if (!tabs.value.some((t) => t.abs === active.value)) {
    active.value = tabs.value[0]?.abs ?? null;
  }
}

function moveTab({ from, to }: { from: number; to: number }) {
  const moved = tabs.value.splice(from, 1)[0];
  if (moved) tabs.value.splice(to, 0, moved);
}

function closeBatch(kind: "others" | "left" | "right", abs: string) {
  const i = tabs.value.findIndex((t) => t.abs === abs);
  if (i < 0) return;
  if (kind === "others") tabs.value = keepOnly(tabs.value, i);
  else if (kind === "left") tabs.value = dropLeft(tabs.value, i);
  else tabs.value = dropRight(tabs.value, i);
  if (!tabs.value.some((t) => t.abs === active.value)) active.value = abs;
}

/** 改名：已打开的标签、展开状态跟着换到新路径。 */
function retarget(oldPath: string, newPath: string) {
  const shift = (p: string) => newPath + p.slice(oldPath.length);
  tabs.value = tabs.value.map((t) => {
    if (!isUnder(t.abs, oldPath)) return t;
    const abs = shift(t.abs);
    return { abs, rel: relOf(abs), name: baseOf(abs) };
  });
  if (active.value && isUnder(active.value, oldPath)) active.value = shift(active.value);
  expanded.value = expanded.value.map((k) =>
    typeof k === "string" && isUnder(k, oldPath) ? shift(k) : k,
  );
}

function dropExpandedUnder(path: string) {
  expanded.value = expanded.value.filter(
    (k) => !(typeof k === "string" && isUnder(k, path)),
  );
}

function expandPaths(paths: string[]) {
  expanded.value = Array.from(new Set([...expanded.value, ...paths]));
}

/** 阅读器里的相对链接：树里有的就开，没有的交给系统。 */
function onNavigate(rel: string) {
  const abs = joinAbs(rootPath.value, rel);
  if (fileSet.value.has(abs)) openAbs(abs);
  else void api.openPath(abs);
}

function fileOf(t: NoteTab): DocFile {
  return { name: t.name, rel: t.rel, abs: t.abs };
}

// ── 数据 ──────────────────────────────────────────────────────────────
async function reload() {
  loading.value = true;
  err.value = "";
  try {
    if (!rootPath.value) rootPath.value = await api.notesRoot();
    nodes.value = await walkDocTree(rootPath.value);
    // 剪掉已经被删掉的展开 key（留着的才能展开）
    const alive = new Set<string>();
    const visit = (list: DocNode[]) =>
      list.forEach((n) => {
        alive.add(n.abs);
        if (n.dir) visit(n.children ?? []);
      });
    visit(nodes.value);
    expanded.value = expanded.value.filter((k) => typeof k === "string" && alive.has(k));
    selected.value = new Set([...selected.value].filter((k) => alive.has(k)));
  } catch (e) {
    nodes.value = [];
    err.value = api.errText(e);
  } finally {
    loading.value = false;
  }
  await nextTick();
  measure();
}

onMounted(() => {
  document.addEventListener("mousedown", onDocDown);
  document.addEventListener("mousemove", onRowMove);
  document.addEventListener("mouseup", onRowUp);
  document.addEventListener("keydown", onKeyDown);
  void setupDrop();
  void reload();
});

onBeforeUnmount(() => {
  document.removeEventListener("mousedown", onDocDown);
  document.removeEventListener("mousemove", onRowMove);
  document.removeEventListener("mouseup", onRowUp);
  document.removeEventListener("keydown", onKeyDown);
  unlistenDrop?.();
});
</script>

<template>
  <div
    ref="paneRef"
    class="notespane"
    :style="{
      height: paneHeight ? `${paneHeight}px` : undefined,
      gridTemplateColumns: sideCollapsed ? '22px 1fr' : `${leftW}px 8px 1fr`,
    }"
  >
    <!-- 左：普通文件夹树 + 管理按钮 -->
    <div v-if="!sideCollapsed" class="note-list" @contextmenu="onListContextMenu">
      <div class="note-head">
        <span class="muted small">{{ nodes.length }} 项</span>
        <span class="spacer" />
        <button class="foldbtn" title="收起文件列表" @click="sideCollapsed = true">«</button>
      </div>
      <div class="notetools">
        <NButton size="tiny" type="primary" @click="ask('mkdir', rootPath)">新建文件夹</NButton>
        <NButton size="tiny" secondary @click="ask('file', rootPath)">新建文件</NButton>
        <NButton size="tiny" secondary @click="reload">刷新</NButton>
        <NButton size="tiny" secondary @click="openInFinder(rootPath)">打开目录</NButton>
      </div>
      <div class="sortrow">
        <span class="muted small">排序</span>
        <NSelect v-model:value="sortMode" size="tiny" :options="sortOptions" class="sorter" />
      </div>
      <NInput
        ref="findRef"
        v-model:value="q"
        size="small"
        clearable
        placeholder="搜索文件名（清空恢复全部）"
        class="notefind"
        :input-props="NO_AUTO"
      />

      <NAlert v-if="err" type="warning" :bordered="false">{{ err }}</NAlert>
      <NSpin v-else-if="loading" size="small" class="pad" />
      <NTree
        v-else-if="treeData.length"
        :data="treeData"
        :expanded-keys="filtering ? filterExpanded : expanded"
        :selectable="false"
        :expand-on-click="false"
        :render-label="renderLabel"
        :node-props="nodeProps"
        block-line
        @update:expanded-keys="(ks) => { if (!filtering) expanded = ks }"
      />
      <p v-else class="muted small pad">
        {{
          filtering
            ? `没有匹配「${q.trim()}」的文件`
            : "还没有本地笔记。点「新建文件夹」开始，或把文件放进 notes/ 后点「刷新」。"
        }}
      </p>
    </div>

    <button
      v-else
      class="foldstrip"
      title="展开文件列表"
      @click="sideCollapsed = false"
    >
      »
    </button>

    <div
      v-if="!sideCollapsed"
      class="vdrag"
      :class="{ dragging: leftDragging }"
      title="拖动调节宽度"
      @mousedown="startLeftResize"
    ></div>

    <!-- 右：多标签 + 阅读器（跟需求文档完全共用） -->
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
      <template v-if="activeTab">
        <DocReader
          v-for="t in tabs"
          v-show="t.abs === active"
          :key="t.abs"
          :dir="rootPath"
          :file="fileOf(t)"
          :active="t.abs === active"
          :live="true"
          @navigate="onNavigate"
        />
      </template>
      <NEmpty
        v-else-if="!loading"
        description="左边点一份文档查看，或新建笔记"
        class="pad"
      />
    </section>

    <!-- 右键菜单（手动定位，见 DocTabs 的同类实现） -->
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

    <!-- 移动到…：树形选目录（默认折叠），下一步确认完整路径 -->
    <NModal
      v-if="movePaths"
      :show="true"
      preset="dialog"
      :title="moveStep === 'pick' ? '移动到…' : '确认移动'"
      :positive-text="moveStep === 'pick' ? '下一步' : '移动'"
      negative-text="取消"
      :positive-button-props="
        moveStep === 'pick' && !moveTargetValid() ? { disabled: true } : undefined
      "
      @update:show="(v) => !v && closeMove()"
      @positive-click="movePositive"
      @negative-click="moveCancel"
    >
      <div class="movebox">
        <template v-if="moveStep === 'pick'">
          <NTree
            :data="moveTree"
            block-line
            :selectable="true"
            :selected-keys="moveTarget ? [moveTarget] : []"
            :expanded-keys="moveExpanded"
            @update:selected-keys="(ks) => (moveTarget = ks[0] ? String(ks[0]) : '')"
            @update:expanded-keys="(ks) => (moveExpanded = ks)"
          />
          <p class="muted small">
            目标：<code>{{ moveTarget || "（请选择一个文件夹）" }}</code>
          </p>
        </template>
        <template v-else>
          <p>确定把 {{ movePaths?.length }} 项移动到：</p>
          <p><code>{{ moveTarget }}</code></p>
        </template>
      </div>
    </NModal>

    <!-- 新建 / 重命名 / 删除 -->
    <NModal
      v-if="edit"
      :show="true"
      preset="dialog"
      :title="edit.title"
      :positive-text="edit.positive"
      negative-text="取消"
      :loading="busy"
      :positive-button-props="edit.danger ? { type: 'error' } : undefined"
      @update:show="(v) => !v && (edit = null)"
      @positive-click="applyEdit"
      @negative-click="edit = null"
    >
      <div class="editbox">
        <p v-if="edit.hint" class="muted small">{{ edit.hint }}</p>
        <NInput
          v-if="edit.kind === 'file' || edit.kind === 'mkdir' || edit.kind === 'rename'"
          v-model:value="edit.value"
          :placeholder="edit.placeholder"
          :input-props="NO_AUTO"
          @keyup.enter="applyEdit"
        />
      </div>
    </NModal>
  </div>
</template>

<style scoped>
/* 两栏（中间一列拖拽手柄），高度由 `usePaneHeight` 给 */
.notespane {
  display: grid;
  align-items: stretch;
  min-height: 360px;
}
.note-list {
  border: 1px solid var(--xg-border);
  border-radius: 8px;
  overflow: auto;
  min-height: 0;
  padding: 6px;
}
.note-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 4px;
  border-bottom: 1px solid var(--xg-border);
  position: sticky;
  top: -6px;
  background: var(--sider-bg, #fff);
  z-index: 2;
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
.notetools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  /* 跟上面的面板头拉开一点，别贴在一起 */
  margin-top: 8px;
  padding-bottom: 6px;
  border-bottom: 1px dashed var(--xg-border);
  position: sticky;
  top: -6px;
  background: var(--sider-bg, #fff);
  z-index: 2;
}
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
.docmain {
  border: 1px solid var(--xg-border);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}
.pad {
  padding: 16px;
}
.muted {
  color: #888;
}
.small {
  font-size: 12px;
}
:deep(.folder-node) {
  cursor: default;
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
/* 名字区域占满剩余宽度，长名字省略 */
:deep(.n-tree-node-content__text) {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
/* 多选 / 拖到文件夹上的高亮 */
:deep(.n-tree-node.row-sel) {
  background: rgba(37, 99, 235, 0.12);
  border-radius: 4px;
}
:deep(.n-tree-node.row-drop) {
  outline: 2px solid #2563eb;
  outline-offset: -2px;
  border-radius: 4px;
}
:deep(.folder-node.is-selected),
:deep(.file-link.is-selected) {
  font-weight: 600;
}
.tip {
  margin: 0 0 4px;
  padding-left: 2px;
}
.notefind {
  margin-bottom: 6px;
}
.sorter {
  width: 132px;
}
.sortrow {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}
.foldstrip {
  width: 22px;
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
.movebox {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /* 两步的内容高度固定，切换步骤时弹窗不跳 */
  height: 360px;
}
.movebox :deep(.n-tree) {
  max-height: 300px;
  overflow: auto;
  border: 1px solid var(--xg-border);
  border-radius: 6px;
  padding: 4px;
}
.editbox {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.editbox p {
  margin: 0;
  line-height: 1.6;
}
</style>