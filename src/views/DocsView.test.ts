// @vitest-environment happy-dom
//! 「文档」页：**一棵树 + 多标签阅读**的挂载测试。
//!
//! 钉住这次重做的四条（都是实测反馈）：
//! 1. 左边是**一棵树**：分类 → 期次（带状态标识）→ 展开才读文档
//! 2. 点文件 → 右边**开标签**；点同一个文件 → 切过去而不是再开一个
//! 3. 标签能关；**没有「新建标签」**
//! 4. 标签能**拖动排序**

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { NMessageProvider } from "naive-ui";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { h } from "vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

// 每个用例结束卸载组件：document/window 上的监听不跨用例泄漏
enableAutoUnmount(afterEach);

const { ROOT, FAMILIES } = vi.hoisted(() => {
  const ROOT = "/hub";
  const period = (branch: string, merged: boolean, name: string) => ({
    branch,
    name,
    date: "2026-10-15",
    family: "私域智能触达",
    label: "",
    repos: ["demo-web"],
    summary: "",
    relative_dir: `workspaces/私域智能触达/${branch}`,
    merged,
    has_content: true,
    available: true,
  });
  const FAMILIES = [
    {
      name: "私域智能触达",
      periods: [period("feature-v2", false, "私域智能触达v2"), period("feature-v1", true, "私域智能触达v1")],
    },
  ];
  return { ROOT, FAMILIES };
});

vi.mock("../bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bridge")>();
  return {
    ...actual,
    // 分类 + 期次一次读齐（空分类/期次要能**一开始就隐藏**）
    docFamilies: vi.fn(),
    notesRoot: vi.fn(),
    // 每个期次目录下都有「需求文档.md」和「原型/index.html」两个文件
    listEntries: vi.fn(async (dir: string) => {
      if (dir.endsWith("/原型")) {
        return [{ name: "index.html", path: `${dir}/index.html`, is_dir: false }];
      }
      if (/\/workspaces\/私域智能触达\/(feature-v1|feature-v2)$/.test(dir)) {
        return [
          { name: "需求文档.md", path: `${dir}/需求文档.md`, is_dir: false },
          { name: "技术方案.md", path: `${dir}/技术方案.md`, is_dir: false },
          { name: "设计稿.md", path: `${dir}/设计稿.md`, is_dir: false },
          { name: "原型", path: `${dir}/原型`, is_dir: true },
        ];
      }
      return null;
    }),
    browseRead: vi.fn(async (_dir: string, rel: string) => `# ${rel}\n\n正文`),
    openInEditor: vi.fn(),
  };
});

import * as api from "../bridge";
import DocsView from "./DocsView.vue";
import DocReader from "../components/DocReader.vue";
import { useAppStore } from "../stores/app";

function mountDocs() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = useAppStore();
  app.hub = {
    root: ROOT,
    name: "hub",
    envs: [],
    repo_count: 1,
    workspace_count: 1,
    dochub_name: "doc-hub",
    dochub_ready: true,
    dochub_branch: "main",
    branch_prefix: "feature",
    branch_date_digits: 8,
    migration_notes: [],
    quick_links: [],
    git_name: "",
    git_email: "",
  };
  return mount(
    { render: () => h(NMessageProvider, null, { default: () => h(DocsView) }) },
    // 树展开有动画，动画期间 NTree 会忽略后续展开点击（`aipRef`）。
    // 测试里不能留 transition-stub（它永远不触发 after-enter），用真实 Transition：
    // happy-dom 没有 CSS 过渡时长，Vue 会立刻回调 `afterEnter`。
    { global: { plugins: [pinia], stubs: { teleport: true, transition: false } } },
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 小睡一会让出一轮宏任务（动画 / 懒加载都在宏任务里推进）。 */
const nap = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/**
 * 展开某一行，并等到它真正展开、且内容就绪。
 *
 * 两个坑：
 * 1. 懒加载是异步的，`--expanded` 类出现在数据落地前后 —— 内容还要再等；
 * 2. NTree 在展开动画期间会**忽略下一次展开点击**（`aipRef`），所以没展开就再点
 *    （等价于用户连点两次），不能只点一次然后死等。
 */
async function expandRow(
  w: ReturnType<typeof mountDocs>,
  text: string,
  ready: () => boolean = () => true,
) {
  for (let i = 0; i < 50; i++) {
    const row = w.findAll(".n-tree-node").find((n) => n.text().includes(text));
    if (row) {
      const expanded = row
        .find(".n-tree-node-switcher")
        .classes()
        .includes("n-tree-node-switcher--expanded");
      if (expanded && ready()) return;
      if (!expanded) await row.find(".n-tree-node-switcher").trigger("click");
    }
    await nap();
    await w.vm.$nextTick();
  }
  throw new Error(`展开「${text}」超时`);
}

/** 展开分类 → 期次（两级懒加载），等到文档节点出来。 */
async function expandFirstPeriod(w: ReturnType<typeof mountDocs>) {
  await expandRow(w, "私域智能触达", () => w.text().includes("私域智能触达v2"));
  await expandRow(w, "私域智能触达v2", () => w.findAll(".file-link").length > 0);
}

/** 点树上某个文件。 */
async function clickFile(w: ReturnType<typeof mountDocs>, name: string) {
  const file = w.findAll(".file-link").find((f) => f.text().includes(name));
  expect(file, `树上该有「${name}」`).toBeTruthy();
  await file!.trigger("click");
  await flush();
  await w.vm.$nextTick();
  await flush();
}

const tabNames = (w: ReturnType<typeof mountDocs>) =>
  w.findAll(".tab .tab-name").map((t) => t.text());

beforeEach(() => {
  vi.clearAllMocks();
  (api.docFamilies as ReturnType<typeof vi.fn>).mockResolvedValue(FAMILIES);
  (api.notesRoot as ReturnType<typeof vi.fn>).mockResolvedValue("/hub/notes");
});

describe("文档页：一棵树 + 多标签", () => {
  it("左边一棵树：分类 → 期次（带开发中/已上线标识），展开期次才读文档", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();

    // 第一屏：分类和期次一次读齐（为了隐藏空分类），但**文档一份不读**
    expect((api.docFamilies as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    expect((api.listEntries as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);

    const text = w.text();
    expect(text).toContain("私域智能触达"); // 分类
    // **默认折叠**：期次已经读到了，但界面上不该展开
    expect(text).not.toContain("私域智能触达v2");

    // 点开分类 → 看到期次（不再读盘）
    await expandRow(w, "私域智能触达", () => w.text().includes("私域智能触达v2"));
    expect((api.docFamilies as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
    expect(w.text()).toContain("开发中");
    expect(w.text()).toContain("已上线");
    // 期次折叠着 → 还没读文档
    expect((api.listEntries as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);

    // 展开期次 → 读文档树
    await expandFirstPeriod(w);
    expect((api.listEntries as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0);
    expect(w.text()).toContain("需求文档.md");
    expect(w.text()).toContain("原型");
  });

  it("点文件开标签；点同一个文件只切过去，不会开两个", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    await expandFirstPeriod(w);

    await clickFile(w, "需求文档.md");
    expect(tabNames(w)).toEqual(["需求文档.md"]);
    // 右侧真的读了正文
    expect((api.browseRead as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);

    await clickFile(w, "技术方案.md");
    expect(tabNames(w)).toEqual(["需求文档.md", "技术方案.md"]);

    // 再点第一份 → 仍只有两个标签，并且切到它
    await clickFile(w, "需求文档.md");
    expect(tabNames(w)).toEqual(["需求文档.md", "技术方案.md"]);
    const on = w.findAll(".tab.on").map((t) => t.text());
    expect(on.length).toBe(1);
    expect(on[0]).toContain("需求文档.md");
  });

  it("标签能关，且**没有「新建标签」**", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    await expandFirstPeriod(w);

    // 没有任何「+ / 新建标签」入口（实测反馈：不允许新建空标签）
    const labels = w.findAll("button").map((b) => b.text().trim());
    expect(labels.some((t) => t === "+" || t === "新建标签" || t === "新建")).toBe(false);

    await clickFile(w, "需求文档.md");
    await clickFile(w, "技术方案.md");
    expect(tabNames(w)).toEqual(["需求文档.md", "技术方案.md"]);

    // 关掉当前（技术方案.md）→ 回到前一个
    await w.findAll(".tab .tab-x")[1].trigger("click");
    await flush();
    expect(tabNames(w)).toEqual(["需求文档.md"]);
    expect(w.find(".tab.on").text()).toContain("需求文档.md");
  });

  it("标签能拖动排序", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    await expandFirstPeriod(w);
    await clickFile(w, "需求文档.md");
    await clickFile(w, "技术方案.md");
    expect(tabNames(w)).toEqual(["需求文档.md", "技术方案.md"]);

    const tabs = w.findAll(".tab");
    // 指针拖动（HTML5 拖放在桌面端实际拖不动，见 `DocTabs` 的注释）
    tabs[0].element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 10 }));
    tabs[1].element.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 120 }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await w.vm.$nextTick();
    expect(tabNames(w), "拖到第二个位置就排在它后面（原地交换）").toEqual([
      "技术方案.md",
      "需求文档.md",
    ]);
  });

  it("空文档 / 本机打不开的期次不显示；最新的在上、开发中在前", async () => {
    const base = FAMILIES[0].periods[0];
    const mk = (branch: string, name: string, date: string, merged: boolean, extra = {}) => ({
      ...base,
      branch,
      name,
      date,
      merged,
      ...extra,
    });
    (api.docFamilies as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        name: "私域智能触达",
        periods: [
          mk("old-merged", "旧已上线", "2026-01-05", true),
          mk("new-merged", "新已上线", "2026-09-05", true),
          mk("dev", "开发中需求", "2025-03-05", false),
          mk("empty", "空文档", "2026-12-01", false, { has_content: false }),
          mk("gone", "本机没有", "2026-11-01", false, { available: false }),
        ],
      },
    ]);

    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    await expandRow(w, "私域智能触达", () => w.text().includes("开发中需求"));

    const rows = w.findAll(".n-tree-node").map((n) => n.text());
    const joined = rows.join("|");
    expect(joined, "空文档不该占一行").not.toContain("空文档");
    expect(joined, "本机打不开的期次不该占一行").not.toContain("本机没有");

    // 跟以前一样：开发中在前，各自时间倒序（最新的在最上面）
    const at = (needle: string) => rows.findIndex((r) => r.includes(needle));
    expect(at("开发中需求")).toBeLessThan(at("新已上线"));
    expect(at("新已上线")).toBeLessThan(at("旧已上线"));
  });

  it("整族都没有可看的文档时，分类**一开始就隐藏**（不用点）", async () => {
    (api.docFamilies as ReturnType<typeof vi.fn>).mockResolvedValue([
      FAMILIES[0],
      // 只有一个空期次的族
      { name: "空族", periods: [{ ...FAMILIES[0].periods[0], branch: "empty", has_content: false }] },
    ]);

    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();

    expect(w.text()).toContain("私域智能触达");
    expect(w.text(), "空族不该占一行，也不该等点开才消失").not.toContain("空族");
  });

  it("只给工作区那份自动刷新：归档（main）不轮询", async () => {
    // 开发中（feature-v2，未合并）→ 读 ws 那份，AI 会改 → live
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    await expandFirstPeriod(w);
    await clickFile(w, "需求文档.md");
    const dev = w.findComponent(DocReader);
    expect(dev.props("dir"), "开发中该读工作区那份").toContain("/ws/feature-v2/");
    expect(dev.props("live"), "工作区的文档要自动刷新").toBe(true);

    // 已上线（feature-v1，已合并）→ 读 main 上的归档，不会变 → 不轮询
    const w2 = mountDocs();
    await flush();
    await w2.vm.$nextTick();
    await expandRow(w2, "私域智能触达", () => w2.text().includes("私域智能触达v1"));
    await expandRow(w2, "私域智能触达v1");
    await clickFile(w2, "需求文档.md");
    const archived = w2.findComponent(DocReader);
    expect(archived.props("dir"), "已上线该读 main 上的归档").toContain("/repos/doc-hub/");
    expect(archived.props("live"), "归档内容不需要轮询").toBe(false);
  });

  it("聚焦刷新（refreshTick）不重扫文档页", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    expect((api.docFamilies as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);

    // 其它页面靠它自动刷新；文档页**不跟**（实测反馈：切出去回来不想重扫）
    useAppStore().refreshTick += 1;
    await flush();
    await w.vm.$nextTick();
    expect((api.docFamilies as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
  });

  it("左侧可以临时折叠，专心看文档", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    expect(w.find(".split").classes()).not.toContain("collapsed");

    await w.find(".list-head .foldbtn").trigger("click");
    expect(w.find(".split").classes()).toContain("collapsed");
    expect(w.find(".list").exists()).toBe(false);

    await w.find(".foldstrip").trigger("click");
    expect(w.find(".split").classes()).not.toContain("collapsed");
    expect(w.find(".list").exists()).toBe(true);
  });

  it("顶部分段切换：需求文档 / 本地笔记互不影响", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    expect(w.find(".split").exists(), "默认是需求文档").toBe(true);
    expect(w.find(".notespane").exists()).toBe(false);

    const notesBtn = w.findAll(".n-radio-button").find((b) => b.text().includes("本地笔记"));
    expect(notesBtn, "顶部该有「本地笔记」").toBeTruthy();
    // 点击 label 在 happy-dom 里不一定触发 change，直接操作底层 radio
    await notesBtn!.find(".n-radio-input").setValue(true);
    await flush();
    await w.vm.$nextTick();
    expect(w.find(".notespane").exists()).toBe(true);
    expect(w.find(".split").exists(), "切到笔记后不显示需求分类树").toBe(false);

    const docsBtn = w.findAll(".n-radio-button").find((b) => b.text().includes("需求文档"));
    await docsBtn!.find(".n-radio-input").setValue(true);
    await flush();
    await w.vm.$nextTick();
    expect(w.find(".split").exists()).toBe(true);
    expect(w.find(".notespane").exists()).toBe(false);
  });

  it("左侧可拖拽调宽，宽度会记住", async () => {
    localStorage.removeItem("gws.docs.leftW");
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    const widthOf = (x: ReturnType<typeof mountDocs>) =>
      parseInt((x.find(".split").element as HTMLElement).style.gridTemplateColumns);
    const before = widthOf(w);

    w.find(".vdrag").element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100 }),
    );
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 160 }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await w.vm.$nextTick();

    expect(widthOf(w), "拖 60px 该宽 60px").toBe(before + 60);
    expect(localStorage.getItem("gws.docs.leftW")).toBe(String(before + 60));

    // 重新挂载（切页面回来）仍用上次的宽度
    const w2 = mountDocs();
    await flush();
    await w2.vm.$nextTick();
    expect(widthOf(w2)).toBe(before + 60);
    localStorage.removeItem("gws.docs.leftW");
  });

  it("文档文件行右键：用指定编辑器打开", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    useAppStore().editors = [
      { key: "e1", id: "vscode", label: "VS Code", command: "" },
    ];
    await expandFirstPeriod(w);

    const file = w.findAll(".file-link").find((f) => f.text().includes("需求文档.md"))!;
    file.element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 30 }),
    );
    await flush();
    await w.vm.$nextTick();
    const opt = w
      .findAll(".n-dropdown-option")
      .find((o) => o.text().includes("用编辑器打开 · VS Code"))!;
    expect(opt, "文档树该有右键编辑器菜单").toBeTruthy();
    await opt.find(".n-dropdown-option-body").trigger("click");
    await flush();
    const calls = (api.openInEditor as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0][0]).toMatch(/\/需求文档\.md$/);
    expect(calls[0][1]).toBe("vscode");
  });

  it("标签右键：关闭左侧 / 关闭右侧 / 关闭其它", async () => {
    const w = mountDocs();
    await flush();
    await w.vm.$nextTick();
    await expandFirstPeriod(w);
    await clickFile(w, "需求文档.md");
    await clickFile(w, "技术方案.md");
    await clickFile(w, "设计稿.md");
    expect(tabNames(w)).toEqual(["需求文档.md", "技术方案.md", "设计稿.md"]);

    const menu = async (index: number) => {
      await w.findAll(".tab")[index].trigger("contextmenu", { clientX: 40, clientY: 20 });
      await flush();
      await w.vm.$nextTick();
      return (label: string) => {
        const opt = w.findAll(".n-dropdown-option").find((o) => o.text().includes(label));
        expect(opt, `菜单里该有「${label}」`).toBeTruthy();
        // naive 把点击处理绑在 option-body 上（外层 div 只是容器）
        return opt!.find(".n-dropdown-option-body");
      };
    };

    // 右键中间那个 → 关闭左侧
    let opt = await menu(1);
    await opt("关闭左侧").trigger("click");
    await flush();
    expect(tabNames(w)).toEqual(["技术方案.md", "设计稿.md"]);

    // 右键第一个 → 关闭右侧
    opt = await menu(0);
    await opt("关闭右侧").trigger("click");
    await flush();
    expect(tabNames(w)).toEqual(["技术方案.md"]);

    // 再开两个 → 右键中间 → 关闭其它
    await clickFile(w, "需求文档.md");
    await clickFile(w, "设计稿.md");
    opt = await menu(1);
    await opt("关闭其它").trigger("click");
    await flush();
    expect(tabNames(w)).toEqual(["需求文档.md"]);
  });
});