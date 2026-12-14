// @vitest-environment happy-dom
//! 系统默认右键菜单：非交互区域拦掉，输入框保留。

import { describe, expect, it } from "vitest";
import { blockDefaultContextMenu } from "./contextMenu";

describe("blockDefaultContextMenu", () => {
  it("普通区域 / 空白处：拦掉默认菜单", () => {
    const div = document.createElement("div");
    document.body.appendChild(div);
    const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "target", { value: div });
    blockDefaultContextMenu(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("输入框 / 文本域 / contenteditable：保留（复制粘贴要用）", () => {
    for (const tag of ["input", "textarea"]) {
      const el = document.createElement(tag);
      document.body.appendChild(el);
      const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "target", { value: el });
      blockDefaultContextMenu(e);
      expect(e.defaultPrevented, tag).toBe(false);
    }
    const ed = document.createElement("div");
    ed.setAttribute("contenteditable", "true");
    document.body.appendChild(ed);
    const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "target", { value: ed });
    blockDefaultContextMenu(e);
    expect(e.defaultPrevented).toBe(false);
  });
});
