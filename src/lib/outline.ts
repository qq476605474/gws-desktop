//! Markdown 预览的**大纲**：从渲染后的 HTML 里收集 h1–h6。
//!
//! 标题 id 是这里补的（marked 不生成 id）。用调用方给的 `prefix` 保证
//! **同一个页面里多个阅读器同时挂着**时 id 不冲突（文档页是多标签）。

export interface OutlineItem {
  /** 1–6 */
  level: number;
  text: string;
  /** 元素的 id（滚动定位用） */
  id: string;
}

export function buildOutline(root: ParentNode, prefix: string): OutlineItem[] {
  const nodes = Array.from(
    root.querySelectorAll("h1, h2, h3, h4, h5, h6"),
  ).slice(0, 300) as HTMLElement[];
  return nodes
    .map((el, i) => {
      if (!el.id) el.id = `${prefix}-${i + 1}`;
      return {
        level: Number(el.tagName.slice(1)),
        text: (el.textContent ?? "").trim(),
        id: el.id,
      };
    })
    .filter((h) => h.text.length > 0);
}
