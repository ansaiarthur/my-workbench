/* 随手记 · 便签墙列数设置面板（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   toggleColumnPanel / closeColumnPanel：挂在墙按钮下方的小面板（不用 modal：要能边点边看效果，点别处关闭）；
   clampColumns：列数 4–7 收敛（纯函数）；setColumns：写设置 + 只重绘 body 与面板（不重建外壳）。 */
import { $, $$ } from '../../lib/ui.js';
import { notesSettings } from './settings.js';
import { view, ns } from './noteState.js';
import { renderBody } from './noteList.js';

/* ── 列数设置面板（用户要求 1） ──
   定位：挂在墙按钮下方。不用 modal，因为要求「在按钮下方弹出一个小窗口」，
   而且要能边点边看效果。点别处关闭。 */
export function toggleColumnPanel(anchor) {
  if (ns.colPanelOpen) { closeColumnPanel(); return; }
  ns.colPanelOpen = true;
  const r = anchor.getBoundingClientRect();
  const wrap = document.createElement('div');
  wrap.className = 'col-panel';
  wrap.id = 'colPanel';
  wrap.innerHTML = `
    <div class="col-panel-title">便签墙列数</div>
    <div class="col-panel-grid">
      ${[4, 5, 6, 7].map(n => `<button class="col-opt ${view.columns === n ? 'on' : ''}" data-act="notes-cols" data-v="${n}">
        <span class="col-opt-preview" style="--p:${n}">${'<i></i>'.repeat(n)}</span>
        <span class="col-opt-num">${n} 列</span>
      </button>`).join('')}
    </div>`;
  document.body.appendChild(wrap);
  /* 面板挂在 body 上（要贴按钮下方、不能被 .notes-page 的 overflow 裁掉），
     所以它的点击不会冒泡到 root 上的 onClick —— 必须单独绑。
     这是本轮踩到的真 bug：面板显示正常但点列数完全没反应。 */
  wrap.addEventListener('click', ev => {
    const b = ev.target.closest('[data-act="notes-cols"]');
    if (b) setColumns(+b.dataset.v);
  });
  /* 贴按钮下方右对齐；靠近右边缘时向左展开，避免溢出屏幕 */
  const w = 210;
  const left = Math.min(window.innerWidth - w - 12, Math.max(12, r.right - w));
  wrap.style.left = left + 'px';
  wrap.style.top = (r.bottom + 6) + 'px';

  /* 点别处关闭。用 setTimeout 避开当前这次点击 */
  setTimeout(() => {
    const off = ev => {
      if (!wrap.contains(ev.target) && !anchor.contains(ev.target)) {
        closeColumnPanel();
        document.removeEventListener('click', off, true);
      }
    };
    document.addEventListener('click', off, true);
    wrap.__off = off;
  }, 0);
}

export function closeColumnPanel() {
  const w = $('#colPanel');
  if (w) { if (w.__off) document.removeEventListener('click', w.__off, true); w.remove(); }
  ns.colPanelOpen = false;
}

export function clampColumns(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 4;
  return Math.min(7, Math.max(4, Math.round(v)));
}

export function setColumns(n) {
  view.columns = clampColumns(n);
  notesSettings.save({ wallColumns: view.columns });
  /* 只重绘 body 与面板，不 render() 整个外壳 —— 否则面板自己会被销毁，
     用户点第二列时面板闪一下就没了，体验很差。 */
  renderBody();
  $$('#colPanel .col-opt').forEach(b => b.classList.toggle('on', +b.dataset.v === view.columns));
}
