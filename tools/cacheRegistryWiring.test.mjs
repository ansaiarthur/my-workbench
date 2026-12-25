/* 阶段 4 · 任务 4.4 测试（二）：真实模块接线 —— search / state / stats / review 的缓存失效走 CacheRegistry
   ────────────────────────────────────────────────────────────────
   用 node:module 的 registerHooks 只替换叶子依赖（storage / foliate / perf / fontProvider / theme / settings），
   其余代码（search.getChunks、state.data.annotations/books、stats、review 注册）全部真跑。
   假 window：addEventListener/removeEventListener/dispatchEvent；统计每个事件挂了多少监听。
   断言：
     · 5 个缓存名全部登记、事件正确；
     · 每个事件只有 1 个 registry 监听（data-restored 另有 review.js 的 1 个 UI reload 监听）；
     · dispatch('wb:data-restored') → search 的 chunkCache / state 的 annCache / booksCache 全部失效（重新读数据）；
     · dispatch('wb:chunks-changed', {bookId}) → 只删那本书的 chunkCache，其它书仍命中；无 detail 不误删；
     · dispatch('wb:cards-changed') → 不报错、无缓存订阅（0 命中）；
     · 直接 reg.invalidate('library.search.chunks') 也能失效。

   运行：node tools/cacheRegistryWiring.test.mjs */

import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 项目 package.json 无 "type":"module"（Electron 主进程需要 CJS），动态 import .js 里的 ESM
   会打 MODULE_TYPELESS_PACKAGE_JSON 警告——预期噪声，静音（其它 warning 照常）。 */
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}

/* ---------- 叶子依赖替身 ---------- */

const MOCK_STORAGE = `
export const storage = {
  calls: { listChunks: [], listAnnotations: [], listBooks: [] },
  async listChunks(bookId) { this.calls.listChunks.push(bookId); return [{ id: bookId + ':0', bookId, text: 'text-' + bookId, index: 0 }]; },
  async listAnnotations(bookId) { this.calls.listAnnotations.push(bookId); return [{ id: 'ann-' + bookId, bookId, text: 'a' }]; },
  async listBooks() { this.calls.listBooks.push(1); return [{ id: 'b1', title: '书1' }]; },
  async getBook() { return null; },
  async putBook(b) { return b; },
  async putAnnotation(a) { return a; },
  async deleteAnnotation() { return true; },
  async listCards() { return []; },
  async listReviewLogs() { return []; },
  async listBookmarks() { return []; },
  async listSessions() { return []; },
  async listSkills() { return []; },
  async listStudySessions() { return []; },
  async deleteReviewLog() { return true; }, async deleteBookmark() { return true; }, async deleteSession() { return true; },
  async deleteCard() { return true; }, async deleteStudySession() { return true; }, async clearChunks() { return true; }, async deleteBook() { return true; },
  async putBookmark(b) { return b; }, async putSession(s) { return s; }, async putSkill(s) { return s; }, async putStudySession(s) { return s; },
  async putReviewLog(r) { return r; }, async putCard(r) { return r; }, async putChunks() { return true; }
};
`;
const MOCK_FOLIATE = `export async function makeBook() { return { sections: [], toc: [] }; }`;
const MOCK_PERF = `export function mark() {} export function measure() {}`;
const MOCK_FONT = `export const fontProvider = { list: async () => [], css: async () => '', add: async () => {}, restore: async () => {}, restoreDefaults: async () => {} };`;
const MOCK_THEME = `export const cssVar = () => '#000'; export const isDark = () => false; export const currentTheme = () => 'chenwu';`;
const MOCK_SETTINGS = `export const librarySettings = { get: () => ({ layout: {}, ui: {}, study: {}, chat: {}, webSearch: {} }), save() {}, replace() {}, onChange() { return () => {}; }, raw() { return {}; } };`;

const MOCKS = new Map([
  ['assets/js/lib/storage.js', MOCK_STORAGE],
  ['assets/js/foliate/view.js', MOCK_FOLIATE],
  ['assets/js/lib/perf.js', MOCK_PERF],
  ['assets/js/lib/fontProvider.js', MOCK_FONT],
  ['assets/js/lib/theme.js', MOCK_THEME],
  ['assets/js/views/library/settings.js', MOCK_SETTINGS]
].map(([rel, src]) => [path.resolve(WORK, rel).toLowerCase(), src]));

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) {
      let p;
      try { p = fileURLToPath(url).toLowerCase(); } catch { /* ignore */ }
      if (p && MOCKS.has(p)) return { format: 'module', source: MOCKS.get(p), shortCircuit: true };
    }
    return nextLoad(url, context);
  }
});

/* ---------- 假 window / document ---------- */

const listeners = new Map();
const fakeWindow = {
  addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
  removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
  dispatchEvent(ev) { const set = listeners.get(ev.type); if (set) for (const fn of [...set]) fn(ev); return true; },
  listenerCount(type) { return listeners.has(type) ? listeners.get(type).size : 0; }
};
globalThis.window = fakeWindow;
globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } };

const importRel = rel => import(pathToFileURL(path.join(WORK, rel)).href);
const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  /* 1) 先加载 registry：window 已存在 → 自动 attach */
  const reg = await importRel('assets/js/lib/cacheRegistry.js');
  eq('window 存在时 import 自动 attach', reg.registryStats().attached, true);
  eq('attach 时为三个已知事件各挂 1 个监听', [fakeWindow.listenerCount('wb:data-restored'), fakeWindow.listenerCount('wb:chunks-changed'), fakeWindow.listenerCount('wb:cards-changed')], [1, 1, 1]);

  /* 2) 加载真实模块（顺序：search → state → stats → review） */
  const search = await importRel('assets/js/views/library/search.js');
  const stateMod = await importRel('assets/js/views/library/state.js');
  const stats = await importRel('assets/js/views/library/stats.js');
  const review = await importRel('assets/js/views/library/review.js');
  const { storage } = await importRel('assets/js/lib/storage.js');

  console.log('\n[1] 登记情况');
  const names = reg.listCaches().map(c => c.name).sort();
  eq('5 个缓存全部登记', names, ['library.annotations', 'library.books', 'library.review.state', 'library.search.chunks', 'library.stats']);
  const byName = Object.fromEntries(reg.listCaches().map(c => [c.name, c.events]));
  eq('search.chunks 订阅 data-restored + chunks-changed', byName['library.search.chunks'], ['wb:data-restored', 'wb:chunks-changed']);
  eq('annotations 订阅 data-restored', byName['library.annotations'], ['wb:data-restored']);
  eq('books 订阅 data-restored', byName['library.books'], ['wb:data-restored']);
  eq('stats 订阅 data-restored', byName['library.stats'], ['wb:data-restored']);
  eq('review.state 订阅 data-restored', byName['library.review.state'], ['wb:data-restored']);
  eq('data-restored 监听数 = registry 1 + review UI reload 1', fakeWindow.listenerCount('wb:data-restored'), 2);
  eq('chunks-changed 监听数 = registry 1（不再有模块自己挂）', fakeWindow.listenerCount('wb:chunks-changed'), 1);
  eq('cards-changed 监听数 = registry 1', fakeWindow.listenerCount('wb:cards-changed'), 1);

  console.log('\n[2] search chunkCache：data-restored 清空 / chunks-changed 只删那本书');
  eq('首次 getChunks(b1) 读 storage', (await search.getChunks('b1')).length, 1);
  await search.getChunks('b1');
  eq('第二次命中缓存（listChunks 仅 1 次）', storage.calls.listChunks, ['b1']);
  fakeWindow.dispatchEvent({ type: 'wb:data-restored' });
  await search.getChunks('b1');
  eq('data-restored 后重新读取（chunkCache 已清空）', storage.calls.listChunks, ['b1', 'b1']);
  await search.getChunks('b2');
  eq('b2 首次读取', storage.calls.listChunks, ['b1', 'b1', 'b2']);
  fakeWindow.dispatchEvent({ type: 'wb:chunks-changed', detail: { bookId: 'b1' } });
  await search.getChunks('b1');
  await search.getChunks('b2');
  eq('chunks-changed {bookId:b1} → 只重读 b1，b2 仍命中', storage.calls.listChunks, ['b1', 'b1', 'b2', 'b1']);
  fakeWindow.dispatchEvent({ type: 'wb:chunks-changed', detail: { bookId: 'other-book' } });
  await search.getChunks('b1'); await search.getChunks('b2');
  eq('chunks-changed 别的书 → b1/b2 都不受影响', storage.calls.listChunks.length, 4);
  fakeWindow.dispatchEvent({ type: 'wb:chunks-changed' });
  await search.getChunks('b1'); await search.getChunks('b2');
  eq('chunks-changed 无 detail → 不误删任何缓存（与旧行为一致）', storage.calls.listChunks.length, 4);
  reg.invalidateEvent('wb:chunks-changed', { bookId: 'b1' });
  await search.getChunks('b1');
  eq('直接调 reg.invalidateEvent(chunks-changed, {bookId}) 同样生效', storage.calls.listChunks.length, 5);
  eq('invalidateChunks(b1) 导出函数仍可用', (search.invalidateChunks('b1'), await search.getChunks('b1'), storage.calls.listChunks.length), 6);

  console.log('\n[3] state：annCache / booksCache 经 registry 失效');
  await stateMod.data.annotations('b1');
  await stateMod.data.annotations('b1');
  eq('annotations 第二次命中缓存（listAnnotations 1 次）', storage.calls.listAnnotations, ['b1']);
  await stateMod.data.books();
  await stateMod.data.books();
  eq('books 第二次命中缓存（listBooks 1 次）', storage.calls.listBooks.length, 1);
  fakeWindow.dispatchEvent({ type: 'wb:data-restored' });
  await stateMod.data.annotations('b1');
  await stateMod.data.books();
  eq('data-restored 后 annotations 重新读取', storage.calls.listAnnotations, ['b1', 'b1']);
  eq('data-restored 后 books 重新读取', storage.calls.listBooks.length, 2);
  eq('reg.invalidate(单缓存 library.annotations) → 只失效标注缓存', reg.invalidate('library.annotations'), true);
  await stateMod.data.annotations('b1');
  eq('invalidate 后 annotations 重新读取', storage.calls.listAnnotations, ['b1', 'b1', 'b1']);
  eq('reg.invalidate(单缓存 library.books) → books 缓存失效', (reg.invalidate('library.books'), await stateMod.data.books(), storage.calls.listBooks.length), 3);
  await search.getChunks('b2');
  eq('同一次 data-restored 也让 chunkCache 失效（b2 重读）', storage.calls.listChunks.length, 7);
  await stateMod.data.annotations('b1');
  eq('其它写路径显式失效不受影响：saveAnnotation 后缓存删除（此处仅确认方法存在）', typeof stateMod.data.saveAnnotation, 'function');

  console.log('\n[4] stats / review 登记 + 事件不报错');
  ok('stats 模块导出 resetStatsCache 仍在（兼容旧调用）', typeof stats.resetStatsCache === 'function');
  ok('review 模块可正常加载（注册了 library.review.state）', typeof review.mountReview === 'function');
  let threw = null;
  try { fakeWindow.dispatchEvent({ type: 'wb:cards-changed' }); } catch (e) { threw = e; }
  ok('dispatch cards-changed 不抛错（无缓存订阅时安全）', !threw, threw && threw.message);
  eq('cards-changed 事件计数 +1（registry 统一监听仍统计）', reg.registryStats().events['wb:cards-changed'] >= 1, true);
  eq('cards-changed 命中 0 个缓存（当前没有缓存依赖卡片事件）', reg.invalidateEvent('wb:cards-changed'), 0);

  /* 事件计数/统计 */
  const rs = reg.registryStats();
  ok('registry 统计：data-restored ≥ 2 次、chunks-changed ≥ 4 次、errors=0', rs.events['wb:data-restored'] >= 2 && rs.events['wb:chunks-changed'] >= 4 && rs.errors === 0, JSON.stringify(rs));
  ok('invalidations 计数 > 0', rs.invalidations > 0);
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
