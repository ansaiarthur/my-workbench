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

   失败处理：服务端不可达时静默降级为纯 localStorage（打印一次 warn），
   不能让「本地服务没开」把整个界面卡住——设置读不到就用默认值，这是原有行为。 */

import { SETTINGS_SCOPES } from './settings.js';

const MODE_KEY = 'mw.data.mode';          // 'idb' | 'server' | 缺失（从未决定）
const PUSH_DELAY = 200;                   // 防抖：改字号滑块会连发多次，不能每次都 PUT

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';
const dirty = new Map();                  // scope -> 最新值（等待推送）
const timers = new Map();                 // scope -> 定时器
let hydrating = false;                    // 回填期间不要触发推送，否则刚拉下来又推回去
let warned = false;

function warnOnce(err) {
  if (warned) return;
  warned = true;
  console.warn('设置同步失败，本次会话继续使用浏览器本地设置：', err && err.message || err);
}

async function getScope(scope) {
  const r = await fetch(`/api/data/settings/${encodeURIComponent(scope)}`, {
    headers: { 'x-wb-token': token() },
    cache: 'no-store'
  });
  if (!r.ok) throw new Error(`GET settings/${scope} → ${r.status}`);
  return r.json();
}

async function putScope(scope, value, keepalive = false) {
  const r = await fetch(`/api/data/settings/${encodeURIComponent(scope)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'x-wb-token': token() },
    body: JSON.stringify(value),
    keepalive
  });
  if (!r.ok) throw new Error(`PUT settings/${scope} → ${r.status}`);
}

/* 把本地设置推到服务端（首次接管时用）。只推非空对象。 */
async function pushLocal(scope, store) {
  const raw = store.raw();
  if (!raw || !Object.keys(raw).length) return false;
  await putScope(scope, raw);
  return true;
}

/**
 * 启动时调用：决定设置存储模式，并完成一次与服务端的对齐。
 * 返回 { mode, adopted, uploaded, failed }，方便探针断言。
 */
export async function hydrateSettings() {
  const mode = localStorage.getItem(MODE_KEY);
  if (mode === 'idb') return { mode: 'idb', adopted: 0, uploaded: 0, failed: 0 };

  let adopted = 0, uploaded = 0, failed = 0;
  hydrating = true;
  try {
    for (const s of SETTINGS_SCOPES) {
      try {
        const remote = await getScope(s.scope);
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
  if (failed < SETTINGS_SCOPES.length && localStorage.getItem(MODE_KEY) !== 'server') {
    localStorage.setItem(MODE_KEY, 'server');
  }
  return { mode: localStorage.getItem(MODE_KEY) || 'idb', adopted, uploaded, failed };
}

/* 订阅各 store 的变化，写透到服务端。重复调用安全（onChange 返回的解绑函数没保留，
   但模块只初始化一次；探针里重复调用会叠加监听——所以加个标记）。 */
let installed = false;
export function installSettingsSync() {
  if (installed) return;
  installed = true;
  for (const s of SETTINGS_SCOPES) {
    s.store.onChange(value => {
      if (hydrating) return;
      /* 回滚到 idb 模式后必须真的停止写服务端，否则「回滚」只回滚了读、写还在继续，
         服务端会继续被覆盖，等于没回滚。 */
      if (settingsMode() === 'idb') return;
      dirty.set(s.scope, value);
      clearTimeout(timers.get(s.scope));
      timers.set(s.scope, setTimeout(() => {
        timers.delete(s.scope);
        const v = dirty.get(s.scope);
        dirty.delete(s.scope);
        putScope(s.scope, v).catch(warnOnce);
      }, PUSH_DELAY));
    });
  }
  /* 关页面/切后台时把没来得及发的补一次。keepalive 让请求在页面卸载后继续。
     不用 sendBeacon：它无法带自定义的令牌头，而数据接口强制要令牌。 */
  const flush = () => {
    for (const [scope, v] of dirty) {
      dirty.delete(scope);
      putScope(scope, v, true).catch(() => {});
    }
  };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
}

export function settingsMode() {
  return localStorage.getItem(MODE_KEY) || 'idb';
}
