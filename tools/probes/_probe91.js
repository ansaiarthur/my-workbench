/* 探针 91：阶段 2 —— 费曼式理解验证（图书馆 AI 学习体验重构）
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762（guide-mock：第一轮诊断 partial + followUp；重新解释后 basic + goalMet）。
   验收点：
     A. 练习目标（AI 用简单的话说明）
     B. 反馈三段：你理解正确的部分 / 最重要的盲区 / 下一步引导 + 四档理解状态（partial）
     C. 用户可修正 AI 的判断（四档按钮 → userUnderstanding → 生效值）
     D. 一次针对性追问 → 重新解释 → 再判断（basic / goalMet / 两轮 history）
     E. 是否达到理解目标 + 用户确认是否生成知识卡片（确认前不建卡）
     F. 「暂不生成」→ 不建卡
     G. AI 不把一次判断宣称为绝对测量（文案） */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { triggerChapterGuide } from '../../assets/js/views/library/reader/companionBridge.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { storage } from '../../assets/js/lib/storage.js';
import { guideState, resetGuide, effectiveUnderstanding } from '../../assets/js/views/library/study/chapterGuide.js';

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
const FOLLOWUP = '为什么「努力回想」比「再看一遍」更能记住？';

async function mockLog() {
  try { return await (await fetch(MOCK + '/__log')).json(); } catch { return []; }
}
async function waitUntil(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(80); }
  return false;
}
const lastMsgText = entry => (entry?.messages || []).map(m => String(m?.content || '')).join('\n');
const bodyText = () => $('#rightBody')?.textContent || '';

async function answer(text) {
  const ta = $('#guideAnswer');
  if (!ta) return false;
  ta.value = text;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#rightBody [data-act="guide-submit"]')?.click();
  return await waitUntil(() => guideState.phase === 'feedback', 8000);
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
  mount(document.getElementById('app'));
  await wait(2200);

  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '阶段二测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe91-feynman', title: '阶段二测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  /* ══════════ A/B. 首轮：目标 + 三段反馈 + 四档理解状态 ══════════ */
  resetGuide();
  await triggerChapterGuide(0);
  check('A0 引导 awaiting', await waitUntil(() => guideState.phase === 'awaiting', 10000), guideState.phase);
  check('A1 练习目标进入 guideState.goal', /先回忆再看答案/.test(guideState.goal || ''), guideState.goal);
  check('A2 作答页显示「练习目标：」', /练习目标：/.test(bodyText()), bodyText().slice(0, 120));

  check('B0 首轮提交 → feedback', await answer('因为先回忆需要努力，回忆越费力记得越牢。'), guideState.phase);
  const d1 = guideState.diagnosis || {};
  check('B1 反馈含「你理解正确的部分」数组', Array.isArray(d1.correct) && d1.correct.length === 2, d1.correct);
  check('B2 反馈只给一个「最重要的盲区」', typeof d1.gap === 'string' && d1.gap.length > 0 && !Array.isArray(d1.gap), d1.gap);
  check('B3 反馈含「下一步引导」', typeof d1.nextStep === 'string' && d1.nextStep.length > 0, d1.nextStep);
  check('B4 反馈含针对性追问 followUp', d1.followUp === FOLLOWUP, d1.followUp);
  check('B5 理解状态 = 部分理解（partial），goalMet=false', d1.understanding === 'partial' && d1.goalMet === false, d1.understanding);
  check('B6 理解状态有理由（引用回答）', typeof d1.understandingReason === 'string' && d1.understandingReason.length > 0);
  check('B7 反馈区渲染三段标题', /你理解正确的部分/.test(bodyText()) && /最重要的盲区/.test(bodyText()) && /下一步引导/.test(bodyText()));
  check('B8 反馈区显示「部分理解」', /部分理解/.test(bodyText()));
  check('B9 页面写清「不是绝对的能力测量」', /不是绝对的能力测量/.test(bodyText()));
  check('B10 四个理解状态按钮都在', document.querySelectorAll('#rightBody [data-act="guide-level"]').length === 4,
    document.querySelectorAll('#rightBody [data-act="guide-level"]').length);
  check('B11 四档标签：尚未理解/部分理解/基本理解/能够迁移',
    ['尚未理解', '部分理解', '基本理解', '能够迁移'].every(x => bodyText().includes(x)));
  check('B12 有「回答追问」按钮（可重新解释）', !!$('#rightBody [data-act="guide-followup"]'));
  check('B13 此时不显示卡片确认（还没到最终判断）', !$('#rightBody [data-act="guide-card-yes"]'));

  /* ══════════ C. 用户可修正 AI 的判断 ══════════ */
  document.querySelector('#rightBody [data-act="guide-level"][data-level="transfer"]')?.click();
  await wait(100);
  check('C1 点「能够迁移」→ userUnderstanding=transfer', guideState.userUnderstanding === 'transfer' && effectiveUnderstanding() === 'transfer',
    guideState.userUnderstanding);
  check('C2 页面显示「已按你的修正记为：能够迁移」', /已按你的修正记为：能够迁移/.test(bodyText()));
  document.querySelector('#rightBody [data-act="guide-level"][data-level="partial"]')?.click();
  await wait(100);
  check('C3 可改回 partial', guideState.userUnderstanding === 'partial');

  /* ══════════ D. 针对性追问 → 重新解释 → 再判断 ══════════ */
  document.querySelector('#rightBody [data-act="guide-followup"]')?.click();
  await wait(150);
  check('D1 点「回答追问」→ awaiting / round=1', guideState.phase === 'awaiting' && guideState.round === 1,
    guideState.phase + '/' + guideState.round);
  check('D2 追问页显示追问与刚才的盲区', bodyText().includes(FOLLOWUP) && /刚才的盲区/.test(bodyText()));
  check('D3 重新解释时用户修正已重置', guideState.userUnderstanding === null, guideState.userUnderstanding);
  check('D4 第二轮提交 → feedback', await answer('努力回想是在做提取练习，比重复阅读更能加固记忆。'), guideState.phase);
  const d2 = guideState.diagnosis || {};
  check('D5 重新解释后理解状态升为基本理解（basic）', d2.understanding === 'basic', d2.understanding);
  check('D6 goalMet=true（达到本次理解目标）', d2.goalMet === true && /是否达到本次理解目标：是/.test(bodyText()));
  check('D7 history 两轮都留档（round 0 / 1）', guideState.history.length === 2 &&
    guideState.history[0].round === 0 && guideState.history[1].round === 1);
  const lg = await mockLog();
  const p2 = lastMsgText(lg[lg.length - 1]);
  check('D9 第二轮请求是重新解释的诊断（带追问/上一轮）', p2.includes('【读者的重新解释】') && p2.includes(FOLLOWUP));
  check('D10 第二轮后不再有「回答追问」（只支持一次）', !$('#rightBody [data-act="guide-followup"]'));
  check('D11 第二轮后出现卡片确认按钮', !!$('#rightBody [data-act="guide-card-yes"]') && !!$('#rightBody [data-act="guide-card-no"]'));

  /* ══════════ E. 用户确认 → 生成知识卡片 ══════════ */
  const before = (await storage.listCards(rec.id)).length;
  check('E1 确认前不建卡', before === 0, before);
  document.querySelector('#rightBody [data-act="guide-level"][data-level="transfer"]')?.click();
  await wait(100);
  check('E2 最终状态可修正为 transfer', effectiveUnderstanding() === 'transfer');
  document.querySelector('#rightBody [data-act="guide-card-yes"]')?.click();
  check('E3 点「生成知识卡片」→ phase done', await waitUntil(() => guideState.phase === 'done', 5000), guideState.phase);
  check('E4 cardDecision=created', guideState.cardDecision === 'created', guideState.cardDecision);
  const cards = await storage.listCards(rec.id);
  check('E5 已生成 1 张卡片', cards.length === 1, cards.length);
  const card = cards[0] || {};
  check('E6 卡片字段：question/keyPoints/generatedBy', !!card.question && Array.isArray(card.keyPoints) && card.keyPoints.length === 3 &&
    card.generatedBy === 'feynman', JSON.stringify({ q: card.question, k: card.keyPoints, g: card.generatedBy }));
  check('E7 卡片记下用户确认的最终理解状态 understanding=transfer', card.understanding === 'transfer', card.understanding);
  check('E8 卡片 state=new（进入复习队列）', card.state === 'new' && Number.isFinite(card.due), card.state);
  check('E9 done 文案「已生成知识卡片」', /已生成知识卡片/.test(bodyText()));

  /* ══════════ F. 「暂不生成」→ 不建卡 ══════════ */
  document.querySelector('#rightBody [data-act="guide-start"]')?.click();
  check('F0 再来一次 → awaiting', await waitUntil(() => guideState.phase === 'awaiting', 10000), guideState.phase);
  check('F1 首轮提交', await answer('第一次解释：回忆更费力。'), guideState.phase);
  document.querySelector('#rightBody [data-act="guide-followup"]')?.click();
  await wait(150);
  check('F2 追问 → awaiting', guideState.phase === 'awaiting' && guideState.round === 1);
  check('F3 第二轮提交', await answer('提取练习比重复阅读更能加固记忆。'), guideState.phase);
  document.querySelector('#rightBody [data-act="guide-card-no"]')?.click();
  await wait(200);
  check('F4 点「暂不生成」→ done / declined', guideState.phase === 'done' && guideState.cardDecision === 'declined',
    guideState.phase + '/' + guideState.cardDecision);
  check('F5 不建卡（仍 1 张）', (await storage.listCards(rec.id)).length === 1, (await storage.listCards(rec.id)).length);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
