/* 模块注册表
   ────────────────────────────────────────────────────────────────
   这是「壳」唯一的模块清单。新增模块只需要：
   ① 在 views/<module>/manifest.js 写一份元信息
   ② 在下面 ENTRIES 里加一行 load 函数
   壳（app.js / chrome.js）一行都不用改。

   为什么 manifest 静态 import、业务代码动态 import：
   manifest 只有几行字段，静态引入成本可以忽略；业务代码用 () => import()
   延迟加载，首屏不会把 EPUB 解析、图表这些重代码一起拉下来。

   为什么不让模块自己「注册」到全局数组：
   模块若在顶层执行注册副作用，顺序就依赖 import 顺序，且无法在 Node 里做单测。
   显式清单更笨但可预测。 */
import homeManifest from '../views/home/manifest.js';
import libraryManifest from '../views/library/manifest.js';
import notesManifest from '../views/notes/manifest.js';
import tasksManifest from '../views/tasks/manifest.js';
import { mark, measure } from '../lib/perf.js';
import { ensureStyles } from './styles.js';

const ENTRIES = [
  { manifest: homeManifest, load: () => import('../views/home/index.js') },
  {
    manifest: libraryManifest,
    load: () => import('../views/library/index.js'),
    /* 只读数据门面：首页汇总只调这里的 summary()，拿不到 store 句柄 */
    loadData: () => import('../views/library/data.js')
  },
  {
    manifest: notesManifest,
    load: () => import('../views/notes/index.js'),
    loadData: () => import('../views/notes/data.js')
  },
  {
    manifest: tasksManifest,
    load: () => import('../views/tasks/index.js'),
    loadData: () => import('../views/tasks/data.js')
  }
];

/* 返回按 order 排好序的条目（模块清单本身，不含已加载的模块实例） */
export function modules() {
  return ENTRIES.slice().sort((a, b) => (a.manifest.order || 0) - (b.manifest.order || 0));
}

export function find(key) {
  return ENTRIES.find(e => e.manifest.key === key) || null;
}

/* 模块业务代码的加载耗时：manifest 静态引入不算，动态 import() 才是首屏重活。
   app.js 通过这里加载模块，这样「加载」的计时只在一个地方维护。
   阶段 9：manifest.styles 声明的模块 CSS 也在这里按需加载，并且 await 完才返回 ——
   app.js 拿到模块时样式已就绪，mount 之后不会出现无样式闪烁。 */
export async function loadModule(entry) {
  mark('mw:module-load-start');
  try {
    const mod = await entry.load();
    await ensureStyles(entry.manifest.styles || []);
    return mod;
  } finally {
    mark('mw:module-load-end');
    measure('mw:module-first-load', 'mw:module-load-start', 'mw:module-load-end');
  }
}

export function defaultModule() {
  return find('home') || ENTRIES[0];
}
