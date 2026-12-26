/* 阶段 9：CSS 按模块加载 —— styleLoader 单测 + 声明/边界静态扫描
   node tools/styleLoader.test.mjs
   ────────────────────────────────────────────────────────────────
   覆盖：
     A. 声明：STYLE_ORDER（= 阶段 9 前 index.html 的顺序）、PUBLIC_STYLES、index.html 只剩公共样式、
        manifest.styles / tabStyles 覆盖 assets/css 下全部文件且文件存在；
     B. 加载器行为（假 DOM）：按需建 <link>、并发去重、已加载复用、与访问顺序无关的 STYLE_ORDER 插入、
        已有 <link>（探针页）复用、load 前不 resolve、失败 warn 不 reject、超时兜底；
     C. registry.loadModule 在 resolve 之前 await manifest.styles；
     D. 命名冲突评估：跨文件同名选择器分组固化成快照（新增冲突会冒出来）+ 关键级联顺序断言。 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = rel => import(pathToFileURL(path.join(ROOT, rel)).href);

const styles = await imp('assets/js/shell/styles.js');
const registry = await imp('assets/js/shell/registry.js');
const manifests = {};
for (const m of ['home', 'library', 'notes', 'tasks']) manifests[m] = (await imp(`assets/js/views/${m}/manifest.js`)).default;

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL[${name}]\n  got =${g}\n  want=${w}`); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log(`FAIL[${name}]` + (extra !== undefined ? `\n  ${extra}` : '')); }
};
const tick = () => new Promise(r => setTimeout(r, 0));

/* ══════════ A. 声明 ══════════ */

const EXPECTED_ORDER = [
  'main.css', 'library.css', 'library-ui.css', 'library-shelf.css', 'library-review.css',
  'library-stats.css', 'library-skills-settings.css', 'notes.css', 'tasks.css', 'shell.css'
];
const PUBLIC = ['main.css', 'shell.css'];
const cssDir = path.join(ROOT, 'assets/css');
const allCss = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).sort();

eq('STYLE_ORDER = 阶段 9 前 index.html 的加载顺序', [...styles.STYLE_ORDER], EXPECTED_ORDER);
ok('STYLE_ORDER 已冻结', Object.isFrozen(styles.STYLE_ORDER));
eq('PUBLIC_STYLES 只有 main.css + shell.css', [...styles.PUBLIC_STYLES], PUBLIC);
eq('assets/css 下每个 CSS 都在 STYLE_ORDER 里', allCss.slice().sort(), EXPECTED_ORDER.slice().sort());
for (const f of EXPECTED_ORDER) ok(`STYLE_ORDER 文件存在：${f}`, fs.existsSync(path.join(cssDir, f)));

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const htmlCss = [...html.matchAll(/<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/g)].map(m => m[1]);
eq('index.html 只静态加载 main.css + shell.css', htmlCss, ['assets/css/main.css', 'assets/css/shell.css']);
ok('index.html 不再引用模块 CSS（library* / notes / tasks）', !htmlCss.some(h => !PUBLIC.includes(path.basename(h))));
ok('index.html 不再出现 library.css 等模块样式链接',
  !/rel=["']stylesheet["'][^>]*href=["'][^"']*(?:library|notes\.css|tasks\.css)/.test(html));

const declared = new Set();
let declaredTotal = 0;
for (const m of ['home', 'library', 'notes', 'tasks']) {
  const man = manifests[m];
  ok(`${m}.manifest.styles 是字符串数组`, Array.isArray(man.styles) && man.styles.every(s => typeof s === 'string'));
  for (const f of man.styles || []) { declared.add(f); declaredTotal++; }
  for (const list of Object.values(man.tabStyles || {})) {
    for (const f of list) { declared.add(f); declaredTotal++; }
  }
}
eq('manifest 声明的 CSS = STYLE_ORDER 去掉公共样式',
  [...declared].sort(), EXPECTED_ORDER.filter(f => !PUBLIC.includes(f)).sort());
for (const f of declared) ok(`manifest 声明的 CSS 文件存在：${f}`, fs.existsSync(path.join(cssDir, f)));
eq('manifest 声明去重后 8 个 CSS 文件', declared.size, 8);
ok('唯一允许的跨 Tab 共用：skills/settings 都指向 library-skills-settings.css（总声明 9 次）',
  declaredTotal === 9 && manifests.library.tabStyles.skills[0] === manifests.library.tabStyles.settings[0]);
eq('home.styles 为空（首页样式都在公共 shell.css）', manifests.home.styles, []);
eq('library.tabStyles 覆盖 5 个 Tab', Object.keys(manifests.library.tabStyles).sort(), ['review', 'settings', 'shelf', 'skills', 'stats']);
eq('shelf → library-shelf.css', manifests.library.tabStyles.shelf, ['library-shelf.css']);
eq('review → library-review.css', manifests.library.tabStyles.review, ['library-review.css']);
eq('stats → library-stats.css', manifests.library.tabStyles.stats, ['library-stats.css']);
eq('skills / settings 共用 library-skills-settings.css',
  [manifests.library.tabStyles.skills, manifests.library.tabStyles.settings],
  [['library-skills-settings.css'], ['library-skills-settings.css']]);
eq('notes.styles', manifests.notes.styles, ['notes.css']);
eq('tasks.styles', manifests.tasks.styles, ['tasks.css']);
eq('library.styles', manifests.library.styles, ['library.css', 'library-ui.css']);

/* ══════════ B. 加载器行为（假 DOM） ══════════ */

const baseName = href => decodeURIComponent(new URL(href).pathname.split('/').pop() || '');

function makeDoc({ preload = [], pending = [] } = {}) {
  class FakeLink {
    constructor() {
      this.rel = '';
      this._href = '';
      this.dataset = {};
      this.sheet = null;
      this._listeners = new Map();
    }
    set href(v) { this._href = new URL(v, 'http://127.0.0.1:8761/').href; }
    get href() { return this._href; }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    fire(type) {
      if (type === 'load') this.sheet = { cssRules: [] };
      for (const fn of this._listeners.get(type) || []) fn({ type });
    }
  }
  const head = {
    children: [],
    appendChild(el) { this.children.push(el); return el; },
    insertBefore(el, ref) {
      const i = this.children.indexOf(ref);
      if (i < 0) throw new Error('insertBefore: 参照节点不在 head 里');
      this.children.splice(i, 0, el);
      return el;
    }
  };
  const isSheet = l => String(l.rel || '').split(/\s+/).includes('stylesheet');
  const doc = {
    head, documentElement: head, baseURI: 'http://127.0.0.1:8761/',
    createElement(tag) { if (tag !== 'link') throw new Error('unexpected createElement ' + tag); return new FakeLink(); },
    querySelectorAll(sel) {
      if (sel === 'link[rel~="stylesheet"]') return head.children.filter(isSheet);
      throw new Error('unexpected selector ' + sel);
    }
  };
  const api = {
    doc,
    links: () => head.children.filter(isSheet),
    files: () => api.links().map(l => baseName(l.href)),
    find: file => api.links().find(l => baseName(l.href) === file) || null,
  };
  for (const f of preload) {
    const l = new FakeLink();
    l.rel = 'stylesheet';
    l.href = styles.styleHref(f);   // 与加载器同一个绝对 URL（Node 里是 file://…）
    l.sheet = { cssRules: [] };      // 已加载
    head.children.push(l);
  }
  for (const f of pending) {
    const l = new FakeLink();
    l.rel = 'stylesheet';
    l.href = styles.styleHref(f);
    head.children.push(l);            // sheet 仍为 null → 正在加载
  }
  return api;
}

/* B1. 按需建 link：load 前不 resolve，load 后才完成；插到 shell.css 之前 */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css'] });
  let settled = false;
  const p = styles.ensureStyles(['notes.css'], d.doc).then(() => { settled = true; });
  eq('B1 按需：新建 1 个 link', d.links().length, 3);
  const l = d.find('notes.css');
  ok('B1 link.rel=stylesheet', !!l && l.rel === 'stylesheet');
  eq('B1 href 为绝对 URL（styleHref）', l && l.href, styles.styleHref('notes.css'));
  eq('B1 data-mw-style 标记', l && l.dataset.mwStyle, 'notes.css');
  ok('B1 load 之前 promise 未完成', settled === false);
  await tick();
  ok('B1 tick 之后仍未完成（确实在等 load）', settled === false);
  l.fire('load');
  await p;
  ok('B1 load 之后 promise 完成', settled === true);
  eq('B1 插在 shell.css 之前（STYLE_ORDER）', d.files(), ['main.css', 'notes.css', 'shell.css']);
}

/* B2. 去重：并发同一文件共用一个 Promise / 一个 link；已加载后再次 ensure 直接复用 */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css'] });
  const p1 = styles.ensureStyles(['notes.css'], d.doc);
  const p2 = styles.ensureStyles(['notes.css'], d.doc);
  ok('B2 并发 ensure 同一 href 共用同一个 Promise', p1 === p2);
  eq('B2 并发不重复建 link', d.links().length, 3);
  d.find('notes.css').fire('load');
  await Promise.all([p1, p2]);
  const p3 = styles.ensureStyles(['notes.css'], d.doc);
  eq('B2 已加载后再次 ensure 不新建 link', d.links().length, 3);
  await p3;
  ok('B2 已加载的 Promise 立刻可用', true);
  const p4 = styles.ensureStyles([], d.doc);
  ok('B2 空数组也返回 Promise', typeof p4.then === 'function');
  await p4;
}

/* B3. 与访问顺序无关：乱序 ensure → DOM 顺序仍是 STYLE_ORDER */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css'] });
  const visit = ['tasks.css', 'library-review.css', 'notes.css', 'library.css', 'library-shelf.css',
    'library-ui.css', 'library-stats.css', 'library-skills-settings.css'];
  for (const f of visit) {
    const p = styles.ensureStyles([f], d.doc);
    d.find(f).fire('load');
    await p;
  }
  eq('B3 乱序加载后 DOM 顺序 == STYLE_ORDER', d.files(), EXPECTED_ORDER);
  const idx = d.files().map(f => styles.STYLE_ORDER.indexOf(f));
  ok('B3 顺序单调递增', idx.every((v, i) => i === 0 || idx[i - 1] < v), idx.join(','));
  eq('B3 没有重复 link', new Set(d.files()).size, d.links().length);
}

/* B4. 页面里已有的 <link>（探针页 / index.html）直接复用，不再插一份 */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css', 'notes.css'] });
  let done = false;
  const p = styles.ensureStyles(['notes.css'], d.doc).then(() => { done = true; });
  await Promise.race([p, new Promise(r => setTimeout(r, 100))]);
  ok('B4 已加载的已有 link → 直接 resolve', done === true);
  eq('B4 不新建 link', d.links().length, 3);
}

/* B5. 已有但还没 load 完的 <link>：等它自己的 load 事件，不新建 */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css'], pending: ['notes.css'] });
  let done = false;
  const p = styles.ensureStyles(['notes.css'], d.doc).then(() => { done = true; });
  await tick();
  ok('B5 已有未加载 link：等待而不是新建', done === false && d.links().length === 3);
  d.find('notes.css').fire('load');
  await p;
  ok('B5 load 之后完成', done === true);
}

/* B6. 加载失败：不 reject、warn 一次、打 data-mw-style-error；再次 ensure 不重复建 link */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css'] });
  const warns = [];
  const ow = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  let rejected = false;
  const p = styles.ensureStyles(['notes.css'], d.doc).catch(() => { rejected = true; });
  d.find('notes.css').fire('error');
  await p;
  console.warn = ow;
  ok('B6 CSS 加载失败不 reject', rejected === false);
  eq('B6 失败标记 data-mw-style-error', d.find('notes.css').dataset.mwStyleError, '1');
  ok('B6 失败会 console.warn', warns.some(w => w.includes('notes.css')), warns.join('|'));
  const n = d.links().length;
  await styles.ensureStyles(['notes.css'], d.doc);
  eq('B6 失败后再次 ensure 不重复建 link', d.links().length, n);
}

/* B7. 超时兜底：load 事件永不到来时，LOAD_TIMEOUT_MS 后 resolve（不永远卡住路由） */
{
  const d = makeDoc({ preload: ['main.css', 'shell.css'] });
  const ow = console.warn, ost = globalThis.setTimeout;
  console.warn = () => {};
  globalThis.setTimeout = (fn, ms) => ost(fn, ms === styles.LOAD_TIMEOUT_MS ? 5 : ms);
  try {
    await styles.ensureStyles(['notes.css'], d.doc);
  } finally {
    globalThis.setTimeout = ost;
    console.warn = ow;
  }
  eq('B7 超时后打失败标记并 resolve', d.find('notes.css').dataset.mwStyleError, '1');
}

/* B8. styleHref 用 import.meta.url 解析（不依赖 document.baseURI） */
ok('B8 styleHref 是绝对 URL', /^(?:file|https?):/.test(styles.styleHref('notes.css')));
ok('B8 styleHref 指向 assets/css/notes.css', styles.styleHref('notes.css').endsWith('/assets/css/notes.css'));
ok('B8 LOAD_TIMEOUT_MS 为正数', Number.isFinite(styles.LOAD_TIMEOUT_MS) && styles.LOAD_TIMEOUT_MS > 0);

/* ══════════ C. registry.loadModule 在 resolve 之前 await manifest.styles ══════════ */

{
  const od = globalThis.document;
  try {
    /* C1：fake entry 声明 notes.css → 未 load 前 loadModule 不 resolve，load 之后才返回模块 */
    const d = makeDoc({ preload: ['main.css', 'shell.css'] });
    globalThis.document = d.doc;
    const mod = { mount() {} };
    let resolved = false;
    const p = registry.loadModule({ manifest: { key: 'x', styles: ['notes.css'] }, load: async () => mod })
      .then(m => { resolved = true; return m; });
    await tick();
    ok('C1 loadModule：CSS 未 load 前不 resolve', resolved === false);
    ok('C1 loadModule：按 manifest.styles 建了 link', !!d.find('notes.css'));
    d.find('notes.css').fire('load');
    const got = await p;
    ok('C1 load 之后 resolve 且返回模块', resolved === true && got === mod);

    /* C2：真实 library manifest → 建 library.css + library-ui.css 两个模块级 link */
    const d2 = makeDoc({ preload: ['main.css', 'shell.css'] });
    globalThis.document = d2.doc;
    let done2 = false;
    const p2 = registry.loadModule({ manifest: manifests.library, load: async () => ({}) }).then(() => { done2 = true; });
    await tick();
    ok('C2 library manifest：2 个模块级 link（library.css / library-ui.css）',
      !!d2.find('library.css') && !!d2.find('library-ui.css') && d2.links().length === 4);
    ok('C2 library 的 Tab CSS 不在模块级加载（留给 redraw 按 Tab await）',
      !d2.find('library-review.css') && !d2.find('library-shelf.css'));
    ok('C2 未 load 前不 resolve', done2 === false);
    d2.find('library.css').fire('load');
    await tick();
    ok('C2 只 load 一个还不够（要两个都到位）', done2 === false);
    d2.find('library-ui.css').fire('load');
    await p2;
    ok('C2 两个都 load 后 resolve', done2 === true);

    /* C3：manifest 没有 styles 字段 → 不建 link，立即 resolve */
    const d3 = makeDoc({ preload: ['main.css', 'shell.css'] });
    globalThis.document = d3.doc;
    const m3 = await registry.loadModule({ manifest: { key: 'y' }, load: async () => mod });
    ok('C3 无 styles 字段：不建 link 且 resolve', m3 === mod && d3.links().length === 2);
  } finally {
    globalThis.document = od;
  }
}

/* ══════════ D. 命名冲突评估（静态扫描，固化为快照） ══════════ */

function splitTop(s) {
  const out = []; let d = 0, st = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[') d++;
    else if (c === ')' || c === ']') d--;
    else if (c === ',' && d === 0) { out.push(s.slice(st, i)); st = i + 1; }
  }
  out.push(s.slice(st));
  return out.map(x => x.trim()).filter(Boolean);
}
function cssSelectors(text) {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = []; const stack = []; let buf = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') { const pre = buf.trim(); buf = ''; stack.push(pre); if (!pre.startsWith('@')) out.push(pre); }
    else if (c === '}') { buf = ''; stack.pop(); }
    else if (c === ';' && (stack.length === 0 || stack[stack.length - 1].startsWith('@'))) buf = '';
    else buf += c;
  }
  return out;
}
const selFiles = new Map();
for (const f of allCss) {
  for (const sel of cssSelectors(fs.readFileSync(path.join(cssDir, f), 'utf8'))) {
    for (const one of splitTop(sel)) {
      if (!selFiles.has(one)) selFiles.set(one, new Set());
      selFiles.get(one).add(f);
    }
  }
}
const pairCounts = {};
for (const [, set] of selFiles) {
  if (set.size > 1) {
    const key = [...set].sort().join(' + ');
    pairCounts[key] = (pairCounts[key] || 0) + 1;
  }
}
/* 阶段 9 评估结果：跨文件同名选择器只允许这些「同一套覆盖链」的组（数量也固化）。
   新增 CSS 若引入新的跨模块重名，这里会失败 —— 请先评估级联顺序（STYLE_ORDER）再更新本快照。 */
const ALLOWED_OVERLAPS = {
  'library-review.css + library.css': 29,
  'library-shelf.css + library.css': 21,
  'library-skills-settings.css + library-ui.css': 1,
  'library.css + main.css + notes.css + shell.css': 1,
  'library.css + notes.css': 4,
  'library.css + main.css': 5,
  'library.css + main.css + notes.css': 3,
  'main.css + shell.css': 6,
  'main.css + notes.css': 2
};
eq('D1 跨文件同名选择器分组 == 已评估快照（新增冲突会失败）', pairCounts, ALLOWED_OVERLAPS);
ok('D1 跨文件重名选择器总数 = 72', Object.values(pairCounts).reduce((a, b) => a + b, 0) === 72);
ok('D2 notes.css 仍排在 library.css 之后（.note-card / .chip 的覆盖关系不变）',
  styles.STYLE_ORDER.indexOf('notes.css') > styles.STYLE_ORDER.indexOf('library.css'));
ok('D2 library 的 Tab CSS 都排在 library.css / library-ui.css 之后',
  ['library-shelf.css', 'library-review.css', 'library-stats.css', 'library-skills-settings.css']
    .every(f => styles.STYLE_ORDER.indexOf(f) > styles.STYLE_ORDER.indexOf('library.css') &&
      styles.STYLE_ORDER.indexOf(f) > styles.STYLE_ORDER.indexOf('library-ui.css')));
ok('D2 shell.css 仍是最后一项（≤1023 媒体查询覆盖 main 的 .view / .topbar）',
  styles.STYLE_ORDER[styles.STYLE_ORDER.length - 1] === 'shell.css');
ok('D2 main.css 仍是第一项（主题变量先于模块样式）', styles.STYLE_ORDER[0] === 'main.css');

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
