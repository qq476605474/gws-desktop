//! 屏蔽 WebView 的**系统默认右键菜单**（Reload / Back / Inspect…）。
//!
//! 实测反馈：在界面的空白处/非交互区域右键会弹出浏览器的默认菜单，和桌面应用
//! 的观感不符，也容易误点。输入框/文本域保留系统菜单 —— 复制、粘贴还要用。
//!
//! 我们自己实现的右键菜单（标签栏、本地笔记树）不受影响：它们在 `contextmenu`
//! 里自己 `preventDefault` 并弹出菜单，全局这一层再 prevent 一次没有副作用。

/** 在 `contextmenu` 上调用：非输入控件统一拦掉默认菜单。 */
export function blockDefaultContextMenu(e: MouseEvent) {
  const t = e.target as HTMLElement | null;
  if (t?.closest('input, textarea, [contenteditable="true"]')) return;
  e.preventDefault();
}

/** 全局安装（App 启动时调一次）。 */
export function installContextMenuGuard() {
  document.addEventListener("contextmenu", blockDefaultContextMenu);
}
