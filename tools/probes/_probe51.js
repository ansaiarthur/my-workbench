/* 探针 51：书内层卡片管理端到端（第四阶段A）
   验收点：① 章节分组渲染 ② 复选框与批量暂停/恢复 ③ 编辑表单预填与保存
           ④ 暂停后从主列表消失、开关后可见 ⑤ 手动加卡（含通用卡片）
           ⑥ 编辑后调度字段不变 ⑦ 复习队列未受影响
   需真实 IndexedDB；不依赖模型。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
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

const BOOK = 'bk-probe51';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');

  /* 造一本假书 + 分属三章的卡片（含一张已暂停、一张通用） */
  const now = Date.now();
  const DAY = 86400000;
  await storage.putBook({
    id: BOOK, hash: 'h51', title: '探针51测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file: null, size: 1000, addedAt: now, lastOpen: now, progress: 0.3, lastLoc: null,
    status: 'reading', fav: false, tags: [], group: '', chapters: 3, words: 10000, indexed: false
  });
  const mk = (id, over) => ({
    id, bookId: BOOK, chapterId: '0', chapterTitle: '第1章 开始', cfi: '',
    question: '问题' + id, answer: '答案' + id, keyPoints: ['要点1'], excerpt: '',
    createdAt: now, due: now - DAY, interval: 5, ease: 2.4, reps: 2, lapses: 0,
    state: 'review', lastGrade: 4, generatedBy: 'ai', updatedAt: now, ...over
  });
  await storage.putCard(mk('p1', { chapterId: '0', chapterTitle: '第1章 开始' }));
  await storage.putCard(mk('p2', { chapterId: '0', chapterTitle: '第1章 开始' }));
  await storage.putCard(mk('p3', { chapterId: '1', chapterTitle: '第2章 进阶' }));
  await storage.putCard(mk('p4', { chapterId: '', chapterTitle: '通用', state: 'suspended', pausedFrom: 'review' }));
  await wait(500);

  mount(document.getElementById('app'));
  await wait(1500);
  state.screen = 'review';
  const idxMod = await import('../../assets/js/views/library/index.js');
  idxMod.mount(document.getElementById('app'));
  await wait(1000);

  /* 进书内卡片列表。
     第四阶段B 起书架层改成封面网格，入口从「看全部卡片」按钮改为「点击封面」
     （契约 2.8：单击封面 → 进入书内卡片列表）。这里两种都兼容，
     否则书架一改造这个探针就会假失败。 */
  let entered = false;
  const listBtn = $$('#libBody button').find(b => /看全部卡片/.test(b.textContent));
  if (listBtn) { listBtn.click(); entered = true; }
  if (!entered) {
    const cover = $$('.review-cover').find(c => c.dataset.act === 'book-list');
    if (cover) { cover.click(); entered = true; }
  }
  check('能从书架进入书内卡片列表', entered);
  if (!entered) throw new Error('找不到入口');
  await wait(1200);

  const body = $('#libBody');
  const text = () => (body?.textContent || '').replace(/\s+/g, ' ');

  /* ① 章节分组 */
  check('有章节分组标题', $$('.card-chap').length >= 2, $$('.card-chap').length);
  check('显示「第1章」', /第1章/.test(text()), text().slice(0, 120));
  check('显示「第2章」', /第2章/.test(text()));
  check('章节名不在每张卡重复', (text().match(/第1章 开始/g) || []).length <= 2, (text().match(/第1章 开始/g) || []).length);
  check('有「本章待复习」统计', /本章待复习/.test(text()));

  /* ② 复选框 */
  const boxes = $$('.card-check input[type="checkbox"]');
  check('有复选框', boxes.length > 0, boxes.length);
  /* 已暂停的默认不显示：p4 应不在主列表 */
  check('已暂停卡片默认隐藏', !/问题p4/.test(text()), text().slice(0, 150));
  /* 有「显示已暂停」开关 */
  const pausedToggle = $$('.card-paused-toggle input[type="checkbox"]')[0] || $$('#libBody input[type="checkbox"]').find(i => /已暂停/.test(i.parentElement?.textContent || ''));
  check('有「显示已暂停」开关', !!pausedToggle);

  /* 勾选前两张，看批量工具条是否出现 */
  if (boxes.length >= 2) {
    boxes[0].click(); boxes[1].click();
    await wait(400);
    check('批量工具条出现', /已选 2 张/.test(text()), text().slice(0, 120));
    const pauseBtn = $$('#libBody button').find(b => b.dataset.act === 'bulk-pause' || /^暂停$/.test(b.textContent.trim()));
    check('有批量暂停按钮', !!pauseBtn);
    if (pauseBtn) {
      pauseBtn.click();
      await wait(1000);
      const cards = await storage.listCards(BOOK);
      const pausedCount = cards.filter(c => c.state === 'suspended').length;
      check('批量暂停生效（含原有的共 3 张）', pausedCount === 3, pausedCount);
      /* 关键：调度字段必须保留 */
      const one = cards.find(c => c.id === 'p1');
      check('批量暂停后 interval 保留', one?.interval === 5, one?.interval);
      check('批量暂停后 ease 保留', one?.ease === 2.4, one?.ease);
      check('批量暂停后 question 保留', one?.question === '问题p1', one?.question);
    }
  }

  /* ④ 打开「显示已暂停」 */
  if (pausedToggle) {
    pausedToggle.click();
    await wait(700);
    check('打开开关后可见已暂停卡片', /问题p4|问题p1/.test(text()), text().slice(0, 150));
  }

  /* ③ 编辑表单 */
  const editBtn = $$('#libBody button').find(b => /编辑/.test(b.textContent) || b.dataset.act === 'card-edit');
  check('有编辑按钮', !!editBtn);
  if (editBtn) {
    editBtn.click();
    await wait(600);
    const mask = $('.modal-mask');
    check('编辑弹窗打开', !!mask);
    const qInput = mask?.querySelector('textarea, input');
    check('表单预填了问题', !!qInput && qInput.value.length > 0, qInput?.value?.slice(0, 30));
    /* 改一下问题再保存 */
    if (qInput) {
      qInput.value = '编辑后的问题';
      qInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const saveBtn = Array.from(mask?.querySelectorAll('button') || []).find(b => /保存|创建/.test(b.textContent));
    check('有保存按钮', !!saveBtn);
    if (saveBtn) {
      saveBtn.click();
      await wait(1200);
      const cards = await storage.listCards(BOOK);
      const changed = cards.find(c => c.question === '编辑后的问题');
      check('编辑已保存', !!changed, cards.map(c => c.question).join(','));
      if (changed) {
        /* 关键：编辑不能动调度字段 */
        check('编辑后 interval 不变', changed.interval === 5, changed.interval);
        check('编辑后 ease 不变', changed.ease === 2.4, changed.ease);
        check('编辑后 reps 不变', changed.reps === 2, changed.reps);
        check('编辑后 state 不变', changed.state === 'suspended', changed.state);
      }
    }
  }

  /* ⑤ 手动加卡 */
  const newBtn = $$('#libBody button').find(b => /新建卡片/.test(b.textContent) || b.dataset.act === 'card-new');
  check('有「新建卡片」按钮', !!newBtn);
  if (newBtn) {
    newBtn.click();
    await wait(600);
    const mask = $('.modal-mask');
    check('新建弹窗打开', !!mask);
    const areas = Array.from(mask?.querySelectorAll('textarea') || []);
    check('新建表单有问题与答案两个多行框', areas.length >= 2, areas.length);
    if (areas.length >= 2) {
      areas[0].value = '手动加的问题';
      areas[0].dispatchEvent(new Event('input', { bubbles: true }));
      areas[1].value = '手动加的答案';
      areas[1].dispatchEvent(new Event('input', { bubbles: true }));
    }
    const createBtn = Array.from(mask?.querySelectorAll('button') || []).find(b => /创建卡片|保存|确定/.test(b.textContent));
    if (createBtn) {
      createBtn.click();
      await wait(1200);
      const cards = await storage.listCards(BOOK);
      const manual = cards.find(c => c.question === '手动加的问题');
      check('手动加卡已保存', !!manual, cards.map(c => c.question).join(','));
      if (manual) {
        check('手动卡 generatedBy=manual', manual.generatedBy === 'manual', manual.generatedBy);
        check('手动卡 state=new', manual.state === 'new', manual.state);
        check('手动卡 interval=0', manual.interval === 0, manual.interval);
      }
    }
  }

  /* ⑦ 复习队列未受影响 */
  const reviewBtn = $$('#libBody button').find(b => /开始复习/.test(b.textContent));
  check('书内仍有「开始复习」', !!reviewBtn);

  /* 清理 */
  for (const c of await storage.listCards(BOOK)) await storage.deleteCard(c.id);
  await storage.deleteBook(BOOK);

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
