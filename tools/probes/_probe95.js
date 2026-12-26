/* 探针 95：阶段 6 —— 个人学习档案与每周总结
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762。验收点：
     P. 统计页「学习档案」：四档掌握状态只由证据推导（已阅读/已解释/延迟回忆成功/能够迁移）；
        每本书知识点状态计数与列表；阅读时长/卡片数量不冒充掌握程度。
     W. 「每周总结」：近 7 天阅读 / 理解练习 / 延迟回忆成功 / 反复盲区 / 下周复习建议；
        每条带依据，不编造（空数据说明）；更早记录不算本周。
     G. guide 解释证据落 studySessions（kind:'guide'）：做一次理解练习 → 每周总结的引导作答 +1。
   用 tools/cdp-run.js 真实时间运行。 */
import * as libMod from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { enterReader, leaveReader } from '../../assets/js/views/library/reader.js';
import { renderPanes } from '../../assets/js/views/library/reader/panes.js';
import { openPracticeFromAnswer } from '../../assets/js/views/library/guideUI.js';
import { guideState } from '../../assets/js/views/library/study/chapterGuide.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + JSON.stringify(x) : '')); } };
const MOCK = 'http://127.0.0.1:8762';
const DAY = 86400000;
const BOOK = 'p95-book';
const appText = () => (document.getElementById('app')?.textContent || '').replace(/\s+/g, ' ');
async function waitUntil(fn, ms = 15000) {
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
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'guide-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 1500 },
    layout: { ...settings.get().layout, columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');

  const now = Date.now();
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '阶段六学习档案.epub', { type: 'application/epub+zip' });
  await data.saveBook({
    id: BOOK, hash: 'p95-hash', title: '阶段六学习档案书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: now - 10 * DAY, lastOpen: now - 1000, progress: 0.3, lastLoc: null,
    status: 'reading', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  });
  const mk = (id, over = {}) => ({
    id, bookId: BOOK, chapterId: '0', chapterTitle: '第1章', cfi: '',
    question: 'P95-' + id + ' 的问题', answer: 'P95-' + id + ' 的参考答案',
    keyPoints: ['要点'], excerpt: '', concepts: [], example: '', counterfactual: '',
    type: 'concept', sourceKind: 'book', importance: 0,
    createdAt: now - 10 * DAY, due: now + 5 * DAY, interval: 1, ease: 2.5, reps: 1, lapses: 0,
    state: 'review', lastGrade: 4, generatedBy: 'manual', updatedAt: now - 10 * DAY, ...over
  });
  await storage.putCard(mk('p95-read', { question: 'P95-只有阅读记录的知识点' }));
  await storage.putCard(mk('p95-explained', {
    question: 'P95-解释过的知识点', generatedBy: 'feynman', firstExplanation: '我用自己的话解释过', understanding: 'basic', updatedAt: now - 1000
  }));
  await storage.putCard(mk('p95-recalled', { question: 'P95-延迟回忆成功的知识点' }));
  await storage.putCard(mk('p95-transfer', { question: 'P95-能够迁移的知识点' }));
  await storage.putCard(mk('p95-gap', { question: 'P95-反复盲区的知识点' }));
  await storage.putCard(mk('p95-due', { question: 'P95-下周该复习的知识点', due: now - 2 * DAY, importance: 1 }));

  await storage.putReviewLog({ id: 'p95-l-recalled', cardId: 'p95-recalled', bookId: BOOK, ts: now - 1000, grade: 4, outcome: 'good', selfRating: 'good', mode: 'recall' });
  await storage.putReviewLog({ id: 'p95-l-transfer', cardId: 'p95-transfer', bookId: BOOK, ts: now - 2000, grade: 5, outcome: 'transfer', selfRating: 'strong', mode: 'recall' });
  await storage.putReviewLog({ id: 'p95-l-gap1', cardId: 'p95-gap', bookId: BOOK, ts: now - 3000, grade: 2, outcome: 'partial', selfRating: 'partial', mode: 'recall' });
  await storage.putReviewLog({ id: 'p95-l-gap2', cardId: 'p95-gap', bookId: BOOK, ts: now - 4000, grade: 0, outcome: 'again', selfRating: 'again', mode: 'recall' });
  await storage.putReviewLog({ id: 'p95-l-old', cardId: 'p95-read', bookId: BOOK, ts: now - 8 * DAY, grade: 5, outcome: 'strong', mode: 'recall' });
  await storage.putStudySession({ id: 'p95-s-reading', bookId: BOOK, chapterIds: ['0', '1'], startedAt: now - 1000, endedAt: now + 59000, durationMs: 60000, cardsGenerated: 0, kind: 'reading' });
  await storage.putStudySession({ id: 'p95-s-guide', bookId: BOOK, chapterIds: ['0'], startedAt: now - 2000, endedAt: now + 18000, durationMs: 20000, cardsGenerated: 0, kind: 'guide', question: 'P95 已有引导问题', answer: '我的解释' });
  await storage.putStudySession({ id: 'p95-s-comp', bookId: BOOK, chapterIds: ['0'], startedAt: now - 3000, endedAt: now + 7000, durationMs: 10000, cardsGenerated: 0, kind: 'companion' });
  await wait(700);

  /* ══════════ P. 统计页：学习档案 ══════════ */
  state.screen = 'stats';
  libMod.mount(document.getElementById('app'));
  const gotProfile = await waitUntil(() => !!document.querySelector('#studyProfile'), 10000);
  await wait(400);
  check('P1 统计页出现「学习档案」区', gotProfile && !!$('#studyProfile'));
  check('P2 说明「掌握状态只看学习证据，不看阅读时长或卡片数量」', /掌握状态只看学习证据（解释 \/ 延迟回忆 \/ 迁移），不看阅读时长或卡片数量/.test(appText()));
  check('P3 四档图例齐全', /已阅读/.test(appText()) && /已解释/.test(appText()) && /延迟回忆成功/.test(appText()) && /能够迁移/.test(appText()));
  const profText = ($('#studyProfile')?.textContent || '').replace(/\s+/g, ' ');
  check('P4 每本书显示计数（共 6 个 · 已解释 1 · 延迟回忆成功 2 · 能够迁移 1）',
    /共 6 个 · 已解释 1 · 延迟回忆成功 2 · 能够迁移 1/.test(profText), profText.slice(0, 200));
  const levels = $$('#studyProfile .lp-point').map(e => e.dataset.level);
  check('P5 知识点状态：已阅读 2 / 已解释 1 / 延迟回忆成功 2 / 能够迁移 1',
    levels.filter(x => x === 'read').length === 2 && levels.filter(x => x === 'explained').length === 1 &&
    levels.filter(x => x === 'recalled').length === 2 && levels.filter(x => x === 'transfer').length === 1,
    JSON.stringify(levels));
  const transferPoint = $$('#studyProfile .lp-point').find(e => e.dataset.card === 'p95-transfer');
  check('P6 能够迁移的点带证据（成功回忆/迁移次数）', !!transferPoint && /能够迁移/.test(transferPoint.textContent) && /成功回忆 1 次/.test(transferPoint.textContent));
  const readPoint = $$('#studyProfile .lp-point').find(e => e.dataset.card === 'p95-gap');
  check('P7 只失败过的知识点仍显示「已阅读」（失败不算掌握）', !!readPoint && readPoint.dataset.level === 'read' && /已阅读/.test(readPoint.textContent));
  check('P8 8 天前的旧成功记录仍算掌握证据（累计），但不算本周进展',
    $$('#studyProfile .lp-point').find(e => e.dataset.card === 'p95-read')?.dataset.level === 'recalled' &&
    !(($('#weeklySummary')?.textContent || '').includes('P95-只有阅读记录的知识点')));

  /* ══════════ W. 每周总结 ══════════ */
  const weekText = ($('#weeklySummary')?.textContent || '').replace(/\s+/g, ' ');
  check('W1 出现「每周总结」区', !!$('#weeklySummary') && /每周总结 · \d+-\d+ → \d+-\d+/.test(weekText), weekText.slice(0, 80));
  check('W2 本周阅读：1 次阅读 · 约 1 分钟 · 《阶段六学习档案书》· 2 个章节', /1 次阅读 · 约 1 分钟 · 《阶段六学习档案书》 · 涉及 2 个章节/.test(weekText), weekText.slice(0, 260));
  check('W3 理解练习：1 次引导作答 · 1 张卡片有解释记录 · 陪读 1 次', /理解练习 1 次引导作答 · 1 张卡片有解释记录 · 陪读 1 次/.test(weekText));
  check('W4 延迟回忆成功（2）', /延迟回忆成功（2）/.test(weekText));
  check('W5 反复出现盲区（1）', /反复出现盲区（1）/.test(weekText));
  check('W6 下周复习建议（1）并带逾期理由', /下周复习建议（1）/.test(weekText) && /P95-下周该复习的知识点/.test(weekText) && /已逾期 2 天/.test(weekText));
  check('W7 可回溯声明', /每条都可回溯到具体记录/.test(weekText));

  /* ══════════ G. guide 解释证据 → studySessions(kind:'guide') ══════════ */
  await enterReader(document.getElementById('app'), BOOK);
  await waitUntil(() => !document.querySelector('#readerLoading'), 20000);
  await wait(400);
  state.rightTab = 'guide';
  await renderPanes();
  await wait(300);
  openPracticeFromAnswer({ question: '复利为什么会产生长期优势？', answer: '因为利息也会产生利息。' });
  await wait(300);
  const ga = document.querySelector('#guideAnswer');
  check('G1 理解练习 awaiting 且有输入框', !!ga && guideState.phase === 'awaiting', guideState.phase);
  if (ga) {
    ga.value = '复利会把利息继续投入，时间越久增长越快。';
    ga.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-act="guide-submit"]')?.click();
    await waitUntil(() => guideState.phase === 'feedback', 15000);
  }
  check('G2 提交后进入 feedback', guideState.phase === 'feedback', guideState.phase);
  const sessions = await storage.listStudySessions(BOOK);
  const guideRec = sessions.find(s => s.kind === 'guide' && /复利会把利息/.test(s.answer || ''));
  check('G3 解释练习写入 studySessions kind=guide（含问题/回答/理解状态）',
    !!guideRec && /复利为什么/.test(guideRec.question || '') && !!guideRec.understanding,
    JSON.stringify(guideRec ? { k: guideRec.kind, q: guideRec.question, u: guideRec.understanding } : null));
  leaveReader();
  state.screen = 'stats';
  libMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('#studyProfile'), 10000);
  await wait(400);
  const weekText2 = ($('#weeklySummary')?.textContent || '').replace(/\s+/g, ' ');
  check('G4 每周总结的引导作答计数 +1（2 次）', /理解练习 2 次引导作答/.test(weekText2), weekText2.slice(0, 200));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
