/* 左下角「外观设置」面板
   ────────────────────────────────────────────────────────────────
   全局外观只在这里设置：主题色板（16 套按组排列）。
   为什么从顶栏挪走：顶栏属于每个模块的上下文，主题是全局能力；
   放在侧栏最底部既不打扰，也和参考软件的交互一致。

   面板挂在 body 上（absolute/fixed），因为 sidebar 是 flex + overflow 容器，
   面板留在里面会被裁掉。点面板外或按 Esc 关闭。 */
import { $, esc } from '../lib/ui.js';
import { THEMES, applyTheme, currentTheme } from '../lib/theme.js';

let panel = null;
let bound = false;

export function initAppearance() {
  const btn = $('#appearanceBtn');
  if (!btn) return;
  if (!bound) {
    bound = true;
    btn.addEventListener('click', e => {
      e.stopPropagation();
      toggle();
    });
    /* 捕获阶段监听：点面板内部不关，点按钮交给它自己 toggle */
    document.addEventListener('click', e => {
      if (!panel) return;
      if (panel.contains(e.target) || e.target.closest?.('#appearanceBtn')) return;
      close();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  }
  syncActive();
}

function toggle() { panel ? close() : open(); }

function nameOf(id) {
  return THEMES.find(t => t.id === id)?.name || id;
}

function open() {
  close();
  const btn = $('#appearanceBtn');
  if (!btn) return;
  const r = btn.getBoundingClientRect();
  const groups = [...new Set(THEMES.map(t => t.group))];
  const cur = currentTheme();

  panel = document.createElement('div');
  panel.className = 'appearance-panel';
  panel.id = 'appearancePanel';
  panel.innerHTML = `
    <div class="ap-title">外观设置</div>
    <div class="ap-label">主题</div>
    ${groups.map(g => `
      <div class="ap-group">
        <span class="ap-group-name">${esc(g)}</span>
        <div class="ap-dots">
          ${THEMES.filter(t => t.group === g).map(t => `
            <button class="ap-dot${cur === t.id ? ' on' : ''}" data-theme-id="${esc(t.id)}"
              title="${esc(t.name)}" aria-label="${esc(t.name)}"
              style="--swatch:${esc(t.color)}"></button>`).join('')}
        </div>
      </div>`).join('')}
    <div class="ap-hint">当前：<b id="apCurrent">${esc(nameOf(cur))}</b></div>`;

  document.body.appendChild(panel);
  panel.addEventListener('click', e => {
    const dot = e.target.closest('[data-theme-id]');
    if (!dot) return;
    applyTheme(dot.dataset.themeId);          // 内部会持久化并派发 wb:theme
    const curEl = panel.querySelector('#apCurrent');
    if (curEl) curEl.textContent = nameOf(dot.dataset.themeId);
    syncActive();
  });

  /* 贴在按钮上方；窗口太矮时面板自己滚动 */
  panel.style.left = Math.max(8, Math.round(r.left)) + 'px';
  panel.style.bottom = (window.innerHeight - Math.round(r.top) + 6) + 'px';
  syncActive();
}

function close() {
  if (panel) { panel.remove(); panel = null; }
}

function syncActive() {
  if (!panel) return;
  const cur = currentTheme();
  panel.querySelectorAll('.ap-dot').forEach(d => d.classList.toggle('on', d.dataset.themeId === cur));
}
