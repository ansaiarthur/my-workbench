/* 探针 93：阶段 4 —— 记忆强化引擎（核心新增阶段）
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762。验收点：
     A. 队列：每日重点 3 张（共 5 张到期，另有 2 张在后续队列）；答案默认隐藏；优先逾期最久 + 重点
     B. 逐级提示：方向 → 要点结构 → 关键词；低级别不直接给完整答案
     C. 提交回答 → AI 评估（mock-llm /__log 对照）→ 参考答案 → 5 档自评 → 1→3 天阶梯 → 落库
     D. 成功回忆后只给 1 个 elaboration（可换角度）；回答随记录保存
     E. 未尝试就「显示答案」→ 明确不算成功回忆 → again / 1 天 / mode=peek
     F. AI 不确定 → 以用户自评（strong → 7 天）；今日重点完成但明示还有 2 张（未隐藏）
     G. 「我暂时想不起来」→ 看答案 → again
     H. AI 失败 → 回答不丢、仍可自评；重试成功
     I. 设置页：每日重点量 / 阶梯可改并保存
     J. 刷新后复习记录仍在 → 设置页可删除全部学习记录（卡片不受影响）
   用 tools/cdp-run.js 真实时间运行。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { storage } from '../../assets/js/lib/storage.js';
import { librarySettings } from '../../assets/js/views/library/settings.js';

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
const BOOK = 'p93-book';
const bodyText = () => (document.getElementById('libBody')?.textContent || '').replace(/\s+/g, ' ');
const bodyHTML = () => document.getElementById('libBody')?.innerHTML || '';
async function waitUntil(fn, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(80); }
  return false;
}
function midnight(off) { const d = new Date(); d.setDate(d.getDate() + off); d.setHours(0, 0, 0, 0); return d.getTime(); }
const setModel = model => settings.save({ chat: { ...settings.get().chat, model } });

try {
  if (sessionStorage.getItem('p93-reload') === '1') {
    /* ══════════ R. 重新加载（模拟关闭再打开应用）后：记录仍在 → 可删除 ══════════ */
    sessionStorage.removeItem('p93-reload');
    pass = Number(sessionStorage.getItem('p93-pass') || 0);
    fail = Number(sessionStorage.getItem('p93-fail') || 0);
    const expectLogs = Number(sessionStorage.getItem('p93-logs') || 0);

    const logs = await storage.listReviewLogs();
    check('R1 重新加载后复习记录仍在', logs.length === expectLogs && logs.length > 0, logs.length + '/' + expectLogs);
    const a1log = logs.find(l => l.cardId === 'p93-a1');
    check('R2 记录内容完整（回答/自评/AI/间隔/到期）',
      !!a1log && /先自己回忆/.test(a1log.userAnswer || '') && a1log.selfRating === 'good' &&
      a1log.aiAssessment && a1log.aiAssessment.quality === 'good' && a1log.intervalAfter === 3 && a1log.dueAfter > 0);
    const a1 = await storage.getCard('p93-a1');
    check('R3 卡片调度状态仍在（interval 3 / ladderStep 1 / lastOutcome good）',
      !!a1 && a1.interval === 3 && a1.ladderStep === 1 && a1.lastOutcome === 'good');
    check('R4 五张卡片都留有复习记录', ['p93-a1', 'p93-a2', 'p93-a3', 'p93-a4', 'p93-a5'].every(id => logs.some(l => l.cardId === id)));

    state.screen = 'settings';
    mount(document.getElementById('app'));
    await wait(1500);
    const clearBtn = $('[data-act="clear-review-logs"]');
    check('R5 设置页有「删除全部复习记录」入口', !!clearBtn);
    clearBtn?.click();
    const gotConfirm = await waitUntil(() => !!$('.modal-mask [data-act="confirm-yes"]'), 4000);
    check('R6 弹出确认框（说明条数与不可撤销）', gotConfirm && /删除 \d+ 条复习记录/.test($('.modal-mask')?.textContent || ''));
    $('.modal-mask [data-act="confirm-yes"]')?.click();
    await wait(800);
    const after = await storage.listReviewLogs();
    check('R7 确认后复习记录清空', after.length === 0, after.length);
    const a1b = await storage.getCard('p93-a1');
    check('R8 删除记录不影响卡片与调度', !!a1b && a1b.interval === 3 && a1b.ladderStep === 1);

    sessionStorage.removeItem('p93-pass');
    sessionStorage.removeItem('p93-fail');
    sessionStorage.removeItem('p93-logs');
    log('RESULT pass=' + pass + ' fail=' + fail);
    window.__probeDone = true;
  } else {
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
    mount(document.getElementById('app'));
    await wait(2000);

    /* ══════════ 造数据：5 张到期（+1 未来 +1 暂停） ══════════ */
    const now = Date.now();
    await storage.putBook({
      id: BOOK, hash: 'h-p93', title: '阶段四记忆测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
      cover: null, file: null, size: 1000, addedAt: now, lastOpen: 0, progress: 0, lastLoc: null, status: 'reading',
      fav: false, tags: [], group: '', chapters: 3, words: 1000, indexed: false
    });
    const mk = (id, over = {}) => ({
      id, bookId: BOOK, chapterId: '0', chapterTitle: '第1章', cfi: '',
      question: 'P93-' + id + ' 的问题', answer: 'P93-' + id + ' 的参考答案',
      keyPoints: ['要点甲' + id, '要点乙' + id], excerpt: '', concepts: [], example: '', counterfactual: '',
      type: 'concept', sourceKind: 'book', importance: 0,
      createdAt: now - 10 * DAY, due: midnight(-1), interval: 1, ease: 2.5, reps: 1, lapses: 0,
      state: 'review', lastGrade: 4, generatedBy: 'manual', updatedAt: now, ...over
    });
    await storage.putCard(mk('p93-a1', {
      due: midnight(-3), importance: 1, type: 'mechanism',
      question: 'P93-为什么先尝试回忆再看答案更有效？',
      answer: '先尝试回忆，再看答案，因为提取练习会让记忆更牢。',
      keyPoints: ['先尝试回忆', '再对照答案', '回忆越费力记得越牢'],
      concepts: ['提取练习', '主动回忆'], excerpt: '先尝试回忆，再看答案。',
      counterfactual: '如果先看答案再回忆，会怎样？'
    }));
    await storage.putCard(mk('p93-a2', { due: midnight(-2), question: 'P93-A2 第二张卡的问题', answer: 'P93-A2 的参考答案内容。', keyPoints: ['甲', '乙'], concepts: ['丙'] }));
    await storage.putCard(mk('p93-a3', { due: midnight(-1), question: 'P93-A3 第三张卡的问题', answer: 'P93-A3 的参考答案内容。', keyPoints: ['一', '二'], concepts: ['丁'] }));
    await storage.putCard(mk('p93-a4', { due: midnight(-1) + 1, question: 'P93-A4 第四张卡的问题', answer: 'P93-A4 的参考答案。', keyPoints: ['子', '丑'], concepts: ['戊'] }));
    await storage.putCard(mk('p93-a5', { due: midnight(-1) + 2, question: 'P93-A5 第五张卡的问题', answer: 'P93-A5 的参考答案。', keyPoints: ['寅', '卯'], concepts: ['己'] }));
    await storage.putCard(mk('p93-future', { due: midnight(5), state: 'new', interval: 0 }));
    await storage.putCard(mk('p93-susp', { due: midnight(-5), state: 'suspended', interval: 10 }));
    await wait(800);

    state.screen = 'review';
    mount(document.getElementById('app'));
    await wait(1600);

    /* ══════════ A. 每日重点队列 / 答案默认隐藏 ══════════ */
    const allBtn = $('[data-act="all-review"]');
    check('A0 有「全部书籍」入口', !!allBtn);
    allBtn?.click();
    await waitUntil(() => !!$('.review-q'), 5000);
    await wait(300);
    check('A1 进入主动回忆队列', !!$('.review-q'));
    check('A2 第一张是逾期最久的重点卡（a1）', ($('.review-q')?.textContent || '').includes('为什么先尝试回忆再看答案更有效'));
    check('A3 未尝试回忆前不显示答案', !bodyHTML().includes('先尝试回忆，再看答案，因为提取练习会让记忆更牢。'));
    check('A4 未尝试前无答案区 .review-a', !$('.review-a'));
    check('A5 有回答输入框 #recallAnswer', !!$('#recallAnswer'));
    check('A6 提示「先合上书」且不强制计时', /先合上书/.test(bodyText()) && /不强制计时/.test(bodyText()));
    check('A7 今日重点 1 / 3 张', /今日重点 1 \/ 3 张/.test(bodyText()), bodyText().slice(0, 140));
    check('A8 共 5 张到期（不是只看队列 3）', /共 5 张到期/.test(bodyText()));
    check('A9 另有 2 张留在后续队列', /还有 2 张到期留在后续队列/.test(bodyText()));
    check('A10 有「显示答案」按钮', !!$('[data-act="reveal"]'));
    check('A11 有「我暂时想不起来」按钮', !!$('[data-act="recall-cant"]'));
    check('A12 显示逾期天数', /已逾期 3 天/.test(bodyText()));

    /* ══════════ B. 逐级提示 ══════════ */
    const hb = $('[data-act="recall-hint"]');
    check('B1 看提示按钮 1/3', !!hb && /看一点提示（1\/3）/.test(hb.textContent));
    hb?.click(); await wait(200);
    check('B2 出现第 1 条提示', $$('.recall-hints li').length === 1);
    const hint1 = $('.recall-hints')?.textContent || '';
    check('B3 第 1 条提示是方向（概念），不直接给完整答案',
      /提取练习|主动回忆/.test(hint1) && !hint1.includes('先尝试回忆，再看答案，因为提取练习会让记忆更牢。'));
    $('[data-act="recall-hint"]')?.click(); await wait(200);
    check('B4 第 2 条提示是要点结构', $$('.recall-hints li').length === 2 && /共 3 条/.test($('.recall-hints')?.textContent || ''));
    $('[data-act="recall-hint"]')?.click(); await wait(200);
    check('B5 第 3 条提示（关键词）', $$('.recall-hints li').length === 3);
    check('B6 提示用完按钮消失', !$('[data-act="recall-hint"]'));

    /* ══════════ C. 提交 → AI 评估 → 参考答案 → 自评 → 阶梯调度 ══════════ */
    const ta = $('#recallAnswer');
    ta.value = '先自己回忆，再看答案，这样记得更牢。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    $('[data-act="recall-submit"]')?.click();
    const gotAi = await waitUntil(() => !!$('.recall-ai-q') || !!$('.recall-ai-error'), 15000);
    check('C1 提交后出现 AI 参考评估', gotAi && !!$('.recall-ai-q'));
    check('C2 AI 评估质量 = good', $('.recall-ai-q')?.dataset.q === 'good');
    check('C3 此时才显示参考答案', bodyText().includes('先尝试回忆，再看答案，因为提取练习会让记忆更牢。'));
    check('C4 五个自评按钮', $$('[data-act="recall-rate"]').length === 5);
    check('C5 自评含 想不起/想起一部分/基本想起/能够清楚解释',
      ['想不起', '想起一部分', '基本想起', '能够清楚解释'].every(t => bodyText().includes(t)));
    const mlog = await (await fetch(MOCK + '/__log')).json();
    const rl = mlog.filter(l => l.kind === 'recall-assess');
    check('C6 mock-llm 收到回忆评估请求', rl.length >= 1);
    const lastReq = rl[rl.length - 1];
    check('C7 请求带【用户的回忆】和用户回答', !!lastReq && lastReq.messages.some(m => m.content.includes('【用户的回忆】') && m.content.includes('先自己回忆，再看答案')));
    check('C8 请求带参考答案与关键要点', !!lastReq && lastReq.messages.some(m => m.content.includes('【关键要点】') && m.content.includes('回忆越费力记得越牢')));
    $('[data-act="recall-rate"][data-r="good"]')?.click();
    await waitUntil(() => !!$('.recall-done-box'), 5000);
    check('C9 出现本次记录完成面板', !!$('.recall-done-box'));
    check('C10 下次复习 3 天后', /3 天后/.test($('.recall-next-due')?.textContent || ''), $('.recall-next-due')?.textContent);
    check('C11 显示评价 + 间隔变化', /基本想起/.test(bodyText()) && /1 天 → 3 天/.test(bodyText()));
    const c1 = await storage.getCard('p93-a1');
    check('C12 卡片 interval 3', c1.interval === 3, c1.interval);
    check('C13 ladderStep 1 / lastOutcome good', c1.ladderStep === 1 && c1.lastOutcome === 'good');
    check('C14 due 落在本地 00:00 且 > now', c1.due > now && new Date(c1.due).getHours() === 0);
    const logs1 = await storage.listReviewLogs('p93-a1');
    const l1 = logs1[0] || {};
    check('C15 写入一条复习记录', logs1.length === 1);
    check('C16 记录：用户回答/自评/结果', l1.userAnswer === '先自己回忆，再看答案，这样记得更牢。' && l1.selfRating === 'good' && l1.outcome === 'good');
    check('C17 记录：AI 评估', !!l1.aiAssessment && l1.aiAssessment.quality === 'good');
    check('C18 记录：间隔/到期/提示次数', l1.intervalBefore === 1 && l1.intervalAfter === 3 && l1.dueAfter === c1.due && l1.hintsUsed === 3);
    check('C19 记录：耗时 >= 0 / ts 存在', l1.latencyMs >= 0 && l1.ts > 0);

    /* ══════════ D. elaboration（一次只问一个） ══════════ */
    check('D1 成功回忆后出现 1 个 elaboration 问题', $$('.recall-elab-q').length === 1);
    const el1 = $('.recall-elab-head')?.textContent || '';
    check('D2 elaboration 是三类之一', /解释现象|已有知识的关系|反事实推演/.test(el1), el1);
    $('[data-act="elab-switch"]')?.click(); await wait(150);
    const el2 = $('.recall-elab-head')?.textContent || '';
    check('D3 换一个角度 → 换到另一种', !!el2 && el2 !== el1);
    const et = $('#recallElab');
    if (et) { et.value = '我联想到费曼学习法：先回忆再讲出来。'; et.dispatchEvent(new Event('input', { bubbles: true })); }
    $('[data-act="recall-next"]')?.click();
    await waitUntil(() => /P93-A2/.test($('.review-q')?.textContent || ''), 4000);
    check('D4 下一张是 a2', /P93-A2/.test($('.review-q')?.textContent || ''));
    const l1b = (await storage.listReviewLogs('p93-a1'))[0] || {};
    check('D5 elaboration 回答随记录保存', !!l1b.elaboration && /费曼/.test(l1b.elaboration.answer || ''), JSON.stringify(l1b.elaboration));

    /* ══════════ E. 未尝试就看答案 → 不算成功回忆 ══════════ */
    check('E1 第二张答案仍隐藏', !bodyHTML().includes('P93-A2 的参考答案内容。'));
    $('[data-act="reveal"]')?.click(); await wait(200);
    check('E2 看答案给出「不算成功回忆」提示', /不会记为成功回忆/.test(bodyText()));
    check('E3 看答案后没有自评按钮', $$('[data-act="recall-rate"]').length === 0);
    $('[data-act="recall-peek-continue"]')?.click();
    await waitUntil(() => !!$('.recall-done-box'), 5000);
    const c2 = await storage.getCard('p93-a2');
    check('E4 看过答案 → again：1 天 / 0 档', c2.lastOutcome === 'again' && c2.interval === 1 && c2.ladderStep === 0);
    const l2 = (await storage.listReviewLogs('p93-a2'))[0] || {};
    check('E5 log: mode=peek / peeked / outcome again', l2.mode === 'peek' && l2.peeked === true && l2.outcome === 'again' && l2.selfRating === null);
    check('E6 未成功回忆不给 elaboration', !$('.recall-elab'));
    $('[data-act="recall-next"]')?.click();
    await waitUntil(() => /P93-A3/.test($('.review-q')?.textContent || ''), 4000);

    /* ══════════ F. AI 不确定 → 以用户自评；今日重点完成但不隐藏 ══════════ */
    setModel('recall-uncertain-mock');
    const ta3 = $('#recallAnswer');
    ta3.value = '先尝试回忆再看答案';
    ta3.dispatchEvent(new Event('input', { bubbles: true }));
    $('[data-act="recall-submit"]')?.click();
    await waitUntil(() => !!$('.recall-uncertain') || !!$('.recall-ai-error'), 15000);
    check('F1 显示「AI 不确定，请以你的判断为准」', /AI 不确定，请以你的判断为准/.test(bodyText()));
    check('F2 不确定时仍可自评', $$('[data-act="recall-rate"]').length === 5);
    $('[data-act="recall-rate"][data-r="strong"]')?.click();
    await waitUntil(() => !!$('.recall-done-box'), 5000);
    const c3 = await storage.getCard('p93-a3');
    check('F3 AI 不确定 → 按用户自评 strong → 7 天（0→2 档）', c3.lastOutcome === 'strong' && c3.interval === 7 && c3.ladderStep === 2, JSON.stringify({ i: c3.interval, s: c3.ladderStep }));
    const l3 = (await storage.listReviewLogs('p93-a3'))[0] || {};
    check('F4 log: ai.uncertain=true + 自评 strong + outcome strong', !!l3.aiAssessment && l3.aiAssessment.uncertain === true && l3.selfRating === 'strong' && l3.outcome === 'strong');
    check('F5 完成页说明按自评记录', /按你的自评记录/.test(bodyText()));
    $('[data-act="recall-next"]')?.click();
    await waitUntil(() => /今日重点复习完成/.test(bodyText()), 5000);
    check('F6 今日重点完成，但不谎称全部完成', /今日重点复习完成/.test(bodyText()) && !/全部完成/.test(bodyText()));
    check('F7 明示还有 2 张到期留在后续队列', /还有 2 张到期/.test(bodyText()) && /没有隐藏/.test(bodyText()));
    check('F8 有「继续复习」按钮', !!$('[data-act="more"]'));
    $('[data-act="more"]')?.click();
    await waitUntil(() => /P93-A4/.test($('.review-q')?.textContent || ''), 5000);
    check('F9 继续复习 → 新一批今日重点 1 / 2 张', /今日重点 1 \/ 2 张/.test(bodyText()));

    /* ══════════ G. 我暂时想不起来 ══════════ */
    $('[data-act="recall-cant"]')?.click(); await wait(200);
    check('G1 想不起来 → 先看答案并说明没关系', /没关系，想不起来很正常/.test(bodyText()) && bodyText().includes('P93-A4 的参考答案'));
    $('[data-act="recall-peek-continue"]')?.click();
    await waitUntil(() => !!$('.recall-done-box'), 5000);
    const c4 = await storage.getCard('p93-a4');
    check('G2 想不起来 → again / 1 天', c4.lastOutcome === 'again' && c4.interval === 1);
    const l4 = (await storage.listReviewLogs('p93-a4'))[0] || {};
    check('G3 log: mode=recall（不是 peek）/ peeked false', l4.mode === 'recall' && l4.peeked === false && l4.outcome === 'again');
    $('[data-act="recall-next"]')?.click();
    await waitUntil(() => /P93-A5/.test($('.review-q')?.textContent || ''), 4000);

    /* ══════════ H. AI 失败 → 回答不丢；重试成功 ══════════ */
    setModel('recall-bad-mock');
    const ta5 = $('#recallAnswer');
    ta5.value = '这是我在 AI 失败前写下的回答，不能丢。';
    ta5.dispatchEvent(new Event('input', { bubbles: true }));
    $('[data-act="recall-submit"]')?.click();
    const gotErr = await waitUntil(() => !!$('.recall-ai-error'), 25000);
    check('H1 AI 失败 → 显示「AI 评估暂时不可用」', gotErr && /AI 评估暂时不可用/.test(bodyText()));
    check('H2 用户刚写的回答没有丢', /这是我在 AI 失败前写下的回答，不能丢。/.test(bodyText()));
    check('H3 仍可自评（5 个按钮）', $$('[data-act="recall-rate"]').length === 5);
    check('H4 有「重试 AI 评估」按钮', !!$('[data-act="recall-ai-retry"]'));
    setModel('recall-good-mock');
    $('[data-act="recall-ai-retry"]')?.click();
    await waitUntil(() => !!$('.recall-ai-q'), 15000);
    check('H5 重试成功 → 显示 AI 评估', $('.recall-ai-q')?.dataset.q === 'good');
    $('[data-act="recall-rate"][data-r="good"]')?.click();
    await waitUntil(() => !!$('.recall-done-box'), 5000);
    const c5 = await storage.getCard('p93-a5');
    check('H6 a5 → good → 3 天（0→1 档）', c5.lastOutcome === 'good' && c5.interval === 3 && c5.ladderStep === 1);
    $('[data-act="recall-next"]')?.click();
    await waitUntil(() => /这一轮复习完成了/.test(bodyText()), 5000);
    check('H7 全部到期完成后显示「这一轮复习完成了」', /这一轮复习完成了/.test(bodyText()));

    /* ══════════ I. 设置页：每日重点量 / 阶梯可配置 ══════════ */
    state.screen = 'settings';
    mount(document.getElementById('app'));
    await wait(1400);
    check('I1 设置页有「复习与记忆」组', /复习与记忆/.test(bodyText()));
    check('I2 每日重点默认 3', $('#memDailyGoal')?.value === '3', $('#memDailyGoal')?.value);
    check('I3 阶梯默认 1, 3, 7, 16, 35', $('#memLadder')?.value === '1, 3, 7, 16, 35', $('#memLadder')?.value);
    $('#memDailyGoal').value = '1'; $('#memDailyGoal').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    check('I4 改每日重点 → settings.study.memory.dailyGoal=1', librarySettings.get().study.memory.dailyGoal === 1);
    $('#memLadder').value = '2, 5, 10'; $('#memLadder').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    check('I5 改阶梯 → 保存为 [2,5,10]', JSON.stringify(librarySettings.get().study.memory.ladder) === '[2,5,10]');
    $('#memDailyGoal').value = '3'; $('#memDailyGoal').dispatchEvent(new Event('change', { bubbles: true }));
    $('#memLadder').value = '1,3,7,16,35'; $('#memLadder').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    check('I6 恢复默认配置', librarySettings.get().study.memory.dailyGoal === 3 && JSON.stringify(librarySettings.get().study.memory.ladder) === '[1,3,7,16,35]');
    check('I7 有「删除全部复习记录」按钮', !!$('[data-act="clear-review-logs"]'));

    /* ══════════ J. 刷新（模拟重新打开）→ 记录仍在 ══════════ */
    const allLogs = await storage.listReviewLogs();
    check('J1 本轮共写入 5 条复习记录', allLogs.length === 5, allLogs.length);
    sessionStorage.setItem('p93-pass', String(pass));
    sessionStorage.setItem('p93-fail', String(fail));
    sessionStorage.setItem('p93-logs', String(allLogs.length));
    sessionStorage.setItem('p93-reload', '1');
    location.reload();
    await new Promise(() => {});
  }
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
  window.__probeDone = true;
}
