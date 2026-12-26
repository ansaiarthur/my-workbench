/* 左下角「外观设置」面板
   ────────────────────────────────────────────────────────────────
   全局外观只在这里设置：主题色板（16 套按组排列）。
   为什么从顶栏挪走：顶栏属于每个模块的上下文，主题是全局能力；
   放在侧栏最底部既不打扰，也和参考软件的交互一致。

   面板挂在 body 上（absolute/fixed），因为 sidebar 是 flex + overflow 容器，
   面板留在里面会被裁掉。点面板外或按 Esc 关闭。 */
import { $, esc, modal, closeModal, confirmBox, toast } from '../lib/ui.js';
import { THEMES, THEME_GROUP_TAGS, applyTheme, currentTheme } from '../lib/theme.js';
import { inspectLegacy, releaseLegacy } from '../lib/legacyCleanup.js';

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
  /* 桌面版没有浏览器 origin 的旧 IndexedDB，这个清理入口对桌面用户无意义且可能误触发大备份：
     只在浏览器版显示（用户 2026-12-17 决定：仅桌面隐藏）。 */
  const isDesktop = !!window.wbDesktop?.isDesktop;
  const groups = [...new Set(THEMES.map(t => t.group))];
  const cur = currentTheme();

  panel = document.createElement('div');
  panel.className = 'appearance-panel';
  panel.id = 'appearancePanel';
  panel.innerHTML = `
    <div class="ap-title">外观设置</div>
    <div class="ap-label">主题</div>
    <div class="ap-preview" id="apPreview" aria-hidden="true">
      <span class="ap-preview-k">阅读预览</span>
      <p class="ap-preview-p">把注意力留给文本。</p>
    </div>
    ${groups.map(g => `
      <div class="ap-group">
        <span class="ap-group-name">${esc(g)} <em class="ap-group-tag">${esc(THEME_GROUP_TAGS[g] || '')}</em></span>
        <div class="ap-dots">
          ${THEMES.filter(t => t.group === g).map(t => `
            <button class="ap-dot${cur === t.id ? ' on' : ''}" data-theme-id="${esc(t.id)}"
              title="${esc(t.name)} · ${esc(THEME_GROUP_TAGS[t.group] || '')}" aria-label="${esc(t.name)}"
              style="--swatch:${esc(t.color)}"></button>`).join('')}
        </div>
      </div>`).join('')}
    <div class="ap-hint">当前：<b id="apCurrent">${esc(nameOf(cur))}</b></div>
    ${isDesktop ? '' : `<div style="height:1px;background:var(--border);margin:10px 0 8px"></div>
    <button class="btn sm wide" id="apLegacy" style="width:100%">释放旧数据…</button>
    <div class="ap-hint" style="margin-top:6px">数据已存到本地服务目录；这里清理浏览器里的旧副本。</div>`}`;

  document.body.appendChild(panel);
  /* 阶段 8：迷你阅读预览 + 悬停色板先看（bg / ink 来自 theme.js，与 main.css 同值） */
  const preview = panel.querySelector('#apPreview');
  const setPreview = id => {
    const t = THEMES.find(x => x.id === id) || THEMES[0];
    if (!preview) return;
    preview.style.background = t.bg;
    preview.style.color = t.ink;
    preview.style.borderColor = t.color;
    preview.style.setProperty('--ap-accent', t.color);
  };
  setPreview(cur);
  panel.addEventListener('mouseover', e => {
    const dot = e.target.closest('[data-theme-id]');
    if (dot) setPreview(dot.dataset.themeId);
  });
  panel.addEventListener('mouseout', e => {
    if (e.target.closest?.('[data-theme-id]')) setPreview(currentTheme());
  });
  panel.addEventListener('click', e => {
    const dot = e.target.closest('[data-theme-id]');
    if (!dot) return;
    applyTheme(dot.dataset.themeId);          // 内部会持久化并派发 wb:theme
    setPreview(dot.dataset.themeId);
    const curEl = panel.querySelector('#apCurrent');
    if (curEl) curEl.textContent = nameOf(dot.dataset.themeId);
    syncActive();
  });
  const legacyBtn = panel.querySelector('#apLegacy');
  if (legacyBtn) legacyBtn.addEventListener('click', () => { close(); void openLegacyDialog(); });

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

/* 释放旧数据面板。
   流程刻意做重：先展示每个旧库的条数与「服务端是否覆盖」，再要求二次确认，
   执行时先打备份。删的是不可恢复的数据，不能做成一个「点一下就没了」的按钮。 */
async function openLegacyDialog() {
  let info;
  try { info = await inspectLegacy(); }
  catch (e) { toast('检查旧数据失败：' + (e.message || e), 'warn'); return; }

  const rows = info.dbs.length
    ? info.dbs.map(d => `<div style="display:flex;justify-content:space-between;gap:12px;padding:3px 0">
        <span>${esc(d.label)} · <span class="hint">${esc(d.name)}</span></span><b>${d.total} 条</b></div>`).join('')
    : '<div class="hint">没有发现旧数据库</div>';
  const keys = info.keys.length
    ? `<div class="hint" style="margin-top:8px">遗留设置 key：${info.keys.map(esc).join('、')}</div>` : '';

  modal('释放旧数据', `
    <div style="font-size:13px;line-height:1.8">
      <div>浏览器里还留着迁移前的本地副本：</div>
      <div style="margin:8px 0;padding:8px 10px;border:1px solid var(--border);border-radius:6px">${rows}</div>
      ${keys}
      <div class="hint" style="margin-top:10px">${esc(info.safe
        ? '服务端数据完整，可以释放。释放前会自动备份到 data/backups/。'
        : info.reason)}</div>
    </div>`,
    `<button class="btn sm" data-act="close-modal">关闭</button>
     <button class="btn sm danger" data-act="legacy-release" ${info.safe ? '' : 'disabled'}>先备份并释放</button>`);

  const mask = document.querySelector('.modal-mask');
  mask.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act !== 'legacy-release') return;
    const yes = await confirmBox('确认释放',
      '将删除浏览器里的三个旧数据库与遗留设置 key，删除后无法恢复。会先自动备份到 data/backups/。确定继续？');
    if (!yes) return;
    try {
      const r = await releaseLegacy();
      const blocked = r.deleted.filter(d => !d.ok).map(d => d.name);
      if (blocked.length) toast(`部分数据库被占用，请刷新页面后再试：${blocked.join('、')}`, 'warn');
      else toast(`旧数据已释放，备份：${r.backup}`, 'ok');
      closeModal();
    } catch (err) {
      toast('释放失败：' + (err.message || err), 'warn');
    }
  });
}
