/* 探针 90：阶段 1 —— 降低学习启动阻力（图书馆 AI 学习体验重构）
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762（guide-mock / guide-summary-mock）。
   验收点：
     A. 设置页：章节理解引导开关（#compEnabled）；旧的「每次提问数量」select 已取消；默认开启
     B. 章节结束 → 打开右栏「引导」Tab，只出现 1 个动态问题（不再自动出 3 题）
     C. 动态上下文：本章高亮 + 本轮用户提问进入 prompt（mock-llm /__log 对照）+ 上下文徽标计数
     D. 可跳过：点「跳过」→ skipped、不重复请求
     E. 作答 → AI 反馈 → 完成
     F. 没有值得问的点 → 只给一句 summary（不出题）
     G. 关掉开关 → 不触发（静默）
     H. AI 回答后「保存为学习素材」→ kind=material / sourceKind=ai / 不建卡；
        「转为理解练习」→ 切「引导」Tab awaiting → 评估 prompt 带【参考解释】
     I. 自由问答仍可用（askAI 正常返回） */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { renderPanes } from '../../assets/js/views/library/reader/panes.js';
import { chapterTitleOf } from '../../assets/js/views/library/reader/toc.js';
import { triggerChapterGuide } from '../../assets/js/views/library/reader/companionBridge.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { storage } from '../../assets/js/lib/storage.js';
import { guideState, resetGuide } from '../../assets/js/views/library/study/chapterGuide.js';
import { renderChat } from '../../assets/js/views/library/ai.js';
import { askAI } from '../../assets/js/views/library/reader/aiPane.js';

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
const GUIDE_Q = '这一章说「先尝试回忆，再看答案」，为什么这样比直接重读更有效？';
const GUIDE_SUMMARY = '这一章主要讲了主动回忆与间隔复习为什么能减少遗忘。';

async function mockLog() {
  try { return await (await fetch(MOCK + '/__log')).json(); } catch { return []; }
}
async function waitUntil(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(80); }
  return false;
}
const lastMsgText = entry => (entry?.messages || []).map(m => String(m?.content || '')).join('\n');

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    theme: 'chenwu',
    linkMode: 'direct',
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'guide-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 },
    layout: { ...settings.get().layout, columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');

  /* ══════════ A. 设置页：理解引导开关，旧的固定三题控件已取消 ══════════ */
  const { mountSettings } = await import('../../assets/js/views/library/ai.js');
  const tmp = document.createElement('div');
  document.body.append(tmp);
  mountSettings(tmp);
  await wait(50);
  const setText = tmp.textContent || '';
  check('A1 设置页有「章节理解引导」', /章节理解引导/.test(setText));
  check('A2 #compEnabled 存在且默认勾选', tmp.querySelector('#compEnabled')?.checked === true);
  check('A3 旧的「每次提问数量」select 已取消', !tmp.querySelector('#compCount'));
  check('A4 旧文案「章节结束时自动开始陪读」已不在', !/章节结束时自动开始陪读/.test(setText));
  tmp.remove();
  check('A5 默认 chapterEnd.enabled=true', settings.get().study?.trigger?.chapterEnd?.enabled !== false);

  mount(document.getElementById('app'));
  await wait(2200);

  /* 打开 _test-book.epub（多章，probe43 同款） */
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '阶段一测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe90-guide', title: '阶段一测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  const tabs = Array.from(document.querySelectorAll('#rightPane .pane-tab')).map(e => e.textContent.trim());
  check('A6 右栏 4 个 Tab（AI 对话 / 引导 / 陪读 / 笔记）', tabs.length === 4 && tabs.includes('引导') && tabs.includes('陪读'), tabs.join(','));

  /* 读者关注：本章高亮 + 本轮用户提问（给动态引导当上下文） */
  const ch0 = chapterTitleOf(0) || state.chapter || '第一章';
  await data.saveAnnotation({
    id: uid(), bookId: rec.id, kind: 'highlight', color: 'y', cfi: state.lastCfi || '',
    chapter: ch0, text: 'P90 高亮关键句', note: '', createdAt: Date.now()
  });
  state.chat.push({ role: 'user', content: 'P90 我问过的问题' });

  const callsBefore = (await mockLog()).length;
  resetGuide();

  /* ══════════ B/C. 章节结束 → 引导 Tab，只 1 个动态问题 ══════════ */
  await triggerChapterGuide(0);
  const gotAwaiting = await waitUntil(() => guideState.phase === 'awaiting', 10000);
  check('B1 章节结束 → 引导 awaiting', gotAwaiting, guideState.phase);
  check('B2 右栏切到「引导」Tab 并打开', state.rightTab === 'guide' && state.rightOpen === true, state.rightTab);
  check('B3 只出现 1 个问题（不是 3 题）', document.querySelectorAll('#rightBody .companion-q').length === 1,
    document.querySelectorAll('#rightBody .companion-q').length);
  check('B4 问题来自 AI 动态引导', (document.querySelector('#rightBody .companion-q')?.textContent || '').includes(GUIDE_Q));
  check('B5 guide.keyPoints 3 条', guideState.guide?.keyPoints?.length === 3, guideState.guide?.keyPoints?.length);
  check('B6 没有进入旧的多题陪读（companion 未自动开）', document.querySelectorAll('#rightBody [data-act="companion-submit"]').length === 0);

  check('C1 signals：本章高亮进入上下文', (guideState.signals?.highlights || []).includes('P90 高亮关键句'), guideState.signals?.highlights);
  check('C2 signals：用户提问进入上下文', (guideState.signals?.questions || []).includes('P90 我问过的问题'), guideState.signals?.questions);
  const lg1 = await mockLog();
  check('C3 引导请求次数 +1', lg1.length === callsBefore + 1, lg1.length + ' vs ' + (callsBefore + 1));
  const prompt1 = lastMsgText(lg1[lg1.length - 1]);
  check('C4 prompt 带本章高亮原文', prompt1.includes('P90 高亮关键句'));
  check('C5 prompt 带用户问过的问题', prompt1.includes('P90 我问过的问题'));
  check('C6 prompt 要求只提 1 个问题', /只提 1 个问题/.test(prompt1));
  const ctxText = document.querySelector('#rightBody .guide-ctx')?.textContent || '';
  check('C7 上下文徽标显示计数', /本章标注 1/.test(ctxText) && /你的提问 1/.test(ctxText), ctxText);
  check('C8 上下文徽标写「不联网」', /不联网/.test(ctxText), ctxText);

  /* ══════════ D. 可跳过 ══════════ */
  const nBeforeSkip = (await mockLog()).length;
  document.querySelector('#rightBody [data-act="guide-skip"]')?.click();
  await wait(200);
  check('D1 点「跳过」→ phase skipped', guideState.phase === 'skipped', guideState.phase);
  check('D2 跳过态有提示 + 可重新开始', /已跳过本章引导/.test($('#rightBody')?.textContent || '') && !!$('#rightBody [data-act="guide-start"]'));
  check('D3 跳过不触发新的模型请求', (await mockLog()).length === nBeforeSkip);

  /* ══════════ E. 重新开始 → 作答 → 反馈 → 完成 ══════════ */
  await triggerChapterGuide(0);
  check('E1 再次触发回到 awaiting', await waitUntil(() => guideState.phase === 'awaiting', 10000), guideState.phase);
  const ta = document.querySelector('#guideAnswer');
  check('E2 有作答输入框', !!ta);
  if (ta) {
    ta.value = '因为先回忆需要努力从记忆里提取，提取越费力记忆痕迹越强。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#rightBody [data-act="guide-submit"]')?.click();
    check('E3 提交后进入 feedback', await waitUntil(() => guideState.phase === 'feedback', 8000), guideState.phase);
    check('E4 费曼诊断：correct/gap/nextStep/followUp/understanding',
      Array.isArray(guideState.diagnosis?.correct) && guideState.diagnosis.correct.length > 0 &&
      !!guideState.diagnosis?.gap && !!guideState.diagnosis?.nextStep && !!guideState.diagnosis?.followUp &&
      guideState.diagnosis?.understanding === 'partial' && guideState.diagnosis?.goalMet === false,
      JSON.stringify(guideState.diagnosis));
    check('E5 反馈区渲染「你理解正确的部分 / 最重要的盲区 / 下一步引导」+ 理解状态',
      /你理解正确的部分/.test($('#rightBody')?.textContent || '') &&
      /最重要的盲区/.test($('#rightBody')?.textContent || '') &&
      /下一步引导/.test($('#rightBody')?.textContent || '') &&
      /部分理解/.test($('#rightBody')?.textContent || ''));
    const lgE = await mockLog();
    check('E6 诊断请求带【读者解释】（费曼诊断）', lastMsgText(lgE[lgE.length - 1]).includes('【读者解释】'));
    document.querySelector('#rightBody [data-act="guide-finish"]')?.click();
    await wait(200);
    check('E7 点完成 → phase done', guideState.phase === 'done', guideState.phase);
    check('E8 done 态文案', /这一章的引导结束了/.test($('#rightBody')?.textContent || ''));
  }

  /* ══════════ F. 没有值得问的点 → 只给 summary ══════════ */
  settings.save({ chat: { model: 'guide-summary-mock' } });
  resetGuide();
  await triggerChapterGuide(0);
  check('F1 无问题 → phase summary', await waitUntil(() => guideState.phase === 'summary', 10000), guideState.phase);
  check('F2 summary 文本展示', ($('#rightBody')?.textContent || '').includes(GUIDE_SUMMARY));
  check('F3 summary 模式不出题（没有输入框）', !document.querySelector('#guideAnswer'));

  /* ══════════ G. 关掉开关 → 不触发 ══════════ */
  settings.save({ chat: { model: 'guide-mock' }, study: { trigger: { chapterEnd: { enabled: false } } } });
  resetGuide();
  const nG = (await mockLog()).length;
  await triggerChapterGuide(0);
  await wait(300);
  check('G1 关闭开关后不触发（phase 仍 idle）', guideState.phase === 'idle', guideState.phase);
  check('G2 关闭开关后不发模型请求', (await mockLog()).length === nG);
  settings.save({ study: { trigger: { chapterEnd: { enabled: true } } } });

  /* ══════════ H. AI 回答后：保存为学习素材 / 转为理解练习 ══════════ */
  resetGuide();
  state.rightTab = 'ai'; await renderPanes(); await wait(200);
  state.chat.push({ role: 'user', content: '为什么先回忆更有效？' },
    { role: 'ai', content: '因为主动回忆会让记忆痕迹更强。这是 AI 延伸解释。' });
  renderChat();
  check('H1 AI 回答下有「转为理解练习」按钮', !!document.querySelector('#rightBody [data-act="answer-practice"]'));
  check('H2 AI 回答下有「保存为学习素材」按钮', !!document.querySelector('#rightBody [data-act="answer-material"]'));

  const cardsBefore = (await storage.listCards(rec.id)).length;
  document.querySelector('#rightBody [data-act="answer-material"]')?.click();
  await wait(400);
  const anns = await data.annotations(rec.id);
  const mat = anns.find(a => a.kind === 'material');
  check('H3 已保存为学习素材（kind=material）', !!mat, anns.map(a => a.kind).join(','));
  check('H4 来源类别 = AI 延伸讨论（不冒充书籍原文）', mat?.sourceKind === 'ai' && mat?.sourceLabel === 'AI 延伸讨论', mat?.sourceLabel);
  check('H5 素材文本 = AI 回答', String(mat?.text || '').includes('主动回忆会让记忆痕迹更强'));
  check('H6 保存素材不会建待复习卡片', (await storage.listCards(rec.id)).length === cardsBefore);

  document.querySelector('#rightBody [data-act="answer-practice"]')?.click();
  check('H7 转为理解练习 → 引导 Tab awaiting', await waitUntil(() => guideState.phase === 'awaiting' && state.rightTab === 'guide', 5000),
    guideState.phase + '/' + state.rightTab);
  check('H8 练习问题请用户用自己的话解释', /请用自己的话解释/.test(guideState.guide?.question || ''), guideState.guide?.question);
  check('H9 练习页有输入框', !!document.querySelector('#guideAnswer'));
  const ta2 = document.querySelector('#guideAnswer');
  if (ta2) {
    ta2.value = '先回忆要努力提取，所以记得更牢。';
    ta2.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#rightBody [data-act="guide-submit"]')?.click();
    check('H10 练习提交 → feedback', await waitUntil(() => guideState.phase === 'feedback', 8000), guideState.phase);
    const lgH = await mockLog();
    check('H11 评估 prompt 带【参考解释】（AI 回答原文）', lastMsgText(lgH[lgH.length - 1]).includes('【参考解释'));
  }

  /* ══════════ I. 自由问答仍可用（不被引导阻断） ══════════ */
  settings.save({ chat: { model: 'chat-ok-mock' } });
  state.rightTab = 'ai'; await renderPanes(); await wait(200);
  check('I1 AI 对话输入框还在', !!document.querySelector('#chatText') && !!document.querySelector('#sendBtn'));
  const before = state.chat.length;
  await askAI('P90 自由问答');
  const last = state.chat[state.chat.length - 1];
  check('I2 自由问答正常返回（不阻断）', state.chat.length > before && last?.role === 'ai' && String(last.content || '').length > 20 &&
    !String(last.content).startsWith('⚠'), String(last?.content || '').slice(0, 60));
  check('I3 streaming 结束', state.streaming === false);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
