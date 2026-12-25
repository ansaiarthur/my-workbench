/* 图书馆模块 · 共享状态与数据操作
   业务只用这里的函数与 storage 接口；主题同步器把语义色解析成具体值注入 iframe。 */
import { storage } from '../../lib/storage.js';
import { createLruCache } from '../../lib/lruCache.js';
import { librarySettings as settings } from './settings.js';
import { fontProvider } from '../../lib/fontProvider.js';
import { cssVar, isDark, currentTheme } from '../../lib/theme.js';
import { registerCache, CACHE_EVENTS } from '../../lib/cacheRegistry.js';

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
/* 书页样式：默认「尊重原书」，本项目的排版只作兜底。
   实现原理是 CSS 层叠而不是 JS 判断——书里几乎都用类选择器（.calibre2 { text-indent:2em }），
   特异性高于本文件的元素选择器（p { ... }），所以只要我们不写 !important，书自然赢；
   书没声明该属性时，我们的普通声明才生效，正好就是「兜底」语义。
   用户打开「强制我的排版」后才加 !important 反向压过书。

   【字体是唯一的例外，始终强制】
   字号/行距/缩进/段距可以「书优先」，因为它们属于书的版式设计；
   但字体是用户在设置面板里主动挑的——选了没反应，那不是「尊重原书」，那是功能坏了。
   实测：书里只要写了 .calibre2 { font-family: 某字体 }，我们的 body 规则就被类选择器压过，
   切「等宽」正文纹丝不动。所以 font-family 一律 !important，并且要覆盖到正文常见容器上，
   只写在 body 上不够（书的类规则会盖住继承值）。SageRead 的默认值也是这个取舍：
   overrideLayout:false 但 overrideFont:true。
   代码块保留等宽——那是语义，不是排版偏好。

   为什么背景/文字色始终 !important：项目有 15 套主题，书普遍硬编码白底黑字，
   不强制的话深色主题下会闪出一整页白纸。这属于主题契约，不是排版偏好。 */
export function readerCSS() {
  const L = state.layout;
  /* 强制档：用户显式要求「我的排版优先」时才加 important */
  const F = L.overrideLayout ? ' !important' : '';
  const font = fontProvider.css(L.font);
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html { color-scheme: ${isDark(currentTheme()) ? 'dark' : 'light'}; }
    html, body { background: ${cssVar('--bg')} !important; color: ${cssVar('--text')} !important; }
    /* 字号必须落在 html 上：书的字号几乎都是 em（.calibre{font-size:0.875em}），
       em 相对父级计算，基准放 body 会被书的 body 规则顶掉，滑块就失灵了。
       放 html 后书里的相对字号链仍按原比例缩放，只是整体随滑块变化。 */
    html { font-size: ${L.fs}px${F}; }
    body { font-size: ${L.fs}px${F}; line-height: ${L.lh}${F}; }
    /* 字体强制：正文常见容器全覆盖，否则书的类规则会盖住继承来的字体 */
    body, p, li, dd, dt, blockquote, td, th, figcaption, section, article,
    div:not(:has(pre)) { font-family: ${font} !important; }
    pre, code, kbd, samp, tt { font-family: ${fontProvider.css('mono')} !important; }
    /* 段落：书没写才用这里的行距/缩进/段距。缩进按中文排版惯例默认 2 字，
       但书自己声明了 text-indent 时（含 0）一律以书为准。 */
    p, li, dd, blockquote {
      line-height: ${L.lh}${F};
      text-align: justify${F};
      text-indent: ${L.indent}em${F};
      margin-bottom: ${L.para}px${F};
    }
    /* 这几类本来就不该首行缩进：书里常忘了写，属于排版惯例的兜底 */
    h1, h2, h3, h4, h5, h6, figcaption, caption, th,
    li p, ol p, ul p, blockquote p { text-indent: 0${F}; }
    h1, h2, h3, h4, h5 { color: ${cssVar('--text')}; }
    a:link, a:visited { color: ${cssVar('--accent')}; }
    img, svg { max-width: 100% !important; height: auto !important; }
    ::selection { background: ${cssVar('--accent-soft')}; color: ${cssVar('--text')}; }
    pre { white-space: pre-wrap !important; }
    /* 书里把图片单独成段的写法：缩进会让图偏右，必须清掉 */
    p:has(> img:only-child), p:has(> span:only-child > img:only-child) { text-indent: 0${F}; }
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
/* 标注列表按书缓存：万级标注时避免重复读 IDB；写入/删除即失效。
   上限 20 本书，与 search.js 的 chunks 缓存同口径（性能契约 C3 的示例值）：
   标注是内存里的对象引用而不是深拷贝，20 本书的数组常驻开销可控；被淘汰的书
   下次打开时重读一次 IDB 即可，比「用多久就常驻多少本」划算。 */
const annCache = createLruCache(20);
/* 书架列表的会话级缓存：同一次运行里反复 render（搜索/筛选/拖拽）不再每次全量 listBooks。
   saveBook / removeBook 会失效。只缓存元数据（books.json 6.8KB），不涉及 EPUB 文件。 */
let booksCache = null;
let booksPromise = null;
function invalidateBooksCache() { booksCache = null; booksPromise = null; }
/* 阶段 4.4：两个缓存（标注 / 书架列表）的失效订阅统一登记到 CacheRegistry。
   写入后的局部失效（saveAnnotation 删对应书、saveBook 清书架）仍走各自的显式调用。 */
registerCache('library.annotations', {
  events: [CACHE_EVENTS.DATA_RESTORED],
  invalidate: () => annCache.clear()
});
registerCache('library.books', {
  events: [CACHE_EVENTS.DATA_RESTORED],
  invalidate: () => invalidateBooksCache()
});
export const data = {
  books: () => {
    if (booksCache) return Promise.resolve(booksCache);
    if (!booksPromise) booksPromise = storage.listBooks().then(bs => { booksCache = bs; return bs; }, err => { booksPromise = null; throw err; });
    return booksPromise;
  },
  book: id => storage.getBook(id),
  saveBook: async b => { const r = await storage.putBook(b); invalidateBooksCache(); return r; },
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
    invalidateBooksCache();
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
