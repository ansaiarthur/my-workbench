/* 设置同步：本地 localStorage 为主缓存，服务端 data/settings/*.json 为持久化副本
   ────────────────────────────────────────────────────────────────
   为什么不像数据迁移方案里写的「改成 get() 异步、启动预载」：
   createSettingsStore 是**纯同步**接口（localStorage 是同步 API），
   项目里有 19 处调用点，其中 theme.js 在首屏渲染前就要值。
   改成异步要么改 19 处调用点，要么首屏先渲染默认主题再切换（闪一下）。
   所以这里换个思路：**localStorage 保持同步读写不变，服务端做写透 + 冷启动回填**。

   合并规则（重要，别随手改）：
   · 本地有值 → 以本地为准（它是最新的写缓存），不覆盖。
   · 本地为空 → 从服务端拉下来回填（换浏览器/换配置文件/清过缓存的场景）。
   · 本地每次变化 → 防抖 200ms 推到服务端；页面关闭时用 keepalive 补一次。
   为什么不是「服务端永远赢」：探针与多标签页会互相污染——A 标签改了主题，
   B 标签还在用旧值，回填会把 B 的界面改掉。单用户单机场景下，
   「本地即最新」比「服务端即最新」更符合直觉，也不会丢数据（写透已经上去了）。

   ── 阶段 4.5：多标签页脏写检测（版本号比对） ──
   服务端每次 GET / PUT 都在响应头 `x-wb-settings-rev` 返回当前设置内容的版本（sha1 前 16 位）。
   本模块为每个 scope 记住「基线版本」baseRev：
     · hydrate 时记录服务端当前 rev（即使本地优先保留，也记下服务端基线）；
     · 每次写透带 `x-wb-settings-rev: baseRev`：
         - 200 → 更新 baseRev 为响应里的新 rev；
         - 409 SETTINGS_CONFLICT → 说明「上次对齐之后」别的窗口已经改过服务端设置 →
           **不覆盖**，记下冲突（scope / 本机值 / 服务端值 / 服务端 rev），通知 UI 让用户选择；
     · 冲突未解决期间：该 scope 的本地改动只更新冲突里的「本机值」，不再重复 PUT；
     · 用户选择（resolveSettingsConflict）：
         'server' → 用服务端值替换本地（并更新 baseRev）；
         'local'  → 以服务端最新 rev 为基线强制写入本机当前值（若又被改过 → 记新冲突，再问一次）；
     · 冲突持久化到 localStorage（mw.settings.conflicts）：刷新/关闭后下次启动仍会提示；
       页面卸载时 keepalive PUT 若遇到 409 同样会持久化，下次启动由 app.js 提示。

   向后兼容：不带版本头的旧调用方（探针 / 旧页面）仍是无条件覆盖；settings/*.json 格式未变。
   说明：冷启动时「本地有值、服务端也有值」仍按既有规则本地优先（探针 _probe78 ④ 固定）；
   此时 baseRev 记的是服务端当前版本，之后若别的窗口再改、本地再写 → 409 提示。
   ────────────────────────────────────────────────────────────────
   失败处理：服务端不可达时静默降级为纯 localStorage（打印一次 warn），
   不能让「本地服务没开」把整个界面卡住——设置读不到就用默认值，这是原有行为。 */

import { SETTINGS_SCOPES } from './settings.js';
import { dataMode, setDataMode, isIdbMode } from './runtimeMode.js';

const PUSH_DELAY = 200;                   // 防抖：改字号滑块会连发多次，不能每次都 PUT
const REV_HEADER = 'x-wb-settings-rev';
const CONFLICTS_KEY = 'mw.settings.conflicts';

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';
const dirty = new Map();                  // scope -> 最新值（等待推送）
const timers = new Map();                 // scope -> 定时器
const baseRev = new Map();                // scope -> 已知的服务端版本（GET 或自己 PUT 响应里的 rev）
const conflicts = new Map();              // scope -> { scope, local, server, serverRev, at }
const conflictListeners = new Set();      // (conflict) => void
let hydrating = false;                    // 回填期间不要触发推送，否则刚拉下来又推回去
let warned = false;
let installed = false;

function warnOnce(err) {
  if (warned) return;
  warned = true;
  console.warn('设置同步失败，本次会话继续使用浏览器本地设置：', err && err.message || err);
}

/* ---------- 冲突持久化（刷新/关闭后仍能提示） ---------- */

function readPersistedConflicts() {
  try {
    const raw = localStorage.getItem(CONFLICTS_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch { return {}; }
}
function persistConflicts() {
  try {
    if (conflicts.size === 0) localStorage.removeItem(CONFLICTS_KEY);
    else localStorage.setItem(CONFLICTS_KEY, JSON.stringify(Object.fromEntries(conflicts)));
  } catch { /* 存储不可用/已满：只保留内存里的冲突，不阻断主流程 */ }
}
function loadPersistedConflicts() {
  const saved = readPersistedConflicts();
  for (const [scope, c] of Object.entries(saved)) {
    if (!c || typeof c !== 'object' || !SETTINGS_SCOPES.some(s => s.scope === scope)) continue;
    conflicts.set(scope, {
      scope,
      local: c.local === undefined ? null : c.local,
      server: c.server === undefined ? null : c.server,
      serverRev: String(c.serverRev || ''),
      at: Number(c.at) || Date.now()
    });
  }
}
function notifyConflict(c) {
  for (const fn of conflictListeners) {
    try { fn(c); } catch (e) { console.warn('设置冲突监听器执行失败：', e); }
  }
}
function recordConflict(scope, local, server, serverRev) {
  const c = { scope, local: local === undefined ? null : local, server: server === undefined ? null : server, serverRev: String(serverRev || ''), at: Date.now() };
  conflicts.set(scope, c);
  persistConflicts();
  notifyConflict(c);
  return c;
}
function updateConflictLocal(scope, value) {
  const c = conflicts.get(scope);
  if (!c) return;
  c.local = value;
  c.at = Date.now();
  persistConflicts();
}

/* ---------- 与服务端通信（带版本头） ---------- */

async function getScopeWithRev(scope) {
  const r = await fetch(`/api/data/settings/${encodeURIComponent(scope)}`, {
    headers: { 'x-wb-token': token() },
    cache: 'no-store'
  });
  if (!r.ok) throw new Error(`GET settings/${scope} → ${r.status}`);
  const value = await r.json();
  return { value, rev: r.headers.get(REV_HEADER) || '' };
}

/**
 * 写透一个 scope。
 * @param {string} scope
 * @param {any} value
 * @param {{keepalive?: boolean, rev?: string}} opts  rev 指定时覆盖 baseRev（解决冲突用）
 * @returns {Promise<{ok:boolean, rev?:string, conflict?:boolean, entry?:object}>}
 */
async function putScope(scope, value, { keepalive = false, rev } = {}) {
  const headers = { 'Content-Type': 'application/json', 'x-wb-token': token() };
  const base = rev !== undefined ? rev : baseRev.get(scope);
  if (base) headers[REV_HEADER] = base;
  const r = await fetch(`/api/data/settings/${encodeURIComponent(scope)}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify(value),
    keepalive
  });
  if (r.status === 409) {
    let info = null;
    try { info = await r.json(); } catch { /* 非 JSON 冲突体：仍按冲突处理 */ }
    const entry = recordConflict(scope, value, info && info.server, info && info.rev);
    return { ok: false, conflict: true, entry };
  }
  if (!r.ok) throw new Error(`PUT settings/${scope} → ${r.status}`);
  const newRev = r.headers.get(REV_HEADER) || '';
  if (newRev) baseRev.set(scope, newRev);
  if (conflicts.has(scope)) { conflicts.delete(scope); persistConflicts(); }
  return { ok: true, rev: newRev };
}

/* 把本地设置推到服务端（首次接管时用）。只推非空对象。 */
async function pushLocal(scope, store) {
  const raw = store.raw();
  if (!raw || !Object.keys(raw).length) return false;
  const r = await putScope(scope, raw);
  return r.ok === true;
}

/**
 * 启动时调用：决定设置存储模式，并完成一次与服务端的对齐。
 * 返回 { mode, adopted, uploaded, failed, conflicts }，方便探针断言。
 */
export async function hydrateSettings() {
  const mode = dataMode();
  if (mode === 'idb') return { mode: 'idb', adopted: 0, uploaded: 0, failed: 0, conflicts: conflicts.size };

  /* 上次会话（含页面卸载前 keepalive 写透）遗留的冲突：先读回来，UI 启动后会提示 */
  loadPersistedConflicts();

  let adopted = 0, uploaded = 0, failed = 0;
  hydrating = true;
  try {
    for (const s of SETTINGS_SCOPES) {
      try {
        const { value: remote, rev } = await getScopeWithRev(s.scope);
        /* 记下服务端当前版本作为基线（哪怕下面按既有规则保留本地值） */
        if (rev) baseRev.set(s.scope, rev); else baseRev.delete(s.scope);
        /* 若这个 scope 还有上次没解决的冲突：用刚拉到的服务端最新值刷新冲突里的 server/rev/local */
        if (conflicts.has(s.scope)) {
          const c = conflicts.get(s.scope);
          c.server = remote;
          c.serverRev = rev;
          c.local = s.store.get();
          persistConflicts();
        }
        const remoteEmpty = !remote || typeof remote !== 'object' || !Object.keys(remote).length;
        if (remoteEmpty) {
          if (await pushLocal(s.scope, s.store)) uploaded++;
        } else {
          /* 本地已经有值就以本地为准：那是这个浏览器最近一次写的结果。
             只有本地为空（新浏览器/清过缓存）才用服务端回填。 */
          const local = s.store.raw();
          if (!local || !Object.keys(local).length) {
            s.store.replace(remote);
            adopted++;
            if (conflicts.has(s.scope)) { conflicts.delete(s.scope); persistConflicts(); }
          }
        }
      } catch (e) {
        failed++;
        warnOnce(e);
      }
    }
  } finally {
    hydrating = false;
  }
  /* 至少有一个 scope 成功，才认为服务端接管；全失败（服务没开）就保持原模式，
     下次启动再试——不写死 'idb'，否则以后再也不会尝试连服务端。 */
  if (failed < SETTINGS_SCOPES.length && dataMode() !== 'server') {
    setDataMode('server');
  }
  return { mode: dataMode() || 'idb', adopted, uploaded, failed, conflicts: conflicts.size };
}

async function flushScope(scope) {
  timers.delete(scope);
  const v = dirty.get(scope);
  if (v === undefined) return;
  dirty.delete(scope);
  if (conflicts.has(scope)) { updateConflictLocal(scope, v); return; }
  try { await putScope(scope, v); } catch (e) { warnOnce(e); }
}

/* 订阅各 store 的变化，写透到服务端。重复调用安全。 */
export function installSettingsSync() {
  if (installed) return;
  installed = true;
  for (const s of SETTINGS_SCOPES) {
    s.store.onChange(value => {
      if (hydrating) return;
      /* 回滚到 idb 模式后必须真的停止写服务端，否则「回滚」只回滚了读、写还在继续，
         服务端会继续被覆盖，等于没回滚。 */
      if (isIdbMode()) return;
      /* 冲突未决：只更新冲突记录里的本机值，不再重复 PUT（避免每次改动都 409） */
      if (conflicts.has(s.scope)) { updateConflictLocal(s.scope, value); return; }
      dirty.set(s.scope, value);
      clearTimeout(timers.get(s.scope));
      timers.set(s.scope, setTimeout(() => { void flushScope(s.scope); }, PUSH_DELAY));
    });
  }
  /* 关页面/切后台时把没来得及发的补一次。keepalive 让请求在页面卸载后继续。
     不用 sendBeacon：它无法带自定义的令牌头，而数据接口强制要令牌。
     若这次 keepalive 遇到 409，putScope 会把冲突写入 localStorage，下次启动提示。 */
  const flush = () => {
    for (const [scope, v] of dirty) {
      dirty.delete(scope);
      putScope(scope, v, { keepalive: true }).catch(() => {});
    }
  };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
}

/* ---------- 冲突查询 / 订阅 / 解决（阶段 4.5） ---------- */

/** 当前未解决的冲突列表（深拷贝，防外部改内存状态） */
export function getSettingsConflicts() {
  return Array.from(conflicts.values()).map(c => ({ ...c }));
}

/** 订阅新的冲突（返回解绑函数）。UI（app.js）收到后弹选择框。 */
export function onSettingsConflict(fn) {
  conflictListeners.add(fn);
  return () => conflictListeners.delete(fn);
}

/**
 * 解决一个冲突。
 * @param {string} scope
 * @param {'server'|'local'} choice
 * @returns {Promise<{ok:boolean, resolved?:boolean, choice?:string, conflict?:boolean, entry?:object, error?:string}>}
 */
export async function resolveSettingsConflict(scope, choice) {
  const c = conflicts.get(scope);
  if (!c) return { ok: true, resolved: false };
  const s = SETTINGS_SCOPES.find(x => x.scope === scope);
  if (!s) return { ok: false, error: '未知的设置范围：' + scope };
  clearTimeout(timers.get(scope));
  timers.delete(scope);
  dirty.delete(scope);

  if (choice === 'server') {
    /* 采用服务端值：替换本地 store（hydrating 期间不触发写透） */
    const serverValue = c.server && typeof c.server === 'object' && !Array.isArray(c.server) ? c.server : {};
    hydrating = true;
    try { s.store.replace(serverValue); } finally { hydrating = false; }
    baseRev.set(scope, c.serverRev || '');
    conflicts.delete(scope);
    persistConflicts();
    return { ok: true, resolved: true, choice: 'server' };
  }
  if (choice === 'local') {
    /* 用本机当前完整设置覆盖服务端：以冲突记录里的服务端 rev 为基线写。
       如果期间服务端又被改过 → putScope 收到 409 → 记录新冲突并返回 conflict:true（UI 再问一次）。 */
    const localValue = s.store.get();
    try {
      const r = await putScope(scope, localValue, { rev: c.serverRev || '' });
      if (r.ok) return { ok: true, resolved: true, choice: 'local' };
      return { ok: false, conflict: true, entry: r.entry };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }
  return { ok: false, error: '未知的冲突处理方式：' + choice };
}

export function settingsMode() {
  return dataMode() || 'idb';
}
