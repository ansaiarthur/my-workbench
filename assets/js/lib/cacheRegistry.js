/* 缓存失效统一入口 CacheRegistry（阶段 4.4）
   ────────────────────────────────────────────────────────────────
   问题：各模块各自 `window.addEventListener('wb:data-restored' / 'wb:chunks-changed' / …)`
   来清自己的内存缓存。新增缓存或新模块时容易忘记订阅 → 备份恢复 / 索引重建后仍读到旧缓存；
   订阅散落在多个文件，也没有地方能一眼看清「哪些缓存会在什么事件下失效」。

   做法：
     · 每个缓存用 `registerCache(name, { events, invalidate })` 登记（name 全局唯一）；
     · registry 统一挂 window 监听：每个事件名只挂 1 个监听器，收到后调用所有订阅了该事件的缓存；
     · `invalidate` 收到上下文 `{ event, detail }`（event 为事件名；detail 是 CustomEvent.detail）；
     · 事件名常量集中在 `CACHE_EVENTS`（data-restored / chunks-changed / cards-changed）；
     · `invalidateEvent(name, detail)` 也可被代码直接调用（非 DOM 环境 / 测试 / 手动触发）；
     · `invalidate(cacheName)` 只失效某个缓存；`invalidateAll()` 全部；
     · 单个缓存的 invalidate 抛错不影响其它缓存（try/catch + console.warn，stats.errors++）；
     · `attach()` 幂等（浏览器里 import 时自动挂到 window；Node 测试可注入假 window）。

   新增缓存时的约定（`tools/cacheRegistry.test.mjs` 有静态扫描兜底）：
     1. 在缓存定义处 `registerCache('模块.用途', { events: [...], invalidate })`；
     2. 不要再自己 `addEventListener('wb:data-restored' / 'wb:chunks-changed' / 'wb:cards-changed')`
        做缓存失效（视图刷新之类的「反应」监听不在此列，见 review.js 的 UI reload）；
     3. 缓存被替换/淘汰/显式失效（如写入后 delete）仍可继续调各自的 clear/delete，与 registry 互补。 */

export const CACHE_EVENTS = Object.freeze({
  DATA_RESTORED: 'wb:data-restored',   // 备份恢复（模块备份 importObject / 整库恢复后 reload 前）
  CHUNKS_CHANGED: 'wb:chunks-changed', // 某本书的全文索引被写入/清空（detail.bookId）
  CARDS_CHANGED: 'wb:cards-changed'    // 卡片被增删改（复习页/阅读器广播）
});

export const CACHE_EVENT_NAMES = Object.freeze(Object.values(CACHE_EVENTS));

const entries = new Map();          // name -> { name, events, invalidate }
const stats = { registrations: 0, invalidations: 0, errors: 0, events: {} };
let attached = false;
let target = null;
const bound = new Map();            // eventName -> handler（挂在 target 上的那个）

function allEventNames() {
  const names = new Set(CACHE_EVENT_NAMES);
  for (const e of entries.values()) for (const ev of e.events) names.add(ev);
  return names;
}

function bindEvent(eventName) {
  if (!attached || !target || bound.has(eventName)) return;
  const handler = e => invalidateEvent(eventName, e ? e.detail : undefined);
  target.addEventListener(eventName, handler);
  bound.set(eventName, handler);
}

/** 把 registry 挂到 window 上（幂等）。浏览器里 import 时已自动调用；测试可传入假 window。 */
export function attach(win = (typeof window !== 'undefined' ? window : null)) {
  if (attached) return false;
  if (!win || typeof win.addEventListener !== 'function') return false;
  attached = true;
  target = win;
  for (const ev of allEventNames()) bindEvent(ev);
  return true;
}

/** 解绑（测试 / 热重载用） */
export function detach() {
  if (target && typeof target.removeEventListener === 'function') {
    for (const [ev, h] of bound) target.removeEventListener(ev, h);
  }
  bound.clear();
  attached = false;
  target = null;
}

/**
 * 登记一个缓存（或一组共享失效逻辑的缓存）。
 * @param {string} name 唯一缓存名（建议 '模块.用途'）
 * @param {{events: string[], invalidate: (ctx:{event:string|null, detail:any})=>void}} spec
 * @returns {() => void} 注销函数（只有当前这次登记仍生效时才删除）
 */
export function registerCache(name, { events, invalidate } = {}) {
  if (typeof name !== 'string' || !name.trim()) throw new TypeError('registerCache 需要非空缓存名');
  if (!Array.isArray(events) || events.length === 0 || events.some(e => typeof e !== 'string' || !e)) {
    throw new TypeError(`缓存「${name}」需要至少一个事件名（events: string[]）`);
  }
  if (typeof invalidate !== 'function') throw new TypeError(`缓存「${name}」需要 invalidate 函数`);
  const existed = entries.has(name);
  const entry = { name, events: Array.from(new Set(events)), invalidate };
  entries.set(name, entry);
  if (!existed) stats.registrations++;
  if (attached) for (const ev of entry.events) bindEvent(ev);
  return () => { if (entries.get(name) === entry) entries.delete(name); };
}

/** 注销（按名字）；不存在返回 false */
export function unregisterCache(name) {
  return entries.delete(name);
}

/** 触发某个事件对应的全部缓存失效（直接调用，不依赖 DOM 事件）。返回被调用的缓存数。 */
export function invalidateEvent(eventName, detail) {
  stats.events[eventName] = (stats.events[eventName] || 0) + 1;
  let n = 0;
  for (const entry of Array.from(entries.values())) {
    if (!entry.events.includes(eventName)) continue;
    n++;
    try {
      entry.invalidate({ event: eventName, detail });
    } catch (e) {
      stats.errors++;
      console.warn(`[cacheRegistry] 缓存「${entry.name}」失效失败（${eventName}）：`, e);
    }
  }
  stats.invalidations += n;
  return n;
}

/** 只失效某个缓存（手动调用，例如模块内部已知道自己写入后需要失效） */
export function invalidate(name, detail) {
  const entry = entries.get(name);
  if (!entry) return false;
  try {
    entry.invalidate({ event: null, detail });
    stats.invalidations++;
    return true;
  } catch (e) {
    stats.errors++;
    console.warn(`[cacheRegistry] 缓存「${entry.name}」失效失败：`, e);
    return false;
  }
}

/** 失效全部已登记缓存 */
export function invalidateAll(detail) {
  let n = 0;
  for (const entry of Array.from(entries.values())) {
    n++;
    try {
      entry.invalidate({ event: null, detail });
    } catch (e) {
      stats.errors++;
      console.warn(`[cacheRegistry] 缓存「${entry.name}」失效失败：`, e);
    }
  }
  stats.invalidations += n;
  return n;
}

/** 诊断用：当前登记了哪些缓存、各订阅了哪些事件 */
export function listCaches() {
  return Array.from(entries.values()).map(e => ({ name: e.name, events: e.events.slice() }));
}

/** 诊断用：累计统计（含是否已 attach） */
export function registryStats() {
  return { ...stats, events: { ...stats.events }, attached, cacheCount: entries.size };
}

/** 仅测试用：清空登记、统计并解绑 */
export function resetRegistry() {
  detach();
  entries.clear();
  stats.registrations = 0;
  stats.invalidations = 0;
  stats.errors = 0;
  stats.events = {};
}

/* 浏览器：模块加载时自动挂上 window（Node / 无 DOM 环境不挂，测试可 attach(fakeWindow)） */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') attach(window);
