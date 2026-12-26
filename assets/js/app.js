/* 应用外壳：模块注册、路由、主题、全局快捷键。
   ────────────────────────────────────────────────────────────────
   模块清单不再写死在这里，改由 shell/registry.js 提供（见该文件注释）。
   本文件只负责：切路由、卸载旧模块、按 manifest 收敛顶栏、提供全局能力。
   备份已下沉到各模块自己的设置里（P0-3），这里不再有全局备份入口。 */
import { $, esc, closeModal, modal, toast } from './lib/ui.js';
import { applyTheme } from './lib/theme.js';
import { shellSettings as settings } from './lib/settings.js';
import {
  hydrateSettings, installSettingsSync, getSettingsConflicts, onSettingsConflict, resolveSettingsConflict
} from './lib/settingsSync.js';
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
/* 阶段 8：在非搜索模块里按 Ctrl+K → 跳到图书馆并打开全库搜索面板 */
let pendingGlobalSearch = false;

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
    if (pendingGlobalSearch) {
      pendingGlobalSearch = false;
      setTimeout(() => window.dispatchEvent(new CustomEvent('wb:global-search')), 60);
    }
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
      e.preventDefault();
      if (currentManifest?.globalSearch) {
        window.dispatchEvent(new CustomEvent('wb:global-search'));
        return;
      }
      /* 阶段 8：其它模块里 Ctrl+K 也能用——跳到图书馆再打开全库搜索（跨模块只跳转，不共享数据） */
      pendingGlobalSearch = true;
      if ((location.hash || '').startsWith('#/library')) {
        void route();
      } else {
        location.hash = '#/library';
      }
    }
  });
}

/* ---------- 设置同步冲突提示（阶段 4.5 · 多标签页脏写检测） ----------
   另一个窗口/标签页改过设置，而本窗口的写透还基于旧版本 → 服务端返回 409、不覆盖。
   这里弹窗让用户选：使用其它窗口的设置（放弃本机未写出的改动）/ 保留本机设置（覆盖服务端）。
   选「稍后决定」不丢冲突记录（已持久化到 localStorage），下次启动还会提示。 */
const SETTINGS_SCOPE_LABELS = {
  shell: '全局外观（主题等）',
  library: '图书馆设置（AI 模型 / 排版 / 联网）',
  notes: '随手记设置（列数 / 视图）',
  tasks: '任务管理设置（默认视图 / 隐藏已完成）'
};
function changedSettingKeys(local, server) {
  const keys = new Set([...Object.keys(local || {}), ...Object.keys(server || {})]);
  const out = [];
  for (const k of keys) {
    if (JSON.stringify(local ? local[k] : undefined) !== JSON.stringify(server ? server[k] : undefined)) out.push(k);
  }
  return out;
}
let conflictPromptOpen = false;
function showSettingsConflicts() {
  if (conflictPromptOpen) return;
  const list = getSettingsConflicts();
  if (!list.length) return;
  const c = list[0];
  conflictPromptOpen = true;
  const scopeLabel = SETTINGS_SCOPE_LABELS[c.scope] || c.scope;
  const diff = changedSettingKeys(c.local, c.server);
  const keysText = diff.length ? diff.slice(0, 8).map(k => `<code>${esc(k)}</code>`).join('、') : '（无顶层差异）';
  const body = modal('设置同步冲突', `
    <div style="font-size:13px;line-height:1.9">
      <p><b>${esc(scopeLabel)}</b> 在这台电脑的另一个窗口/标签页被修改过，而本窗口还拿着旧缓存。</p>
      <p>为避免旧缓存覆盖新数据，<b>本次没有自动覆盖服务端</b>。请选择要保留哪一份：</p>
      <p class="hint">两边不同的设置项：${keysText}</p>
      <p class="hint">选「使用其它窗口的设置」会放弃本窗口这类设置尚未写出的改动；选「保留本机设置」会用本窗口的值覆盖服务端。</p>
    </div>`,
    `<button class="btn sm" data-act="conflict-server">使用其它窗口的设置</button>
     <button class="btn sm primary" data-act="conflict-local">保留本机设置</button>
     <button class="btn sm" data-act="close-modal">稍后决定</button>`);
  const mask = body.closest('.modal-mask');
  if (!mask) { conflictPromptOpen = false; return; }
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'conflict-server' || act === 'conflict-local') {
      const choice = act === 'conflict-local' ? 'local' : 'server';
      closeModal();
      let r;
      try { r = await resolveSettingsConflict(c.scope, choice); }
      catch (err) { r = { ok: false, error: err && err.message ? err.message : String(err) }; }
      if (choice === 'server' && c.scope === 'shell') {
        try { applyTheme(settings.get().theme || 'chenwu', false); } catch { /* 主题应用失败不阻断 */ }
      }
      if (r && r.conflict) toast('设置又被其它窗口改动了，请再选择一次', 'warn');
      else if (r && r.ok) toast(choice === 'local' ? '已保留本机设置' : '已使用其它窗口的设置', 'ok');
      else if (r && r.error) toast('处理设置冲突失败：' + r.error, 'warn');
      conflictPromptOpen = false;
      showSettingsConflicts();
    } else if (act === 'close-modal') {
      /* 稍后决定：保留冲突记录（已持久化），下次启动 / 下次冲突事件还会提示 */
      conflictPromptOpen = false;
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
    /* 运行中发生写透冲突（409）→ 立刻提示用户选择 */
    onSettingsConflict(() => { showSettingsConflicts(); });
  }
  initTheme();
  initAppearance();
  await initUpdateUI();
  initGlobalKeys();
  renderNav();
  fontProvider.restore();
  window.addEventListener('hashchange', route);
  await route();
  /* 启动时若还有上次遗留的未解决冲突（刷新 / 关闭前 keepalive 写透遇到 409）→ 提示 */
  if (!isProbe) showSettingsConflicts();
  mark('mw:first-screen');
  measure('mw:first-screen', 'mw:boot-start', 'mw:first-screen');
}

void boot();
