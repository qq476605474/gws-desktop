//! 标签页的**批量关闭**规则（「文档」页与需求详情共用）。
//!
//! 右键菜单里的「关闭其它 / 关闭左侧 / 关闭右侧」都是"保留哪一段"的切片，
//! 跟标签的具体类型（文档页的 tab 带分支、需求详情的不带）无关，所以做成
//! 纯函数放在这里，两个页面各自把结果接回去即可 —— 免得两处各写一份、
//! 边界（点第一/最后一个）慢慢漂。

/** 只留 `index` 那一个。 */
export function keepOnly<T>(tabs: T[], index: number): T[] {
  const t = tabs[index];
  return t === undefined ? tabs : [t];
}

/** 关掉 `index` 左边的（保留它和右边的）。 */
export function dropLeft<T>(tabs: T[], index: number): T[] {
  return index <= 0 ? tabs : tabs.slice(index);
}

/** 关掉 `index` 右边的（保留它和左边的）。 */
export function dropRight<T>(tabs: T[], index: number): T[] {
  return index < 0 ? tabs : tabs.slice(0, index + 1);
}