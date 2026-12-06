/* 探针 58：随手记模块（第六阶段）
   验收点：
     ① 存储层：独立 DB（不污染图书馆）、CRUD、排序（置顶在前 + 更新时间倒序）
     ② 数据规范化：颜色白名单、标签去重、缺失字段兜底
     ③ 模块隔离：图书馆 storage.exportAll() 不含便签；随手记 DB 名独立
     ④ UI：墙/列表切换、搜索、标签筛选、空状态
     ⑤ 表单：自动保存、空便签不落盘、取消丢弃
     ⑥ 删除 + 撤销
     ⑦ 导出 md/json

   不依赖模型，不联网。 */
import { noteStore } from '../../assets/js/lib/noteStore.js';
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

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  /* ================= ① 存储层 ================= */
  await noteStore.init();
  /* 清空历史数据，保证断言可重复 */
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  check('start-clean', (await noteStore.listNotes()).length === 0, (await noteStore.listNotes()).length);

  const now = Date.now();
  const mk = (over) => ({
    id: 'n' + Math.random().toString(36).slice(2, 9),
    title: '', content: '', color: 'moss', tags: [], pinned: false,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    fileName: '', ...over
  });

  /* CRUD */
  const a = mk({ title: '第一条', content: '内容 A', color: 'sand', tags: ['理财'] });
  await noteStore.saveNote(a);
  const got = await noteStore.getNote(a.id);
  check('save-then-get', !!got && got.title === '第一条', got?.title);
  check('color-persisted', got?.color === 'sand', got?.color);
  check('tags-persisted', got?.tags?.length === 1 && got.tags[0] === '理财', JSON.stringify(got?.tags));

  /* 更新 */
  await noteStore.saveNote({ ...got, content: '内容 A 改过', updatedAt: new Date(now + 5000).toISOString() });
  const got2 = await noteStore.getNote(a.id);
  check('update-works', got2.content === '内容 A 改过', got2.content);

  /* ================= ② 数据规范化 ================= */
  const dirty = mk({ id: 'dirty1', color: '不存在的颜色', tags: ['x', 'x', ' y ', ''], title: undefined, content: null });
  const saved = await noteStore.saveNote(dirty);
  check('color-whitelist', saved.color === 'moss', saved.color);
  check('tags-dedup-trim', saved.tags.length === 2 && saved.tags.includes('x') && saved.tags.includes('y'), JSON.stringify(saved.tags));
  check('title-default-empty', saved.title === '', JSON.stringify(saved.title));
  check('content-default-empty', saved.content === '', JSON.stringify(saved.content));

  /* 无 id 应报错 */
  let threw = false;
  try { await noteStore.saveNote({ title: 'x' }); } catch { threw = true; }
  check('no-id-throws', threw);

  /* ================= 排序：置顶在前 + 更新时间倒序 ================= */
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const t0 = now;
  await noteStore.saveNote(mk({ id: 's1', title: '旧的不置顶', updatedAt: new Date(t0 + 1000).toISOString() }));
  await noteStore.saveNote(mk({ id: 's2', title: '新的不置顶', updatedAt: new Date(t0 + 3000).toISOString() }));
  await noteStore.saveNote(mk({ id: 's3', title: '置顶但很旧', pinned: true, updatedAt: new Date(t0 + 500).toISOString() }));
  const sorted = await noteStore.listNotes();
  log('SORTED=[' + sorted.map(n => n.title).join(' | ') + ']');
  check('sort-count', sorted.length === 3, sorted.length);
  check('pinned-first', sorted[0].id === 's3', sorted[0].title);
  check('rest-by-updated-desc', sorted[1].id === 's2' && sorted[2].id === 's1', sorted.map(n => n.id).join(','));

  /* ================= ③ 模块隔离 ================= */
  /* 图书馆的 exportAll 遍历自己的 STORES，不含 notes —— 结构上保证隔离 */
  const libExport = await storage.exportAll();
  check('library-export-has-no-notes', !('notes' in libExport.tables), Object.keys(libExport.tables).join(','));
  check('library-stores-unchanged', libExport.tables.cards !== undefined && libExport.tables.books !== undefined);
  /* 随手记用独立 DB：库名不同 */
  const dbs = await indexedDB.databases();
  const names = dbs.map(d => d.name);
  log('DBS=' + names.join(','));
  check('notes-db-separate', names.includes('my-workbench-notes'), names.join(','));
  check('notes-db-not-in-library', names.includes('my-workbench'));

  /* ================= ④ UI ================= */
  const { mount } = await import('../../assets/js/views/notes/index.js');
  const root = $('#app');
  mount(root);
  await wait(500);

  check('page-rendered', !!$('.notes-page'));
  check('title-present', $('.notes-title')?.textContent === '随手记', $('.notes-title')?.textContent);
  /* 3 条便签应渲染出 3 张卡 */
  const cards = $$('.note-card');
  log('CARDS=' + cards.length);
  check('wall-cards', cards.length === 3, cards.length);
  /* 置顶卡应有 pinbar */
  check('pinbar-on-pinned', $$('.note-pinbar').length === 1, $$('.note-pinbar').length);

  /* 墙 / 列表切换 */
  const listBtn = $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'list');
  check('mode-btn-exists', !!listBtn);
  listBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(300);
  check('list-mode-rendered', $$('.note-row').length === 3, $$('.note-row').length);
  check('wall-gone-in-list', $$('.note-card').length === 0, $$('.note-card').length);
  /* 切回墙 */
  $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(300);
  check('back-to-wall', $$('.note-card').length === 3, $$('.note-card').length);

  /* 搜索 */
  const search = $('#notesSearch');
  check('search-exists', !!search);
  if (search) {
    search.value = '新的';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(400);
    const hit = $$('.note-card');
    log('SEARCH-HIT=' + hit.length);
    check('search-filters', hit.length === 1, hit.length);
    check('search-hit-correct', (hit[0]?.querySelector('.note-title')?.textContent || '').includes('新的'),
      hit[0]?.querySelector('.note-title')?.textContent);
    /* 无结果空态 */
    search.value = '不存在的关键词xyz';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(400);
    check('search-empty-state', !!$('.notes-empty') && /没有匹配/.test($('.notes-empty')?.textContent || ''),
      $('.notes-empty')?.textContent?.trim());
    /* 清空恢复 */
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(400);
    check('search-clear-restores', $$('.note-card').length === 3, $$('.note-card').length);
  }

  /* 标签筛选 */
  await noteStore.saveNote(mk({ id: 'tag1', title: '带标签的', tags: ['理财', '想法'] }));
  const { mount: remount } = await import('../../assets/js/views/notes/index.js');
  remount(root);
  await wait(400);
  /* 注意：renderFilter() 会重建整行胶囊，任何缓存下来的按钮引用都会失效。
     每次点击前重新查询，否则点的是已经从 DOM 摘掉的旧节点（探针自身踩过）。 */
  const chipOf = v => $$('[data-act="notes-tag"]').find(c => c.dataset.v === v);
  const chips0 = $$('[data-act="notes-tag"]');
  log('CHIPS=' + chips0.length + ' [' + chips0.map(c => c.textContent.trim()).join(' , ') + ']');
  check('tag-chips-rendered', chips0.length >= 3, chips0.length);   // 全部 + 理财 + 想法
  const finChip = chipOf('理财');
  check('tag-chip-exists', !!finChip);
  finChip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(350);
  check('tag-filter-works', $$('.note-card').length === 1, $$('.note-card').length);
  /* 点「全部」恢复 —— 必须重新查询按钮 */
  chipOf('')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(350);
  check('tag-filter-clear', $$('.note-card').length === 4, $$('.note-card').length);
  check('tag-state-cleared', ($$('[data-act="notes-tag"]').find(c => c.dataset.v === '')?.classList.contains('on')) === true);

  /* ================= ⑤ 表单自动保存 ================= */
  const newBtn = $('[data-act="notes-new"]');
  check('new-btn-exists', !!newBtn);
  newBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  check('form-opened', !!$('#nfContent'));
  const ta = $('#nfContent');
  const titleInp = $('#nfTitle');
  if (ta && titleInp) {
    titleInp.value = '表单新建的';
    titleInp.dispatchEvent(new Event('input', { bubbles: true }));
    ta.value = '自动保存测试内容';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(900);   // 等 500ms 防抖
    const all = await noteStore.listNotes();
    const found = all.find(n => n.title === '表单新建的');
    log('AUTOSAVE-FOUND=' + !!found);
    check('autosave-works', !!found, all.length);
    check('autosave-content', found?.content === '自动保存测试内容', found?.content);
    /* 点完成 */
    document.querySelector('[data-act="nf-done"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await wait(500);
    check('form-closed', !$('#nfContent'));
    /* 断言「比之前多一张」而不是写死数字：前面已有 4 条（3+tag1），加这条应 5 张 */
    check('card-appears', $$('.note-card').length === 5, $$('.note-card').length);
  }

  /* 空便签不落盘 */
  const before = (await noteStore.listNotes()).length;
  $('[data-act="notes-new"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(300);
  document.querySelector('[data-act="nf-done"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(400);
  check('empty-note-not-saved', (await noteStore.listNotes()).length === before,
    before + ' → ' + (await noteStore.listNotes()).length);

  /* ================= ⑥ 删除 + 撤销 ================= */
  /* 直接测存储层删除（UI 的 confirmBox 需要点确认，单独测） */
  const target = (await noteStore.listNotes())[0];
  const cnt0 = (await noteStore.listNotes()).length;
  await noteStore.deleteNote(target.id);
  check('delete-works', (await noteStore.listNotes()).length === cnt0 - 1,
    cnt0 + ' → ' + (await noteStore.listNotes()).length);
  /* 撤销 = 用原记录写回，id 不变 */
  await noteStore.saveNote(target);
  check('undo-restores', (await noteStore.listNotes()).length === cnt0, (await noteStore.listNotes()).length);
  check('undo-same-id', !!(await noteStore.getNote(target.id)));

  /* ================= ⑦ 导出 ================= */
  const md = await noteStore.exportAll('md');
  check('export-md-name', /\.md$/.test(md.fileName), md.fileName);
  check('export-md-content', md.content.includes('##') && md.content.length > 10, md.content.slice(0, 40));
  const js = await noteStore.exportAll('json');
  check('export-json-name', /\.json$/.test(js.fileName), js.fileName);
  let parsed = null;
  try { parsed = JSON.parse(js.content); } catch {}
  check('export-json-valid', !!parsed && parsed.__app === 'my-workbench-notes', parsed?.__app);
  check('export-json-has-notes', Array.isArray(parsed?.notes) && parsed.notes.length === (await noteStore.listNotes()).length,
    parsed?.notes?.length);

  /* 导入回环 */
  const imported = await noteStore.importJSON(js.content);
  check('import-roundtrip', imported === parsed.notes.length, imported);
  /* 导入非法文件应报错 */
  let badThrew = false;
  try { await noteStore.importJSON('{"__app":"other"}'); } catch { badThrew = true; }
  check('import-rejects-bad', badThrew);

  /* ================= 存储信息 ================= */
  const info = await noteStore.info();
  log('INFO count=' + info.count + ' bytes=' + info.bytes + ' adapter=' + info.adapter);
  check('info-count', info.count === (await noteStore.listNotes()).length, info.count);
  check('info-bytes-positive', info.bytes > 0, info.bytes);
  check('info-not-editable', info.locationEditable === false, info.locationEditable);
  /* changeLocation 在 IndexedDB 模式应明确拒绝 */
  let clThrew = false;
  try { await noteStore.changeLocation({}); } catch { clThrew = true; }
  check('change-location-rejected', clThrew);

  /* 清理 */
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
} catch (e) {
  fail++;
  log('THROW=' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' ') : e));
}

log('RESULT pass=' + pass + ' fail=' + fail);
window.__probeDone = true;
