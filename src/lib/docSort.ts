//! 本地笔记的排序（名称 / 修改时间，升降序）。
//!
//! 目录永远排在文件前面（资源管理器习惯），只在各自组内按选定的键排序。
//! 抽成纯函数，排序规则能直接单测，不受 NSelect / 树渲染影响。

import type { DocNode } from "../types";

export type SortMode = "default" | "name-asc" | "name-desc" | "time-desc" | "time-asc";

export function sortDocNodes(list: DocNode[], mode: SortMode): DocNode[] {
  if (mode === "default") {
    // 默认：保持后端列目录的顺序（目录在前、各自按名字），不额外排
    return list.map((n) =>
      n.dir && n.children ? { ...n, children: sortDocNodes(n.children, mode) } : n,
    );
  }
  const cmp = (a: DocNode, b: DocNode): number => {
    if (mode === "name-asc" || mode === "name-desc") {
      const r = a.name.localeCompare(b.name, "zh");
      return mode === "name-asc" ? r : -r;
    }
    const r = (a.mtime ?? 0) - (b.mtime ?? 0);
    return mode === "time-asc" ? r : -r;
  };
  const dirs = list.filter((n) => n.dir).slice().sort(cmp);
  const files = list.filter((n) => !n.dir).slice().sort(cmp);
  return [...dirs, ...files].map((n) =>
    n.dir && n.children ? { ...n, children: sortDocNodes(n.children, mode) } : n,
  );
}
