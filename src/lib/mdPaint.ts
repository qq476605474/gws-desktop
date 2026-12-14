//! Markdown 预览的**补完**：把 `renderMarkdown` 生成的静态 HTML 变成能看的页面。
//!
//! 两件事 `renderMarkdown` 自己做不了，必须等 DOM 出来：
//!
//! 1. **本地图片**：webview 读不到磁盘，`<img src="./原型/a.png">` 必须由后端转成
//!    data URL 再回填（[`crate::browse_read_image`]）
//! 2. **Mermaid**：渲染结果里留的是占位块（`data-mermaid-id`），要动态加载 mermaid
//!    画成 SVG
//!
//! # 为什么抽出来
//!
//! 这套逻辑原来写在 `FileBrowser.vue` 里。「需求文档」tab 也要预览文档 ——
//! 再抄一份必然漂（图片/mermaid 的处理细节很容易漏一半）。所以抽成这个模块，
//! 两处共用；渲染层只负责给 `box` 和「换了文件就别回填」的判据。

import { browseReadImage } from "../bridge";
import { decodeRef, resolveAssetPath, type MermaidBlock } from "./markdown";

type Mermaid = (typeof import("mermaid"))["default"];

/** mermaid 只加载一次（几 MB 的库，没必要每次预览都 import）。 */
let mermaidLib: Promise<Mermaid> | null = null;

function loadMermaid(): Promise<Mermaid> {
  if (!mermaidLib) {
    mermaidLib = import("mermaid").then((m) => {
      m.default.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "neutral",
      });
      return m.default;
    });
  }
  return mermaidLib;
}

export interface PaintOptions {
  /** 装着 `renderMarkdown().html` 的容器。 */
  box: HTMLElement;
  /** 当前文件相对**根**的路径（解析相对图片/链接用）。 */
  filePath: string;
  /** 当前文件所在目录的绝对路径（后端读图片用）。 */
  dir: string;
  /** `renderMarkdown().mermaid` 给的那些占位块。 */
  mermaid: MermaidBlock[];
  /**
   * 异步期间是否仍有效。图片/mermaid 都是异步的，用户可能已经换了文件 ——
   * 过期的结果不许回填（否则会把上一份文档的图塞进新文档里）。
   */
  isCurrent: () => boolean;
  /** 每个 mermaid 块的渲染 id 前缀，默认 `gws-md`。同一页面多处预览时别撞。 */
  idPrefix?: string;
}

/**
 * 就地补完预览容器：图片转 data URL、mermaid 画成 SVG。
 *
 * 失败**不抛错**：图片标 `md-img-bad`（CSS 画个红虚线框），mermaid 标
 * `mermaid-fail` 并把源码放进 `<pre>` —— 一份图坏了不该让整篇文档打不开。
 */
export async function paintMarkdown(opts: PaintOptions): Promise<void> {
  const { box, filePath, dir, mermaid, isCurrent } = opts;
  const prefix = opts.idPrefix ?? "gws-md";

  // ① 本地图片 → data URL（`data:` / `http(s):` / `blob:` 原样不动）
  const imgs = Array.from(box.querySelectorAll<HTMLImageElement>("img"));
  await Promise.all(
    imgs.map(async (img) => {
      const raw = img.getAttribute("src") ?? "";
      if (!raw || /^(data:|https?:|blob:)/i.test(raw)) return;
      const path = resolveAssetPath(filePath, decodeRef(raw));
      if (!path) return;
      try {
        const dataUrl = await browseReadImage(dir, path);
        if (isCurrent()) img.src = dataUrl;
      } catch {
        if (isCurrent()) img.classList.add("md-img-bad");
      }
    }),
  );

  // ② mermaid 占位块 → SVG
  if (!mermaid.length || !isCurrent()) return;
  const lib = await loadMermaid();
  for (const b of mermaid) {
    if (!isCurrent()) return;
    const host = box.querySelector<HTMLElement>(`[data-mermaid-id="${b.id}"]`);
    if (!host) continue;
    try {
      // id 里不能有空格/特殊字符，用序号即可
      const { svg } = await lib.render(`${prefix}-${b.id}`, b.code);
      if (!isCurrent()) return;
      host.innerHTML = svg;
      host.classList.add("mermaid-ok");
    } catch {
      if (!isCurrent()) return;
      host.classList.add("mermaid-fail");
      const pre = document.createElement("pre");
      pre.textContent = b.code;
      host.replaceChildren(pre);
    }
  }
}