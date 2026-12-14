// @vitest-environment happy-dom
//! 查找的**状态机**（不用挂组件）：开 / 关 / 再来一次收起来。
//!
//! 高亮与计数在 `DocPane.test.ts` 里按用户操作走了一遍；这里只钉快捷键的语义 ——
//! 实测反馈：「第一次按打开查找，再按一次希望隐藏」。

import { beforeEach, describe, expect, it } from "vitest";

import { useFindInDom } from "./findInDom";

/** 一个装了正文的容器（`roots` 就喂它）。 */
function container(text: string): HTMLElement {
  const el = document.createElement("div");
  el.textContent = text;
  document.body.appendChild(el);
  return el;
}

const hotkey = () =>
  ({ key: "f", metaKey: true, ctrlKey: false, altKey: false, preventDefault: () => {} }) as unknown as KeyboardEvent;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Cmd/Ctrl+F 的开关语义", () => {
  it("第一次按打开，**再按一次收起**", () => {
    const box = container("需求文档的正文");
    const f = useFindInDom({ roots: () => [box], enabled: () => true });

    expect(f.open.value).toBe(false);
    f.onHotkey(hotkey());
    expect(f.open.value, "第一次按要打开").toBe(true);

    f.onHotkey(hotkey());
    expect(f.open.value, "已经开着时再按要收起（不是没反应）").toBe(false);
  });

  it("还没选文件（enabled=false）时按快捷键什么都不做", () => {
    const box = container("x");
    const f = useFindInDom({ roots: () => [box], enabled: () => false });
    f.onHotkey(hotkey());
    expect(f.open.value).toBe(false);
  });

  it("没有 Cmd/Ctrl 的 F 不拦截（不能抢别人的按键）", () => {
    const box = container("x");
    const f = useFindInDom({ roots: () => [box], enabled: () => true });
    f.onHotkey({ key: "f", metaKey: false, ctrlKey: false, altKey: false, preventDefault: () => {} } as unknown as KeyboardEvent);
    expect(f.open.value).toBe(false);
  });
});
