/* 探针 96：阶段 7 —— 边界状态（空数据 · 加载中 · AI 请求失败/离线 · 暂停）回归
   ────────────────────────────────────────────────────────────────
   不依赖 mock-llm：这里故意把 chat.baseUrl 指向一个连不上的端口（离线 / AI 请求失败）。
   验收点：
     E. 全新空数据：首页今天的学习区（今天没有到期的回忆，无开始按钮）；学习档案空态；每周总结空态；加载骨架屏
     L. 取复习队列时的加载态；到期 1 张（暂停卡不算）
     O. AI 请求失败（离线）：显示「AI 评估暂时不可用」、用户刚写的回答不丢、仍可自评 → 落库（aiAssessment=null）
     R. 离线自评后：卡片调度更新；统计页每周总结出现记录；学习档案反映结果
   用 tools/cdp-run.js 真实时间运行。 */
import * as homeMod from '../../assets/js/views/home/index.js';
import * as libMod from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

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
const DAY = 86400000;
const BOOK = 'p96-book';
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
    chat: { ...settings.get().chat, baseUrl: 'http://127.0.0.1:9/v1', model: 'offline-model', apiKey: 'x', temperature: 0.2, maxTokens: 800 },
    layout: { ...settings.get().layout, columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');

  /* ══════════ E. 全新空数据 ══════════ */
  homeMod.mount(document.getElementById('app'));
  check('E1 首页加载中有骨架屏（.home-card.is-loading）', !!document.querySelector('#homeCards .home-card.is-loading'));
  const gotEmptyToday = await waitUntil(() => !!document.querySelector('#homeToday'), 10000);
  check('E2 空数据首页仍出现「今天的学习」区', gotEmptyToday);
  check('E3 空数据文案「今天没有到期的回忆」', /今天没有到期的回忆/.test(appText()), appText().slice(0, 160));
  check('E4 空数据没有「开始今天的回忆」按钮', !document.querySelector('[data-act="home-start-review"]'));
  await waitUntil(() => !document.querySelector('#homeCards .is-loading'), 10000);
  check('E5 空数据模块汇总卡正常加载完成', $$('#homeCards .home-card').length >= 3 && !document.querySelector('#homeCards .is-loading'));
  homeMod.unmount();

  state.screen = 'stats';
  libMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('#studyProfile'), 10000);
  check('E6 空数据学习档案提示「还没有知识点卡片」', /还没有知识点卡片/.test(appText()));
  check('E7 空数据每周总结提示「本周还没有学习记录」', /本周还没有学习记录/.test(appText()));

  /* ══════════ 造数据：1 张到期 + 1 张暂停 ══════════ */
  const now = Date.now();
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '阶段七边界.epub', { type: 'application/epub+zip' });
  await data.saveBook({
    id: BOOK, hash: 'p96-hash', title: '阶段七边界测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: now - 10 * DAY, lastOpen: now - 1000, progress: 0.2, lastLoc: null,
    status: 'reading', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  });
  const mk = (id, over = {}) => ({
    id, bookId: BOOK, chapterId: '0', chapterTitle: '第1章', cfi: '',
    question: 'P96-' + id + ' 的问题', answer: 'P96-' + id + ' 的参考答案',
    keyPoints: ['要点'], excerpt: '', concepts: [], example: '', counterfactual: '',
    type: 'concept', sourceKind: 'book', importance: 0,
    createdAt: now - 10 * DAY, due: now - DAY, interval: 1, ease: 2.5, reps: 1, lapses: 0,
    state: 'review', lastGrade: 4, generatedBy: 'manual', updatedAt: now, ...over
  });
  await storage.putCard(mk('p96-due', { question: 'P96-唯一到期的知识点' }));
  await storage.putCard(mk('p96-susp', { question: 'P96-已暂停的知识点', state: 'suspended', due: now - 5 * DAY }));
  await wait(700);

  /* ══════════ L. 复习队列加载态 + 到期计数（暂停不算） ══════════ */
  state.screen = 'review';
  libMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('[data-act="all-review"]'), 8000);
  check('L1 复习文件夹显示今日待复习 1 张（暂停卡不算）', /今日待复习 1 张/.test(appText()), appText().slice(0, 200));
  document.querySelector('[data-act="all-review"]').click();
  check('L2 取队列时出现加载态 .review-loading', !!document.querySelector('.review-loading'));
  await waitUntil(() => !!document.querySelector('.review-q'), 8000);
  check('L3 队列加载完成（第一张 p96-due）', /P96-唯一到期的知识点/.test($('.review-q')?.textContent || ''));

  /* ══════════ O. AI 请求失败（离线）→ 回答不丢 → 仍可自评 ══════════ */
  const ta = document.querySelector('#recallAnswer');
  ta.value = '离线时写的回忆，绝不能丢。';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('[data-act="recall-submit"]').click();
  const gotErr = await waitUntil(() => !!document.querySelector('.recall-ai-error'), 20000);
  check('O1 AI 请求失败 → 显示「AI 评估暂时不可用」', gotErr && /AI 评估暂时不可用/.test(appText()));
  check('O2 用户刚写的回答没有丢', /离线时写的回忆，绝不能丢。/.test(appText()));
  check('O3 仍可自评（5 个按钮）', $$('[data-act="recall-rate"]').length === 5);
  check('O4 有「重试 AI 评估」按钮', !!document.querySelector('[data-act="recall-ai-retry"]'));
  document.querySelector('[data-act="recall-rate"][data-r="good"]').click();
  await waitUntil(() => !!document.querySelector('.recall-done-box'), 5000);
  const c1 = await storage.getCard('p96-due');
  check('O5 离线自评 good → 按阶梯 3 天（0→1 档）', c1.lastOutcome === 'good' && c1.interval === 3 && c1.ladderStep === 1, JSON.stringify({ o: c1.lastOutcome, i: c1.interval, s: c1.ladderStep }));
  const lg = (await storage.listReviewLogs('p96-due'))[0] || {};
  check('O6 记录：用户回答保留 / aiAssessment=null / 自评 good', lg.userAnswer === '离线时写的回忆，绝不能丢。' && lg.aiAssessment === null && lg.selfRating === 'good' && lg.outcome === 'good');
  document.querySelector('[data-act="recall-next"]')?.click();
  await waitUntil(() => /这一轮复习完成了/.test(appText()), 5000);
  check('O7 完成后这一轮结束（没有其它到期）', /这一轮复习完成了/.test(appText()));

  /* ══════════ R. 统计页反映离线复习的结果 ══════════ */
  state.screen = 'stats';
  libMod.mount(document.getElementById('app'));
  await waitUntil(() => !!document.querySelector('#studyProfile'), 10000);
  await wait(300);
  check('R1 学习档案出现该卡「延迟回忆成功」', /P96-唯一到期的知识点/.test(appText()) && /延迟回忆成功/.test(appText()));
  check('R2 每周总结不再是空态（有记录）', !/本周还没有学习记录/.test(appText()) && /每周总结/.test(appText()));
  check('R3 每周总结显示延迟回忆成功 1', /延迟回忆成功（1）/.test(appText()));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
