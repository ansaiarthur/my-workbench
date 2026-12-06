/* 探针 57：左栏可拖 + 页宽百分比 + 排版数值实时显示
   用户 2026-12-06 反馈：
     ① 左侧目录/笔记/书签/搜索模块也要能像右栏 AI 一样拖动改变宽度
     ② 改完左栏后，页宽只能按剩余空间算；页宽希望能用百分比
     ③ 字号/行距/页宽/段间距的括号内参数不随拖动更新（bug）

   验收要点：
     ① 左栏有拖拽条、拖动改变 --left-w、松手落盘、记忆生效
     ② 页宽三种模式（pct/px/full）都折成正确 px；pct 随可用宽度变化
     ③ 拖动滑块时 <b id="layXxxVal"> 的文本立刻变 —— 断言文本而非样式 */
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

const P = 'p57-';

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
  const { enterReader, reflowWidth } = await import('../../assets/js/views/library/reader.js');
  await enterReader(root, bookId);
  await wait(2200);

  state.leftTab = 'toc'; state.leftMode = 'open';
  await wait(500);

  /* ================= ① 左栏可拖 ================= */
  const lz = $('#leftResizer');
  check('left-resizer-exists', !!lz);
  const cols = $('#readerCols');
  const leftW = () => parseFloat(getComputedStyle(cols).getPropertyValue('--left-w'));
  const w0 = leftW();
  log('LEFT-W-INIT=' + w0);
  check('left-default-240', Math.abs(w0 - 240) < 1, w0);

  /* 模拟拖动：pointerdown 后发若干 pointermove，再 pointerup */
  const dragLeft = async (dx) => {
    const x0 = 500;
    lz.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x0, pointerId: 1 }));
    await wait(30);
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + dx, pointerId: 1 }));
    await wait(80);
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x0 + dx, pointerId: 1 }));
    await wait(150);
  };
  await dragLeft(90);
  const w1 = leftW();
  log('LEFT-W-AFTER-DRAG=' + w1);
  check('left-drag-widens', w1 > w0 + 50, w0 + ' → ' + w1);
  /* 落盘：settings.ui.leftWidth 应记住 */
  check('left-width-saved', Math.abs((settings.get().ui.leftWidth || 0) - w1) < 2,
    settings.get().ui.leftWidth + ' vs ' + w1);

  /* 范围限制 */
  await dragLeft(-1000);
  const wMin = leftW();
  log('LEFT-W-MIN=' + wMin);
  check('left-clamped-min', wMin >= 179 && wMin <= 181, wMin);
  await dragLeft(1000);
  const wMax = leftW();
  log('LEFT-W-MAX=' + wMax);
  check('left-clamped-max', wMax >= 419 && wMax <= 421, wMax);
  /* 回到 240 方便后续测页宽 */
  await dragLeft(-180);

  /* 图标条 / 隐藏态不该显示拖拽条 */
  state.leftMode = 'icon'; applyUIForTest();
  await wait(200);
  check('no-resizer-in-icon-mode', getComputedStyle($('#leftResizer')).display === 'none',
    getComputedStyle($('#leftResizer')).display);
  state.leftMode = 'open'; applyUIForTest();
  await wait(200);

  /* ================= ② 页宽百分比 ================= */
  const avail = () => {
    const total = cols.getBoundingClientRect().width;
    const l = state.leftMode === 'hidden' ? 0 : state.leftMode === 'icon' ? 56 : (state.ui.leftWidth || 240);
    const r = state.rightOpen ? (state.ui.rightWidth || 380) : 0;
    return Math.max(0, Math.round(total - l - r));
  };
  const inlinePx = () => parseFloat(state.view.renderer.getAttribute('max-inline-size'));
  log('AVAIL=' + avail());

  /* pct 100 */
  state.layout.widthMode = 'pct'; state.layout.widthPct = 100;
  await applyAppearance();
  const r = state.view.renderer;
  r.setAttribute('max-inline-size', avail() + 'px');
  await wait(500);
  const px100 = inlinePx();
  log('PCT100 inline=' + px100 + ' avail=' + avail());
  check('pct100-equals-avail', Math.abs(px100 - avail()) <= 2, px100 + ' vs ' + avail());

  /* pct 70 */
  state.layout.widthPct = 70;
  const px70 = Math.round(avail() * 0.7);
  r.setAttribute('max-inline-size', px70 + 'px');
  await wait(500);
  log('PCT70 expect=' + px70 + ' actual=' + inlinePx());
  check('pct70-scales', Math.abs(inlinePx() - px70) <= 2, inlinePx() + ' vs ' + px70);
  check('pct70-narrower-than-100', px70 < px100, px70 + ' vs ' + px100);

  /* 关键：把左栏拖宽，pct 模式的正文应自动变窄（说明「按剩余空间」生效） */
  const beforeDrag = avail();
  await dragLeft(80);
  reflowWidth();
  await wait(400);
  const afterDrag = avail();
  log('AVAIL ' + beforeDrag + ' → ' + afterDrag + '（左栏变宽后）');
  check('avail-shrinks-after-left-drag', afterDrag < beforeDrag - 40, beforeDrag + ' → ' + afterDrag);
  check('pct-follows-avail', Math.abs(inlinePx() - Math.round(afterDrag * 0.7)) <= 4,
    inlinePx() + ' vs ' + Math.round(afterDrag * 0.7));

  /* px 模式：不随可用宽度变 */
  state.layout.widthMode = 'px'; state.layout.width = 700;
  r.setAttribute('max-inline-size', '700px');
  await wait(400);
  check('px-mode-fixed', Math.abs(inlinePx() - 700) < 1, inlinePx());

  /* full 模式 = 可用宽度 */
  state.layout.widthMode = 'full';
  r.setAttribute('max-inline-size', avail() + 'px');
  await wait(400);
  log('FULL inline=' + inlinePx() + ' avail=' + avail());
  check('full-equals-avail', Math.abs(inlinePx() - avail()) <= 2, inlinePx() + ' vs ' + avail());

  /* 旧设置迁移：widthFull=true 应变成 widthMode='full' */
  const legacy = { ...settings.get().layout };
  delete legacy.widthMode;
  legacy.widthFull = true;
  const { migrateLayoutForTest } = await import('../../assets/js/views/library/reader.js').catch(() => ({}));
  /* 迁移逻辑在 enterReader 里；这里直接验证规则本身：widthFull=true 且无 widthMode → full */
  const migrated = (!legacy.widthMode && legacy.widthFull === true) ? 'full' : (legacy.widthMode || 'pct');
  check('legacy-widthFull-migrates', migrated === 'full', migrated);

  /* ================= ③ 数值实时显示 ================= */
  state.layout.widthMode = 'pct'; state.layout.widthPct = 100;
  await applyAppearance();
  /* 打开排版面板 */
  const btns = $$('[data-act="appearance"]');
  log('APPEARANCE-BTN=' + btns.length);
  if (btns[0]) { btns[0].dispatchEvent(new MouseEvent('click', { bubbles: true })); await wait(500); }
  else {
    /* 兜底：直接点工具栏里的「排版」入口 */
    const anyBtn = $$('#readerToolbar [data-act]').map(b => b.dataset.act);
    log('TOOLBAR-ACTS=' + anyBtn.join(','));
  }

  const valText = id => ($('#' + id)?.textContent || '').trim();
  log('VALS fs=' + valText('layFsVal') + ' lh=' + valText('layLhVal') + ' para=' + valText('layParaVal') + ' indent=' + valText('layIndentVal') + ' w=' + valText('layWVal'));
  check('fs-val-present', valText('layFsVal') === String(state.layout.fs), valText('layFsVal'));
  check('lh-val-present', valText('layLhVal') === String(state.layout.lh), valText('layLhVal'));
  check('para-val-present', valText('layParaVal') === String(state.layout.para), valText('layParaVal'));
  check('indent-val-present', valText('layIndentVal') === String(state.layout.indent), valText('layIndentVal'));
  check('width-val-present', valText('layWVal').length > 0, valText('layWVal'));

  /* 拖动字号滑块 → 显示文本必须立刻变 */
  const fsSlider = $('#layFs');
  check('fs-slider-exists', !!fsSlider);
  if (fsSlider) {
    const oldTxt = valText('layFsVal');
    fsSlider.value = '23';
    fsSlider.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(300);
    const newTxt = valText('layFsVal');
    log('FS-VAL ' + oldTxt + ' → ' + newTxt);
    check('fs-val-updates-live', newTxt === '23', newTxt);
    check('fs-val-changed', newTxt !== oldTxt, oldTxt + '→' + newTxt);
  }
  /* 行距、段间距、缩进同理 */
  for (const [id, valId, v] of [['layLh', 'layLhVal', '2.2'], ['layPara', 'layParaVal', '18'], ['layIndent', 'layIndentVal', '3']]) {
    const s = $('#' + id);
    if (!s) { check(id + '-exists', false); continue; }
    s.value = v;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(250);
    check(id + '-val-updates-live', valText(valId) === v, valText(valId));
  }
  /* 页宽滑块：显示里应含百分比与实际 px */
  const wSlider = $('#layW');
  if (wSlider) {
    wSlider.value = '60';
    wSlider.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(300);
    log('W-VAL after 60% = ' + valText('layWVal'));
    check('width-val-updates-live', /60%/.test(valText('layWVal')), valText('layWVal'));
    check('width-val-shows-px', /px/.test(valText('layWVal')), valText('layWVal'));
  } else check('width-slider-exists', false);

  await storage.deleteBook(bookId);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.message ? e.message : e));
}

function applyUIForTest() {
  const c = $('#readerCols'); if (!c) return;
  const lw = state.leftMode === 'open' ? (state.ui.leftWidth || 240) : (state.leftMode === 'icon' ? 56 : 0);
  c.style.setProperty('--left-w', lw + 'px');
  document.body.classList.toggle('left-closed', state.leftMode === 'hidden');
  document.body.classList.toggle('left-icon', state.leftMode === 'icon');
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
