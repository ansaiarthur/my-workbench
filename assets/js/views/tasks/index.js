/* 任务管理 · 模块入口
   ────────────────────────────────────────────────────────────────
   定位：轻量待办模块，验证 P2 模块契约是否够用。
   与其它模块的关系：只共用视觉风格；数据在独立 DB，备份独立，
   跨模块只通过 data.summary() 暴露只读投影。

   模块生命周期：
     mount(root)  → 渲染外壳 + 读库
     unmount()    → 解绑 root 上的事件委托并清引用；
                    本模块没有 window/document 级监听。 */
import { $, esc, toast, modal, closeModal, confirmBox, uid } from '../../lib/ui.js';
import { taskStore, todayStr } from './taskStore.js';
import { tasksSettings } from './settings.js';
import { taskBackup } from './backup.js';
import { takeCrossSearch } from '../../lib/crossSearch.js';

const PRIORITY_LABEL = { low: '低优先', normal: '普通', high: '高优先' };
const FILTER_LABEL = { all: '全部', today: '今天', done: '已完成' };

let root = null;
const view = {
  tasks: [],
  filter: 'all',    // all | today | done
  keyword: '',      // 阶段 8：Ctrl+K 快捷跳转 / 任务搜索框的关键词（标题+备注）
  loading: false,
  ready: false
};

/* ── 日期展示 ──
   日期字符串一律按本地日期解析（new Date('2026-12-07') 会按 UTC 解析，
   东八区会显示成 12 月 6 日）。 */
function parseDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? dt : null;
}
function fmtDue(s) {
  const d = parseDate(s);
  if (!d) return '';
  const now = new Date();
  return d.getFullYear() === now.getFullYear()
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
function dueBadge(t) {
  if (!t.due) return null;
  const today = todayStr();
  const text = fmtDue(t.due);
  if (t.done) return { cls: 'is-muted', text };
  if (t.due < today) return { cls: 'is-overdue', text: `已逾期 · ${text}` };
  if (t.due === today) return { cls: 'is-today', text: '今天到期' };
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  if (t.due === todayStr(tomorrow)) return { cls: 'is-tomorrow', text: `明天到期 · ${text}` };
  return { cls: '', text };
}

function visibleTasks() {
  const hideDone = !!tasksSettings.get().hideDone;
  let list;
  if (view.filter === 'done') list = view.tasks.filter(t => t.done);
  else if (view.filter === 'today') list = view.tasks.filter(t => t.due === todayStr());
  else list = hideDone ? view.tasks.filter(t => !t.done) : view.tasks.slice();
  const kw = String(view.keyword || '').trim().toLowerCase();
  if (kw) list = list.filter(t => (String(t.title || '') + '\n' + String(t.note || '')).toLowerCase().includes(kw));
  return list;
}

/* ── 渲染 ── */
function render() {
  if (!root) return;
  root.innerHTML = `
    <div class="tasks-page">
      <div class="tasks-head">
        <div class="tasks-title-wrap">
          <h2 class="tasks-title">任务管理</h2>
          <span class="tasks-sub">待办与计划 · 本地保存</span>
        </div>
        <div class="tasks-actions">
          <button class="btn primary" data-act="task-new">＋ 新建任务</button>
          <button class="btn sm" data-act="task-settings" title="任务管理设置">⚙ 设置</button>
        </div>
      </div>
      <div class="tasks-filter" id="tasksFilter"></div>
      <div class="tasks-body" id="tasksBody"></div>
    </div>`;
  root.addEventListener('click', onClick);
  renderFilter();
  renderBody();
}

function renderFilter() {
  const el = $('#tasksFilter');
  if (!el) return;
  const hideDone = !!tasksSettings.get().hideDone;
  const total = hideDone ? view.tasks.filter(t => !t.done).length : view.tasks.length;
  const today = view.tasks.filter(t => t.due === todayStr()).length;
  const done = view.tasks.filter(t => t.done).length;
  const chip = (key, n) => `<button class="task-chip ${view.filter === key ? 'on' : ''}" data-act="task-filter" data-v="${key}">${FILTER_LABEL[key]} <b>${n}</b></button>`;
  el.innerHTML = `<div class="tasks-filter-row">
    <div class="tasks-chips">${chip('all', total)}${chip('today', today)}${chip('done', done)}</div>
    <input id="tasksSearch" class="inp tasks-search" type="search" placeholder="搜索任务…" value="${esc(view.keyword || '')}">
  </div>
    <div class="tasks-filter-note">${view.filter === 'today' ? '按到期日筛选，包含今天已完成的项' : '未完成在前 · 到期日升序'}</div>`;
}

function renderBody() {
  const el = $('#tasksBody');
  if (!el) return;
  if (view.loading && !view.ready) {
    el.innerHTML = '<div class="tasks-empty">正在读取任务…</div>';
    return;
  }
  const list = visibleTasks();
  if (!view.tasks.length) {
    el.innerHTML = `<div class="tasks-empty tasks-empty-first">
      <div class="tasks-empty-icon">✓</div>
      <div class="tasks-empty-title">还没有任务</div>
      <div class="tasks-empty-hint">把要做的事记下来，到期和优先级一眼可见</div>
      <button class="btn primary mt12" data-act="task-new">＋ 新建任务</button>
    </div>`;
    return;
  }
  if (!list.length) {
    const msg = String(view.keyword || '').trim() ? `没有匹配「${view.keyword.trim()}」的任务`
      : view.filter === 'today' ? '今天没有到期任务'
      : view.filter === 'done' ? '还没有已完成的任务'
      : '所有任务都已完成';
    el.innerHTML = `<div class="tasks-empty">${msg}</div>`;
    return;
  }
  el.innerHTML = `<div class="tasks-list">${list.map(rowHTML).join('')}</div>`;
}

function rowHTML(t) {
  const due = dueBadge(t);
  const note = String(t.note || '').replace(/\s+/g, ' ').trim();
  return `<div class="task-row${t.done ? ' is-done' : ''}" data-id="${esc(t.id)}">
    <button class="task-check${t.done ? ' on' : ''}" data-act="task-toggle" aria-label="${t.done ? '标记为未完成' : '标记为已完成'}" title="${t.done ? '标记为未完成' : '标记为已完成'}"><span></span></button>
    <div class="task-main" data-act="task-edit">
      <div class="task-title">${esc(t.title)}</div>
      ${note ? `<div class="task-note">${esc(note.slice(0, 160))}</div>` : ''}
    </div>
    <div class="task-side">
      ${due ? `<span class="task-due ${due.cls}">${esc(due.text)}</span>` : ''}
      <span class="task-pri pri-${esc(t.priority)}">${esc(PRIORITY_LABEL[t.priority] || '普通')}</span>
      <div class="task-ops">
        <button class="task-op" data-act="task-edit" title="编辑任务">编辑</button>
        <button class="task-op danger" data-act="task-del" title="删除任务">删除</button>
      </div>
    </div>
  </div>`;
}

/* ── 数据读取 ── */
async function loadTasks() {
  view.loading = true;
  try {
    view.tasks = await taskStore.listTasks();
    view.ready = true;
  } catch (e) {
    view.ready = true;
    toast('读取任务失败：' + (e && e.message ? e.message : e), 'warn');
  } finally {
    view.loading = false;
    if (root) { renderFilter(); renderBody(); }
  }
}

async function refreshTasks() {
  view.tasks = await taskStore.listTasks();
  view.ready = true;
  if (root) { renderFilter(); renderBody(); }
}

/* ── 事件 ── */
function onClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  const row = t.closest('.task-row');
  const id = row?.dataset.id;

  if (act === 'task-new') { openForm(null); return; }
  if (act === 'task-settings') { void openSettings(); return; }
  if (act === 'task-filter') {
    view.filter = t.dataset.v || 'all';
    renderFilter();
    renderBody();
    return;
  }
  if (act === 'task-toggle') { e.stopPropagation(); if (id) void toggleTask(id); return; }
  if (act === 'task-edit') { e.stopPropagation(); if (id) void openForm(id); return; }
  if (act === 'task-del') { e.stopPropagation(); if (id) void delTask(id); return; }
}

async function toggleTask(id) {
  const task = view.tasks.find(t => t.id === id);
  if (!task) return;
  const done = !task.done;
  try {
    await taskStore.saveTask({
      ...task,
      done,
      doneAt: done ? new Date().toISOString() : '',
      updatedAt: new Date().toISOString()
    });
    await refreshTasks();
    toast(done ? '已完成' : '已恢复为待办', done ? 'ok' : '');
  } catch (e) {
    toast('更新失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

async function delTask(id) {
  const task = view.tasks.find(t => t.id === id);
  if (!task) return;
  const ok = await confirmBox('删除这个任务？', `「${task.title}」\n\n删除后不可恢复。`);
  if (!ok) return;
  try {
    await taskStore.deleteTask(id);
    await refreshTasks();
    toast('已删除');
  } catch (e) {
    toast('删除失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* ── 新建 / 编辑表单 ── */
async function openForm(id) {
  let src = null;
  if (id) {
    src = view.tasks.find(t => t.id === id) || await taskStore.getTask(id);
    if (!src) { toast('任务不存在', 'warn'); return; }
  }
  const done = src ? !!src.done : false;
  const body = modal(src ? '编辑任务' : '新建任务', `
    <label class="field"><span>标题</span>
      <input id="tfTitle" class="inp" placeholder="要做什么？" maxlength="200" value="${esc(src?.title || '')}"></label>
    <label class="field"><span>备注（可选）</span>
      <textarea id="tfNote" class="inp task-textarea" rows="4" placeholder="补充说明、步骤或链接…">${esc(src?.note || '')}</textarea></label>
    <div class="task-form-row">
      <label class="field"><span>到期日（可选）</span>
        <input id="tfDue" type="date" value="${esc(src?.due || '')}"></label>
      <label class="field"><span>优先级</span>
        <select id="tfPriority">
          ${taskStore.TASK_PRIORITIES.map(p => `<option value="${p}" ${(src?.priority || 'normal') === p ? 'selected' : ''}>${PRIORITY_LABEL[p]}</option>`).join('')}
        </select></label>
    </div>
    ${src ? `<label class="task-checkline"><input type="checkbox" id="tfDone" ${done ? 'checked' : ''}> 标记为已完成</label>` : ''}
    <div class="hint mt12">任务保存在本机浏览器中，不会上传到任何服务器。</div>`,
    `<button class="btn sm" data-act="tf-cancel">取消</button><button class="btn sm primary" data-act="tf-save">保存</button>`);

  const mask = body.closest('.modal-mask');
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    if (t.dataset.act === 'tf-cancel') closeModal();
    if (t.dataset.act === 'tf-save') await saveForm(src);
  });
  /* Ctrl/Cmd + Enter 保存；普通 Enter 留给输入框换行/日期选择 */
  mask.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void saveForm(src); }
  });
  setTimeout(() => $('#tfTitle')?.focus(), 40);
}

async function saveForm(src) {
  const title = ($('#tfTitle')?.value || '').trim();
  if (!title) {
    toast('请填写任务标题', 'warn');
    $('#tfTitle')?.focus();
    return;
  }
  const now = new Date().toISOString();
  const done = src ? !!$('#tfDone')?.checked : false;
  const prevDone = src ? !!src.done : false;
  const task = src
    ? {
        ...src,
        title,
        note: ($('#tfNote')?.value || '').trim(),
        due: $('#tfDue')?.value || '',
        priority: $('#tfPriority')?.value || 'normal',
        done,
        doneAt: done ? (prevDone && src.doneAt ? src.doneAt : now) : '',
        updatedAt: now
      }
    : {
        id: uid(),
        title,
        note: ($('#tfNote')?.value || '').trim(),
        due: $('#tfDue')?.value || '',
        priority: $('#tfPriority')?.value || 'normal',
        done: false,
        doneAt: '',
        createdAt: now,
        updatedAt: now
      };
  try {
    await taskStore.saveTask(task);
    closeModal();
    await refreshTasks();
    toast(src ? '已保存' : '已创建任务', 'ok');
  } catch (e) {
    toast('保存失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* ── 模块设置（偏好 + 独立备份） ── */
function fmtBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

async function openSettings() {
  let info;
  try { info = await taskStore.info(); }
  catch (e) { toast('读取存储信息失败：' + (e && e.message ? e.message : e), 'warn'); return; }
  const s = tasksSettings.get();
  const body = modal('任务管理设置', `
    <div class="task-set">
      <div class="task-set-h">显示</div>
      <label class="task-checkline"><input type="checkbox" id="tsHideDone" ${s.hideDone ? 'checked' : ''}> 在「全部」中隐藏已完成任务</label>
      <div class="hint mt6">「已完成」筛选页始终可以查看全部完成记录。</div>
    </div>
    <div class="task-set">
      <div class="task-set-h">存储</div>
      <div class="kv"><span class="k">当前位置</span><span class="v">${esc(info.location)}</span></div>
      <div class="kv"><span class="k">任务条数</span><span class="v">${info.count} 条（待办 ${info.pending} · 已完成 ${info.done}）</span></div>
      <div class="kv"><span class="k">占用空间</span><span class="v">${fmtBytes(info.bytes)}</span></div>
    </div>
    <div class="task-set">
      <div class="task-set-h">备份与恢复</div>
      <div class="hint">只备份<b>任务管理模块</b>自己的任务与设置，不包含图书馆、随手记等其它模块。</div>
      <div class="mt12" style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn primary sm" data-act="ts-export">导出任务备份</button>
        <button class="btn sm" data-act="ts-import">从备份恢复</button>
      </div>
      <div class="hint mt12" id="tsMsg">备份文件名格式：任务管理-v版本-年月日-时分.zip</div>
    </div>`,
    `<button class="btn sm" data-act="close-modal">关闭</button>`);

  const mask = body.closest('.modal-mask');
  mask.addEventListener('change', e => {
    if (e.target.id === 'tsHideDone') {
      tasksSettings.save({ hideDone: e.target.checked });
      renderFilter();
      renderBody();
    }
  });
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'ts-export') {
      const msg = $('#tsMsg');
      if (msg) msg.innerHTML = '<span class="spin"></span> 正在打包…';
      try {
        const r = await taskBackup.export();
        if (msg) msg.textContent = `已导出 ${r.tasks} 条任务 · ${r.fileName}`;
        toast('任务备份已下载', 'ok');
      } catch (err) {
        if (msg) msg.textContent = '导出失败：' + (err && err.message ? err.message : err);
      }
    }
    if (act === 'ts-import') {
      const ok = await confirmBox('从备份恢复任务？', `将用备份文件中的任务覆盖当前全部 ${info.count} 条任务。此操作不可撤销。`);
      if (!ok) return;
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.zip,.json';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        try {
          const r = await taskBackup.import(inp.files[0]);
          await refreshTasks();
          toast(`已恢复 ${r.tasks} 条任务`, 'ok');
        } catch (err) {
          toast('恢复失败：' + (err && err.message ? err.message : err), 'warn');
        }
      };
      inp.click();
    }
  });
}

export function mount(el) {
  root = el;
  root.className = 'view';
  view.filter = 'all';
  view.ready = false;
  /* 阶段 8：从 Ctrl+K 面板「在任务中搜索 xxx」跳来 → 本模块搜索框消费关键词 */
  view.keyword = takeCrossSearch('tasks') || '';
  render();
  root.addEventListener('input', onInput);
  void loadTasks();
}

function onInput(e) {
  if (e.target.id !== 'tasksSearch') return;
  view.keyword = e.target.value;
  renderBody();
}

export function unmount() {
  /* root 是壳复用同一个 #view 节点：必须显式解绑，否则切走后监听仍挂在节点上。
     本模块没有 window/document 级监听，其余事件都在 modal/临时 DOM 上，随节点销毁。 */
  if (root) root.removeEventListener('click', onClick);
  if (root) root.removeEventListener('input', onInput);
  root = null;
  view.tasks = [];
  view.keyword = '';
  view.loading = false;
  view.ready = false;
}
