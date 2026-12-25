/* 图书馆模块 · 共享状态与事件总线（阶段 5.2c 从 state.js 抽出）
   ────────────────────────────────────────────────────────────────
   `state`：模块内共享的界面/数据状态（不持久化；设置由 settings.js 管）。
   `bus`：模块内事件（lib:xxx，基于 window CustomEvent）；on() 返回解绑函数，
   模块 unmount 时必须调用它撤掉监听（模块契约要求，避免切走再回来叠加监听）。
   `currentBookTitle` / `chapterCount`：基于 state 的只读派生。
   其它职责：数据访问门面在 dataAccess.js；主题/排版 CSS 在 appearance.js；
   本文件由 state.js 聚合 re-export（既有 import 路径不变）。 */
import { librarySettings as settings } from './settings.js';

export const state = {
  screen: 'shelf',            // shelf | reader | stats | skills | settings
  bookId: null, book: null, view: null,
  sectionIndex: 0, sectionFraction: 0, fraction: 0, chapter: '', lastCfi: null,
  leftTab: 'toc', rightTab: 'ai',
  leftMode: 'open', rightOpen: true, focus: false,
  /* 右栏宽度与阅读模式（从 settings.ui 恢复） */
  ui: { rightWidth: 380, reading: 'compare' },
  pending: null,              // 当前划词选区 {text, range}
  chat: [], sessionId: null, streaming: false, abort: null,
  searchQuery: '', searchScope: 'book', searchResults: [],
  /* 书架浏览状态：当前所在的「文件夹」（= book.group），以及标签筛选。
     空字符串表示在书库根层。 */
  shelfQuery: '', shelfFilter: 'all', shelfView: 'grid', shelfGroup: '', shelfTag: '',
  layout: { ...settings.get().layout },
  leftPaneDirty: true, rightPaneDirty: true
};

export const bus = {
  emit(name, detail) { window.dispatchEvent(new CustomEvent('lib:' + name, { detail })); },
  /* 返回解绑函数：模块 unmount 时必须能撤掉自己注册的监听，
     否则切走再回来会重复叠加（模块契约要求）。 */
  on(name, fn) {
    const handler = e => fn(e.detail);
    window.addEventListener('lib:' + name, handler);
    return () => window.removeEventListener('lib:' + name, handler);
  }
};

export function currentBookTitle() { return state.book?.title || '这本书'; }
export function chapterCount() { return state.view?.book?.sections?.length || 0; }
