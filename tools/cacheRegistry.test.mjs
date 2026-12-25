/* 阶段 4 · 任务 4.4 测试（一）：CacheRegistry 纯单测 + 静态扫描
   ────────────────────────────────────────────────────────────────
   · 假 window（addEventListener/removeEventListener/dispatchEvent）验证：一个事件只挂一个监听、
     订阅按事件过滤、detail 透传、错误隔离、注销、attach/detach 幂等、统计。
   · 静态扫描 assets/js：除 cacheRegistry.js 外不得再直接监听
     wb:data-restored / wb:chunks-changed / wb:cards-changed（review.js 的 UI reload 监听除外）；
     5 个缓存名均已登记。

   运行：node tools/cacheRegistry.test.mjs */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 项目 package.json 无 "type":"module"（Electron 主进程需要 CJS），动态 import .js 里的 ESM
   会打 MODULE_TYPELESS_PACKAGE_JSON 警告——预期噪声，静音（其它 warning 照常）。 */
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}

function makeFakeWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
    dispatchEvent(ev) { const set = listeners.get(ev.type); if (set) for (const fn of [...set]) fn(ev); return true; },
    listenerCount(type) { return listeners.has(type) ? listeners.get(type).size : 0; },
    listenerTypes() { return [...listeners.keys()].sort(); }
  };
}

/* 模拟 CustomEvent（Node 26 自带；若没有则退化对象） */
const evt = (type, detail) => ({ type, detail });

const reg = await import(new URL('file:///' + path.join(WORK, 'assets/js/lib/cacheRegistry.js').replace(/\\/g, '/')).href);

/* 抑制错误隔离测试里的 console.warn 噪音 */
const origWarn = console.warn;
let warnCount = 0;
console.warn = (...a) => { warnCount++; };

try {
  console.log('\n[1] 注册校验与列表');
  ok('Node 无 window：import 时不自动 attach', reg.registryStats().attached === false);
  for (const [label, name, spec] of [
    ['空名字', '', { events: ['e'], invalidate() {} }],
    ['events 为空', 'x', { events: [], invalidate() {} }],
    ['events 非数组', 'x', { events: 'e', invalidate() {} }],
    ['invalidate 非函数', 'x', { events: ['e'], invalidate: 1 }]
  ]) {
    let err = null;
    try { reg.registerCache(name, spec); } catch (e) { err = e; }
    ok(`非法登记抛 TypeError：${label}`, err instanceof TypeError, err && err.message);
  }
  const calls = [];
  const offA = reg.registerCache('test.a', { events: [reg.CACHE_EVENTS.DATA_RESTORED], invalidate: ctx => calls.push(['a', ctx]) });
  const offB = reg.registerCache('test.b', { events: [reg.CACHE_EVENTS.CHUNKS_CHANGED], invalidate: ctx => calls.push(['b', ctx]) });
  const offC = reg.registerCache('test.c', { events: [reg.CACHE_EVENTS.DATA_RESTORED, reg.CACHE_EVENTS.CARDS_CHANGED], invalidate: ctx => calls.push(['c', ctx]) });
  eq('listCaches 列出 3 个登记', reg.listCaches().map(x => x.name).sort(), ['test.a', 'test.b', 'test.c']);
  eq('listCaches 返回订阅事件', reg.listCaches().find(x => x.name === 'test.c').events, [reg.CACHE_EVENTS.DATA_RESTORED, reg.CACHE_EVENTS.CARDS_CHANGED]);
  eq('CACHE_EVENTS 常量', reg.CACHE_EVENTS, { DATA_RESTORED: 'wb:data-restored', CHUNKS_CHANGED: 'wb:chunks-changed', CARDS_CHANGED: 'wb:cards-changed' });

  console.log('\n[2] invalidateEvent：按事件过滤 + detail 透传 + 计数');
  eq('data-restored 命中 a、c（2 个）', reg.invalidateEvent(reg.CACHE_EVENTS.DATA_RESTORED, { src: 'test' }), 2);
  eq('a/c 收到 {event, detail}；b 未调用', calls, [
    ['a', { event: 'wb:data-restored', detail: { src: 'test' } }],
    ['c', { event: 'wb:data-restored', detail: { src: 'test' } }]
  ]);
  calls.length = 0;
  eq('chunks-changed 只命中 b（1 个）', reg.invalidateEvent(reg.CACHE_EVENTS.CHUNKS_CHANGED, { bookId: 'b1' }), 1);
  eq('b 收到 detail.bookId', calls, [['b', { event: 'wb:chunks-changed', detail: { bookId: 'b1' } }]]);
  calls.length = 0;
  eq('cards-changed 只命中 c（1 个）', reg.invalidateEvent(reg.CACHE_EVENTS.CARDS_CHANGED), 1);
  eq('c 的 detail 为 undefined', calls[0][1].detail === undefined, true);
  calls.length = 0;
  eq('未订阅的事件 → 0', reg.invalidateEvent('wb:unknown'), 0);
  eq('未订阅事件不调用任何缓存', calls.length, 0);

  console.log('\n[3] invalidate(name) / invalidateAll');
  eq('invalidate(test.b) → true，只调 b', reg.invalidate('test.b', { why: 'manual' }), true);
  eq('只调用 b', calls.map(x => x[0]), ['b']);
  eq('手动失效 ctx.event 为 null', calls[0][1], { event: null, detail: { why: 'manual' } });
  eq('invalidate 未知名字 → false', reg.invalidate('no.such.cache'), false);
  calls.length = 0;
  eq('invalidateAll → 3 个全部调用', reg.invalidateAll({ all: 1 }), 3);
  eq('invalidateAll 顺序 a/b/c 且 event=null', calls.map(x => [x[0], x[1].event, x[1].detail]), [['a', null, { all: 1 }], ['b', null, { all: 1 }], ['c', null, { all: 1 }]]);
  calls.length = 0;

  console.log('\n[4] attach：每个事件只挂一个 window 监听；dispatch 走统一入口');
  const win = makeFakeWindow();
  eq('attach(fakeWindow) → true', reg.attach(win), true);
  eq('重复 attach → false（幂等）', reg.attach(win), false);
  eq('每个事件名 1 个监听器', win.listenerCount('wb:data-restored'), 1);
  eq('chunks-changed 1 个监听器', win.listenerCount('wb:chunks-changed'), 1);
  eq('cards-changed 1 个监听器（即使没有缓存订阅也统一挂，便于统计）', win.listenerCount('wb:cards-changed'), 1);
  win.dispatchEvent(evt('wb:data-restored', { n: 1 }));
  eq('window dispatch data-restored → a、c 被调用', calls.map(x => x[0]), ['a', 'c']);
  eq('detail 经 CustomEvent.detail 透传', calls[0][1].detail, { n: 1 });
  calls.length = 0;
  win.dispatchEvent(evt('wb:chunks-changed', { bookId: 'book-9' }));
  eq('window dispatch chunks-changed → b 被调用且带 bookId', calls, [['b', { event: 'wb:chunks-changed', detail: { bookId: 'book-9' } }]]);
  calls.length = 0;
  win.dispatchEvent(evt('wb:cards-changed'));
  eq('window dispatch cards-changed → c 被调用', calls.map(x => x[0]), ['c']);
  calls.length = 0;

  console.log('\n[5] attach 之后新登记的缓存 / 自定义事件');
  const offD = reg.registerCache('test.d', { events: ['wb:custom-event'], invalidate: ctx => calls.push(['d', ctx]) });
  eq('新自定义事件被自动挂监听（1 个）', win.listenerCount('wb:custom-event'), 1);
  win.dispatchEvent(evt('wb:custom-event', { z: 1 }));
  eq('自定义事件触发新缓存', calls.map(x => x[0]), ['d']);
  calls.length = 0;
  eq('重复登记同名 → 替换（list 仍 4 个）', (() => {
    const offD2 = reg.registerCache('test.d', { events: ['wb:custom-event'], invalidate: ctx => calls.push(['d2', ctx]) });
    return reg.listCaches().filter(x => x.name === 'test.d').length;
  })(), 1);
  reg.invalidateEvent('wb:custom-event');
  eq('同名重登记后只调用新函数（不重复）', calls.map(x => x[0]), ['d2']);
  calls.length = 0;
  offD();   // 旧注销函数不应删掉新登记
  eq('旧注销函数不误删新登记', reg.listCaches().some(x => x.name === 'test.d'), true);

  console.log('\n[6] 错误隔离 + 注销 + detach + 统计');
  reg.registerCache('test.boom', { events: [reg.CACHE_EVENTS.DATA_RESTORED], invalidate: () => { throw new Error('boom'); } });
  warnCount = 0;
  const n1 = reg.invalidateEvent(reg.CACHE_EVENTS.DATA_RESTORED, { k: 1 });
  ok('一个缓存抛错不影响其它缓存（仍调用全部 4 个：a/c/boom/d?）', calls.filter(x => x[0] === 'a').length === 1 && calls.filter(x => x[0] === 'c').length === 1, JSON.stringify(calls.map(x => x[0])));
  ok('返回命中数包含抛错的那个（a、c、boom）', n1 === 3, String(n1));
  eq('errors 计数 +1', reg.registryStats().errors, 1);
  ok('抛错时 console.warn 有输出', warnCount === 1, String(warnCount));
  calls.length = 0;
  reg.invalidateEvent(reg.CACHE_EVENTS.CHUNKS_CHANGED);
  eq('抛错后其它事件/缓存照常工作', calls.map(x => x[0]), ['b']);
  calls.length = 0;
  offA(); offB(); offC();
  eq('注销后 listCaches 剩 test.d / test.boom', reg.listCaches().map(x => x.name).sort(), ['test.boom', 'test.d']);
  reg.invalidateEvent(reg.CACHE_EVENTS.DATA_RESTORED);
  eq('注销后的缓存不再被调用', calls.filter(x => x[0] === 'a' || x[0] === 'b' || x[0] === 'c').length, 0);
  const st = reg.registryStats();
  eq('stats 结构（registrations / invalidations / errors / events / attached / cacheCount）', [st.registrations >= 5, st.attached, st.cacheCount, st.events['wb:data-restored'] >= 3, typeof st.invalidations === 'number'], [true, true, 2, true, true]);
  reg.detach();
  eq('detach 后监听器全部移除', win.listenerTypes().map(t => win.listenerCount(t)), [0, 0, 0, 0]);
  calls.length = 0;
  win.dispatchEvent(evt('wb:data-restored'));
  eq('detach 后 dispatch 不再触发缓存', calls.length, 0);
  eq('detach 后可再次 attach', reg.attach(win), true);
  eq('重新 attach 后 data-restored 监听 1 个', win.listenerCount('wb:data-restored'), 1);
  reg.resetRegistry();
  eq('resetRegistry 清空登记', reg.listCaches().length, 0);
  eq('resetRegistry 后 attached=false', reg.registryStats().attached, false);

  /* ══════════ 静态扫描 ══════════ */
  console.log('\n[7] 静态扫描：缓存失效订阅已集中到 CacheRegistry');
  function walk(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'foliate') walk(abs, out); }
      else if (ent.isFile() && ent.name.endsWith('.js')) out.push(abs);
    }
    return out;
  }
  const jsFiles = walk(path.join(WORK, 'assets', 'js'));
  const rel = f => path.relative(WORK, f).split(path.sep).join('/');
  const EVENT_RE = /addEventListener\(\s*(['"])(wb:(?:data-restored|chunks-changed|cards-changed))\1/;
  const CACHE_CONST_RE = /addEventListener\(\s*CACHE_EVENTS\.(DATA_RESTORED|CHUNKS_CHANGED|CARDS_CHANGED)/;
  const direct = [];
  const viaConst = [];
  for (const f of jsFiles) {
    const src = fs.readFileSync(f, 'utf8');
    const lines = src.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (rel(f) === 'assets/js/lib/cacheRegistry.js') return;  // registry 自己实现监听（不是字面量 addEventListener 目标）
      if (EVENT_RE.test(line)) direct.push(`${rel(f)}:${i + 1}: ${line.trim()}`);
      if (CACHE_CONST_RE.test(line)) viaConst.push(`${rel(f)}:${i + 1}: ${line.trim()}`);
    });
  }
  eq('除 cacheRegistry.js 外没有任何直接监听三个缓存失效事件的代码', direct, []);
  eq('CACHE_EVENTS.* 监听只剩 review.js 的 1 处 UI reload（非缓存失效）', viaConst.length, 1);
  ok('该处位于 review.js 且注释说明是视图刷新', viaConst[0] && viaConst[0].startsWith('assets/js/views/library/review.js:'), viaConst[0]);

  const expectRegs = {
    'library.search.chunks': 'assets/js/views/library/search.js',
    /* 阶段 5.2c：state.js 拆成 stateCore / dataAccess / appearance 聚合门面；两个缓存登记随 data 门面移到 dataAccess.js */
    'library.annotations': 'assets/js/views/library/dataAccess.js',
    'library.books': 'assets/js/views/library/dataAccess.js',
    'library.stats': 'assets/js/views/library/stats.js',
    'library.review.state': 'assets/js/views/library/review.js'
  };
  for (const [name, file] of Object.entries(expectRegs)) {
    const src = fs.readFileSync(path.join(WORK, file), 'utf8');
    ok(`登记存在：${name}（${file}）`, src.includes(`registerCache('${name}'`), '未找到 registerCache');
  }
  const allSrc = jsFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n');
  /* 登记点总数 = 5（dataAccess.js 2 个，其余 3 个模块各 1 个）；其它文件（除 registry 自身）不得出现 registerCache(' */
  const regCounts = {};
  for (const f of jsFiles) {
    if (rel(f) === 'assets/js/lib/cacheRegistry.js') continue;
    const n = (fs.readFileSync(f, 'utf8').match(/registerCache\('/g) || []).length;
    if (n) regCounts[rel(f)] = n;
  }
  eq('registerCache 登记点恰好 5 处且只在预期模块', Object.entries(regCounts).sort(), Object.entries({
    'assets/js/views/library/search.js': 1,
    'assets/js/views/library/dataAccess.js': 2,
    'assets/js/views/library/stats.js': 1,
    'assets/js/views/library/review.js': 1
  }).sort());
  ok('没有模块再对 wb:data-restored 写字符串字面量监听', !jsFiles.some(f => rel(f) !== 'assets/js/lib/cacheRegistry.js' && /addEventListener\(\s*['"]wb:data-restored['"]/.test(fs.readFileSync(f, 'utf8'))));
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
} finally {
  console.warn = origWarn;
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
