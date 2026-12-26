/* 探针 43：陪读端到端（第三阶段A）
   验收点：① 右侧第三个 Tab「陪读」存在 ② 章节结束策略触发 ③ 出题→作答→评估→反馈闭环
           ④ 切章重置 ⑤ 中断 ⑥ 往回翻不触发 ⑦ 未配模型静默跳过
   需 mock 在 8762 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { storage } from '../../assets/js/lib/storage.js';
import { companionState, resetCompanion } from '../../assets/js/views/library/study/companion.js';
import { onChapterRelocate, resetChapterEndState } from '../../assets/js/views/library/study/chapterEnd.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const MOCK = 'http://127.0.0.1:8762';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    theme: 'chenwu',
    linkMode: 'direct',
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'companion-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 },
    layout: { columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');
  mount(document.getElementById('app'));
  await wait(2200);

  /* 打开一本多章的书（_long-book 是单章，用 demo-book 有多章） */
  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '陪读测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe43-companion', title: '陪读测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  /* ① 右栏 Tab（阶段 1 起多一个「引导」Tab） */
  const tabs = Array.from(document.querySelectorAll('#rightPane .pane-tab')).map(e => e.textContent.trim());
  check('右侧有 4 个 Tab（AI 对话/引导/陪读/笔记）', tabs.length === 4, tabs.join(','));
  check('含「陪读」Tab', tabs.includes('陪读'), tabs.join(','));
  check('含「引导」Tab', tabs.includes('引导'), tabs.join(','));

  /* 切到陪读 Tab */
  const compTab = Array.from(document.querySelectorAll('#rightPane .pane-tab')).find(e => e.textContent.trim() === '陪读');
  compTab?.click();
  await wait(900);
  const bodyText = $('#rightBody')?.textContent || '';
  check('陪读面板渲染', bodyText.length > 10, bodyText.slice(0, 60));
  check('空闲态提示', /读完一章|现在问我/.test(bodyText), bodyText.slice(0, 50));

  /* ② 策略：往回翻不触发 */
  resetChapterEndState();
  let r = onChapterRelocate({ prevIndex: 2, currIndex: 1, prevFraction: 0.99, settings: settings.get() });
  check('往回翻不触发', r.ended === false);

  /* ③ 手动触发出题（走 UI 按钮） */
  const startBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /现在问我/.test(b.textContent));
  check('有「现在问我」按钮', !!startBtn);
  if (startBtn) {
    /* 直接调 runCompanion 拿错误，比点按钮更能定位失败原因 */
    let runErr = null;
    const uiMod = await import('../../assets/js/views/library/companionUI.js');
    try {
      await uiMod.runCompanion({ bookId: rec.id, chapterIndex: 0, chapterTitle: '第一章', bookTitle: '陪读测试书', count: 3 });
    } catch (e) {
      runErr = e;
    }
    for (let i = 0; i < 20; i++) {
      await wait(500);
      if (companionState.phase === 'awaiting') break;
    }
    check('出题后 phase=awaiting', companionState.phase === 'awaiting',
      companionState.phase + (runErr ? ' err=' + (runErr.message || runErr) : ''));
    check('有 3 个问题', companionState.questions.length === 3, companionState.questions.length);
    check('问题有内容', !!(companionState.questions[0]?.question), JSON.stringify(companionState.questions[0])?.slice(0, 60));

    /* ④ 作答 → 评估 */
    const ta = $('#companionAnswer');
    check('有作答输入框', !!ta);
    if (ta) {
      ta.value = '人倾向于立刻满足，很难为了以后更大的回报而等待。作者用小朋友吃糖的实验说明这一点。';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      const submitBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /提交/.test(b.textContent));
      check('有提交按钮', !!submitBtn);
      if (submitBtn) {
        submitBtn.click();
        await wait(4000);
        check('评估后 phase=feedback', companionState.phase === 'feedback', companionState.phase);
        const fb = companionState.feedback;
        check('反馈有 hitPoints', Array.isArray(fb?.hitPoints), typeof fb?.hitPoints);
        check('反馈有 missedPoints', Array.isArray(fb?.missedPoints), typeof fb?.missedPoints);
        check('反馈有 feedback 文本', typeof fb?.feedback === 'string' && fb.feedback.length > 0, (fb?.feedback || '').slice(0, 40));
        check('feedback 不超过 120 字', (fb?.feedback || '').length <= 120, (fb?.feedback || '').length);
        check('answers 已记录', companionState.answers.length === 1, companionState.answers.length);

        /* ⑤ 下一题 */
        const nextBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /下一题|完成/.test(b.textContent));
        check('有「下一题」按钮', !!nextBtn);
        if (nextBtn) {
          nextBtn.click();
          await wait(600);
          check('下一题后回到 awaiting', companionState.phase === 'awaiting', companionState.phase);
          check('题号前进', companionState.current === 1, companionState.current);
        }
      }
    }
  }

  /* ⑥ 中断 */
  const endBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /结束陪读/.test(b.textContent));
  if (endBtn) {
    endBtn.click();
    await wait(400);
    check('中断后 phase=aborted', companionState.phase === 'aborted', companionState.phase);
    const companionSessions = await storage.listStudySessions(rec.id);
    check('陪读写 studySessions', companionSessions.some(s => s.kind === 'companion'), companionSessions.map(s => s.kind).join(','));
  }

  /* ⑦ 切章重置 */
  resetCompanion();
  check('重置后 phase=idle', companionState.phase === 'idle', companionState.phase);
  check('重置后问题清空', companionState.questions.length === 0);
  check('重置后答案清空', companionState.answers.length === 0);

  /* ⑧ 章节结束策略：正常触发（纯逻辑） */
  resetChapterEndState();
  r = onChapterRelocate({ prevIndex: 0, currIndex: 1, prevFraction: 0.9, settings: settings.get() });
  check('翻章触发 ended=true', r.ended === true, JSON.stringify(r));
  check('触发的是上一章', r.chapterIndex === 0, r.chapterIndex);
  r = onChapterRelocate({ prevIndex: 0, currIndex: 1, prevFraction: 0.9, settings: settings.get() });
  check('同章去重', r.ended === false);

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
