//! 「用编辑器打开」的右键子菜单。
//!
//! **key 必须用列表内唯一的 `entry.key`，不能用 `entry.id`**：设置里多个
//! 「自定义程序」的 id 都是 `custom`，用 id 会让所有项撞成同一个 key ——
//! naive 的菜单会把它们当成同一项（整组高亮，点哪条都只触发第一条）。

import { displayLabel, type EditorEntry } from "./editors";

export interface MenuEntry {
  label: string;
  key: string;
  disabled?: boolean;
  children?: MenuEntry[];
}

export function editorSubmenu(editors: EditorEntry[], multi: boolean): MenuEntry[] {
  if (!editors.length)
    return [{ label: "用编辑器打开（未配置）", key: "editor:none", disabled: true }];
  // 只有一个编辑器：直接一项，少点一层
  if (editors.length === 1)
    return [
      {
        label: `用编辑器打开 · ${displayLabel(editors[0])}`,
        key: `editor:${editors[0].key}`,
        disabled: multi,
      },
    ];
  return [
    {
      label: "用编辑器打开",
      key: "editor",
      disabled: multi,
      children: editors.map((e) => ({
        label: displayLabel(e),
        key: `editor:${e.key}`,
      })),
    },
  ];
}

/** 从菜单 key 找回对应的编辑器；不是编辑器项返回 null。 */
export function editorByMenuKey(editors: EditorEntry[], key: string): EditorEntry | null {
  if (!key.startsWith("editor:")) return null;
  const k = key.slice("editor:".length);
  return editors.find((e) => e.key === k) ?? null;
}
