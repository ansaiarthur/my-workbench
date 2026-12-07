/* 探针 74：任务管理 · 模块契约（P2）
   ────────────────────────────────────────────────────────────────
   ① manifest 字段齐全，注册表能懒加载
   ② mount/unmount 生命周期与重复切换不叠加 DOM
   ③ 独立 DB my-workbench-tasks 与独立设置 key mw.module.tasks
   ④ data.summary() 形状与数字正确
   ⑤ 备份文件命名 / 信封 / 跨模块导入拒绝 / 恢复
   ⑥ 首页自动出现任务管理卡片，侧栏出现入口 */
import tasksManifest from '../../assets/js/views/tasks/manifest.js';
import * as tasksModule from '../../assets/js/views/tasks/index.js';
import { taskStore, TASK_DB_NAME, todayStr } from '../../assets/js/views/tasks/taskStore.js';
import { tasksSettings, TASKS_SETTINGS_KEY, TASKS_SETTINGS_DEFAULTS } from '../../assets/js/views/tasks/settings.js';
import { taskBackup } from '../../assets/js/views/tasks/backup.js';
import { data } from '../../assets/js/views/tasks/data.js';
import { modules, find } from '../../assets/js/shell/registry.js';
import { backupFileName, buildBackupEnvelope, readBackupFile } from '../../assets/js/lib/moduleBackup.js';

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

  /* ① manifest + 注册表 */
  check('manifest-key', tasksManifest.key === 'tasks', tasksManifest.key);
  check('manifest-title', tasksManifest.title === '任务管理', tasksManifest.title);
  check('manifest-icon', tasksManifest.icon === 'task', tasksManifest.icon);
  check('manifest-group', tasksManifest.group === '工作区', tasksManifest.group);
  check('manifest-order', tasksManifest.order === 40, tasksManifest.order);
  check('manifest-version', tasksManifest.version === '0.1.0', tasksManifest.version);
  check('manifest-schema', tasksManifest.schemaVersion === 1, tasksManifest.schemaVersion);
  check('manifest-ready', tasksManifest.status === 'ready', tasksManifest.status);
  check('manifest-bare-topbar', tasksManifest.hideTopbarTitle === true, tasksManifest.hideTopbarTitle);
  check('manifest-no-global-search', tasksManifest.globalSearch === false, tasksManifest.globalSearch);

  const entry = find('tasks');
  check('registry-entry', !!entry);
  check('registry-load', typeof entry?.load === 'function');
  check('registry-load-data', typeof entry?.loadData === 'function');
  const modOrder = modules().map(e => e.manifest.key).join(',');
  check('registry-order', modOrder === 'home,library,notes,tasks', modOrder);

  /* ② 模块导出契约 */
  check('exports-mount', typeof tasksModule.mount === 'function');
  check('exports-unmount', typeof tasksModule.unmount === 'function');

  /* ③ 独立 DB 与设置 */
  await taskStore.init();
  let dbs = [];
  try { dbs = await indexedDB.databases(); } catch {}
  check('db-name', TASK_DB_NAME === 'my-workbench-tasks', TASK_DB_NAME);
  check('db-opened', dbs.some(d => d.name === TASK_DB_NAME), dbs.map(d => d.name).join(','));
  check('db-not-shared', TASK_DB_NAME !== 'my-workbench' && TASK_DB_NAME !== 'my-workbench-notes', TASK_DB_NAME);

  const taskDb = await new Promise((ok, no) => {
    const rq = indexedDB.open(TASK_DB_NAME);
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = () => no(rq.error || new Error('open failed'));
  });
  check('db-store', taskDb.objectStoreNames.contains('tasks'), Array.from(taskDb.objectStoreNames).join(','));
  taskDb.close();

  check('settings-key', tasksSettings.key === TASKS_SETTINGS_KEY && TASKS_SETTINGS_KEY === 'mw.module.tasks', tasksSettings.key);
  check('settings-defaults', TASKS_SETTINGS_DEFAULTS.defaultView === 'list' && TASKS_SETTINGS_DEFAULTS.hideDone === false, JSON.stringify(TASKS_SETTINGS_DEFAULTS));
  tasksSettings.replace({ defaultView: 'list', hideDone: false });
  tasksSettings.save({ hideDone: true });
  check('settings-persisted', JSON.parse(localStorage.getItem('mw.module.tasks') || '{}').hideDone === true, localStorage.getItem('mw.module.tasks'));
  tasksSettings.save({ hideDone: false });

  /* 模块源码不得 import 其它模块的 store（注释里提到同款分层不算） */
  const selfSrc = await (await fetch('/assets/js/views/tasks/taskStore.js')).text();
  const importLines = selfSrc.split('\n').filter(l => /^\s*import\s/.test(l)).join('\n');
  check('no-cross-module-import', !/noteStore|lib\/storage|views\/library|views\/notes/.test(importLines), importLines);

  /* ④ summary() */
  await taskStore.replaceAll([]);
  const now = Date.now();
  const seed = [
    { id: 's1', title: '待办今天', due: todayStr(), priority: 'high', done: false, createdAt: iso(now - 3000), updatedAt: iso(now - 3000) },
    { id: 's2', title: '待办明天', due: day(1), priority: 'normal', done: false, createdAt: iso(now - 2000), updatedAt: iso(now - 2000) },
    { id: 's3', title: '已完成今天', due: todayStr(), priority: 'low', done: true, doneAt: iso(now - 1000), createdAt: iso(now - 1000), updatedAt: iso(now - 1000) }
  ];
  for (const t of seed) await taskStore.saveTask(t);
  const summary = await data.summary();
  log('SUMMARY=' + JSON.stringify(summary));
  check('summary-primary', summary.primary?.label === '待办' && summary.primary?.value === '2 项', JSON.stringify(summary.primary));
  check('summary-secondary', /今天到期 1 项/.test(summary.secondary) && /已完成 1 项/.test(summary.secondary), summary.secondary);
  check('summary-updated', typeof summary.updatedAt === 'string' && summary.updatedAt.length > 10, summary.updatedAt);

  /* ⑤ 备份 */
  const when = new Date(2026, 11, 7, 17, 21);
  check('backup-filename', backupFileName(tasksManifest, 'zip', when) === '任务管理-v0.1.0-20261207-1721.zip', backupFileName(tasksManifest, 'zip', when));
  const env = buildBackupEnvelope({ manifest: tasksManifest, payload: { tasks: [] }, when });
  check('backup-envelope-module', env.module === 'tasks', env.module);
  check('backup-envelope-version', env.moduleVersion === '0.1.0', env.moduleVersion);
  check('backup-envelope-schema', env.schemaVersion === 1, env.schemaVersion);

  const payload = await taskBackup.buildPayload();
  check('backup-payload-tasks', Array.isArray(payload.tasks) && payload.tasks.length === 3, payload.tasks?.length);
  check('backup-payload-settings', !!payload.settings && 'hideDone' in payload.settings, Object.keys(payload.settings || {}).join(','));

  const wrong = new File([JSON.stringify({ __app: 'my-workbench', module: 'notes', payload: {} })], 'notes.json', { type: 'application/json' });
  let rejected = false, msg = '';
  try { await readBackupFile(wrong, tasksManifest); } catch (e) { rejected = true; msg = e.message; }
  check('cross-module-rejected', rejected, msg);
  check('cross-module-message', /随手记/.test(msg), msg);

  const right = new File([JSON.stringify({ __app: 'my-workbench', module: 'tasks', payload: { tasks: [] } })], 'tasks.json', { type: 'application/json' });
  const accepted = await readBackupFile(right, tasksManifest);
  check('own-backup-accepted', accepted.module === 'tasks', accepted.module);

  /* 恢复：整体替换 + 设置恢复 + 首页卡片 */
  const restoreEnv = {
    payload: {
      tasks: [
        { id: 'r1', title: '恢复任务一', note: '', due: day(1), priority: 'normal', done: false, createdAt: iso(now), updatedAt: iso(now) },
        { id: 'r2', title: '恢复任务二', note: '', due: '', priority: 'low', done: true, doneAt: iso(now), createdAt: iso(now), updatedAt: iso(now) }
      ],
      settings: { defaultView: 'list', hideDone: true }
    }
  };
  const restored = await taskBackup.importObject(restoreEnv);
  check('restore-count', restored.tasks === 2, restored.tasks);
  const restoredRows = await taskStore.listTasks();
  check('restore-rows', restoredRows.length === 2 && restoredRows.every(t => /恢复任务/.test(t.title)), restoredRows.map(t => t.title).join(','));
  check('restore-settings', tasksSettings.get().hideDone === true, tasksSettings.get().hideDone);
  tasksSettings.save({ hideDone: false });

  await go('#/home');
  const cards = $$('.home-card');
  const taskCard = cards.find(c => /任务管理/.test(c.querySelector('.home-card-title')?.textContent || ''));
  log('HOME=' + cards.map(c => c.querySelector('.home-card-title')?.textContent + ':' + c.querySelector('.home-card-metric b')?.textContent).join(' | '));
  check('home-card-exists', !!taskCard);
  check('home-card-count', taskCard?.querySelector('.home-card-metric b')?.textContent === '1 项', taskCard?.querySelector('.home-card-metric b')?.textContent);
  check('home-card-secondary', /已完成 1 项/.test(taskCard?.querySelector('.home-card-secondary')?.textContent || ''), taskCard?.querySelector('.home-card-secondary')?.textContent);

  /* ⑥ 侧栏 + 路由 + mount/unmount */
  const nav = $('.nav-item[data-key="tasks"]');
  check('sidebar-entry', !!nav);
  check('sidebar-label', /任务管理/.test(nav?.textContent || ''), nav?.textContent?.trim());

  await go('#/tasks');
  check('route-mounted', !!$('.tasks-page'));
  check('topbar-bare', ($('#pageTitle')?.textContent || '') === '', $('#pageTitle')?.textContent);
  check('global-search-hidden', getComputedStyle($('#searchTrigger')).display === 'none', getComputedStyle($('#searchTrigger')).display);
  check('one-instance', $$('.tasks-page').length === 1, $$('.tasks-page').length);
  await go('#/home');
  check('unmounted', !$('.tasks-page'));
  await go('#/tasks');
  check('remounted-one-instance', $$('.tasks-page').length === 1, $$('.tasks-page').length);

  /* 重挂载后事件只应触发一次：点新建只出现一个弹窗 */
  $('[data-act="task-new"]')?.click();
  await wait(300);
  check('modal-single', $$('.modal-mask').length === 1, $$('.modal-mask').length);
  $('[data-act="close-modal"]')?.click();
  await wait(200);

  /* 设置弹窗：模块偏好 + 独立备份入口 */
  $('[data-act="task-settings"]')?.click();
  await wait(400);
  check('settings-modal', !!$('#tsHideDone'));
  check('settings-export-btn', !!$('[data-act="ts-export"]'));
  check('settings-import-btn', !!$('[data-act="ts-import"]'));
  $('[data-act="close-modal"]')?.click();

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
