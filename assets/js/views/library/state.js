/* 图书馆模块 · 共享状态与数据操作
   业务只用这里的函数与 storage 接口；主题同步器把语义色解析成具体值注入 iframe。 */
import { storage } from '../../lib/storage.js';
import { settings } from '../../lib/settings.js';
import { fontProvider } from '../../lib/fontProvider.js';
import { cssVar, isDark, currentTheme } from '../../lib/theme.js';

export const state = {
  screen: 'shelf',            // shelf | reader | stats | skills | settings
  bookId: null, book: null, view: null,
  sectionIndex: 0, fraction: 0, chapter: '', lastCfi: null,
  leftTab: 'toc', rightTab: 'ai',
  leftMode: 'open', rightOpen: true, focus: false,
  /* 右栏宽度与阅读模式（从 settings.ui 恢复） */
  ui: { rightWidth: 380, reading: 'compare' },
  pending: null,              // 当前划词选区 {text, range}
  chat: [], sessionId: null, streaming: false, abort: null,
  searchQuery: '', searchScope: 'book', searchResults: [],
  layout: { ...settings.get().layout },
  leftPaneDirty: true, rightPaneDirty: true
};

export const bus = {
  emit(name, detail) { window.dispatchEvent(new CustomEvent('lib:' + name, { detail })); },
  on(name, fn) { window.addEventListener('lib:' + name, e => fn(e.detail)); }
};

/* ---------- 主题 → 书页 iframe ---------- */
function withAlpha(hex, a) {
  const h = String(hex || '').trim().replace('#', '');
  if (!/^[0-9a-f]{3,8}$/i.test(h)) return `rgba(120,120,120,${a})`;
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h.slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}
/* 高亮色由主题语义色派生，不写死十六进制；深色降低不透明度避免刺眼 */
export function hlColor(key) {
  const v = { y: '--amber', g: '--green', b: '--accent', r: '--red' }[key] || '--amber';
  return withAlpha(cssVar(v), isDark(currentTheme()) ? 0.30 : 0.42);
}
export function readerCSS() {
  const L = state.layout;
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html { color-scheme: ${isDark(currentTheme()) ? 'dark' : 'light'}; }
    html, body { background: ${cssVar('--bg')} !important; color: ${cssVar('--text')} !important; }
    body { font-family: ${fontProvider.css(L.font)}; font-size: ${L.fs}px; line-height: ${L.lh}; }
    p, li, dd, blockquote { line-height: ${L.lh}; text-align: justify; margin-bottom: ${L.para}px; }
    h1, h2, h3, h4, h5 { color: ${cssVar('--text')}; }
    a:link, a:visited { color: ${cssVar('--accent')}; }
    img, svg { max-width: 100% !important; height: auto !important; }
    ::selection { background: ${cssVar('--accent-soft')}; color: ${cssVar('--text')}; }
    pre { white-space: pre-wrap !important; }
    aside[epub|type~="endnote"], aside[epub|type~="footnote"] { display: none; }`;
}
/* 主题切换时由事件驱动刷新，不轮询 */
export async function applyAppearance() {
  if (!state.view) return;
  try { state.view.renderer.setStyles?.(readerCSS()); } catch (e) { console.warn(e); }
  try {
    const list = await storage.listAnnotations(state.bookId);
    for (const a of list) {
      if (a.kind === 'highlight' || a.kind === 'underline') {
        state.view.deleteAnnotation?.({ value: a.cfi });
        /* 必须带 key/kind：绘制回调靠它们区分颜色与下划线，只传 color 会让下划线退化成琥珀高亮 */
        state.view.addAnnotation?.({ value: a.cfi, key: a.color, kind: a.kind });
      }
    }
  } catch (e) { console.warn(e); }
}
window.addEventListener('wb:theme', () => applyAppearance());

/* ---------- 数据操作（业务不出现 indexedDB 字样） ---------- */
/* 标注列表按书缓存：万级标注时避免重复读 IDB；写入/删除即失效 */
const annCache = new Map();
window.addEventListener('wb:data-restored', () => annCache.clear());
export const data = {
  books: () => storage.listBooks(),
  book: id => storage.getBook(id),
  saveBook: b => storage.putBook(b),
  async removeBook(id) {
    /* 先记下卡片 id 再删卡片：复习记录挂在卡片上，顺序反了就查不到该清哪些记录 */
    const cardIds = new Set((await storage.listCards(id)).map(c => c.id));
    for (const log of await storage.listReviewLogs()) {
      if (cardIds.has(log.cardId)) await storage.deleteReviewLog(log.id);
    }
    for (const [list, del] of [
      [storage.listAnnotations, storage.deleteAnnotation],
      [storage.listBookmarks, storage.deleteBookmark],
      [storage.listSessions, storage.deleteSession],
      [storage.listCards, storage.deleteCard],
      [storage.listStudySessions, storage.deleteStudySession]
    ]) {
      const rows = await list.call(storage, id);
      for (const r of rows) await del.call(storage, r.id);
    }
    await storage.clearChunks(id);
    await storage.deleteBook(id);
  },
  annotations: async bookId => {
    if (annCache.has(bookId)) return annCache.get(bookId);
    const rows = await storage.listAnnotations(bookId);
    annCache.set(bookId, rows);
    return rows;
  },
  saveAnnotation: async a => { annCache.delete(a.bookId); return storage.putAnnotation(a); },
  deleteAnnotation: async id => {
    const owner = [...annCache.keys()].find(k => (annCache.get(k) || []).some(a => a.id === id));
    if (owner) annCache.delete(owner);
    return storage.deleteAnnotation(id);
  },
  bookmarks: bookId => storage.listBookmarks(bookId),
  saveBookmark: b => storage.putBookmark(b),
  deleteBookmark: id => storage.deleteBookmark(id),
  sessions: bookId => storage.listSessions(bookId),
  saveSession: s => storage.putSession(s),
  deleteSession: id => storage.deleteSession(id),
  skills: () => storage.listSkills(),
  saveSkill: s => storage.putSkill(s),
  deleteSkill: id => storage.deleteSkill(id),
  chunks: bookId => storage.listChunks(bookId),
  meta: (k, v) => v === undefined ? storage.getMeta(k) : storage.putMeta(k, v)
};

export function currentBookTitle() { return state.book?.title || '这本书'; }
export function chapterCount() { return state.view?.book?.sections?.length || 0; }
