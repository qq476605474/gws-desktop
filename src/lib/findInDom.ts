//! 文档内查找（Cmd/Ctrl+F）：在**当前可见内容的 DOM** 里数匹配、高亮、逐条跳转。
//!
//! # 为什么要抽出来
//!
//! 这套逻辑原来只在 `FileBrowser.vue` 里（浏览文件 / 对比代码）。「需求文档」tab
//! 也要查 —— 文档一多、一长，没有搜索就只能靠眼睛翻（实测反馈）。再写一份必然漂：
//! 大小写、`<svg>` 里的文字要不要算、结果上限、高亮的撤销……细节很容易漏一半。
//!
//! # 实现要点
//!
//! - **只认文本节点**（`TreeWalker`），并**跳过 `<svg>` 里的文字** —— 图表里的字
//!   不是文档正文，搜到也没法定位到有意义的段落
//! - 高亮用 **CSS Custom Highlight API**（`CSS.highlights`）：不往 DOM 里插 `<mark>`，
//!   所以**不用撤销**、也不影响 `v-html` 的内容。老 WebView 没有这个 API 时
//!   **只计数、不画高亮**，但「下一处」照样跳转
//! - 结果太多时封顶（几千处既卡又看不清）
//!
//! 查找条本身在 `components/FindBar.vue`（两处共用同一套观感）。

import { nextTick, ref } from "vue";

export interface FindOptions {
  /**
   * 当前**可见内容**的文本根节点。
   *
   * 调用方每次都按当前视图算（Markdown 预览 = 整块正文；源码视图 = 正文元素），
   * 因为搜索要跟着「你现在看到的东西」走。
   */
  roots: () => Node[];
  /** 没内容可查时不响应快捷键（还没选文件 / 面板还没打开）。 */
  enabled: () => boolean;
  /** 匹配上限，默认 2000。 */
  limit?: number;
}

const DEFAULT_LIMIT = 2000;
const HL_ALL = "gws-find";
const HL_CUR = "gws-find-current";

export function useFindInDom(opts: FindOptions) {
  /** 查找条是否打开。 */
  const open = ref(false);
  const q = ref("");
  /** 第几个匹配（0 起）与总数。 */
  const cur = ref(0);
  const total = ref(0);

  let ranges: Range[] = [];
  const limit = opts.limit ?? DEFAULT_LIMIT;

  /** 收集当前可见内容里的每一处匹配（大小写不敏感）。 */
  function collect(): Range[] {
    const needle = q.value.trim().toLowerCase();
    if (!needle) return [];
    const out: Range[] = [];
    for (const root of opts.roots()) {
      if (out.length >= limit) break;
      if (!root) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) =>
          n.parentElement?.closest("svg") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      let node: Node | null;
      while ((node = walker.nextNode()) && out.length < limit) {
        const text = node.nodeValue ?? "";
        const lower = text.toLowerCase();
        for (let from = 0; ; ) {
          const at = lower.indexOf(needle, from);
          if (at < 0 || out.length >= limit) break;
          const r = document.createRange();
          r.setStart(node, at);
          r.setEnd(node, at + needle.length);
          out.push(r);
          from = at + needle.length;
        }
      }
    }
    return out;
  }

  /** CSS Custom Highlight API（没有时返回 null → 只计数不画）。 */
  function highlightApi(): HighlightRegistry | null {
    return typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : null;
  }

  function clearHighlights() {
    highlightApi()?.delete(HL_ALL);
    highlightApi()?.delete(HL_CUR);
  }

  /** 把当前那一处滚到视野中间。 */
  function scrollToCurrent() {
    ranges[cur.value]?.startContainer.parentElement?.scrollIntoView({ block: "center" });
  }

  /** 重新计算匹配并刷新高亮；`reset` = 输入变了，回到第一处。 */
  function refresh(reset = false) {
    clearHighlights();
    ranges = collect();
    total.value = ranges.length;
    if (reset) cur.value = 0;
    if (cur.value >= total.value) cur.value = total.value ? total.value - 1 : 0;
    if (!ranges.length) return;
    const hl = highlightApi();
    if (hl) {
      hl.set(HL_ALL, new Highlight(...ranges));
      hl.set(HL_CUR, new Highlight(ranges[cur.value]));
    }
    scrollToCurrent();
  }

  /** 上一处 / 下一处（循环）。 */
  function step(delta: number) {
    if (!total.value) return;
    cur.value = (cur.value + delta + total.value) % total.value;
    refresh(false);
  }

  async function openFind() {
    if (!opts.enabled()) return;
    open.value = true;
    // 等查找条挂出来、输入框拿到焦点之后再算/跳
    await nextTick();
    if (q.value.trim()) refresh(true);
  }

  function close() {
    open.value = false;
    clearHighlights();
    ranges = [];
    total.value = 0;
    cur.value = 0;
  }

  /**
   * 拦截 Cmd/Ctrl+F（webview 自带的页面查找在这里没用，它找不到左右分栏里的
   * 正文；而且 `:` 那种被 v-html 渲染过的东西它也认不全）。
   *
   * **再来一次就收起**（实测反馈：跟浏览器/编辑器的习惯一致）—— 查找条已经开着
   * 的时候按快捷键，期望的是「关掉它」，而不是毫无反应。
   */
  function onHotkey(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f") {
      if (!opts.enabled()) return;
      e.preventDefault();
      if (open.value) {
        close();
        return;
      }
      void openFind();
    }
  }

  /** 卸载时调用：撤销高亮（`CSS.highlights` 是全局的，不清会留在别的页面上）。 */
  function dispose() {
    clearHighlights();
  }

  return { open, q, cur, total, refresh, step, openFind, close, onHotkey, dispose };
}