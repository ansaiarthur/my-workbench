/* 任务管理 · 纯函数单测（Node 直接跑，不需要浏览器）
   node assets/js/views/tasks/taskStore.test.mjs
   覆盖 normalizeTask 字段收口与 sortTasks 排序规则。 */

import { normalizeTask, sortTasks, todayStr } from './taskStore.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log('FAIL[' + name + ']\n  got =' + g + '\n  want=' + w); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('FAIL[' + name + ']' + (extra !== undefined ? ' =' + extra : '')); }
};

/* ── normalizeTask ── */
const n1 = normalizeTask({ id: ' a ', title: '  写周报  ', note: 'x', due: '2026-12-07', priority: 'high' });
eq('normalize-basic', [n1.id, n1.title, n1.note, n1.due, n1.priority], [' a ', '写周报', 'x', '2026-12-07', 'high']);
ok('normalize-done-default', n1.done === false && n1.doneAt === '');
ok('normalize-timestamps', typeof n1.createdAt === 'string' && typeof n1.updatedAt === 'string');

const n2 = normalizeTask({ id: 'b', title: 'x', due: '2026-02-31', priority: 'urgent', done: true });
eq('normalize-invalid-due', n2.due, '');
eq('normalize-priority-fallback', n2.priority, 'normal');
ok('normalize-done-at', n2.done === true && typeof n2.doneAt === 'string' && n2.doneAt.length > 10);

const n3 = normalizeTask({ id: 'c', title: 'x', due: '2026-1-1' });
eq('normalize-bad-date-format', n3.due, '');

/* ── sortTasks ── */
const tasks = [
  { id: 'done-early', done: true, due: '2026-01-01', priority: 'high', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'nodue', done: false, due: '', priority: 'low', updatedAt: '2026-01-02T00:00:00Z' },
  { id: 'today-normal', done: false, due: '2026-12-07', priority: 'normal', updatedAt: '2026-01-03T00:00:00Z' },
  { id: 'today-high-old', done: false, due: '2026-12-07', priority: 'high', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'today-high-new', done: false, due: '2026-12-07', priority: 'high', updatedAt: '2026-01-02T00:00:00Z' },
  { id: 'overdue', done: false, due: '2026-12-01', priority: 'low', updatedAt: '2026-01-04T00:00:00Z' }
];
eq('sort-order', sortTasks(tasks).map(t => t.id),
  ['overdue', 'today-high-new', 'today-high-old', 'today-normal', 'nodue', 'done-early']);
eq('sort-does-not-mutate', tasks[0].id, 'done-early');

/* 相同输入产生相同顺序（id 兜底） */
const same = [
  { id: 'z', done: false, due: '', priority: 'normal', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'a', done: false, due: '', priority: 'normal', updatedAt: '2026-01-01T00:00:00Z' }
];
eq('sort-stable-id', sortTasks(same).map(t => t.id), ['a', 'z']);

/* todayStr 用本地日期格式 */
ok('today-format', /^\d{4}-\d{2}-\d{2}$/.test(todayStr()), todayStr());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
