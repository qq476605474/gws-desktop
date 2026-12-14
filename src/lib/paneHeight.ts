//! 让左右分栏**填到滚动容器底边**（底部不留空）。
//!
//! 不写死 `calc(100vh - Npx)`：面板上方有多少东西是变化的（备注、自定义信息、
//! 错误提示、模式切换都可能出现），写死要么撑出滚动条、要么在底下空一块。
//! 「文档」页、需求文档、本地笔记三处共用同一套量法。

import { onBeforeUnmount, onMounted, ref, type Ref } from "vue";

export interface PaneHeightOpts {
  /** 最小高度（不同页面的内容密度不一样） */
  min: number;
  /** 底部留白（页面下内距） */
  reserve?: number;
}

export function usePaneHeight(root: Ref<HTMLElement | null>, opts: PaneHeightOpts) {
  const height = ref(0);

  function measure() {
    const el = root.value;
    if (!el) return;
    // 找**真正在滚**的那个祖先（App 的内容区）。找不到就用窗口兜底。
    let sc: HTMLElement | null = el.parentElement;
    while (sc && sc !== document.body) {
      const oy = getComputedStyle(sc).overflowY;
      if ((oy === "auto" || oy === "scroll") && sc.clientHeight > 0) break;
      sc = sc.parentElement;
    }
    const box = sc && sc !== document.body ? sc : null;
    const top = el.getBoundingClientRect().top - (box?.getBoundingClientRect().top ?? 0);
    const avail = (box?.clientHeight ?? window.innerHeight) - top;
    height.value = Math.max(opts.min, Math.floor(avail - (opts.reserve ?? 40)));
  }

  onMounted(() => window.addEventListener("resize", measure));
  onBeforeUnmount(() => window.removeEventListener("resize", measure));
  return { height, measure };
}
