/* 模块 CSS 按需加载（阶段 9）
   ────────────────────────────────────────────────────────────────
   背景：index.html 曾一次性 <link> 全部 10 个 CSS —— JS 早已按模块动态 import，
   样式却仍然全局加载（模块边界不清晰，首屏也多下 ~90KB 用不到的样式）。

   现在的约定：
     · 公共样式 main.css（主题变量 + 基础控件）与 shell.css（外壳 + 首页）继续写在
       index.html 里，首屏同步加载；
     · 模块专属样式写在各自 manifest.styles（如 library.css / notes.css / tasks.css），
       shell/registry.js 的 loadModule() 在 import 完业务代码后 await ensureStyles(...)
       —— CSS 没到位不会返回给 app.js，也就不会 mount（不会出现「先裸 HTML、样式后到」）；
     · 图书馆的 5 个 Tab 还有各自的专属 CSS（manifest.tabStyles），
       views/library/index.js 的 redraw() 在写 DOM 之前 await 对应文件；
     · 同一个 href 只会有一个 <link>：并发调用共用同一个 Promise，页面里已有的 <link>
       （例如探针页自己写的）也直接复用，不会再插一份；
     · 新 <link> 按 STYLE_ORDER 插入（= 阶段 9 之前 index.html 的加载顺序），与访问顺序
       无关 —— 跨文件同名选择器（.note-card / .chip / .view 等）的级联结果与改前一致；
     · href 用 import.meta.url 解析成绝对 URL：http(s) 与 file:// 都成立，也不受页面
       所在路径层级影响（探针页在 /tools/probes/ 下同样能解析到 /assets/css/）。

   加载失败不阻断渲染：console.warn + link.dataset.mwStyleError='1'，Promise 仍 resolve，
   并给一个 3 秒兜底超时。丢了一个 CSS 时页面「难看但能用」，不会整页报错。 */

/* 与阶段 9 之前 index.html 的 <link> 顺序完全一致（首项 main.css、末项 shell.css 是公共样式）。
   insertInOrder() 用它决定新 link 的位置：与「先访问哪个模块」无关。 */
export const STYLE_ORDER = Object.freeze([
  'main.css',
  'library.css',
  'library-ui.css',
  'library-shelf.css',
  'library-review.css',
  'library-stats.css',
  'library-skills-settings.css',
  'notes.css',
  'tasks.css',
  'shell.css'
]);

/* index.html 里继续静态加载的公共样式（其余都由模块按需加载） */
export const PUBLIC_STYLES = Object.freeze(['main.css', 'shell.css']);

/* 单个样式表最多等多久（毫秒）。本地服务是毫秒级；这里只是兜底：
   宁可缺样式也不让路由永远卡住（超时会 console.warn + data-mw-style-error）。 */
export const LOAD_TIMEOUT_MS = 3000;

/* 以本文件位置解析绝对 URL：http://…/assets/css/x.css 与 file:///…/assets/css/x.css 都成立。
   （不用 document.baseURI —— 探针页在 /tools/probes/ 下时相对路径会解析错。） */
const CSS_BASE = new URL('../../css/', import.meta.url).href;

export function styleHref(file) {
  return new URL(file, CSS_BASE).href;
}

function fileOfHref(href) {
  try { return decodeURIComponent(new URL(href).pathname.split('/').pop() || ''); } catch { return ''; }
}

/* 每份 document 一份 pending：同 href 只建一个 <link>，并发 ensureStyles 共用同一个 Promise。
   （用 WeakMap 而不是模块级 Map：测试里每次换一个假 document 就是干净的一份状态。） */
const pendingByDoc = new WeakMap();
function pendingOf(doc) {
  let m = pendingByDoc.get(doc);
  if (!m) { m = new Map(); pendingByDoc.set(doc, m); }
  return m;
}

function findLink(doc, href) {
  for (const l of doc.querySelectorAll('link[rel~="stylesheet"]')) {
    if (l.href === href) return l;
  }
  return null;
}

/* 按 STYLE_ORDER 插入：找到第一个「顺序排在它后面」的 stylesheet，插到它前面；
   找不到就放 head 末尾。页面里已有的 <link>（index.html / 探针页自己写的）也参与比较。 */
function insertInOrder(doc, link, file) {
  const rank = STYLE_ORDER.indexOf(file);
  const head = doc.head || doc.documentElement;
  if (rank >= 0) {
    for (const l of doc.querySelectorAll('link[rel~="stylesheet"]')) {
      const r = STYLE_ORDER.indexOf(fileOfHref(l.href));
      if (r > rank) { head.insertBefore(link, l); return; }
    }
  }
  head.appendChild(link);
}

function ensureOne(doc, file) {
  const href = styleHref(file);
  const pending = pendingOf(doc);
  if (pending.has(href)) return pending.get(href);

  const existing = findLink(doc, href);
  const link = existing || doc.createElement('link');
  const p = new Promise(resolve => {
    let done = false;
    let timer = null;
    const finish = ok => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (!ok) {
        try { link.dataset.mwStyleError = '1'; } catch { /* 假 DOM 没有 dataset 也无妨 */ }
        console.warn('[mw-styles] 样式加载失败：' + file + '（继续渲染，不阻断页面）');
      }
      resolve();
    };
    link.addEventListener('load', () => finish(true), { once: true });
    link.addEventListener('error', () => finish(false), { once: true });
    timer = setTimeout(() => finish(false), LOAD_TIMEOUT_MS);
    if (existing) {
      /* 已经加载完（sheet 存在）就立刻通过；否则等它自己的 load / error 事件 */
      if (existing.sheet) finish(true);
    } else {
      link.rel = 'stylesheet';
      link.href = href;
      try { link.dataset.mwStyle = file; } catch { /* 同上 */ }
      insertInOrder(doc, link, file);
    }
  });
  pending.set(href, p);
  return p;
}

/* 确保给定 CSS 文件都已加载。接受文件名数组（如 ['notes.css']）或单个字符串；
   永不 reject（加载失败只 warn）；返回的 Promise resolve 时，对应 <link> 已就绪。 */
export function ensureStyles(files, doc = document) {
  const list = (Array.isArray(files) ? files : [files]).filter(f => typeof f === 'string' && f);
  /* 单文件直接返回同一个 pending Promise（并发 ensure 拿到同一个对象，见单测 B2） */
  if (list.length === 1) return ensureOne(doc, list[0]);
  return Promise.all(list.map(f => ensureOne(doc, f))).then(() => undefined);
}
