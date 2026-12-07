/* 探针 71：首页汇总（P1-1）
   ────────────────────────────────────────────────────────────────
   ① 首页只渲染「声明了 data.summary()」的模块（home 自己不出卡片）
   ② 卡片数值来自各模块的只读 summary，而不是首页自己查库
   ③ 一个模块读取失败时只在它自己的卡片显示错误，其它卡片不受影响 */
import { storage } from '../../assets/js/lib/storage.js';
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { taskStore, todayStr } from '../../assets/js/views/tasks/taskStore.js';
import { modules } from '../../assets/js/shell/registry.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const go = async hash => { location.hash = hash; await wait(1100); };

try {
  await wait(1400);

  /* 造图书馆数据：2 本书 / 3 条标注 / 1 个书签 / 2 张卡 */
  await storage.putBook({ id: 'hb1', title: '书一', author: 'A', status: 'reading', size: 1 });
  await storage.putBook({ id: 'hb2', title: '书二', author: 'B', status: 'done', size: 1 });
  await storage.putAnnotation({ id: 'ha1', bookId: 'hb1', text: 'x' });
  await storage.putAnnotation({ id: 'ha2', bookId: 'hb1', text: 'y' });
  await storage.putAnnotation({ id: 'ha3', bookId: 'hb2', text: 'z' });
  await storage.putBookmark({ id: 'hm1', bookId: 'hb1', label: 'b' });
  await storage.putCard({ id: 'hc1', bookId: 'hb1', question: 'q', answer: 'a' });
  await storage.putCard({ id: 'hc2', bookId: 'hb2', question: 'q2', answer: 'a2' });

  /* 造随手记数据：2 条在墙（1 置顶）+ 1 条回收 */
  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  await noteStore.saveNote({ id: 'hn1', title: '便签一', content: '正文', color: 'moss', tags: [], pinned: true, order: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), fileName: '' });
  await noteStore.saveNote({ id: 'hn2', title: '便签二', content: '正文', color: 'sand', tags: [], pinned: false, order: 1, createdAt: new Date().toISOString(), updatedAt: new Date(Date.now() - 60000).toISOString(), fileName: '' });
  await noteStore.saveNote({ id: 'hn3', title: '待回收', content: '正文', color: 'teal', tags: [], pinned: false, order: 2, createdAt: new Date().toISOString(), updatedAt: new Date(Date.now() - 120000).toISOString(), fileName: '' });
  await noteStore.recycle('hn3');

  /* 造任务数据：1 条今天到期待办 + 1 条已完成 */
  await taskStore.replaceAll([]);
  await taskStore.saveTask({ id: 'ht1', title: '今日任务', note: '', due: todayStr(), priority: 'high', done: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await taskStore.saveTask({ id: 'ht2', title: '已完成任务', note: '', due: '', priority: 'normal', done: true, doneAt: new Date().toISOString(), createdAt: new Date(Date.now() - 60000).toISOString(), updatedAt: new Date(Date.now() - 60000).toISOString() });

  /* 回首页（先切走再回来，确保重新 mount） */
  await go('#/notes');
  await go('#/home');

  const cards = $$('.home-card');
  log('CARDS=' + cards.map(c => c.querySelector('.home-card-title')?.textContent + ':' + c.querySelector('.home-card-metric b')?.textContent).join(' | '));
  check('card-count', cards.length === 3, cards.length);   // home 自己不出卡片
  check('no-home-card', !cards.some(c => /首页/.test(c.querySelector('.home-card-title')?.textContent || '')), cards.map(c => c.textContent).join('|'));

  const libCard = cards.find(c => /图书馆/.test(c.querySelector('.home-card-title')?.textContent || ''));
  const notesCard = cards.find(c => /随手记/.test(c.querySelector('.home-card-title')?.textContent || ''));
  const tasksCard = cards.find(c => /任务管理/.test(c.querySelector('.home-card-title')?.textContent || ''));
  check('library-card', !!libCard);
  check('notes-card', !!notesCard);
  check('tasks-card', !!tasksCard);

  const libVal = libCard?.querySelector('.home-card-metric b')?.textContent || '';
  const libSec = libCard?.querySelector('.home-card-secondary')?.textContent || '';
  check('library-count', libVal === '2 本', libVal);
  check('library-secondary', /标注 3 条/.test(libSec) && /书签 1 条/.test(libSec), libSec);

  const notesVal = notesCard?.querySelector('.home-card-metric b')?.textContent || '';
  const notesSec = notesCard?.querySelector('.home-card-secondary')?.textContent || '';
  check('notes-count', notesVal === '2 条', notesVal);
  check('notes-secondary', /置顶 1 条/.test(notesSec) && /回收站 1 条/.test(notesSec), notesSec);
  check('notes-time', /更新于/.test(notesCard?.querySelector('.home-card-time')?.textContent || ''), notesCard?.querySelector('.home-card-time')?.textContent);

  const tasksVal = tasksCard?.querySelector('.home-card-metric b')?.textContent || '';
  const tasksSec = tasksCard?.querySelector('.home-card-secondary')?.textContent || '';
  check('tasks-count', tasksVal === '1 项', tasksVal);
  check('tasks-secondary', /今天到期 1 项/.test(tasksSec) && /已完成 1 项/.test(tasksSec), tasksSec);

  /* 失败隔离：把随手记的 loadData 打坏，重新进首页 */
  const notesEntry = modules().find(e => e.manifest.key === 'notes');
  const orig = notesEntry.loadData;
  notesEntry.loadData = async () => { throw new Error('模拟模块损坏'); };
  await go('#/library');
  await go('#/home');
  const cards2 = $$('.home-card');
  const errCard = cards2.find(c => /随手记/.test(c.querySelector('.home-card-title')?.textContent || ''));
  const okLib = cards2.find(c => /图书馆/.test(c.querySelector('.home-card-title')?.textContent || ''));
  check('error-card-marked', !!errCard && errCard.classList.contains('is-error'), errCard?.className);
  check('error-card-value', errCard?.querySelector('.home-card-metric b')?.textContent === '—', errCard?.querySelector('.home-card-metric b')?.textContent);
  check('other-card-unaffected', okLib?.querySelector('.home-card-metric b')?.textContent === '2 本', okLib?.querySelector('.home-card-metric b')?.textContent);
  notesEntry.loadData = orig;

  /* 恢复后重新进首页，错误消失（验证可恢复） */
  await go('#/notes');
  await go('#/home');
  const restored = $$('.home-card').find(c => /随手记/.test(c.querySelector('.home-card-title')?.textContent || ''));
  check('recovers-after-restore', restored?.querySelector('.home-card-metric b')?.textContent === '2 条', restored?.querySelector('.home-card-metric b')?.textContent);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
