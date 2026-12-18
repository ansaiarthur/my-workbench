/* 应用外壳：模块注册、路由、主题、全局快捷键。
   ────────────────────────────────────────────────────────────────
   模块清单不再写死在这里，改由 shell/registry.js 提供（见该文件注释）。
   本文件只负责：切路由、卸载旧模块、按 manifest 收敛顶栏、提供全局能力。
   备份已下沉到各模块自己的设置里（P0-3），这里不再有全局备份入口。 */
import { $, esc, closeModal } from './lib/ui.js';
import { applyTheme } from './lib/theme.js';
import { shellSettings as settings } from './lib/settings.js';
import { hydrateSettings, installSettingsSync } from './lib/settingsSync.js';
import { isProbePage } from './lib/runtimeMode.js';
import { fontProvider } from './lib/fontProvider.js';
import { find, defaultModule, loadModule } from './shell/registry.js';
import { renderNav, applyChrome } from './shell/chrome.js';
import { initAppearance } from './shell/appearance.js';
import { initUpdateUI } from './shell/update.js';
import { mark, measure } from './lib/perf.js';

/* 当前已挂载的模块实例；unmount 必须在切换时调用，否则模块的定时器与
   全局监听会一直活着（真实踩过：图书馆的 EPUB 拖入遮罩泄漏到随手记）。 */
let current = null;
/* 动态 import 是异步的，用户快速点两个导航时，先发起的加载可能后返回。
   用自增 token 作废旧请求，只让最后一次挂载。 */
let navToken = 0;
/* 顶栏与快捷键需要知道「当前模块是否声明了全局搜索」 */
let currentManifest = null;

async function route() {
  const raw = (location.hash.replace(/^#\//, '') || 'home').split('?')[0];
  const entry = find(raw) || defaultModule();
  const token = ++navToken;
  mark('mw:route-start');

  /* 先卸旧模块，再清 DOM：让模块在自己还持有有效节点时完成清理 */
  if (current?.mod?.unmount) {
    try { current.mod.unmount(); } catch (e) { console.error('模块卸载失败', e); }
  }
  current = null;
  try { closeModal(); } catch {}

  const root = $('#view');
  root.className = 'view';
  root.innerHTML = '';
  applyChrome(entry.manifest);
  currentManifest = entry.manifest;

  try {
    const mod = await loadModule(entry);
    if (token !== navToken) return;              // 已被更新的导航取代
    if (typeof mod.mount !== 'function') throw new Error('模块缺少 mount() 导出');
    current = { manifest: entry.manifest, mod };
    mod.mount(root);
    mark('mw:module-mount-end');
    measure('mw:module-mount', 'mw:route-start', 'mw:module-mount-end');
  } catch (err) {
    console.error(err);
    if (token !== navToken) return;
    root.innerHTML = `<div class="card"><div class="card-title">这个页面出了点问题</div>
      <div class="hint mt6">${esc(String(err.message || err))}</div></div>`;
  }
}

/* 主题只从全局设置读一次并应用；切换入口在左下角「外观设置」（shell/appearance.js）。
   顶栏不再放主题下拉 —— 主题是全局能力，不该挂在每个模块的上下文里。 */
function initTheme() {
  applyTheme(settings.get().theme || 'chenwu', false);
}

function initGlobalKeys() {
  /* 全局搜索只属于声明了 globalSearch 的模块（当前只有图书馆）。
     不能按 key 写死：以后别的模块也可能需要全库检索。 */
  $('#searchTrigger').addEventListener('click', () => {
    if (!currentManifest?.globalSearch) return;
    window.dispatchEvent(new CustomEvent('wb:global-search'));
  });
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if (!currentManifest?.globalSearch) return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('wb:global-search'));
    }
  });
}

/* 启动顺序：先与服务端对齐设置，再应用主题。
   顺序反了会先按本地旧值渲染、随后跳变——正是迁移方案里「首屏不闪主题」要避免的。
   探针页面不参与同步：一个探针写进去的主题/布局会污染下一个探针的基线，
   探针需要测同步时自己调 hydrateSettings()（见 _probe78）。 */
async function boot() {
  mark('mw:boot-start');
  const isProbe = isProbePage();
  if (!isProbe) {
    try {
      const r = await hydrateSettings();
      if (r.failed) console.warn('设置同步部分失败：', r);
    } catch (e) {
      console.warn('设置同步失败，继续使用本地设置：', e && e.message || e);
    }
    installSettingsSync();
  }
  initTheme();
  initAppearance();
  await initUpdateUI();
  initGlobalKeys();
  renderNav();
  fontProvider.restore();
  window.addEventListener('hashchange', route);
  await route();
  mark('mw:first-screen');
  measure('mw:first-screen', 'mw:boot-start', 'mw:first-screen');
}

void boot();
