//! 目录在前；组内按名称或修改时间排序。

import { describe, expect, it } from "vitest";
import type { DocNode } from "../types";
import { sortDocNodes } from "./docSort";

const tree: DocNode[] = [
  { name: "b.md", abs: "/b.md", dir: false, mtime: 10 },
  { name: "a.md", abs: "/a.md", dir: false, mtime: 30 },
  { name: "Zdir", abs: "/Zdir", dir: true, mtime: 5, children: [{ name: "y.md", abs: "/Zdir/y.md", dir: false, mtime: 1 }] },
  { name: "Adir", abs: "/Adir", dir: true, mtime: 20 },
];

describe("sortDocNodes", () => {
  it("名称升/降序（目录始终在前）", () => {
    const asc = sortDocNodes(tree, "name-asc");
    expect(asc.map((n) => n.name)).toEqual(["Adir", "Zdir", "a.md", "b.md"]);
    const desc = sortDocNodes(tree, "name-desc");
    expect(desc.map((n) => n.name)).toEqual(["Zdir", "Adir", "b.md", "a.md"]);
  });

  it("修改时间升/降序（目录始终在前）", () => {
    const newest = sortDocNodes(tree, "time-desc");
    expect(newest.map((n) => n.name)).toEqual(["Adir", "Zdir", "a.md", "b.md"]);
    const oldest = sortDocNodes(tree, "time-asc");
    expect(oldest.map((n) => n.name)).toEqual(["Zdir", "Adir", "b.md", "a.md"]);
  });

  it("默认模式保持原顺序（只递归处理子目录）", () => {
    expect(sortDocNodes(tree, "default").map((n) => n.name)).toEqual([
      "b.md",
      "a.md",
      "Zdir",
      "Adir",
    ]);
  });

  it("子目录也递归排序", () => {
    const out = sortDocNodes(
      [
        {
          name: "d",
          abs: "/d",
          dir: true,
          children: [
            { name: "2.md", abs: "/d/2.md", dir: false },
            { name: "1.md", abs: "/d/1.md", dir: false },
          ],
        },
      ],
      "name-asc",
    );
    expect(out[0].children!.map((n) => n.name)).toEqual(["1.md", "2.md"]);
  });
});
