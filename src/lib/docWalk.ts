//! 递归列出文档目录（「文档」页与本地笔记共用）。
//!
//! 深度与节点数都设上限：文档目录正常只有几十个文件，但**万一有人把
//! `node_modules` 之类的东西放进文档目录**，递归下去会把 webview 卡住。
//! 上限到了就停（条目过多由调用方决定是否提示）。

import * as api from "../bridge";
import type { DocNode } from "../types";

export async function walkDocTree(
  dir: string,
  onLarge?: (dir: string, count: number) => void,
  depth = 0,
): Promise<DocNode[]> {
  if (depth > 6) return [];
  const entries = (await api.listEntries(dir).catch(() => [])).filter(
    (e) => e.name !== ".DS_Store",
  );
  if (entries.length > 500) onLarge?.(dir, entries.length);
  const dirs = entries.filter((e) => e.is_dir).slice(0, 200);
  const files = entries.filter((e) => !e.is_dir).slice(0, 500);
  const children = await Promise.all(
    dirs.map(async (e) => ({
      name: e.name,
      abs: e.path,
      dir: true,
      mtime: e.modified,
      children: await walkDocTree(e.path, onLarge, depth + 1),
    })),
  );
  return [
    ...children,
    ...files.map((e) => ({ name: e.name, abs: e.path, dir: false, mtime: e.modified })),
  ];
}
