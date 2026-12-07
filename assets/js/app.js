/* 应用外壳：模块注册、路由、主题、备份、全局快捷键。
   ────────────────────────────────────────────────────────────────
   模块清单不再写死在这里，改由 shell/registry.js 提供（见该文件注释）。
   本文件只负责：切路由、卸载旧模块、按 manifest 收敛顶栏、提供全局能力。 */
import { $, esc, toast, modal, closeModal } from './lib/ui.js';
import { THEMES, applyTheme } from './lib/theme.js';
import { shellSettings as settings } from './lib/settings.js';
import { fontProvider } from './lib/fontProvider.js';
import { backupProvider } from './lib/backupProvider.js';
import { find, defaultModule } from './shell/registry.js';
import { renderNav, applyChrome } from './shell/chrome.js';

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
    const mod = await entry.load();
    if (token !== navToken) return;              // 已被更新的导航取代
    if (typeof mod.mount !== 'function') throw new Error('模块缺少 mount() 导出');
    current = { manifest: entry.manifest, mod };
    mod.mount(root);
  } catch (err) {
    console.error(err);
    if (token !== navToken) return;
    root.innerHTML = `<div class="card"><div class="card-title">这个页面出了点问题</div>
      <div class="hint mt6">${esc(String(err.message || err))}</div></div>`;
  }
}

function initTheme() {
  const sel = $('#themePick');
  sel.innerHTML = THEMES.map(t => `<option value="${t.id}">${t.group} · ${t.name}</option>`).join('');
  sel.value = settings.get().theme || 'chenwu';
  applyTheme(sel.value, false);
  sel.addEventListener('change', () => applyTheme(sel.value));
}

function initBackup() {
  $('#backupBtn')?.addEventListener('click', () => {
    const body = modal('备份与导出', `
      <div style="font-size:13px;line-height:1.8;color:var(--text-2)">
        把书籍文件、标注、书签、会话、技能模板、阅读统计和设置打包成一个 zip 存在本机。
        向量索引不进备份（可由原文重建）。恢复时会覆盖同名数据。
      </div>
      <div class="mt12"><button class="btn primary sm" data-act="do-export">导出备份 zip</button>
      <button class="btn sm" data-act="do-import">从备份恢复</button></div>
      <div class="hint mt12" id="backupMsg"></div>`);
    body.closest('.modal-mask').addEventListener('click', async e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'do-export') {
        const msg = $('#backupMsg'); msg.textContent = '正在打包…';
        try { const r = await backupProvider.export(); msg.textContent = `已导出 ${r.books} 本书`; toast('备份已下载', 'ok'); }
        catch (err) { msg.textContent = '导出失败：' + err.message; }
      } else if (act === 'do-import') {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = '.zip,.json';
        inp.onchange = async () => {
          if (!inp.files[0]) return;
          const msg = $('#backupMsg'); msg.textContent = '正在恢复…';
          try { const r = await backupProvider.import(inp.files[0]); closeModal(); toast(`已恢复 ${r.books} 本书，刷新后生效`, 'ok'); setTimeout(() => location.reload(), 800); }
          catch (err) { msg.textContent = '恢复失败：' + err.message; }
        };
        inp.click();
      }
    });
  });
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

initTheme();
initBackup();
initGlobalKeys();
renderNav();
fontProvider.restore();
window.addEventListener('hashchange', route);
void route();
