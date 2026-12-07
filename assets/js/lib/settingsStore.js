/* 设置存储工厂
   ────────────────────────────────────────────────────────────────
   为什么单独一个文件：shell 设置与各模块设置都要用同一套读写/合并/订阅逻辑，
   但这套逻辑不能反过来依赖任何具体模块，否则又会变成「全局设置大杂烩」。

   每个 store 一个 localStorage key，互相看不见：
     mw.shell           全局（主题等）
     mw.module.library  图书馆
     mw.module.notes    随手记
   将来新增模块只需要 createSettingsStore('mw.module.<key>', 默认值)。 */

export function createSettingsStore(key, defaults) {
  let cur = null;
  const listeners = new Set();

  /* 深合并：旧值缺字段时用默认值补，避免升级后出现 undefined。
     数组按整体替换（设置里没有需要逐项合并的数组字段）。 */
  function merge(base, patch) {
    const out = Array.isArray(base) ? base.slice() : { ...base };
    for (const k of Object.keys(patch || {})) {
      const v = patch[k];
      if (v === undefined) continue;
      out[k] = v && typeof v === 'object' && !Array.isArray(v)
        && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
        ? merge(base[k], v) : v;
    }
    return out;
  }

  function read() {
    try { return JSON.parse(localStorage.getItem(key) || '{}'); }
    catch { return {}; }
  }

  return {
    key,
    get() {
      if (cur) return cur;
      cur = merge(defaults, read());
      return cur;
    },
    save(patch) {
      cur = merge(this.get(), patch);
      localStorage.setItem(key, JSON.stringify(cur));
      for (const fn of listeners) fn(cur);
      return cur;
    },
    /* 整体替换：恢复备份时用，缺字段回落默认值 */
    replace(raw) {
      cur = merge(defaults, raw || {});
      localStorage.setItem(key, JSON.stringify(cur));
      for (const fn of listeners) fn(cur);
      return cur;
    },
    raw() { return read(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    clear() { cur = null; localStorage.removeItem(key); }
  };
}
