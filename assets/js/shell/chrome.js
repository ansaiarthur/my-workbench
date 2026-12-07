/* 壳渲染：侧栏导航 + 顶栏标题/搜索可见性 + 左下角数据徽标
   ────────────────────────────────────────────────────────────────
   全部由 manifest 驱动，不再写死模块名。新增模块时这里不用改。 */
import { $, $$, esc } from '../lib/ui.js';
import { modules } from './registry.js';
import { iconSvg } from './icons.js';

/* 侧栏导航。status 为 planned 的模块显示为灰色不可点，避免点进去是空白页 */
export function renderNav() {
  const el = $('#nav');
  if (!el) return;
  const mods = modules();
  /* 只有一个分组时不显示分组标题，避免「工作区」这个词孤零零挂在上面 */
  const groups = new Set(mods.map(m => m.manifest.group || '').filter(Boolean));
  const showGroups = groups.size > 1;

  const html = [];
  let curGroup = null;
  for (const { manifest: m } of mods) {
    if (showGroups && m.group && m.group !== curGroup) {
      curGroup = m.group;
      html.push(`<div class="nav-group">${esc(m.group)}</div>`);
    }
    const planned = m.status === 'planned';
    if (planned) {
      html.push(`<div class="nav-item is-planned" data-key="${esc(m.key)}" title="即将推出">
        <span class="nav-icon">${iconSvg(m.icon)}</span><span>${esc(m.title)}</span></div>`);
    } else {
      html.push(`<a class="nav-item" href="#/${esc(m.key)}" data-key="${esc(m.key)}">
        <span class="nav-icon">${iconSvg(m.icon)}</span><span>${esc(m.title)}</span></a>`);
    }
  }
  el.innerHTML = html.join('');
}

/* 顶栏与徽标按 manifest 收敛。
   hideTopbarTitle：内容区已有大标题的模块（随手记）不再重复。
   globalSearch：只有声明了的模块（图书馆）显示搜索入口并响应 Ctrl K。 */
export function applyChrome(manifest) {
  const bare = !!manifest.hideTopbarTitle;
  $('#pageTitle').textContent = bare ? '' : (manifest.title || '');
  $('#pageSub').textContent = bare ? '' : (manifest.sub || '');
  $('.topbar')?.classList.toggle('topbar-bare', bare);

  const st = $('#searchTrigger');
  if (st) st.style.display = manifest.globalSearch ? '' : 'none';

  /* 离线文案跟着能力走：只有声明了联网能力的模块才显示「按需联网」 */
  const badge = $('#safeBadge');
  if (badge) badge.textContent = manifest.globalSearch ? '本机存储 · 按需联网' : '本机存储 · 离线';

  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.key === manifest.key));
}
