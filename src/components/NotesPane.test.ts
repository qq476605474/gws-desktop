// @vitest-environment happy-dom
//! 「本地笔记」模式：左边是普通文件夹树，右边跟需求文档共用阅读器。
//!
//! 钉住实测反馈对应的行为：
//! 1. 没有需求工作区也能放/看文档（文件夹树 + 打开文件）
//! 2. 按资源管理器方式管理：新建文件夹/文件、重命名、删除
//! 3. 改名/删除要同步到已打开的标签

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { NMessageProvider, NSelect } from "naive-ui";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { h } from "vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

const ROOT = "/hub/notes";

/** 可变目录树：增删改的 mock 会改它，`listEntries` 每次重新读。 */
const { files } = vi.hoisted(() => {
  const files: Record<
    string,
    Array<{ name: string; path: string; is_dir: boolean; modified?: number }>
  > = {
    "/hub/notes": [
      { name: "排查登录", path: "/hub/notes/排查登录", is_dir: true },
      { name: "零散.md", path: "/hub/notes/零散.md", is_dir: false },
    ],
    "/hub/notes/排查登录": [
      { name: "README.md", path: "/hub/notes/排查登录/README.md", is_dir: false },
    ],
  };
  return { files };
});

function addEntry(parent: string, name: string, isDir: boolean): string {
  const path = `${parent}/${name}`;
  (files[parent] ??= []).push({ name, path, is_dir: isDir });
  if (isDir) files[path] = [];
  return path;
}

vi.mock("../bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bridge")>();
  return {
    ...actual,
    notesRoot: vi.fn(async () => "/hub/notes"),
    listEntries: vi.fn(async (dir: string) => files[dir] ?? null),
    browseRead: vi.fn(async (_dir: string, rel: string) => `# ${rel}\n\n正文`),
    notesMkdir: vi.fn(),
    notesCreateFile: vi.fn(),
    notesRename: vi.fn(),
    notesDelete: vi.fn(),
    notesMove: vi.fn(),
    notesCopy: vi.fn(),
    notesImport: vi.fn(),
    openInFinder: vi.fn(),
    openInEditor: vi.fn(),
  };
});

import * as api from "../bridge";
import NotesPane from "./NotesPane.vue";
import DocReader from "./DocReader.vue";
import { useAppStore } from "../stores/app";
import type { EditorEntry } from "../lib/editors";

// 每个用例结束卸载组件：document 上的 keydown/mousedown 监听不跨用例泄漏
enableAutoUnmount(afterEach);

function mountPane(editors: EditorEntry[] = []) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useAppStore().editors = editors;
  return mount(
    { render: () => h(NMessageProvider, null, { default: () => h(NotesPane) }) },
    { global: { plugins: [pinia], stubs: { teleport: true, EditorButton: true } } },
  );
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const nap = (ms = 10) => new Promise((r) => setTimeout(r, ms));

async function mountReady() {
  const w = mountPane();
  await flush();
  await w.vm.$nextTick();
  return w;
}

async function expandRow(w: ReturnType<typeof mountPane>, text: string, ready: () => boolean = () => true) {
  for (let i = 0; i < 50; i++) {
    const row = w.findAll(".n-tree-node").find((n) => n.text().includes(text));
    if (row) {
      const expanded = row.find(".n-tree-node-switcher").classes().includes("n-tree-node-switcher--expanded");
      if (expanded && ready()) return;
      if (!expanded) await row.find(".n-tree-node-switcher").trigger("click");
    }
    await nap();
    await w.vm.$nextTick();
  }
  throw new Error(`展开「${text}」超时`);
}

type ClickOpts = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; button?: number };

/** 按下一个元素：mousedown（选中）+ mouseup + click（真实顺序）。 */
async function press(
  w: ReturnType<typeof mountPane>,
  el: ReturnType<ReturnType<typeof mountPane>["find"]>,
  opts: ClickOpts = {},
) {
  const button = opts.button ?? 0;
  el.element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button, ...opts }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  if (button === 0) await el.trigger("click", opts);
  await flush();
  await w.vm.$nextTick();
}

/** 双击打开文件（单击只选中，像访达）。 */
async function clickFile(w: ReturnType<typeof mountPane>, text: string) {
  const f = w.findAll(".file-link").find((x) => x.text().includes(text));
  expect(f, `树上该有「${text}」`).toBeTruthy();
  await press(w, f!, {});
  await press(w, f!, {});
}

const tabNames = (w: ReturnType<typeof mountPane>) =>
  w.findAll(".tab .tab-name").map((t) => t.text());

/** 打开某一行的右键菜单，返回按文字找选项的函数。 */
async function openMenu(w: ReturnType<typeof mountPane>, rowText: string) {
  const row = w.findAll(".n-tree-node").find((n) => n.text().includes(rowText));
  expect(row, `树上该有「${rowText}」`).toBeTruthy();
  // 真实右键：先 mousedown（按下即选中/保留选中），再 contextmenu
  row!.element.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, button: 2, clientX: 40, clientY: 20 }),
  );
  await row!.trigger("contextmenu", { clientX: 40, clientY: 20 });
  await flush();
  await w.vm.$nextTick();
  return (label: string) => {
    const opt = w
      .findAll(".n-dropdown-option")
      .find((o) => o.text().trim() === label || o.text().includes(label));
    expect(opt, `菜单里该有「${label}」`).toBeTruthy();
    return opt!.find(".n-dropdown-option-body");
  };
}

/** 右键某一行，点菜单项（选项点的是 naive 的 option-body）。 */
async function menuOn(w: ReturnType<typeof mountPane>, rowText: string, label: string) {
  const body = await openMenu(w, rowText);
  await body(label).trigger("click");
  await flush();
  await w.vm.$nextTick();
}

/** 弹窗里填值并点确认（只在弹窗范围内找按钮，别点到工具栏同名的「删除」）。 */
async function submitDialog(w: ReturnType<typeof mountPane>, value: string, positive: string) {
  const dialog = w.find(".n-modal");
  const input = w.find(".editbox input");
  if (input.exists()) await input.setValue(value);
  const ok = (dialog.exists() ? dialog : w)
    .findAll("button")
    .find((b) => b.text().trim() === positive);
  expect(ok, `弹窗该有「${positive}」`).toBeTruthy();
  await ok!.trigger("click");
  await flush();
  await flush();
  await w.vm.$nextTick();
}

beforeEach(() => {
  vi.clearAllMocks();
  // 每个用例从同样的两行开始
  files[ROOT] = [
    { name: "排查登录", path: `${ROOT}/排查登录`, is_dir: true },
    { name: "零散.md", path: `${ROOT}/零散.md`, is_dir: false },
  ];
  files[`${ROOT}/排查登录`] = [
    { name: "README.md", path: `${ROOT}/排查登录/README.md`, is_dir: false },
  ];
  (api.notesMkdir as ReturnType<typeof vi.fn>).mockImplementation(
    async (parent: string, name: string) => addEntry(parent, name, true),
  );
  (api.notesCreateFile as ReturnType<typeof vi.fn>).mockImplementation(
    async (parent: string, name: string) => addEntry(parent, name, false),
  );
  (api.notesRename as ReturnType<typeof vi.fn>).mockImplementation(
    async (path: string, newName: string) => {
      const i = path.lastIndexOf("/");
      const parent = path.slice(0, i);
      const name = path.slice(i + 1);
      const ext = name.includes(".") && !newName.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
      const nn = newName + ext;
      files[parent] = (files[parent] ?? []).map((e) =>
        e.path === path ? { ...e, name: nn, path: `${parent}/${nn}` } : e,
      );
      if (files[path]) {
        files[`${parent}/${nn}`] = files[path];
        delete files[path];
      }
      return `${parent}/${nn}`;
    },
  );
  (api.notesDelete as ReturnType<typeof vi.fn>).mockImplementation(async (path: string) => {
    const i = path.lastIndexOf("/");
    const parent = path.slice(0, i);
    files[parent] = (files[parent] ?? []).filter((e) => e.path !== path);
    delete files[path];
  });
  (api.notesCopy as ReturnType<typeof vi.fn>).mockImplementation(
    async (paths: string[], target: string) =>
      paths.map((p) => {
        const i = p.lastIndexOf("/");
        const name = p.slice(i + 1);
        const to = `${target}/${name}`;
        (files[target] ??= []).push({ name, path: to, is_dir: false });
        return { from: p, to };
      }),
  );
  (api.notesMove as ReturnType<typeof vi.fn>).mockImplementation(
    async (paths: string[], target: string) =>
      paths.map((p) => {
        const i = p.lastIndexOf("/");
        const parent = p.slice(0, i);
        const name = p.slice(i + 1);
        files[parent] = (files[parent] ?? []).filter((e) => e.path !== p);
        const to = `${target}/${name}`;
        (files[target] ??= []).push({ name, path: to, is_dir: false });
        return { from: p, to };
      }),
  );
});

describe("本地笔记", () => {
  it("文件夹树里能展开、能打开文件（单击选中、双击打开）", async () => {
    const w = await mountReady();
    expect(w.text()).toContain("排查登录");
    expect(w.text()).toContain("零散.md");

    await expandRow(w, "排查登录", () => w.text().includes("README.md"));

    // 单击只选中：不打开、不展开
    const one = w.findAll(".file-link").find((x) => x.text().includes("README.md"))!;
    await press(w, one);
    expect(w.findAll(".tab").length, "单击不该开标签").toBe(0);
    expect(w.findAll(".n-tree-node.row-sel").length).toBe(1);

    await clickFile(w, "README.md");
    expect(tabNames(w)).toEqual(["README.md"]);
    const reader = w.findComponent(DocReader);
    expect(reader.props("dir")).toBe(ROOT);
    expect(reader.props("live"), "本地文件要自动刷新").toBe(true);
  });

  it("新建文件夹 / 文件，都走文件夹式管理", async () => {
    const w = await mountReady();

    // 新建文件夹：只建目录，不生成 README
    const mk = w.findAll("button").find((b) => b.text().includes("新建文件夹"))!;
    await mk.trigger("click");
    await w.vm.$nextTick();
    await submitDialog(w, "日志", "创建");
    expect((api.notesMkdir as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([ROOT, "日志"]);
    expect(w.text()).toContain("日志");
    expect(files[`${ROOT}/日志`], "新文件夹里不该有自动生成的文件").toEqual([]);

    // 新建文件（自动补 .md）
    const nf = w.findAll("button").find((b) => b.text().trim() === "新建文件")!;
    await nf.trigger("click");
    await w.vm.$nextTick();
    await submitDialog(w, "结论.md", "创建");
    expect((api.notesCreateFile as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      ROOT,
      "结论.md",
    ]);
    expect(tabNames(w)).toContain("结论.md");
    // 工具栏不再有「新建笔记」
    expect(w.findAll("button").some((b) => b.text().includes("新建笔记"))).toBe(false);
  });

  it("Ctrl/⌘ 多选后批量删除（先确认；父目录只删一次）", async () => {
    const w = await mountReady();
    await expandRow(w, "排查登录", () => w.text().includes("README.md"));
    await clickFile(w, "零散.md");

    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;
    // 文件已被双击选中；Ctrl/⌘ 再加选文件夹和其中的 README
    await press(w, row("排查登录").find(".folder-node"), { metaKey: true });
    await press(w, row("README.md").find(".file-link"), { ctrlKey: true });
    expect(w.findAll(".n-tree-node.row-sel").length).toBe(3);
    expect(
      w.findAll("button").some((b) => b.text().trim() === "删除" || b.text().includes("删除（")),
      "工具栏不该有删除按钮",
    ).toBe(false);

    // 删除只在右键菜单里（右击多选中的一行 → 删除（2），父子去重）
    const targetRow = row("零散.md");
    targetRow.element.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 2, clientX: 40, clientY: 20 }),
    );
    await targetRow.trigger("contextmenu", { clientX: 40, clientY: 20 });
    await flush();
    await w.vm.$nextTick();
    const body = (label: string) =>
      w
        .findAll(".n-dropdown-option")
        .find((o) => o.text().includes(label))!
        .find(".n-dropdown-option-body");
    // 多选时单行语义的菜单项置灰
    for (const label of ["重命名", "打开所在目录", "复制路径", "用编辑器打开"]) {
      expect(body(label).classes(), `${label} 应置灰`).toContain(
        "n-dropdown-option-body--disabled",
      );
    }
    expect(body("删除（2）").classes()).not.toContain(
      "n-dropdown-option-body--disabled",
    );
    await body("删除（2）").trigger("click");
    await flush();
    await w.vm.$nextTick();
    expect(w.text()).toContain("系统回收站");
    expect(w.find(".editbox input").exists(), "删除确认不需要输入框").toBe(false);
    expect((api.notesDelete as ReturnType<typeof vi.fn>).mock.calls.length, "确认前不该删").toBe(0);

    const ok = w.findAll("button").find((b) => b.text().trim() === "删除")!;
    await ok.trigger("click");
    await flush();
    await flush();
    await w.vm.$nextTick();
    const calls = (api.notesDelete as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(calls.sort()).toEqual([`${ROOT}/排查登录`, `${ROOT}/零散.md`]);
    expect(tabNames(w), "删掉的文件标签要关").toEqual([]);
    expect(w.text()).not.toContain("零散.md");
  });

  it("Shift 连选、Ctrl/⌘ 取消选中（文件管理器式交互）", async () => {
    const w = await mountReady();
    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;

    // 普通点击：单选
    await clickFile(w, "零散.md");
    expect(w.findAll(".n-tree-node.row-sel").length).toBe(1);

    // Shift 按下文件夹：从上次点选处连选
    await press(w, row("排查登录").find(".folder-node"), { shiftKey: true });
    expect(w.findAll(".n-tree-node.row-sel").length).toBe(2);

    // Ctrl/⌘ 再按文件夹：取消它，只剩文件
    await press(w, row("排查登录").find(".folder-node"), { metaKey: true });
    expect(w.findAll(".n-tree-node.row-sel").length).toBe(1);
  });

  it("按下就改选中；再按取消；点空白取消；右键也选中当前行", async () => {
    const w = await mountReady();
    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;
    const sel = () => w.findAll(".n-tree-node.row-sel").map((n) => n.text());

    // 按下文件夹：已选的换成当前
    await press(w, row("排查登录").find(".folder-node"));
    expect(sel()).toEqual(["📁 排查登录"]);
    // 按下另一个：替换掉上一个
    await press(w, row("零散.md").find(".file-link"));
    expect(sel()).toEqual(["零散.md"]);
    // 右键按下另一行：同样改成当前行
    await press(w, row("排查登录").find(".folder-node"), { button: 2 });
    expect(sel()).toEqual(["📁 排查登录"]);

    // 再按一次（隔开双击阈值）→ 取消选中
    await new Promise((r) => setTimeout(r, 400));
    await press(w, row("排查登录").find(".folder-node"));
    expect(sel()).toEqual([]);

    // 右键菜单「取消选中」
    await press(w, row("零散.md").find(".file-link"));
    expect(sel()).toEqual(["零散.md"]);
    await menuOn(w, "零散.md", "取消选中");
    expect(sel()).toEqual([]);

    // 点空白处 → 取消选中
    await press(w, row("零散.md").find(".file-link"));
    expect(sel()).toEqual(["零散.md"]);
    // happy-dom 里事件不会冒泡到 document，直接在这里 dispatch 触发全局监听
    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await w.vm.$nextTick();
    expect(sel()).toEqual([]);
  });

  it("选中项可以拖到文件夹里移动", async () => {
    const w = await mountReady();
    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;

    // 模拟指针拖到「排查登录」这一行上（webview 里用 elementFromPoint 找目标）
    const folderEl = row("排查登录").element as HTMLElement;
    const doc = document as unknown as { elementFromPoint?: (x: number, y: number) => Element | null };
    const original = doc.elementFromPoint;
    doc.elementFromPoint = () => folderEl;
    try {
      row("零散.md")
        .find(".file-link")
        .element.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
        );
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 40, clientY: 40 }));
      await w.vm.$nextTick();
      expect(w.findAll(".n-tree-node.row-drop").length, "目标文件夹要高亮").toBe(1);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await flush();
      await flush();
      await w.vm.$nextTick();
    } finally {
      doc.elementFromPoint = original;
    }

    expect((api.notesMove as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      [`${ROOT}/零散.md`],
      `${ROOT}/排查登录`,
    ]);
    // 移动后文件出现在文件夹里
    expect(files[`${ROOT}/排查登录`].some((e) => e.name === "零散.md")).toBe(true);
  });

  it("新建/改名失败时弹窗保持打开，方便改个名字再试", async () => {
    (api.notesMkdir as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("已存在: /hub/notes/重复"),
    );
    const w = await mountReady();

    const mk = w.findAll("button").find((b) => b.text().trim() === "新建文件夹")!;
    await mk.trigger("click");
    await w.vm.$nextTick();
    await submitDialog(w, "重复", "创建");

    // 后端报错（重名）→ 弹窗还在、输入还保留，改个名字就能继续
    expect(w.find(".n-modal").exists(), "失败不该关弹窗").toBe(true);
    expect(w.find(".editbox input").element as HTMLInputElement).toBeTruthy();
    expect((w.find(".editbox input").element as HTMLInputElement).value).toBe("重复");
  });

  it("按文件名搜索/过滤；清空恢复", async () => {
    const w = await mountReady();
    const input = w.find(".notefind input");
    expect(input.exists(), "工具栏该有搜索框").toBe(true);

    await input.setValue("readme");
    await flush();
    await w.vm.$nextTick();
    expect(w.text()).toContain("README.md");
    expect(w.text()).not.toContain("零散.md");
    // 祖先目录保留（否则结果藏在折叠目录里）
    expect(w.text()).toContain("排查登录");

    await input.setValue("绝对不存在的名字");
    await flush();
    expect(w.text()).toContain("没有匹配");

    await input.setValue("");
    await flush();
    expect(w.text()).toContain("零散.md");
  });

  it("右键菜单有「用编辑器打开」子菜单（编辑器 key 唯一性见 lib 单测）", async () => {
    const w = mountPane([
      { key: "e1", id: "custom", label: "IntelliJ IDEA", command: "open -a IDEA" },
      { key: "e2", id: "custom", label: "Typora", command: "open -a Typora" },
    ]);
    await flush();
    await w.vm.$nextTick();

    const body = await openMenu(w, "零散.md");
    expect(body("用编辑器打开")).toBeTruthy();
  });

  it("新建文件必须带后缀；不合法时弹窗不关、可以改了再建", async () => {
    const w = await mountReady();
    const nf = w.findAll("button").find((b) => b.text().trim() === "新建文件")!;
    await nf.trigger("click");
    await w.vm.$nextTick();
    await submitDialog(w, "忘记后缀", "创建");

    expect((api.notesCreateFile as ReturnType<typeof vi.fn>).mock.calls.length, "不该直接建").toBe(0);
    expect(w.find(".n-modal").exists(), "校验失败弹窗要留着").toBe(true);

    await submitDialog(w, "记录.md", "创建");
    expect((api.notesCreateFile as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      ROOT,
      "记录.md",
    ]);
  });

  it("在选中的文件夹里新建后，选中状态清掉", async () => {
    const w = await mountReady();
    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;

    await press(w, row("排查登录").find(".folder-node"));
    expect(w.findAll(".n-tree-node.row-sel").length).toBe(1);

    await menuOn(w, "排查登录", "新建文件夹");
    await submitDialog(w, "子目录", "创建");
    expect((api.notesMkdir as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      `${ROOT}/排查登录`,
      "子目录",
    ]);
    expect(w.findAll(".n-tree-node.row-sel").length, "操作完要取消选中").toBe(0);
  });

  it("新建文件/文件夹的弹窗显示当前目录", async () => {
    const w = await mountReady();

    // 工具栏新建 → 根目录
    const nf = w.findAll("button").find((b) => b.text().trim() === "新建文件")!;
    await nf.trigger("click");
    await w.vm.$nextTick();
    expect(w.text()).toContain("notes/（根目录）");
    const cancel = w.find(".n-modal").findAll("button").find((b) => b.text().trim() === "取消")!;
    await cancel.trigger("click");
    await w.vm.$nextTick();

    // 在文件夹上右键新建 → 显示该文件夹
    await menuOn(w, "排查登录", "新建文件");
    expect(w.text()).toContain("notes/排查登录/");
  });

  it("快捷键：F2 改名、⌘N 新建文件夹、⌘C/⌘V 复制粘贴", async () => {
    const w = await mountReady();
    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;
    const key = (k: string, extra: KeyboardEventInit = {}) =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...extra }));
    const dialogTitle = () => w.find(".n-modal .n-dialog__title").text();

    await press(w, row("零散.md").find(".file-link"));
    key("F2");
    await w.vm.$nextTick();
    expect(dialogTitle()).toContain("重命名");
    await w.find(".n-modal").findAll("button").find((b) => b.text().trim() === "取消")!.trigger("click");
    await w.vm.$nextTick();

    key("n", { metaKey: true });
    await w.vm.$nextTick();
    expect(dialogTitle()).toContain("新建文件夹");
    await w.find(".n-modal").findAll("button").find((b) => b.text().trim() === "取消")!.trigger("click");
    await w.vm.$nextTick();

    // 复制文件 → 选中文件夹 → 粘贴
    await press(w, row("零散.md").find(".file-link"));
    key("c", { metaKey: true });
    await press(w, row("排查登录").find(".folder-node"));
    key("v", { metaKey: true });
    await flush();
    await flush();
    expect((api.notesCopy as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      [`${ROOT}/零散.md`],
      `${ROOT}/排查登录`,
    ]);
  });

  it("按修改时间排序", async () => {
    files[ROOT] = [
      { name: "排查登录", path: `${ROOT}/排查登录`, is_dir: true, modified: 10 },
      { name: "零散.md", path: `${ROOT}/零散.md`, is_dir: false, modified: 100 },
      { name: "新文件.md", path: `${ROOT}/新文件.md`, is_dir: false, modified: 300 },
    ];
    const w = await mountReady();
    const tree = w.findComponent(NSelect);
    tree.vm.$emit("update:value", "time-desc");
    await flush();
    await w.vm.$nextTick();
    const names = w.findAll(".n-tree-node").map((n) => n.text());
    expect(names.findIndex((t) => t.includes("新文件.md"))).toBeLessThan(
      names.findIndex((t) => t.includes("零散.md")),
    );
  });

  it("移动到…：树形逐层展开选目录，确认后显示完整路径", async () => {
    const w = await mountReady();
    await press(w, w.findAll(".n-tree-node").find((n) => n.text().includes("零散.md"))!.find(".file-link"));
    await menuOn(w, "零散.md", "移动到…");
    await w.vm.$nextTick();

    const dlg = w.find(".n-modal");
    expect(dlg.text(), "默认选中根目录并显示完整路径").toContain("/hub/notes");
    // 根目录默认折叠：先展开
    const rootRow = dlg.findAll(".n-tree-node")[0];
    await rootRow.find(".n-tree-node-switcher").trigger("click");
    await flush();
    const folder = dlg.findAll(".n-tree-node").find((n) => n.text().includes("排查登录"))!;
    await folder.find(".n-tree-node-content").trigger("click");
    await w.vm.$nextTick();
    expect(dlg.text()).toContain("/hub/notes/排查登录");

    const next = dlg.findAll("button").find((b) => b.text().trim() === "下一步")!;
    await next.trigger("click");
    await w.vm.$nextTick();
    expect(w.text()).toContain("确认移动");
    expect(w.text()).toContain("/hub/notes/排查登录");
    const go = w.findAll("button").find((b) => b.text().trim() === "移动")!;
    await go.trigger("click");
    await flush();
    await flush();
    expect((api.notesMove as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      [`${ROOT}/零散.md`],
      `${ROOT}/排查登录`,
    ]);
  });

  it("树空白处右键：新建文件/文件夹/粘贴；粘贴和拖拽都能到根目录", async () => {
    const w = await mountReady();
    const row = (text: string) =>
      w.findAll(".n-tree-node").find((n) => n.text().includes(text))!;
    await expandRow(w, "排查登录", () => w.text().includes("README.md"));

    // 复制文件夹里的 README → 空白处右键「粘贴」
    await press(w, row("README.md").find(".file-link"));
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true }),
    );
    await flush();

    w.find(".note-list").element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 120 }),
    );
    await flush();
    await w.vm.$nextTick();
    const labels = w.findAll(".n-dropdown-option").map((o) => o.text().trim());
    expect(labels).toContain("新建文件");
    expect(labels).toContain("新建文件夹");
    expect(labels).toContain("粘贴");
    expect(labels).not.toContain("粘贴到根目录");

    const paste = w
      .findAll(".n-dropdown-option")
      .find((o) => o.text().trim() === "粘贴")!
      .find(".n-dropdown-option-body");
    await paste.trigger("click");
    await flush();
    await flush();
    expect((api.notesCopy as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      [`${ROOT}/排查登录/README.md`],
      ROOT,
    ]);

    // 拖到树区域空白处 → notesMove 目标为根目录
    const doc = document as unknown as {
      elementFromPoint?: (x: number, y: number) => Element | null;
    };
    const original = doc.elementFromPoint;
    doc.elementFromPoint = () => w.find(".note-list").element;
    try {
      const f = row("README.md").find(".file-link");
      f.element.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
      );
      document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 40, clientY: 40 }));
      await w.vm.$nextTick();
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await flush();
      await flush();
    } finally {
      doc.elementFromPoint = original;
    }
    const moveCalls = (api.notesMove as ReturnType<typeof vi.fn>).mock.calls;
    expect(moveCalls[moveCalls.length - 1][1]).toBe(ROOT);
  });

  it("移动弹窗：确认步骤取消回到选择，不关整个弹窗", async () => {
    const w = await mountReady();
    await press(
      w,
      w.findAll(".n-tree-node").find((n) => n.text().includes("零散.md"))!.find(".file-link"),
    );
    await menuOn(w, "零散.md", "移动到…");
    await w.vm.$nextTick();
    const dlg = w.find(".n-modal");
    await dlg.findAll(".n-tree-node")[0].find(".n-tree-node-switcher").trigger("click");
    await flush();
    const folder = dlg.findAll(".n-tree-node").find((n) => n.text().includes("排查登录"))!;
    await folder.find(".n-tree-node-content").trigger("click");
    await w.vm.$nextTick();
    await w.findAll("button").find((b) => b.text().trim() === "下一步")!.trigger("click");
    await w.vm.$nextTick();
    expect(w.text()).toContain("确认移动");

    // 取消 → 回到选择步骤（弹窗还在，树还在）
    await w
      .find(".n-modal")
      .findAll("button")
      .find((b) => b.text().trim() === "取消")!
      .trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".n-modal").exists(), "取消确认不该关弹窗").toBe(true);
    expect(w.find(".n-modal .n-tree").exists(), "应回到目录选择").toBe(true);

    // 再取消 → 关闭
    await w
      .find(".n-modal")
      .findAll("button")
      .find((b) => b.text().trim() === "取消")!
      .trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".n-modal").exists()).toBe(false);
  });

  it("左侧可以折叠（按钮在面板头）", async () => {
    const w = await mountReady();
    expect(w.find(".note-head .foldbtn").exists()).toBe(true);
    await w.find(".note-head .foldbtn").trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".note-list").exists()).toBe(false);
    await w.find(".foldstrip").trigger("click");
    await w.vm.$nextTick();
    expect(w.find(".note-list").exists()).toBe(true);
  });

  it("重命名会同步已打开标签；删除要确认且会关掉标签", async () => {
    const w = await mountReady();
    await clickFile(w, "零散.md");
    expect(tabNames(w)).toEqual(["零散.md"]);

    await menuOn(w, "零散.md", "重命名");
    const input = w.find(".editbox input");
    expect((input.element as HTMLInputElement).value, "弹窗预填原名").toBe("零散.md");
    await submitDialog(w, "最终结论.md", "保存");
    expect((api.notesRename as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      `${ROOT}/零散.md`,
      "最终结论.md",
    ]);
    expect(tabNames(w), "标签跟着改名").toEqual(["最终结论.md"]);
    expect(w.text()).toContain("最终结论.md");

    // 删除：先出确认弹窗，确认后才调后端
    await menuOn(w, "最终结论.md", "删除");
    expect(w.text()).toContain("系统回收站");
    expect((api.notesDelete as ReturnType<typeof vi.fn>).mock.calls.length, "确认前不该删").toBe(0);
    await submitDialog(w, "", "删除");
    expect((api.notesDelete as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
      `${ROOT}/最终结论.md`,
    );
    expect(tabNames(w), "删掉的文件的标签要关掉").toEqual([]);
    expect(w.text()).not.toContain("最终结论.md");
  });
});