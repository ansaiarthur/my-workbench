/* 探针 98：薄弱点信号接上阶段 4 数据（阶段 7 优先修复项 4）
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762（guide-mock）。
   验收点：
     · 卡片 lapses / partialCount / lastOutcome 的失败证据 → buildWeakPointSignals
     · runChapterGuide 把 weakPoints 带进 guideState.signals
     · 引导上下文徽标出现「薄弱点 N」
     · 发给模型的 prompt 的【读者关注】含「最近回忆薄弱」+ 该问题
   不依赖 reviewLogs 的额外查询（直接用卡片字段，阶段 4 已写）。 */
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { renderPanes } from '../../assets/js/views/library/reader/panes.js';
import { runChapterGuide } from '../../assets/js/views/library/guideUI.js';
import { guideState } from '../../assets/js/views/library/study/chapterGuide.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + JSON.stringify(x) : '')); } };
const MOCK = 'http://127.0.0.1:8762';
async function waitUntil(fn, ms = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(80); }
  return false;
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    theme: 'chenwu', linkMode: 'direct',
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'guide-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 },
    layout: { ...settings.get().layout, columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');

  const now = Date.now();
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '薄弱点信号测试.epub', { type: 'application/epub+zip' });
  const BOOK = 'p98-book';
  await data.saveBook({
    id: BOOK, hash: 'p98-hash', title: '薄弱点信号测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: now, lastOpen: 0, progress: 0, lastLoc: null,
    status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  });
  const mkCard = (id, over = {}) => ({
    id, bookId: BOOK, chapterId: '0', chapterTitle: '', cfi: '', question: 'P98-' + id, answer: 'A',
    keyPoints: [], excerpt: '', createdAt: now, due: now + 5 * 86400000, interval: 3, ease: 2.5,
    reps: 1, lapses: 0, state: 'review', lastGrade: 4, generatedBy: 'manual', updatedAt: now, ...over
  });
  await storage.putCard(mkCard('weak', { question: '薄弱点：为什么先回忆再看答案？', lapses: 2, partialCount: 1, lastOutcome: 'again' }));
  await storage.putCard(mkCard('weak2', { question: '薄弱点：间隔为什么越拉越长？', lapses: 0, partialCount: 2, lastOutcome: 'partial' }));
  await storage.putCard(mkCard('ok', { question: '正常卡片：从没失败过', lapses: 0, partialCount: 0 }));
  await wait(500);

  await enterReader(document.getElementById('app'), BOOK);
  await waitUntil(() => !document.querySelector('#readerLoading'), 20000);
  await wait(400);
  state.rightTab = 'guide';
  await renderPanes();
  await wait(300);

  const before = (await (await fetch(MOCK + '/__log')).json()).length;
  await runChapterGuide({ chapterIndex: 0, chapterTitle: state.chapter || '', bookTitle: state.book?.title || '' });
  await waitUntil(() => guideState.phase === 'awaiting', 12000);

  check('W1 引导进入 awaiting', guideState.phase === 'awaiting', guideState.phase);
  const wp = guideState.signals?.weakPoints || [];
  check('W2 signals.weakPoints 含失败过的卡（2 条）', wp.length === 2, JSON.stringify(wp));
  check('W3 weakPoints 含「为什么先回忆再看答案」', wp.some(q => /为什么先回忆再看答案/.test(q)));
  check('W4 没失败过的卡不进 weakPoints', !wp.some(q => /从没失败过/.test(q)));
  const ctxText = (document.querySelector('#rightBody .guide-ctx')?.textContent || '');
  check('W5 上下文徽标显示「薄弱点 2」', /薄弱点 2/.test(ctxText), ctxText);
  const lg = await (await fetch(MOCK + '/__log')).json();
  const req = lg.slice(before).find(l => (l.messages || []).some(m => String(m.content || '').includes('最近回忆薄弱')));
  check('W6 发往模型的 prompt 含「最近回忆薄弱」', !!req);
  const allText = (req?.messages || []).map(m => String(m.content || '')).join('\n');
  check('W7 prompt 里带上薄弱点问题', /为什么先回忆再看答案/.test(allText) && /间隔为什么越拉越长/.test(allText));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
