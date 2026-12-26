/* 探针 94：阶段 5 —— 复习入口融入首页和阅读器
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762。验收点：
     H. 首页「今天的学习」区：今日到期数 / 今日建议 3 个（按优先级）/ 上次继续阅读 /
        待理解问题 / 近 7 天进展 / 今天真正理解了哪个知识点；
        「开始今天的回忆」→ sessionStorage 意图 → 图书馆直接进今日重点队列（不用找复习 Tab）；
        「继续上次阅读」→ 意图 open-book → 直接打开阅读器。
     R. 阅读器工具栏「复习」→ 待复习弹窗（本书到期列表，只给问题）→ 开始回忆 1 张 →
        答案隐藏 → 提交 → AI 评估 → 自评 → 阶梯调度 → 落 reviewLog → 回到阅读（不离开阅读器）。
     S. 划词浮条：转为理解练习（右栏引导 awaiting，reference = 选中文本）/ 保存素材（annotations kind material，
        sourceKind book，不建卡）。
     W. 章节结束学习收尾条（非模态、可跳过）：今天读到了哪里 / 本章卡片 / 到期复习 / 今天真正理解了哪个知识点；
        「先这样」直接关掉；「复习 1 张」打开轻量复习弹窗。
   用 tools/cdp-run.js 真实时间运行。 */
import * as homeMod from '../../assets/js/views/home/index.js';
import * as libMod from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { guideState } from '../../assets/js/views/library/study/chapterGuide.js';
import { showChapterWrapUp } from '../../assets/js/views/library/reader/wrapUp.js';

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
const BOOK = 'p94-book';
const bodyText = () => (document.getElementById('app')?.textContent || '').replace(/\s+/g, ' ');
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
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'recall-good-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 1500 },
    layout: { ...settings.get().layout, columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');

  const now = Date.now();
  const midnight = off => { const d = new Date(now); d.setDate(d.getDate() + off); d.setHours(0, 0, 0, 0); return d.getTime(); };

  /* ---------- 造数据 ---------- */
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '阶段五入口测试.epub', { type: 'application/epub+zip' });
  await data.saveBook({
    id: BOOK, hash: 'p94-hash', title: '阶段五入口测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: now - 10 * DAY, lastOpen: now - 1000, progress: 0.42, lastLoc: null,
    status: 'reading', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  });
  await storage.putBook({ id: 'p94-old', hash: 'p94-old-hash', title: '很久没读的书', author: '探针', file: null, size: 0, addedAt: now - 30 * DAY, lastOpen: now - 20 * DAY, progress: 0.1, status: 'reading' });
  const mk = (id, over = {}) => ({
    id, bookId: BOOK, chapterId: '0', chapterTitle: '第1章', cfi: '',
    question: 'P94-' + id + ' 的问题', answer: 'P94-' + id + ' 的参考答案',
    keyPoints: ['要点甲' + id, '要点乙' + id], excerpt: '', concepts: [], example: '', counterfactual: '',
    type: 'concept', sourceKind: 'book', importance: 0,
    createdAt: now - 10 * DAY, due: midnight(-1), interval: 1, ease: 2.5, reps: 1, lapses: 0,
    state: 'review', lastGrade: 4, generatedBy: 'manual', updatedAt: now, ...over
  });
  await storage.putCard(mk('p94-a1', { due: midnight(-4), question: 'P94-A1 第一张卡的问题', answer: 'P94-A1 的参考答案内容。' }));
  await storage.putCard(mk('p94-a2', { due: midnight(-3), question: 'P94-A2 第二张卡的问题', answer: 'P94-A2 的参考答案内容。' }));
  await storage.putCard(mk('p94-a3', { due: midnight(-2), question: 'P94-A3 第三张卡的问题', answer: 'P94-A3 的参考答案内容。' }));
  await storage.putCard(mk('p94-a4', { due: midnight(-1), question: 'P94-A4 第四张卡的问题', answer: 'P94-A4 的参考答案内容。' }));
  await storage.putCard(mk('p94-a5', { due: midnight(-1) + 1, question: 'P94-A5 第五张卡的问题', answer: 'P94-A5 的参考答案内容。' }));
  await storage.putCard(mk('p94-future', { due: midnight(5), state: 'new', interval: 0 }));
  await storage.putReviewLog({ id: 'p94-log-today', cardId: 'p94-a1', bookId: BOOK, ts: now - 1000, grade: 5, outcome: 'strong', selfRating: 'strong', mode: 'recall', latencyMs: 1000 });
  await storage.putReviewLog({ id: 'p94-log-y', cardId: 'p94-a2', bookId: BOOK, ts: now - DAY, grade: 2, outcome: 'partial', mode: 'recall' });
  await storage.putReviewLog({ id: 'p94-log-old', cardId: 'p94-a3', bookId: BOOK, ts: now - 8 * DAY, grade: 4, outcome: 'good', mode: 'recall' });
  await storage.putMeta('study.lastGuideQuestion', { question: '为什么先回忆再看答案？', chapterTitle: '第 2 章', bookTitle: '阶段五入口测试书', createdAt: now - 500 });
  await wait(700);

  /* ══════════ H. 首页「今天的学习」 ══════════ */
  homeMod.mount(document.getElementById('app'));
  const gotToday = await waitUntil(() => !!document.querySelector('#homeToday'), 10000);
  await waitUntil(() => document.querySelectorAll('.home-today-item').length > 0, 5000);
  await wait(300);
  check('H1 首页出现「今天的学习」区', gotToday && !!$('#homeToday'));
  check('H2 显示今日到期数 5', /今天有 5 个到期回忆/.test(bodyText()), bodyText().slice(0, 200));
  check('H3 今日建议 3 个（dailyGoal 默认 3）', $$('.home-today-item').length === 3, $$('.home-today-item').length);
  check('H4 第一个建议是逾期最久的 a1', ($('.home-today-item')?.textContent || '').includes('P94-A1'));
  check('H5 有「开始今天的回忆」按钮', !!$('[data-act="home-start-review"]'));
  check('H6 有「继续上次阅读」按钮', !!$('[data-act="home-continue"]'));
  check('H7 上次读到《…》42%', /上次读到：《阶段五入口测试书》 42%/.test(bodyText()));
  check('H8 显示待理解问题', /待理解：为什么先回忆再看答案？/.test(bodyText()));
  check('H9 近 7 天进展（2 次 · 成功 1 次）', /近 7 天复习 2 次 · 成功 1 次/.test(bodyText()));
  check('H10 今天真正理解了哪个知识点', /今天真正理解了：P94-A1 第一张卡的问题/.test(bodyText()));
  check('H11 每日目标提示 3 个', /每日目标 3 个/.test(bodyText()));

  /* ---------- 开始今天的回忆 → 图书馆直接进队列 ---------- */
  $('[data-act="home-start-review"]').click();
  await wait(150);
  check('H12 设置了 today-review 一次性意图', (sessionStorage.getItem('mw.library.intent') || '').includes('today-review'), sessionStorage.getItem('mw.library.intent'));
  check('H13 跳到 #/library', location.hash === '#/library', location.hash);
  homeMod.unmount();
  libMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('.review-q'), 10000);
  await wait(300);
  check('H14 图书馆挂载后直接进入今日重点队列（无需先找复习 Tab）', !!document.querySelector('.review-q'));
  check('H15 今日重点 1 / 3 张', /今日重点 1 \/ 3 张/.test(bodyText()), bodyText().slice(0, 160));
  check('H16 意图已消费', sessionStorage.getItem('mw.library.intent') === null);
  check('H17 队列第一张是 a1', ($('.review-q')?.textContent || '').includes('P94-A1'));
  libMod.unmount();

  /* ---------- 继续上次阅读 → 直接打开阅读器 ---------- */
  homeMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('#homeToday'), 10000);
  await wait(300);
  $('[data-act="home-continue"]').click();
  await wait(150);
  check('H18 继续上次阅读设置 open-book 意图', (sessionStorage.getItem('mw.library.intent') || '').includes('open-book'));
  homeMod.unmount();
  libMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('#readerToolbar'), 10000);
  await waitUntil(() => !document.querySelector('#readerLoading'), 20000);
  await wait(500);
  check('H19 打开上次读的书（阅读器）', state.screen === 'reader' && state.bookId === BOOK, state.screen + '/' + state.bookId);

  /* ══════════ R. 阅读器轻量复习 ══════════ */
  check('R1 阅读器工具栏有「复习」按钮', !!document.querySelector('#readerToolbar [data-act="quick-review"]'));
  document.querySelector('#readerToolbar [data-act="quick-review"]').click();
  await waitUntil(() => !!document.querySelector('.modal-mask .qrv-list, .modal-mask .qrv-box'), 5000);
  const modalText = () => (document.querySelector('.modal-mask')?.textContent || '').replace(/\s+/g, ' ');
  check('R2 打开「待复习」弹窗', /待复习/.test(document.querySelector('.modal-title')?.textContent || ''), document.querySelector('.modal-title')?.textContent);
  check('R3 列出今日重点 3 个问题', $$('.qrv-item').length === 3, $$('.qrv-item').length);
  check('R4 显示本书有 5 个到期知识点', /有 5 个到期知识点/.test(modalText()), modalText().slice(0, 120));
  check('R5 有「开始回忆 1 张」', !!document.querySelector('[data-act="qrv-start"]'));
  check('R6 列表只给问题不显示答案', !modalText().includes('P94-A1 的参考答案'));
  document.querySelector('[data-act="qrv-start"]').click();
  await wait(200);
  check('R7 进入单张回忆：有输入框、无答案', !!document.querySelector('#qrvAnswer') && !modalText().includes('P94-A1 的参考答案'));
  const qa = document.querySelector('#qrvAnswer');
  qa.value = '先回忆再看答案，记得更牢。';
  qa.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('[data-act="qrv-submit"]').click();
  await waitUntil(() => !!document.querySelector('.qrv-ai-q') || !!document.querySelector('.qrv-ai-error'), 15000);
  check('R8 提交后显示 AI 评估 good', document.querySelector('.qrv-ai-q')?.dataset.q === 'good');
  check('R9 参考答案此时出现', modalText().includes('P94-A1 的参考答案内容。'));
  check('R10 5 个自评按钮', $$('[data-act="qrv-rate"]').length === 5);
  document.querySelector('[data-act="qrv-rate"][data-r="good"]').click();
  await waitUntil(() => !!document.querySelector('.qrv-done'), 5000);
  check('R11 完成面板：下次复习/评价', /下次复习/.test(modalText()) && /本次评价/.test(modalText()));
  const c1 = await storage.getCard('p94-a1');
  check('R12 卡片按阶梯调度（good → 3 天 / ladderStep 1）', c1.lastOutcome === 'good' && c1.interval === 3 && c1.ladderStep === 1, JSON.stringify({ o: c1.lastOutcome, i: c1.interval, s: c1.ladderStep }));
  const lg = await storage.listReviewLogs('p94-a1');
  const last = lg.find(l => l.mode === 'recall' && l.userAnswer === '先回忆再看答案，记得更牢。');
  check('R13 写入复习记录（回答/自评/AI/间隔）', !!last && last.outcome === 'good' && last.selfRating === 'good' && last.aiAssessment?.quality === 'good' && last.intervalAfter === 3);
  const backBtn = $$('.modal-mask [data-act="close-modal"]').find(b => /回到阅读/.test(b.textContent));
  check('R13b 有「回到阅读」按钮', !!backBtn);
  backBtn?.click();
  await wait(300);
  check('R14 关闭弹窗后仍在阅读器', !document.querySelector('.modal-mask') && state.screen === 'reader' && !!document.querySelector('#readerToolbar'));
  check('R15 阅读器还在原处（foliate-view 仍在）', !!document.querySelector('#readerHost foliate-view'));

  /* ══════════ S. 划词入口：理解练习 / 学习素材 ══════════ */
  const sb = document.getElementById('selBar');
  state.pending = { text: '先尝试回忆，再看答案。', range: null };
  sb.innerHTML = '<button data-act="sel-practice">转为理解练习</button>';
  sb.querySelector('button').click();
  await wait(700);
  check('S1 划词「转为理解练习」→ 右栏引导 awaiting', state.rightTab === 'guide' && guideState.phase === 'awaiting', state.rightTab + '/' + guideState.phase);
  check('S2 引导参考 = 选中文本', (guideState.guide?.reference || '').includes('先尝试回忆'));
  check('S3 右栏显示引导问题', /请用自己的话解释/.test(document.getElementById('rightBody')?.textContent || ''));

  const cardsBefore = (await storage.listCards(BOOK)).length;
  state.pending = { text: '复利效应来自长期积累。', range: null };
  sb.innerHTML = '<button data-act="sel-material">保存素材</button>';
  sb.querySelector('button').click();
  await wait(700);
  const anns = await storage.listAnnotations(BOOK);
  const mat = anns.find(a => a.kind === 'material' && /复利效应/.test(a.text || ''));
  check('S4 划词「保存素材」→ annotations（kind material / sourceKind book / 书本原文）', !!mat && mat.sourceKind === 'book' && mat.sourceLabel === '书本原文', JSON.stringify({ k: mat?.kind, s: mat?.sourceKind }));
  check('S5 保存素材不建卡', (await storage.listCards(BOOK)).length === cardsBefore);

  /* ══════════ W. 阅读结束的学习收尾 ══════════ */
  await showChapterWrapUp(0);
  await wait(400);
  const wrap = document.getElementById('readerWrap');
  check('W1 阅读结束出现可跳过的学习收尾条', !!wrap);
  check('W2 收尾条是非模态（没有 modal-mask）', !document.querySelector('.modal-mask'));
  check('W3 收尾条：今天读到了 / 本章卡片 / 本书到期复习', /今天读到了/.test(wrap?.textContent || '') && /本章卡片/.test(wrap?.textContent || '') && /本书到期复习/.test(wrap?.textContent || ''));
  check('W4 收尾条有 复习1张 / 理解这一章 / 先这样', !!wrap?.querySelector('[data-act="wrap-review"]') && !!wrap?.querySelector('[data-act="wrap-guide"]') && !!wrap?.querySelector('[data-act="wrap-close"]'));
  wrap?.querySelector('[data-act="wrap-close"]')?.click();
  await wait(150);
  check('W5 「先这样」直接关掉收尾条', !document.getElementById('readerWrap'));
  await showChapterWrapUp(1);
  await wait(400);
  check('W6 下一章还能再次出现', !!document.getElementById('readerWrap'));
  document.querySelector('#readerWrap [data-act="wrap-review"]')?.click();
  await wait(600);
  check('W7 收尾条「复习 1 张」→ 打开轻量复习弹窗', !!document.querySelector('.modal-mask .qrv-list, .modal-mask .qrv-box'));
  $$('.modal-mask [data-act="close-modal"]').find(b => /回到阅读/.test(b.textContent))?.click();
  await wait(200);
  check('W8 收尾后仍在阅读器', state.screen === 'reader' && !!document.querySelector('#readerToolbar'));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
