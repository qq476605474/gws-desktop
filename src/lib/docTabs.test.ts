//! 标签批量关闭的切片规则 —— 钉住边界（第一个 / 最后一个 / 未知 id）。

import { describe, expect, it } from "vitest";
import { dropLeft, dropRight, keepOnly } from "./docTabs";

const T = ["a", "b", "c"];

describe("lib/docTabs", () => {
  it("keepOnly 只留点中的那个", () => {
    expect(keepOnly(T, 1)).toEqual(["b"]);
    expect(keepOnly(T, 99), "索引越界时原样返回").toBe(T);
  });

  it("dropLeft 关左边，保留它和右边", () => {
    expect(dropLeft(T, 1)).toEqual(["b", "c"]);
    expect(dropLeft(T, 0), "第一个的左边没有东西，原样返回").toBe(T);
  });

  it("dropRight 关右边，保留它和左边", () => {
    expect(dropRight(T, 1)).toEqual(["a", "b"]);
    expect(dropRight(T, 2), "最后一个的右边没有东西").toEqual(T);
    expect(dropRight(T, -1), "未知索引").toEqual(T);
  });
});