/* 探针 73：任务管理 · CRUD / 排序 / 筛选 / 完成切换 / 空状态
   ────────────────────────────────────────────────────────────────
   ① 排序规则：未完成在前 → due 升序（空排后）→ 优先级降序 → updatedAt 降序
   ② 列表渲染与筛选（全部 / 今天 / 已完成）
   ③ 勾选完成 / 新建 / 编辑 / 删除
   ④ 清空后的空状态
   ⑤ 模块设置入口存在 */
import { taskStore, todayStr } from '../../assets/js/views/tasks/taskStore.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const go = async hash => { location.hash = hash; await wait(1100); };
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return todayStr(d); };
const iso = ms => new Date(ms).toISOString();

try {
  await wait(1500);

  /* ── 清空独立任务库，保证探针可重复 ── */
  await taskStore.replaceAll([]);

  const now = Date.now();
  const seed = [
    { id: 't1', title: '今天高优先', note: '今天到期', due: todayStr(), priority: 'high', done: false, createdAt: iso(now - 10000), updatedAt: iso(now - 1000) },
    { id: 't2', title: '明天普通', note: '', due: day(1), priority: 'normal', done: false, createdAt: iso(now - 20000), updatedAt: iso(now - 2000) },
    { id: 't3', title: '无日期低优先', note: '没有 due', due: '', priority: 'low', done: false, createdAt: iso(now - 30000), updatedAt: iso(now - 3000) },
    { id: 't4', title: '昨天高优先', note: '', due: day(-1), priority: 'high', done: false, createdAt: iso(now - 40000), updatedAt: iso(now - 4000) },
    { id: 't5', title: '今天已完成', note: '', due: todayStr(), priority: 'low', done: true, doneAt: iso(now - 6000), createdAt: iso(now - 50000), updatedAt: iso(now - 5000) }
  ];
  for (const t of seed) await taskStore.saveTask(t);

  /* ① 排序 */
  const sorted = await taskStore.listTasks();
  const order = sorted.map(t => t.id).join(',');
  log('ORDER=' + order);
  check('sort-order', order === 't4,t1,t2,t3,t5', order);
  check('sort-done-last', sorted[sorted.length - 1].id === 't5');

  /* ② 进入真实路由 */
  await go('#/tasks');
  check('tasks-mounted', !!$('.tasks-page'));
  check('tasks-title', $('.tasks-title')?.textContent === '任务管理', $('.tasks-title')?.textContent);
  check('row-count-all', $$('.task-row').length === 5, $$('.task-row').length);
  check('settings-button', !!$('[data-act="task-settings"]'));
  const t1row = $('.task-row[data-id="t1"]');
  check('due-today-badge', /今天到期/.test(t1row?.textContent || ''), t1row?.textContent);
  check('priority-badge', /高优先/.test(t1row?.textContent || ''), t1row?.textContent);

  /* 今天筛选：t1 + t5（今天到期的已完成项） */
  $('[data-act="task-filter"][data-v="today"]')?.click();
  await wait(250);
  let ids = $$('.task-row').map(r => r.dataset.id).join(',');
  check('filter-today', ids === 't1,t5', ids);
  /* 已完成筛选 */
  $('[data-act="task-filter"][data-v="done"]')?.click();
  await wait(250);
  ids = $$('.task-row').map(r => r.dataset.id).join(',');
  check('filter-done', ids === 't5', ids);
  /* 回到全部 */
  $('[data-act="task-filter"][data-v="all"]')?.click();
  await wait(250);
  check('filter-all', $$('.task-row').length === 5, $$('.task-row').length);

  /* ③ 勾选完成 t2 */
  $('.task-row[data-id="t2"] [data-act="task-toggle"]')?.click();
  await wait(700);
  const t2 = await taskStore.getTask('t2');
  check('toggle-done', t2?.done === true, t2?.done);
  check('toggle-done-at', !!t2?.doneAt, t2?.doneAt);
  check('toggle-done-row', $('.task-row[data-id="t2"]')?.classList.contains('is-done'), $('.task-row[data-id="t2"]')?.className);

  /* 新建 */
  $('[data-act="task-new"]')?.click();
  await wait(300);
  check('new-modal', !!$('#tfTitle'));
  $('#tfTitle').value = 'UI 新建任务';
  $('#tfNote').value = '来自探针 73';
  $('#tfDue').value = day(2);
  $('#tfPriority').value = 'high';
  $('[data-act="tf-save"]')?.click();
  await wait(900);
  check('new-modal-closed', !$('#tfTitle'));
  let all = await taskStore.listTasks();
  const created = all.find(t => t.title === 'UI 新建任务');
  check('new-saved', !!created, all.length);
  check('new-fields', created?.priority === 'high' && created?.due === day(2), created && `${created.priority}|${created.due}`);
  check('new-row-visible', !!Array.from($$('.task-row')).find(r => /UI 新建任务/.test(r.textContent)));

  /* 编辑 */
  const createdId = created?.id;
  $(`.task-row[data-id="${createdId}"] [data-act="task-edit"]`)?.click();
  await wait(300);
  check('edit-modal', $('#tfTitle')?.value === 'UI 新建任务', $('#tfTitle')?.value);
  $('#tfTitle').value = 'UI 修改后的任务';
  $('#tfPriority').value = 'low';
  $('[data-act="tf-save"]')?.click();
  await wait(900);
  const edited = await taskStore.getTask(createdId);
  check('edit-saved', edited?.title === 'UI 修改后的任务' && edited?.priority === 'low', edited && `${edited.title}|${edited.priority}`);

  /* 删除：二次确认 */
  $(`.task-row[data-id="${createdId}"] [data-act="task-del"]`)?.click();
  await wait(300);
  const confirm = $('[data-act="confirm-yes"]');
  check('delete-confirm', !!confirm);
  confirm?.click();
  await wait(900);
  check('delete-gone', (await taskStore.getTask(createdId)) === null);
  check('delete-row-gone', !$(`.task-row[data-id="${createdId}"]`));

  /* ④ 空状态：清空后切走再回来，强制重新 mount */
  await taskStore.replaceAll([]);
  await go('#/home');
  await go('#/tasks');
  await wait(300);
  check('empty-state', /还没有任务/.test($('.tasks-empty')?.textContent || ''), $('.tasks-empty')?.textContent);
  check('empty-create-button', !!$('.tasks-empty [data-act="task-new"]'));

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
