//! 左右分栏的**拖拽调宽**（「文档」页与需求文档共用）。
//!
//! 左栏宽度拖一次就记住（`localStorage`，按页面各存一份）—— 每个人对阅读区的
//! 期望宽度不一样，每次进页面重拖很烦。宽度不放进 hub 设置：它纯粹是本机的观感。
//!
//! 松手之前不动 localStorage（拖动过程中每帧写一次没必要）；拖到容器外松手也能
//! 结束 —— 移动监听挂在 `document` 上，`mouseup` 同样。

import { onBeforeUnmount, ref } from "vue";

/** 调宽的下限；上限由调用方按「容器宽 − 阅读区最小宽」算。 */
const MIN_WIDTH = 180;
/** localStorage 里存的值也夹一层，防止手改/旧数据把界面撑坏。 */
const HARD_MAX = 900;

export interface DragWidthOpts {
  /** `localStorage` key（每个页面一份） */
  key: string;
  /** 没有存过时的默认宽度 */
  fallback: number;
  min?: number;
  /** 运行时上限（通常是「容器宽 − 阅读区最小宽」） */
  max?: () => number;
}

/** 夹到 [min, max] 并取整。 */
export function clampWidth(w: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(w)));
}

/**
 * 左栏宽度 + 拖拽手柄的按下事件。
 *
 * 用法：`<div class="handle" @mousedown="startResize">`，`:style` 用 `width`。
 */
export function useDragWidth(opts: DragWidthOpts) {
  const min = opts.min ?? MIN_WIDTH;

  function read(): number {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(opts.key);
    } catch {
      // 隐私模式 / 存储被禁：用默认宽度，不影响功能
    }
    const n = raw === null ? NaN : Number(raw);
    return clampWidth(Number.isFinite(n) ? n : opts.fallback, min, HARD_MAX);
  }

  const width = ref(read());
  const dragging = ref(false);
  let startX = 0;
  let startW = 0;

  function maxNow(): number {
    const box = opts.max?.() ?? HARD_MAX;
    // 容器还没量出来（0）或很窄时别把下限顶没了
    return Math.max(min + 120, Math.min(box, HARD_MAX));
  }

  function onMove(e: MouseEvent) {
    if (!dragging.value) return;
    width.value = clampWidth(startW + (e.clientX - startX), min, maxNow());
  }

  function stop() {
    if (!dragging.value) return;
    dragging.value = false;
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", stop);
    document.body.classList.remove("col-resizing");
    try {
      localStorage.setItem(opts.key, String(width.value));
    } catch {
      // 存不了就算了（下次用默认宽度）
    }
  }

  function startResize(e: MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging.value = true;
    startX = e.clientX;
    startW = width.value;
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", stop);
    document.body.classList.add("col-resizing");
  }

  // 拖到一半切页面：把监听和全局光标状态收拾干净
  onBeforeUnmount(() => {
    if (!dragging.value) return;
    dragging.value = false;
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", stop);
    document.body.classList.remove("col-resizing");
  });

  return { width, dragging, startResize };
}