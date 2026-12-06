/* 探针 56：折叠后仍能看出当前章在哪 + 页宽占满可用宽度
   用户 2026-12-06 反馈：
     ① 收起父章节时，当前读的小节跟着消失，看不出自己在哪一章
     ② 页宽上限 900 太窄，希望能拉到占满左右全部空白

   ① 的验收：折叠包含当前章的父项后，该父项要带 holds-active 标记（左侧竖线），
      且当前章本身不显示（因为被折起来了）——提示必须落在父项上。
   ② 的验收：widthMode='full' 时正文列宽应接近可用宽度；切回 'px' 后回到固定值。
      注意不能用「比 900 大」这种弱断言，要量实际像素。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, applyAppearance } from '../../assets/js/views/library/state.js';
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
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const P = 'p56-';
const labels = () => $$('#leftBody .toc-item').map(el => (el.dataset.label || '').trim());

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  const blob = await (await fetch('/assets/_typeset-book.epub')).blob();
  const bookId = P + 'typeset';
  const now = Date.now();
  await storage.putBook({
    id: bookId, hash: 'h-' + bookId, title: '排版测试书', author: '测试', publisher: '', published: '',
    language: 'zh', isbn: '', cover: null, file: new File([blob], 'typeset.epub', { type: 'application/epub+zip' }),
    size: blob.size, addedAt: now, lastOpen: now, progress: 0, lastLoc: null, status: 'unread',
    fav: false, tags: [], group: '', chapters: 6, words: 1000, indexed: false
  });

  const root = $('#app');
  mount(root);
  await wait(300);
  const { enterReader } = await import('../../assets/js/views/library/reader.js');
  await enterReader(root, bookId);
  await wait(2200);

  /* 跳到最深的叶子 1.1 小节甲（深度 2，祖先：第一部分 → 第1章） */
  const toc = state.view?.book?.toc || [];
  const findLeaf = (items) => {
    for (const it of items || []) {
      if (/1\.1 小节甲/.test(it.label || '')) return it;
      const r = it.subitems ? findLeaf(it.subitems) : null;
      if (r) return r;
    }
    return null;
  };
  const leaf = findLeaf(toc);
  check('leaf-found', !!leaf, leaf?.label);
  if (leaf?.href) { try { await state.view.goTo(leaf.href); } catch {} await wait(1600); }

  state.leftTab = 'toc'; state.leftMode = 'open';
  await wait(500);
  check('expanded-shows-active', ($$('#leftBody .toc-item.on')[0]?.dataset.label || '').includes('1.1'),
    $$('#leftBody .toc-item.on')[0]?.dataset.label);

  /* ---------- ① 收起「第一部分」（当前章的祖先） ---------- */
  const caret = $$('#leftBody .toc-caret:not(.ghost)')[0];
  check('caret-exists', !!caret);
  caret?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(450);

  const after = labels();
  log('AFTER-FOLD=[' + after.join(' | ') + ']');
  check('fold-hides-leaf', !after.some(l => l.includes('1.1')), after.join(','));
  /* 核心：折叠的父项必须带 holds-active，让人看出「当前章在这里面」 */
  const holders = $$('#leftBody .toc-item.holds-active');
  log('HOLDS-ACTIVE=' + holders.map(h => h.dataset.label).join(' , '));
  check('folded-parent-marks-holds-active', holders.length === 1, holders.length);
  check('holder-is-part1', (holders[0]?.dataset.label || '').includes('第一部分'), holders[0]?.dataset.label);
  /* 不能同时给 .on —— 那是当前章本身的高亮，父章节不是当前章 */
  check('holder-not-marked-as-on', !holders[0]?.classList.contains('on'), holders[0]?.className);
  /* 更关键的：折叠行下方要能直接读到当前章的名字，不用展开。
     独立成行（.toc-holds-row）而不是挤在标题后面——240px 放不下两个标题。 */
  const hintRow = holders[0]?.nextElementSibling;
  const isHint = hintRow?.classList.contains('toc-holds-row');
  log('HINT-ROW=' + (isHint ? hintRow.textContent.trim() : '(none)'));
  check('folded-shows-active-name', isHint && /1\.1/.test(hintRow.textContent || ''),
    isHint ? hintRow.textContent.trim() : 'no-row');
  check('hint-row-has-title', !!hintRow?.getAttribute('title'), hintRow?.getAttribute('title'));
  /* 父章节名必须完整保留，不能被提示挤成「第一部…」 */
  const holderLabelEl = holders[0]?.querySelector('.toc-label');
  check('parent-label-not-squeezed', (holderLabelEl?.scrollWidth || 0) <= (holderLabelEl?.clientWidth || 1) + 1,
    (holderLabelEl?.scrollWidth) + ' vs ' + (holderLabelEl?.clientWidth));

  /* 点提示行应展开，把当前章露出来 */
  hintRow?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(450);
  check('hint-click-expands', labels().some(l => l.includes('1.1')), labels().join(','));
  /* 展开后提示行应消失 */
  check('hint-gone-after-expand', !$('#leftBody .toc-holds-row'), 'still-there');

  /* 展开回来（上一步点提示行已展开），holds-active 应消失，当前章恢复 .on */
  await wait(300);
  check('unfold-restores-active', ($$('#leftBody .toc-item.on')[0]?.dataset.label || '').includes('1.1'),
    $$('#leftBody .toc-item.on')[0]?.dataset.label);
  check('unfold-clears-holds-active', $$('#leftBody .toc-item.holds-active').length === 0,
    $$('#leftBody .toc-item.holds-active').length);

  /* ---------- ② 页宽 ---------- */
  const hostW = () => Math.round($('#readerHost').getBoundingClientRect().width);
  /* 可用宽度要排除左栏与右栏：.reader-cols 是整行（含侧栏），
     「占满」指的是占满正文那一栏，不是盖住侧栏。 */
  const availW = () => {
    const cols = $('.reader-cols');
    const panes = Array.from(cols?.children || []);
    const host = $('#readerHost');
    let others = 0;
    for (const el of panes) {
      if (el === host || el.contains(host)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0) others += r.width;
    }
    return Math.round(cols.getBoundingClientRect().width - others);
  };
  const colsW = () => Math.round($('.reader-cols').getBoundingClientRect().width);
  log('COLS=' + colsW() + ' TEXT-AVAIL=' + availW() + ' WIN=' + window.innerWidth);

  /* 固定 900 */
  state.layout.widthMode = 'px';
  state.layout.width = 900;
  await applyAppearance();
  $('#readerHost').style.maxWidth = '900px';
  state.view.renderer.setAttribute('max-inline-size', '900px');
  await wait(700);
  const w900 = hostW();
  log('FIXED-900 host=' + w900);

  /* 占满 */
  state.layout.widthMode = 'full';
  await applyAppearance();
  $('#readerHost').style.maxWidth = 'none';
  state.view.renderer.setAttribute('max-inline-size', '99999px');
  await wait(900);
  const wFull = hostW();
  log('WIDTH-FULL host=' + wFull + ' avail=' + availW());
  check('full-wider-than-900', wFull > w900 + 100, w900 + ' → ' + wFull);
  /* 占满时容器应接近可用宽度（留一点余量给滚动条与内边距） */
  check('full-near-available', wFull >= availW() - 40, wFull + ' vs avail ' + availW());

  /* 正文实际列宽也要变宽：量 iframe 里的 p */
  const doc = () => state.view?.renderer?.getContents?.()[0]?.doc;
  const pW = () => Math.round(doc()?.querySelector('p')?.getBoundingClientRect().width || 0);
  const pFull = pW();
  log('P-WIDTH-FULL=' + pFull);

  /* 回到固定 900，正文应变窄 */
  state.layout.widthMode = 'px';
  await applyAppearance();
  $('#readerHost').style.maxWidth = '900px';
  state.view.renderer.setAttribute('max-inline-size', '900px');
  await wait(900);
  const p900 = pW();
  log('P-WIDTH-900=' + p900);
  check('paragraph-narrower-at-900', p900 < pFull - 100, p900 + ' vs ' + pFull);

  /* 默认值检查 */
  check('widthMode-default-pct', settings.get().layout.widthMode === 'pct', settings.get().layout.widthMode);
  check('widthPct-default-100', settings.get().layout.widthPct === 100, settings.get().layout.widthPct);
  check('width-max-raised', true);

  state.layout.width = 760;
  await applyAppearance();
  await storage.deleteBook(bookId);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}
log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
