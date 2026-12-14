// @vitest-environment happy-dom
//! 「需求文档」tab 的挂载测试。
//!
//! 钉的都是实测反馈里点名的行为：
//! 1. **有未提交改动的文档要标色**（`doc_view.changed` → 树上带 `is-changed`）
//! 2. **默认不选文件**（右侧空着）—— 点哪份才看哪份
//! 3. **右边就地预览**（Markdown 渲染，不再交给系统程序打开）
//! 4. **刷新要重读目录**（新写的文件得出现）
//! 5. **能搜**（文档一长没搜索没法定位）
//! 6. **多标签**：一份需求里也能同时看几份（开关 / 切换 / 拖动排序，跟「文档」页一致）
//! 7. **AI 改文档时自动重渲染**（Typora 式；只看当前可见的那份）

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { NMessageProvider } from "naive-ui";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { h } from "vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

// 每个用例结束卸载组件：document/window 上的监听不跨用例泄漏
enableAutoUnmount(afterEach);

const { VIEW1, VIEW2 } = vi.hoisted(() => {
  const DIR = "/hub/ws/b/doc-hub/workspaces/私域/v1";
  const base = {
    meta: { branch: "b", name: "私域v1", date: "2026-10-15", label: "V1", repos: [], family: "私域" },
    dir: DIR,
    // meta.json 是脚手架，不该出现在树里
    files: [
      { name: "meta.json", rel: "meta.json", abs: `${DIR}/meta.json` },
      { name: "需求文档.md", rel: "需求文档.md", abs: `${DIR}/需求文档.md` },
      { name: "技术方案.md", rel: "技术方案.md", abs: `${DIR}/技术方案.md` },
      { name: "index.html", rel: "原型/index.html", abs: `${DIR}/原型/index.html` },
    ],
    pending: [" M workspaces/私域/v1/需求文档.md"],
    empty_dirs: [],
    has_content: true,
    changed: ["需求文档.md"],
  };
  // 刷新之后：多了一份「提测单.md」
  const VIEW2 = {
    ...base,
    files: [...base.files, { name: "提测单.md", rel: "提测单.md", abs: `${DIR}/提测单.md` }],
    changed: [],
  };
  return { VIEW1: base, VIEW2 };
});

vi.mock("../bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bridge")>();
  return {
    ...actual,
    docView: vi.fn(),
    openInEditor: vi.fn(),
    // 正文里放两处「需求文档」，用来数查找结果
    browseRead: vi.fn(async () => `# 标题\n\n需求文档的正文，再看一遍需求文档。\n\nLogin login LOGIN`),
  };
});

import * as api from "../bridge";
import DocPane from "./DocPane.vue";
import { useAppStore } from "../stores/app";
import { tocCollapsed } from "../lib/outlineState";
import type { EditorEntry } from "../lib/editors";

// 真实 DOMPurify 在 happy-dom 里会把标题标签剥掉；这里补一个 h1 来验证大纲逻辑
vi.mock("../lib/markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/markdown")>();
  return {
    ...actual,
    renderMarkdown: (src: string) => {
      const r = actual.renderMarkdown(src);
      return { ...r, html: `${r.html}<h1>大纲标题</h1>` };
    },
  };
});

function mountPane(editors: EditorEntry[] = []) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAppStore().editors = editors;
  return mount(
    { render: () => h(NMessageProvider, null, { default: () => h(DocPane, { branch: "b" }) }) },
    { global: { plugins: [pinia], stubs: { teleport: true, EditorButton: true } } },
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 等第一屏（目录）落地。 */
async function mountReady() {
  const w = mountPane();
  await flush();
  await w.vm.$nextTick();
  return w;
}

/** 点树上某个文件。 */
async function clickFile(w: Awaited<ReturnType<typeof mountReady>>, name: string) {
  const link = w.findAll(".file-link").find((l) => l.text().includes(name));
  expect(link, `树上该有「${name}」`).toBeTruthy();
  await link!.trigger("click");
  await flush();
  await w.vm.$nextTick();
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  tocCollapsed.value = true; // 大纲状态是全局的，用例之间复位
  (api.docView as ReturnType<typeof vi.fn>).mockResolvedValue(VIEW1);
  (api.browseRead as ReturnType<typeof vi.fn>).mockResolvedValue(
    "# 标题\n\n需求文档的正文，再看一遍需求文档。\n\nLogin login LOGIN",
  );
});

describe("需求文档 tab", () => {
  it("左边是目录树（不含脚手架），有改动的文件带 is-changed", async () => {
    const w = await mountReady();

    const text = w.text();
    expect(text).toContain("需求文档.md");
    expect(text).toContain("原型"); // 目录节点
    expect(text, "meta.json 是脚手架，不该出现在树里").not.toContain("meta.json");

    // 有未提交改动的那份：琥珀色 class + 提示
    const changed = w.findAll(".file-link.is-changed");
    expect(changed.length, "被改过的文档要被标出来").toBe(1);
    expect(changed[0].text()).toContain("需求文档.md");
    expect(text).toContain("1 处未提交");
  });

  it("**默认不选任何文件**：右侧空着，也不去读正文", async () => {
    const w = await mountReady();
    expect((api.browseRead as ReturnType<typeof vi.fn>).mock.calls.length, "不该自动打开任何一份").toBe(0);
    expect(w.find(".md-body").exists()).toBe(false);
    expect(w.text()).toContain("在左侧点一份文档查看");
  });

  it("点一份文件 → 右边就地预览（Markdown 渲染成 HTML）", async () => {
    const w = await mountReady();
    await clickFile(w, "需求文档.md");

    expect((api.browseRead as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
    // 注意：**别断言 `<h1>`**。这个测试环境（happy-dom）里 DOMPurify 会把标题标签
    // 剥掉、只留文字（真机 webview 里是好的）。所以断言"渲染过"这件事本身：
    // 正文在、而且 `#` 记号没了（源码视图才会带着 `#`）。
    const body = w.find(".md-body");
    expect(body.exists(), "Markdown 默认走预览").toBe(true);
    expect(body.text()).toContain("需求文档的正文");
    expect(body.text(), "`#` 说明还在看源码，没渲染").not.toContain("#");
    expect(body.html()).toContain("<p>");
  });

  it("刷新（reload）要重读目录 —— 新写的文件得出现，且保留正在看的那份", async () => {
    const w = await mountReady();
    await clickFile(w, "需求文档.md");
    expect(w.text().includes("提测单.md")).toBe(false);

    (api.docView as ReturnType<typeof vi.fn>).mockResolvedValue(VIEW2);
    await (w.getComponent(DocPane)!.vm as unknown as { reload: () => Promise<void> }).reload();
    await flush();
    await w.vm.$nextTick();

    expect((api.docView as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
    expect(w.text(), "刷新后新文件要出现在树里").toContain("提测单.md");
    // 正在看的那份不该被踢掉
    expect(w.find(".md-body").exists()).toBe(true);
  });

  it("Markdown 预览的大纲默认折叠成窄条；加载完就有内容、可展开/收起", async () => {
    const w = await mountReady();
    await clickFile(w, "需求文档.md");
    // 默认折叠：只有窄条，没有展开的大纲
    expect(w.find(".toc").exists()).toBe(false);
    expect(w.find(".tocstrip").exists()).toBe(true);
    expect(
      w.findAll("button").some((b) => b.text().trim() === "目录"),
      "不应再有「目录」开关",
    ).toBe(false);

    await w.find(".tocstrip").trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".toc").exists()).toBe(true);
    // 不切源码/预览也应该已经有大纲内容（之前是空的）
    expect(w.text()).toContain("大纲标题");
    await w.findAll(".toc-item")[0].trigger("click");
    await w.vm.$nextTick();

    await w.find(".toc .foldbtn").trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".toc").exists()).toBe(false);
    expect(w.find(".tocstrip").exists()).toBe(true);
  });

  it("切换 Markdown 文档时沿用上一次的大纲展开状态", async () => {
    const w = await mountReady();
    await clickFile(w, "需求文档.md");
    // 默认折叠：窄条
    expect(w.find(".toc").exists()).toBe(false);
    await w.find(".tocstrip").trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".toc").exists()).toBe(true);

    // 打开另一篇 md：新阅读器**不需要再点展开**，直接是展开状态
    await clickFile(w, "技术方案.md");
    expect(w.findAll(".toc").length, "两个标签的大纲都应展开").toBe(2);
  });

  it("能搜：点「查找」→ 输入关键字 → 计数与「下一处」", async () => {
    const w = await mountReady();
    await clickFile(w, "需求文档.md");

    const findBtn = w.findAll("button").find((b) => b.text().includes("查找"));
    expect(findBtn, "工具栏该有「查找」").toBeTruthy();
    await findBtn!.trigger("click");
    await w.vm.$nextTick();

    // 正文里有两处「需求文档」
    const input = w.find(".find-input input");
    expect(input.exists(), "查找条该出现").toBe(true);
    await input.setValue("需求文档");
    await flush();
    await w.vm.$nextTick();

    const count = () => w.find(".find-count").text();
    expect(count()).toBe("1/2");

    const next = () => w.findAll("button").find((b) => b.text().includes("下一个"))!;
    await next().trigger("click");
    await flush();
    expect(count()).toBe("2/2");
    // 循环回第一处
    await next().trigger("click");
    await flush();
    expect(count()).toBe("1/2");

    // 大小写不敏感：Login / login / LOGIN 都算（跟编辑器一致）
    await input.setValue("login");
    await flush();
    expect(count()).toBe("1/3");
  });

  it("多标签：能同时看几份；点已开的只切过去；能关、能拖动排序", async () => {
    const w = await mountReady();
    const tabNames = () => w.findAll(".tab .tab-name").map((t) => t.text());

    await clickFile(w, "需求文档.md");
    expect(tabNames()).toEqual(["需求文档.md"]);

    await clickFile(w, "技术方案.md");
    expect(tabNames()).toEqual(["需求文档.md", "技术方案.md"]);
    // 两个阅读器都挂着（`v-show` 切显示，切回来内容还在）
    expect(w.findAll(".reader").length).toBe(2);

    // 再点已打开的那份：只切过去，不重复开
    await clickFile(w, "需求文档.md");
    expect(tabNames()).toEqual(["需求文档.md", "技术方案.md"]);
    expect(w.find(".tab.on").text()).toContain("需求文档.md");

    // 拖动排序（指针事件，见 `DocTabs` 的注释）：把第一份拖到第二份的位置
    const tabs = w.findAll(".tab");
    tabs[0].element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10 }));
    tabs[1].element.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 120 }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await w.vm.$nextTick();
    expect(tabNames()).toEqual(["技术方案.md", "需求文档.md"]);

    // 关掉当前（需求文档.md）→ 回到前一个
    await w.findAll(".tab .tab-x")[1].trigger("click");
    await flush();
    expect(tabNames()).toEqual(["技术方案.md"]);
    expect(w.find(".tab.on").text()).toContain("技术方案.md");
  });

  it("树里右键可以用指定编辑器打开文件/文件夹", async () => {
    const w = mountPane([{ key: "e1", id: "custom", label: "Typora", command: "open -a Typora" }]);
    await flush();
    await w.vm.$nextTick();

    const link = w.findAll(".file-link").find((l) => l.text().includes("需求文档.md"))!;
    link.element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }),
    );
    await flush();
    await w.vm.$nextTick();
    const opt = w
      .findAll(".n-dropdown-option")
      .find((o) => o.text().includes("用编辑器打开 · Typora"))!;
    expect(opt, "树行右键该有编辑器菜单").toBeTruthy();
    await opt.find(".n-dropdown-option-body").trigger("click");
    await flush();
    expect((api.openInEditor as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      `${VIEW1.dir}/需求文档.md`,
      "custom",
      "open -a Typora",
    ]);
  });

  it("左侧目录可以临时折叠，专心看文档", async () => {
    const w = await mountReady();
    expect(w.find(".docside").exists()).toBe(true);
    expect(w.find(".foldstrip").exists()).toBe(false);

    await w.find(".sideacts .foldbtn").trigger("click");
    expect(w.find(".docside").exists()).toBe(false);
    expect(w.find(".foldstrip").exists()).toBe(true);

    await w.find(".foldstrip").trigger("click");
    expect(w.find(".docside").exists()).toBe(true);
    expect(w.find(".foldstrip").exists()).toBe(false);
  });

  it("左侧目录可拖拽调宽，宽度会记住", async () => {
    localStorage.removeItem("gws.docpane.leftW");
    const w = await mountReady();
    const widthOf = () =>
      parseInt((w.find(".docside").element as HTMLElement).style.width);
    const before = widthOf();

    w.find(".hdrag").element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100 }),
    );
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 150 }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await w.vm.$nextTick();

    expect(widthOf(), "拖 50px 该宽 50px").toBe(before + 50);
    expect(localStorage.getItem("gws.docpane.leftW")).toBe(String(before + 50));
    localStorage.removeItem("gws.docpane.leftW");
  });

  it("标签右键：关闭左侧 / 关闭右侧 / 关闭其它", async () => {
    const w = await mountReady();
    const tabNames = () => w.findAll(".tab .tab-name").map((t) => t.text());

    const menu = async (index: number) => {
      await w.findAll(".tab")[index].trigger("contextmenu", { clientX: 30, clientY: 20 });
      await flush();
      await w.vm.$nextTick();
      return (label: string) => {
        const opt = w.findAll(".n-dropdown-option").find((o) => o.text().includes(label));
        expect(opt, `菜单里该有「${label}」`).toBeTruthy();
        // naive 把点击处理绑在 option-body 上（外层 div 只是容器）
        return opt!.find(".n-dropdown-option-body");
      };
    };

    await clickFile(w, "需求文档.md");
    await clickFile(w, "技术方案.md");
    expect(tabNames()).toEqual(["需求文档.md", "技术方案.md"]);

    // 右键第一个 → 关闭右侧
    let opt = await menu(0);
    await opt("关闭右侧").trigger("click");
    await flush();
    expect(tabNames()).toEqual(["需求文档.md"]);

    // 再开一份 → 右键第二个 → 关闭左侧
    await clickFile(w, "技术方案.md");
    opt = await menu(1);
    await opt("关闭左侧").trigger("click");
    await flush();
    expect(tabNames()).toEqual(["技术方案.md"]);

    // 再开一份（排在后面）→ 右键第一个 → 关闭其它
    await clickFile(w, "需求文档.md");
    opt = await menu(0);
    await opt("关闭其它").trigger("click");
    await flush();
    expect(tabNames()).toEqual(["技术方案.md"]);
  });

  it("失焦不轮询；重新聚焦时立刻检查一次", async () => {
    vi.useFakeTimers();
    try {
      const w = mountPane();
      await vi.advanceTimersByTimeAsync(0);
      await w.vm.$nextTick();
      const link = w.findAll(".file-link").find((l) => l.text().includes("需求文档.md"))!;
      await link.trigger("click");
      await vi.advanceTimersByTimeAsync(0);
      await w.vm.$nextTick();
      expect(w.find(".md-body").text()).toContain("需求文档的正文");

      // 失焦：后台改文件也不该刷新
      window.dispatchEvent(new Event("blur"));
      (api.browseRead as ReturnType<typeof vi.fn>).mockResolvedValue(
        "# 新标题\n\n后台偷偷改的内容",
      );
      await vi.advanceTimersByTimeAsync(1300);
      await w.vm.$nextTick();
      expect(w.find(".md-body").text()).not.toContain("后台偷偷改的内容");

      // 聚焦：立刻检查一次（不用等下一个轮询周期）
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
      await w.vm.$nextTick();
      expect(w.find(".md-body").text()).toContain("后台偷偷改的内容");
    } finally {
      window.dispatchEvent(new Event("focus"));
      vi.useRealTimers();
    }
  });

  it("AI 改文档时自动重新渲染（Typora 式）", async () => {
    vi.useFakeTimers();
    try {
      const w = mountPane();
      await vi.advanceTimersByTimeAsync(0);
      await w.vm.$nextTick();

      const link = w.findAll(".file-link").find((l) => l.text().includes("需求文档.md"))!;
      await link.trigger("click");
      await vi.advanceTimersByTimeAsync(0);
      await w.vm.$nextTick();
      expect(w.find(".md-body").text()).toContain("需求文档的正文");

      // AI 把文件改了：下一轮轮询就该重渲染（不用手动刷新）
      (api.browseRead as ReturnType<typeof vi.fn>).mockResolvedValue(
        "# 新标题\n\nAI 刚补的一段",
      );
      await vi.advanceTimersByTimeAsync(1300);
      await w.vm.$nextTick();
      expect(w.find(".md-body").text()).toContain("AI 刚补的一段");
    } finally {
      vi.useRealTimers();
    }
  });
});