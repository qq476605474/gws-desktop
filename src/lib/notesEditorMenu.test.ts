//! 编辑器子菜单 key：多个「自定义程序」同 id 时也必须各自可选。

import { describe, expect, it } from "vitest";
import type { EditorEntry } from "./editors";
import { editorByMenuKey, editorSubmenu } from "./notesEditorMenu";

const editors: EditorEntry[] = [
  { key: "e1", id: "custom", label: "IntelliJ IDEA", command: "open -a IDEA" },
  { key: "e2", id: "custom", label: "Typora", command: "open -a Typora" },
];

describe("editorSubmenu", () => {
  it("同 id 的自定义程序也有各自唯一的 key，能分别找回", () => {
    const menu = editorSubmenu(editors, false);
    const children = menu[0].children!;
    expect(children.map((c) => c.key)).toEqual(["editor:e1", "editor:e2"]);
    expect(new Set(children.map((c) => c.key)).size).toBe(2);

    expect(editorByMenuKey(editors, "editor:e2")?.label).toBe("Typora");
    expect(editorByMenuKey(editors, "editor:e2")?.command).toBe("open -a Typora");
    expect(editorByMenuKey(editors, "editor:e1")?.label).toBe("IntelliJ IDEA");
  });

  it("只有一个编辑器时直接一项，点一次就打开", () => {
    const menu = editorSubmenu([editors[1]], false);
    expect(menu).toHaveLength(1);
    expect(menu[0]).toMatchObject({ key: "editor:e2", disabled: false });
  });

  it("多选时整组置灰；没配置时置灰提示", () => {
    expect(editorSubmenu(editors, true)[0].disabled).toBe(true);
    expect(editorSubmenu([], false)[0]).toMatchObject({ disabled: true });
  });
});
