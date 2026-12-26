/* 导入即建索引 + 检索（书内 / 全库）
   零依赖轻量索引：中文按「单字 + 相邻双字」、英文按词，导入时预处理并存进 chunks 表；
   搜索时只匹配预处理结果，不重新解析 EPUB。
   注：AI 提问不再从书里检索（直接交给模型），所以没有向量化与 RAG 召回。 */
import { makeBook } from '../../foliate/view.js';
import { storage } from '../../lib/storage.js';
import { createLruCache } from '../../lib/lruCache.js';
import { mark, measure } from '../../lib/perf.js';
import { registerCache, CACHE_EVENTS } from '../../lib/cacheRegistry.js';

function tokens(text) {
  const s = String(text).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const out = new Set();
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\w/.test(c) && /[a-z0-9]/.test(c)) {
      let j = i;
      while (j < s.length && /[a-z0-9]/.test(s[j])) j++;
      if (j - i > 1) out.add(s.slice(i, j));
      i = j - 1;
    } else {
      out.add(c);
      if (i + 1 < s.length) out.add(s.slice(i, i + 2));
    }
  }
  return Array.from(out).slice(0, 160);
}
function tocLabel(toc, href) {
  if (!toc) return '';
  for (const t of toc) {
    if (t.href && href && (t.href === href || t.href.split('#')[0] === href.split('#')[0])) return t.label || '';
    if (t.subitems?.length) { const r = tocLabel(t.subitems, href); if (r) return r; }
  }
  return '';
}
function sliceText(text, size) {
  const parts = text.split(/(?<=[。！？；!?;])|\n+/).map(s => s.trim()).filter(Boolean);
  const out = [];
  let buf = '', overlap = '';
  for (const p of parts) {
    if ((buf + p).length > size && buf) {
      out.push(overlap + buf);
      overlap = buf.slice(-Math.min(60, buf.length));
      buf = p;
    } else buf += p;
  }
  if (buf.trim()) out.push(overlap + buf);
  return out.length ? out : [text.slice(0, size)];
}

/* 返回每本书的章节切片；同时统计全书字数 */
/* 大书搜索优化：chunks 与 token 集合都缓存，避免每次搜索都读 IDB、重建 Set。
   2026-12-17 实测：全库 index 12 个文件共 13.4MB（单本最大 4.2MB），原来的上限 20
   等于「全库永远全在内存」。缩到 3：最多只留最近搜的 3 本（最坏约 8.3MB 原始 JSON），
   淘汰后下次搜到重读一次即可。 */
const chunkCache = createLruCache(3);  // bookId -> chunks[]（20 → 3，2026-12-17）
const tokenSets = new WeakMap();       // chunk -> Set(tokens)
const lowerText = new WeakMap();       // chunk -> 小写正文
const setOf = c => { let v = tokenSets.get(c); if (!v) { v = new Set(c.tokens || []); tokenSets.set(c, v); } return v; };
const lowerOf = c => { let v = lowerText.get(c); if (!v) { v = String(c.text || '').toLowerCase(); lowerText.set(c, v); } return v; };
export async function getChunks(bookId) {
  if (chunkCache.has(bookId)) return chunkCache.get(bookId);
  const rows = await storage.listChunks(bookId);
  chunkCache.set(bookId, rows);
  return rows;
}
export function invalidateChunks(bookId) { chunkCache.delete(bookId); }
/* 阶段 4.4：失效订阅统一登记到 CacheRegistry（不再自己 addEventListener）。
   语义与原来一致：数据恢复 → 清空全部；某本书索引变化 → 只删那本书。 */
registerCache('library.search.chunks', {
  events: [CACHE_EVENTS.DATA_RESTORED, CACHE_EVENTS.CHUNKS_CHANGED],
  invalidate: ({ event, detail }) => {
    if (event === CACHE_EVENTS.DATA_RESTORED) { chunkCache.clear(); return; }
    const id = detail && detail.bookId;
    if (id) chunkCache.delete(id);
  }
});

export async function buildIndex(bookId, file, onProgress, parsedBook) {
  const b = parsedBook || await makeBook(file);
  const size = 500;   // 切片大小；只服务站内搜索，不再参与 AI 上下文
  const chunks = [];
  let words = 0;
  const sections = b.sections || [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    let text = '';
    try {
      const doc = await sec.createDocument();
      text = (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
    } catch { continue; }
    if (!text) continue;
    words += (text.match(/[\u4e00-\u9fa5]|[a-z0-9]+/gi) || []).length;
    const chapter = tocLabel(b.toc, sec.id) || `第 ${i + 1} 节`;
    for (const part of sliceText(text, size)) {
      chunks.push({
        index: chunks.length, bookId, chapter, chapterIndex: i,
        href: sec.id, cfi: sec.cfi || '', text: part,
        tokens: tokens(part), vector: null
      });
    }
    if (i % 8 === 0) onProgress?.({ done: i + 1, total: sections.length, chunks: chunks.length });
    await new Promise(r => setTimeout(r, 0));   // 让出主线程，导入期间 UI 不卡顿
  }
  await storage.clearChunks(bookId);
  await storage.putChunks(bookId, chunks);
  chunkCache.set(bookId, chunks);   // 导入后立即可搜，且首搜不用再读 IDB
  onProgress?.({ done: sections.length, total: sections.length, chunks: chunks.length, finished: true });
  return { chunks, words, chapters: sections.length };
}

/* 结果：包含章节、上下文片段、命中词高亮位置 */
export async function search(query, scope = 'book', bookId) {
  mark('mw:search-start');
  try {
    return await searchInner(query, scope, bookId);
  } finally {
    mark('mw:search-end');
    measure('mw:search', 'mw:search-start', 'mw:search-end');
  }
}

async function searchInner(query, scope = 'book', bookId) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const qt = tokens(q);
  const books = await storage.listBooks();
  const targets = scope === 'book' ? books.filter(b => b.id === bookId) : books;
  const out = [];
  for (const b of targets) {
    const chunks = await getChunks(b.id);
    if (!chunks.length) continue;
    for (const c of chunks) {
      const set = setOf(c);
      let score = 0;
      for (const t of qt) if (set.has(t)) score += t.length > 1 ? 2 : 1;
      if (!score) continue;
      const lower = lowerOf(c);
      if (lower.includes(q)) score += 8;
      if (!score) continue;
      const pos = lower.indexOf(q);
      const from = Math.max(0, (pos < 0 ? 0 : pos) - 30);
      out.push({
        bookId: b.id, bookTitle: b.title, chapter: c.chapter, href: c.href,
        chunkIndex: c.index, score, excerpt: (from ? '…' : '') + c.text.slice(from, from + 120) + '…'
      });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 200);
}
