/* 翻页 / 滚轮翻页 / 位置恢复（阶段 5.2a 从 reader.js 抽出）
   负责：restoreCfi（字号/行距/页宽变更后按 CFI 精确回位）、restoreFraction（分页↔滚动按书级进度回位）、
   turnPage（所有用户主动翻页都走这里）、maybeWheelTurn（分页模式滚轮翻页）。
   位置变更后的状态同步（onRelocate）在 navigation.js。 */
import { state } from '../state.js';
import { rs } from './readerState.js';

/* 字号/行距/页宽/字体变更后按 CFI 精确回位：
   重排完成时机不确定，必须等样式落定再跳，否则会跳到旧布局的位置（实测会前移半页）；
   同一 CFI 重复跳转是幂等的，补跳一次兜住慢重排。 */
export function restoreCfi(cfi) {
  if (!cfi || !state.view) return;
  clearTimeout(rs.restoreTimer);
  rs.restoreTimer = setTimeout(() => {
    state.view?.goTo(cfi).catch(() => {});
    setTimeout(() => state.view?.goTo(cfi).catch(() => {}), 400);
  }, 180);
}

/* 分页↔滚动切换会重建文档，此刻 CFI 的 rect 不可靠，只能按「书级进度」回位（误差一页内） */
export function cancelRestoreFraction() {
  for (const t of rs.restoreFractionTimers) clearTimeout(t);
  rs.restoreFractionTimers = [];
}

export function restoreFraction(frac) {
  cancelRestoreFraction();
  if (!(frac > 0)) return;
  /* 只排一次：切 flow 的重排很快落定；原来 300/800/1500 三连发，用户刚翻的页
     会在 300ms 被 goToFraction(旧位置) 拉回第 1 页（2026-12-17 复现）。 */
  rs.restoreFractionTimers.push(setTimeout(() => {
    rs.restoreFractionTimers = [];
    state.view?.goToFraction(frac).catch(() => {});
  }, 300));
}

/* 所有「用户主动翻页」都走这里：先取消切模式后的回位定时器，再翻页。 */
export function turnPage(dir) {
  cancelRestoreFraction();
  if (!state.view) return;
  return dir > 0 ? state.view.next() : state.view.prev();
}

/* 分页模式的滚轮翻页（累计阈值 + 350ms 防抖，避免触控板惯性连翻多页） */
export function maybeWheelTurn(e) {
  if (state.layout?.mode !== 'paginated' || e.ctrlKey) return;
  if (Math.abs(e.deltaY) < 4) return;
  e.preventDefault();
  const now = Date.now();
  if (now - rs.lastWheelTurn < 350) return;
  rs.lastWheelTurn = now;
  void turnPage(e.deltaY > 0 ? 1 : -1);
}
