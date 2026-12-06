/* 应用外壳：路由、主题、备份、全局快捷键。只有首页与图书馆两个模块。 */
import { $, $$, toast, modal, closeModal, download } from './lib/ui.js';
import { THEMES, applyTheme } from './lib/theme.js';
import { settings } from './lib/settings.js';
import { fontProvider } from './lib/fontProvider.js';
import { backupProvider } from './lib/backupProvider.js';
import * as home from './views/home.js';
import * as library from './views/library/index.js';
import * as notes from './views/notes/index.js';

const views = { home, library, notes };
const NAV = {
  home: ['首页', '暂未规划'],
  library: ['图书馆', '本地书库 · AI 可对话'],
  notes: ['随手记', '本地灵感便签 · 离线保存']
};

/* 顶栏按模块收敛。
   随手记是独立模块，内容区已经有完整的大标题，顶栏再写一遍就是重复；
   但它有主题选择器，所以顶栏不能整条去掉，只清空文字（保留右侧控件）。
   全局搜索只属于图书馆：随手记有自己的模块内搜索框，再挂一个全局搜索
   等于同一页面两个搜索入口（用户明确要求只留模块内的）。 */
function syncChrome(key) {
  const bare = key === 'notes';
  $('#pageTitle').textContent = bare ? '' : (NAV[key]?.[0] || '首页');
  $('#pageSub').textContent = bare ? '' : (NAV[key]?.[1] || '');
  $('.topbar')?.classList.toggle('topbar-bare', bare);
  const st = $('#searchTrigger');
  if (st) st.style.display = key === 'library' ? '' : 'none';
  /* 离线文案按模块给：图书馆的 AI 提问确实会联网，随手记全程不联网。
     写死一句话必然在其中一边撒谎。 */
  const badge = $('#safeBadge');
  if (badge) badge.textContent = key === 'library' ? '本机存储 · 按需联网' : '本机存储 · 离线';
}

function route() {
  const key = (location.hash.replace(/^#\//, '') || 'home').split('?')[0];
  const view = views[key] || home;
  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.key === key));
  syncChrome(key);
  const root = $('#view');
  root.className = 'view';
  try { view.mount(root); }
  catch (err) {
    console.error(err);
    root.innerHTML = `<div class="card"><div class="card-title">这个页面出了点问题</div>
      <div class="hint mt6">${String(err.message || err)}</div></div>`;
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
  $('#backupBtn').addEventListener('click', () => {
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
  $('#searchTrigger').addEventListener('click', () => window.dispatchEvent(new CustomEvent('wb:global-search')));
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      /* 全局搜索只服务图书馆。随手记有自己的搜索框，
         在这里再弹一个「全库搜索」会搜不到便签（两库隔离），等于骗人。 */
      const key = (location.hash.replace(/^#\//, '') || 'home').split('?')[0];
      if (key !== 'library') return;
      e.preventDefault(); window.dispatchEvent(new CustomEvent('wb:global-search'));
    }
  });
}

initTheme();
initBackup();
initGlobalKeys();
fontProvider.restore();
window.addEventListener('hashchange', route);
route();
