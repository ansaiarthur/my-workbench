/* 探针 46：陪读原文定位端到端（第三阶段B）
   验收点：① 出题后每道题都尝试定位并得到 cfi 字段
           ② 有 cfi 的题显示「看原文」按钮
           ③ 点击后跳到对应位置并画出高亮
           ④ 定位失败的题不显示按钮、显示「没找到」提示
           ⑤ 切章清理高亮
   需 mock 在 8762 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { companionState } from '../../assets/js/views/library/study/companion.js';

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

  /* 用长章书：3518 字，已验证定位链路 */
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '定位测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe46-locate', title: '定位测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  /* 切到陪读 Tab */
  const compTab = Array.from(document.querySelectorAll('#rightPane .pane-tab')).find(e => e.textContent.trim() === '陪读');
  compTab?.click();
  await wait(800);

  /* 出题 */
  const uiMod = await import('../../assets/js/views/library/companionUI.js');
  let runErr = null;
  try {
    await uiMod.runCompanion({ bookId: rec.id, chapterIndex: 0, chapterTitle: '第一章', bookTitle: '定位测试书', count: 3 });
  } catch (e) { runErr = e; }
  for (let i = 0; i < 20; i++) {
    await wait(500);
    if (companionState.phase === 'awaiting') break;
  }
  check('出题成功', companionState.phase === 'awaiting', companionState.phase + (runErr ? ' err=' + runErr.message : ''));

  const qs = companionState.questions || [];
  check('有题目', qs.length > 0, qs.length);

  /* ① 每道题都有 cfi 字段（有摘录的应该有值） */
  const withExcerpt = qs.filter(q => q.excerpt);
  const withCfi = qs.filter(q => q.cfi);
  /* 诊断：为什么定位失败 */
  const contents = state.view?.renderer?.getContents?.() || [];
  log('诊断: chapterIndex=' + companionState.chapterIndex + '(' + typeof companionState.chapterIndex + ')');
  log('诊断: contents=' + contents.map(x => x.index + '(' + typeof x.index + ')').join(','));
  const c0 = contents[0];
  log('诊断: doc=' + !!c0?.doc + ' textLen=' + (c0?.doc?.body?.textContent || '').length);
  if (withExcerpt[0]) {
    log('诊断: excerpt=' + JSON.stringify(withExcerpt[0].excerpt).slice(0, 60));
    try {
      const anchorMod = await import('../../assets/js/views/library/study/anchor.js');
      const r = anchorMod.cfiFromExcerpt(state.view, 0, c0?.doc, c0?.doc?.body?.textContent || '', withExcerpt[0].excerpt);
      log('诊断: 直接调 anchor=' + JSON.stringify(r ? { cfi: String(r.cfi).slice(0, 30), method: r.method } : null));
      const locateMod = await import('../../assets/js/views/library/study/locate.js');
      const loc = locateMod.locateExcerpt(c0?.doc?.body?.textContent || '', withExcerpt[0].excerpt);
      log('诊断: locate=' + JSON.stringify(loc));
      /* 关键：看归一化后的摘录长什么样，判断是不是混入了非正文内容 */
      log('诊断: 归一化摘录=' + JSON.stringify(locateMod.normalizeText(withExcerpt[0].excerpt)).slice(0, 80));
      log('诊断: 正文前80字=' + JSON.stringify(locateMod.normalizeText(c0?.doc?.body?.textContent || '').slice(0, 80)));
    } catch (e) { log('诊断: err=' + e.message); }
  }
  check('有摘录的题都尝试过定位', withExcerpt.every(q => 'cfi' in q), withExcerpt.length);
  check('摘录都能定位到 cfi', withCfi.length === withExcerpt.length, withCfi.length + '/' + withExcerpt.length);
  check('定位方法记录', withCfi.every(q => !!q.cfiMethod), withCfi.map(q => q.cfiMethod).join(','));
  log('cfi样例=' + (withCfi[0]?.cfi || 'none'));

  /* ② 有 cfi 的题显示「看原文」按钮 */
  const gotoBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /看原文/.test(b.textContent));
  check('显示「看原文」按钮', !!gotoBtn);

  /* ③ 点击跳转 + 高亮 */
  if (gotoBtn) {
    const beforeFrac = state.fraction;
    const beforeCfi = state.lastCfi;
    gotoBtn.click();
    await wait(1600);
    const marks = state.companionMarks || [];
    check('跳转后记录了高亮 cfi', marks.length > 0, marks.length);
    check('高亮 cfi 有效', !!marks[0] && String(marks[0]).startsWith('epubcfi('), String(marks[0] || '').slice(0, 40));
    /* 跳转是否真的发生了：位置或 cfi 至少有一个变了 */
    const moved = state.fraction !== beforeFrac || state.lastCfi !== beforeCfi;
    check('位置发生变化', moved, `frac ${beforeFrac}->${state.fraction}`);
  }

  /* ④ 定位失败的表现：手工塞一道没有 cfi 的题。
     直接重挂面板，不靠切 Tab——切 Tab 会重新 mount 整个面板，把塞进去的题冲掉 */
  const saved = companionState.questions.map(q => ({ ...q }));
  companionState.questions = [{ id: 'qx', question: '编造的问题', focus: '', excerpt: '这段原文根本不存在于书中', cfi: null }];
  companionState.current = 0;
  companionState.phase = 'awaiting';
  uiMod.mountCompanion($('#rightBody'));
  await wait(600);
  const noLocBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /看原文/.test(b.textContent));
  const noLocHint = /这段原文没找到|没找到/.test($('#rightBody')?.textContent || '');
  check('定位失败时不显示「看原文」', !noLocBtn);
  check('定位失败时给出提示', noLocHint, ($('#rightBody')?.textContent || '').replace(/\s+/g, ' ').slice(0, 100));

  /* ⑤ 切章清理：_long-book 只有 1 章，切不动章节。
     换一本 2 章的书来验：高亮必须跟着章走，不能残留在新章里。 */
  companionState.questions = saved;
  companionState.current = 0;
  state.companionMarks = ['epubcfi(/6/2!/4/4,/1:0,/1:10)'];
  check('切章前有高亮', (state.companionMarks || []).length === 1, (state.companionMarks || []).length);
  try {
    const blob2 = await (await fetch('/assets/_test-book.epub')).blob();
    const f2 = new File([blob2], '多章书.epub', { type: 'application/epub+zip' });
    const rec2 = {
      id: uid(), hash: 'probe46-multichapter', title: '多章书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
      cover: null, file: f2, size: f2.size, addedAt: Date.now(), lastOpen: 0,
      progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
    };
    await data.saveBook(rec2);
    await enterReader(document.getElementById('app'), rec2.id);
    await wait(2600);
    const idxA = state.sectionIndex;
    state.companionMarks = ['epubcfi(/6/2!/4/4,/1:0,/1:10)'];
    /* foliate 没有 nextSection，只有 next/prev/goTo（nextSection 是可选项链，
       写错了会静默什么都不做——这个坑踩过一次）。用 toc 的 href 直接跳章。 */
    const toc = state.view?.book?.toc || [];
    const target = toc[1] || toc[0];
    if (target?.href) await state.view.goTo(target.href);
    await wait(1800);
    log('诊断: 多章书章节 ' + idxA + '->' + state.sectionIndex + ' marks=' + (state.companionMarks || []).length);
    check('切章确实发生了', state.sectionIndex !== idxA, idxA + '->' + state.sectionIndex);
    check('切章后高亮清空', (state.companionMarks || []).length === 0, (state.companionMarks || []).length);
  } catch (e) {
    check('多章书切章测试', false, e.message);
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
