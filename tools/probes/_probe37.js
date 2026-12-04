/* 探针 37：导入书白底 CSS 在深色主题下的覆盖 + 强制单栏 —— 栏宽 / 图标条 / 右栏拖拽 / 阅读模式 / 断点 / 状态记忆
   用 tools/cdp-run.js 真实时间运行；CDP_WINDOW=1500,900 / 1200,900 / 1000,900 分别跑 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const w = s => Math.round($(s)?.getBoundingClientRect().width || 0);
const disp = s => { const el = $(s); return el ? getComputedStyle(el).display : '-'; };
const pos = s => { const el = $(s); return el ? getComputedStyle(el).position : '-'; };
const ui = () => settings.get().ui || {};

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'yehang', layout: { columns: 2, width: 900, fs: 17, mode: 'scrolled' } });
  applyTheme('yehang');
  settings.save({ theme: 'yehang', layout: { columns: 2, width: 900, fs: 17, mode: 'scrolled' } });
  applyTheme('yehang');
  mount(document.getElementById('app'));
  await wait(3000);
  const blob = await (await fetch('/assets/_white-book.epub')).blob();
  const file = new File([blob], '白底测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe37-white', title: '白底测试书', author: '工作台示例', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  log('W=' + window.innerWidth + ' L=' + w('#leftPane') + ' R=' + w('#rightPane') + ' C=' + w('#readerHost') +
    ' posL=' + pos('#leftPane') + ' posR=' + pos('#rightPane'));

  const view = $('foliate-view');
  const c0 = view?.renderer?.getContents?.()[0];
  const p = c0?.doc?.querySelector('p');
  log('docW=' + (c0?.doc?.documentElement?.scrollWidth || 0) + ' winW=' + (c0?.doc?.defaultView?.innerWidth || 0) +
    ' pW=' + Math.round(p?.getBoundingClientRect().width || 0) + ' cols=' + state.layout.columns +
    ' bg=' + (c0?.doc ? c0.doc.defaultView.getComputedStyle(c0.doc.body).backgroundColor : '-'));
  log('maxInline=' + (view?.renderer?.getAttribute?.('max-inline-size') || '-') + ' ui=' + JSON.stringify(ui()));

  if (window.innerWidth >= 1440) { $('#tbMenu summary')?.click(); await wait(500); }
  await wait(800);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
