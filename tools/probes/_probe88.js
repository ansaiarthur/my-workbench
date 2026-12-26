/* 探针 88：阶段 8 —— 交互细节与状态验收
   ────────────────────────────────────────────────────────────────
   真实 Edge + 临时 MW_DATA_DIR server（空数据起步）：
     A. 弹窗：打开聚焦第一个输入 / Tab 焦点圈 / Esc 关闭 / 关闭后焦点还给 opener
     B. 统计页空状态：顶部提示 + 近 7 天 / 阅读日历 / 卡片状态空态
     C. 随手记：回收弧 → 5 秒撤销 Toast → 一键还原；手动排序角标（manualSort）
     D. Ctrl+K 全库搜索底部跨模块入口 → 关键词经 sessionStorage 交给随手记 / 任务自己的搜索框
     E. 主题：bg/ink 预览元数据 + 外观面板迷你阅读预览 + 分组护眼标签
     F. 阅读器搜索跳转后临时高亮（1.2s 后移除）+ 搜索结果 tabindex
   依赖：server 临时数据目录 + Edge；不需要 mock-llm。 */
import { $, modal, closeModal } from '../../assets/js/lib/ui.js';
import { state } from '../../assets/js/views/library/state.js';
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { view as nview, ns as nstate } from '../../assets/js/views/notes/noteState.js';
import * as noteModule from '../../assets/js/views/notes/index.js';
import * as noteActions from '../../assets/js/views/notes/noteActions.js';
import { mountStats } from '../../assets/js/views/library/stats.js';
import * as crossSearch from '../../assets/js/lib/crossSearch.js';
import { THEMES, THEME_GROUP_TAGS } from '../../assets/js/lib/theme.js';
import { initAppearance } from '../../assets/js/shell/appearance.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }

  /* ══════════ A. 弹窗焦点 / Esc ══════════ */
  const opener = document.createElement('button');
  opener.id = 'p88-opener'; opener.textContent = 'opener'; document.body.append(opener); opener.focus();
  modal('测试弹窗', '<label class="field"><span>输入</span><input id="p88-minput"></label>',
    '<button class="btn sm" data-act="close-modal">关闭</button>');
  await wait(40);
  check('A1-modal-opened', !!document.querySelector('.modal-mask'));
  check('A2-focus-first-input', document.activeElement?.id === 'p88-minput', document.activeElement?.id || document.activeElement?.tagName);
  const f = [...document.querySelectorAll('.modal-mask button, .modal-mask input')].filter(el => !el.disabled && el.offsetParent !== null);
  f[f.length - 1].focus();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  check('A3-tab-wraps-to-first', document.activeElement === f[0], document.activeElement?.id || document.activeElement?.textContent);
  f[0].focus();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
  check('A4-shift-tab-wraps-to-last', document.activeElement === f[f.length - 1], document.activeElement?.id || document.activeElement?.textContent);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await wait(30);
  check('A5-esc-closes-modal', !document.querySelector('.modal-mask'));
  check('A6-focus-restored', document.activeElement === opener, document.activeElement?.id || document.activeElement?.tagName);
  opener.remove();

  /* ══════════ B. 统计页空状态 ══════════ */
  state.bookId = null;
  const sroot = document.createElement('div');
  document.body.append(sroot);
  await mountStats(sroot);
  const stxt = sroot.textContent || '';
  check('B1-stats-empty-banner', stxt.includes('暂时没有复习记录') && stxt.includes('完成第一张复习卡片后'));
  check('B2-stats-7d-empty', stxt.includes('暂无近 7 天阅读时长'));
  check('B3-stats-calendar-empty', stxt.includes('暂无阅读日历记录'));
  check('B4-stats-cards-empty', stxt.includes('还没有卡片'));
  sroot.remove();

  /* ══════════ C. 随手记：回收撤销 Toast + 手动排序角标 ══════════ */
  const now = Date.now();
  const mkNote = (id, title, extra = {}) => ({
    id, title, content: title + ' 的内容', color: 'moss', tags: [], pinned: false,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), ...extra
  });
  await noteStore.saveNote(mkNote('p88-n1', '回收撤销测试'));
  await noteStore.saveNote(mkNote('p88-n2', '手动排序测试', { updatedAt: new Date(now - 1000).toISOString() }));
  await noteStore.saveNote(mkNote('p88-n3', '手动排序邻居', { updatedAt: new Date(now - 2000).toISOString() }));

  const nroot = document.createElement('div');
  document.body.append(nroot);
  noteModule.mount(nroot);
  for (let i = 0; i < 60 && !nview.notes.some(n => n.id === 'p88-n1'); i++) await wait(100);
  check('C0-notes-loaded', nview.notes.some(n => n.id === 'p88-n1'), nview.notes.length);

  await noteActions.recycleNote('p88-n1');
  await wait(120);
  const undoEl = document.querySelector('.toast-undoable');
  check('C1-recycle-undo-toast', !!undoEl && undoEl.textContent.includes('已移到回收站') && !!undoEl.querySelector('.toast-undo'), undoEl?.textContent);
  check('C2-recycled-not-in-live-list', !nview.notes.some(n => n.id === 'p88-n1'));
  undoEl?.querySelector('.toast-undo')?.click();
  await wait(500);
  check('C3-undo-restores-note', nview.notes.some(n => n.id === 'p88-n1'), j(nview.notes.map(n => n.id)));
  const got1 = await noteStore.getNote('p88-n1');
  check('C4-restored-recycledAt-empty', !got1?.recycledAt, got1?.recycledAt);

  nstate.dragSrcId = 'p88-n2';
  await noteActions.commitDrop(['p88-n3'], 1);
  await wait(300);
  const got2 = await noteStore.getNote('p88-n2');
  check('C5-manualSort-flag-set', got2?.manualSort === true, j(got2?.manualSort));
  check('C6-manual-sort-badge', (nroot.textContent || '').includes('手动排序'));
  check('C7-manual-sort-badge-el', !!nroot.querySelector('.note-sort-tag'));
  noteModule.unmount();

  /* ══════════ D. Ctrl+K 全库搜索底部跨模块入口 ══════════ */
  const lib = await import('../../assets/js/views/library/index.js');
  lib.mount(document.getElementById('app'));
  await wait(1600);
  window.dispatchEvent(new CustomEvent('wb:global-search'));
  await wait(300);
  check('D1-global-search-modal', !!document.getElementById('gSearch'));
  check('D2-jump-buttons', document.querySelectorAll('#gsearchJump [data-jump]').length === 2);
  const gi = document.getElementById('gSearch');
  gi.value = '注意力'; gi.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(500);
  check('D3-jump-label-has-query', (document.querySelector('[data-jump="notes"]')?.textContent || '').includes('注意力'),
    document.querySelector('[data-jump="notes"]')?.textContent);
  document.querySelector('[data-jump="notes"]')?.click();
  await wait(120);
  check('D4-cross-intent-set', sessionStorage.getItem('mw.crossSearch.notes') === '注意力', sessionStorage.getItem('mw.crossSearch.notes'));
  check('D5-hash-changed-to-notes', location.hash === '#/notes', location.hash);

  noteModule.mount(nroot);
  for (let i = 0; i < 60 && nview.keyword !== '注意力'; i++) await wait(100);
  check('D6-notes-keyword-consumed', nview.keyword === '注意力', nview.keyword);
  check('D7-notes-search-input-value', document.getElementById('notesSearch')?.value === '注意力');
  noteModule.unmount();

  const ts = await import('../../assets/js/views/tasks/taskStore.js');
  await ts.taskStore.saveTask({ id: 'p88-t1', title: '苹果测试任务', note: '', priority: 'normal', done: false, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() });
  await ts.taskStore.saveTask({ id: 'p88-t2', title: '别的任务', note: '', priority: 'normal', done: false, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() });
  crossSearch.setCrossSearch('tasks', '苹果');
  const tmod = await import('../../assets/js/views/tasks/index.js');
  const troot = document.createElement('div');
  document.body.append(troot);
  tmod.mount(troot);
  await wait(900);
  check('D8-tasks-keyword-consumed', document.getElementById('tasksSearch')?.value === '苹果', document.getElementById('tasksSearch')?.value);
  check('D9-tasks-filtered-rows', troot.querySelectorAll('.task-row').length === 1, troot.querySelectorAll('.task-row').length);
  const ti = document.getElementById('tasksSearch');
  ti.value = '别的'; ti.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(50);
  check('D10-tasks-search-input-filters', troot.querySelectorAll('.task-row').length === 1 && troot.textContent.includes('别的任务'), troot.textContent.slice(0, 80));
  tmod.unmount(); troot.remove();

  /* ══════════ E. 主题预览 / 护眼标签 ══════════ */
  check('E1-theme-bg-ink', THEMES.every(t => t.bg && t.ink));
  check('E2-group-tags', Object.keys(THEME_GROUP_TAGS).length >= 3 && THEME_GROUP_TAGS['夜间'].includes('深色'));
  initAppearance();
  document.getElementById('appearanceBtn').click();
  await wait(120);
  check('E3-appearance-panel', !!document.getElementById('appearancePanel'));
  const pv = document.querySelector('#appearancePanel .ap-preview');
  check('E4-preview-block', !!pv && pv.textContent.includes('阅读预览'));
  check('E5-group-tag-text', (document.getElementById('appearancePanel')?.textContent || '').includes('护眼'));
  const dot = document.querySelector('#appearancePanel [data-theme-id]');
  check('E6-dot-title-tag', (dot?.title || '').includes('·'), dot?.title);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(50);
  check('E7-appearance-esc-close', !document.getElementById('appearancePanel'));

  /* ══════════ F. 阅读器搜索跳转闪烁 + 结果可键盘聚焦 ══════════ */
  const { storage } = await import('../../assets/js/lib/storage.js');
  const blob = await (await fetch('/demo-book.epub')).blob();
  const file = new File([blob], '探针88.epub', { type: 'application/epub+zip' });
  await storage.putBook({
    id: 'p88-book', hash: 'p88-hash', title: '探针八十八', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: now, lastOpen: 0, progress: 0, lastLoc: null, status: 'reading', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: true
  });
  const reader = await import('../../assets/js/views/library/reader.js');
  await reader.enterReader(document.getElementById('app'), 'p88-book');
  await wait(2500);
  check('F1-reader-opened', !!document.querySelector('#readerToolbar'));

  state.searchQuery = '注意力';
  const sf = await import('../../assets/js/views/library/reader/searchFlash.js');
  let adds = 0, dels = 0;
  const v = state.view;
  const oa = v.addAnnotation.bind(v), od = v.deleteAnnotation.bind(v);
  v.addAnnotation = x => { if (x && x.kind === 'highlight') adds++; return oa(x); };
  v.deleteAnnotation = x => { dels++; return od(x); };
  const okflash = sf.flashSearchHit('注意力');
  check('F2-flash-hit-found', okflash === true, okflash);
  check('F3-flash-annotation-added', adds >= 1, adds);
  await wait(1500);
  check('F4-flash-removed-after-1.2s', dels >= 1, dels);

  state.leftTab = 'search'; state.leftMode = 'open'; state.searchQuery = '注意力';
  /* 这本书没有建全文索引；直接放一条搜索结果，验证渲染出的结果条目可 Tab 聚焦 + Enter 跳转 */
  state.searchResults = [{
    bookId: 'p88-book', bookTitle: '探针八十八', chapter: '第一章',
    href: state.view?.book?.sections?.[0]?.id || '', excerpt: '注意力…'
  }];
  reader.renderPanes();
  await wait(200);
  check('F5-search-result-tabindex', !!document.querySelector('#searchResults .sr-item[tabindex="0"]'), document.querySelectorAll('#searchResults .sr-item').length);
  const sr = document.querySelector('#searchResults .sr-item');
  const addsBefore = adds;
  if (sr) {
    sr.focus();
    sr.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(900);
  }
  check('F6-search-enter-jump-flash', adds > addsBefore, addsBefore + '->' + adds);

  /* ══════════ G. 首页 loading / error 状态（Promise.allSettled 的失败隔离） ══════════ */
  const reg = await import('../../assets/js/shell/registry.js');
  const home = await import('../../assets/js/views/home/index.js');
  const hroot = document.createElement('div');
  document.body.append(hroot);
  home.mount(hroot);
  check('G1-home-loading-skeleton', hroot.querySelectorAll('.home-card.is-loading').length >= 1, hroot.querySelectorAll('.home-card.is-loading').length);
  await wait(1500);
  check('G2-home-loaded', hroot.querySelectorAll('.home-card:not(.is-loading)').length >= 3, hroot.querySelectorAll('.home-card:not(.is-loading)').length);
  const entries = reg.modules();
  const victim = entries.find(e => e.manifest.key === 'tasks') || entries[0];
  const origLoad = victim.loadData;
  victim.loadData = async () => ({ data: { summary: async () => { throw new Error('probe88 模拟失败'); } } });
  home.mount(hroot);
  await wait(900);
  check('G3-home-error-card', !!hroot.querySelector('.home-card.is-error'), hroot.textContent.slice(0, 100));
  victim.loadData = origLoad;
  hroot.remove();

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
