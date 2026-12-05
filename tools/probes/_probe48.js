/* 探针 48：陪读「现在问我」按钮的完整点击路径
   为什么单独写这个：探针 43 直接调 runCompanion 时传了 bookId，绕过了按钮的真实调用方式
   （按钮只调 runCompanion({})），所以漏掉了「缺少书籍信息」的 bug。
   这个探针只走真实点击，不手工传参。 */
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
    theme: 'chenye',
    linkMode: 'direct',
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'companion-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 },
    layout: { columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenye');
  mount(document.getElementById('app'));
  await wait(2200);

  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '按钮测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe48-button', title: '按钮测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  /* 切到陪读 Tab */
  const compTab = Array.from(document.querySelectorAll('#rightPane .pane-tab')).find(e => e.textContent.trim() === '陪读');
  check('有「陪读」Tab', !!compTab);
  compTab?.click();
  await wait(900);

  /* 关键：只点按钮，不手工传任何参数（复现用户操作） */
  const startBtn = Array.from(document.querySelectorAll('#rightBody button')).find(b => /现在问我/.test(b.textContent));
  check('有「现在问我」按钮', !!startBtn);
  check('state.bookId 存在', !!state.bookId, state.bookId);

  if (startBtn) {
    startBtn.click();
    /* 等出题完成（读章节 + 调模型） */
    for (let i = 0; i < 30; i++) {
      await wait(500);
      if (companionState.phase === 'awaiting') break;
      if (companionState.phase === 'idle' && i > 8) break;
    }
    check('点按钮后出题成功（不再报缺少书籍信息）', companionState.phase === 'awaiting', companionState.phase);
    check('有题目', (companionState.questions || []).length > 0, (companionState.questions || []).length);
    check('题目有 excerpt', !!(companionState.questions || [])[0]?.excerpt, JSON.stringify((companionState.questions || [])[0]?.excerpt || '').slice(0, 40));
    check('题目有 cfi', !!(companionState.questions || [])[0]?.cfi, (companionState.questions || [])[0]?.cfi);
    /* 错误提示不该出现在面板里 */
    const bodyText = $('#rightBody')?.textContent || '';
    check('面板无「缺少书籍信息」报错', !/缺少书籍信息/.test(bodyText), bodyText.slice(0, 80));
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
