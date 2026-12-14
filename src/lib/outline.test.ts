// @vitest-environment happy-dom
//! 大纲提取：补 id、层级、文字，空标题丢掉。

import { describe, expect, it } from "vitest";
import { buildOutline } from "./outline";

describe("buildOutline", () => {
  it("收集 h1–h6、补唯一 id（带前缀）、丢掉空标题", () => {
    const box = document.createElement("div");
    box.innerHTML = `
      <h1>标题一</h1>
      <h3 id="existing">已有 id</h3>
      <h2>  </h2>
      <h2>标题二</h2>`;
    const out = buildOutline(box, "r7");
    expect(out.map((h) => [h.level, h.text])).toEqual([
      [1, "标题一"],
      [3, "已有 id"],
      [2, "标题二"],
    ]);
    expect(out[0].id).toBe("r7-1");
    expect(out[1].id).toBe("existing");
    expect(out[2].id).toBe("r7-4");
  });
});
