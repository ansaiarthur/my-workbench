/* 首页：模块汇总
   ────────────────────────────────────────────────────────────────
   首页不 import 任何模块的 store，只通过注册表的 loadData() 调各模块的
   data.summary()（只读投影）。这样新增模块时首页**零改动**。

   失败隔离：Promise.allSettled，一个模块读失败只在它自己的卡片显示「—」，
   其余卡片照常显示；绝不让首页整体白屏。 */
import { esc } from '../../lib/ui.js';
import { modules } from '../../shell/registry.js';

function relTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 0) return '刚刚';
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const days = Math.floor(hour / 24);
  if (days < 30) return `${days} 天前`;
  return '一个月前';
}

function skeletonCard() {
  return `<div class="home-card is-loading">
    <div class="home-card-head"><span class="home-card-title">正在读取…</span></div>
    <div class="home-card-metric"><b>—</b></div>
  </div>`;
}

function cardHTML(m, s) {
  const p = s?.primary || {};
  return `<a class="home-card" href="#/${esc(m.key)}">
    <div class="home-card-head">
      <span class="home-card-title">${esc(m.title)}</span>
      <span class="home-card-sub">${esc(m.sub || '')}</span>
    </div>
    <div class="home-card-metric"><b>${esc(String(p.value ?? '—'))}</b><span>${esc(p.label || '')}</span></div>
    <div class="home-card-secondary">${esc(s?.secondary || '')}</div>
    ${s?.updatedAt ? `<div class="home-card-time" title="${esc(String(s.updatedAt))}">更新于 ${esc(relTime(s.updatedAt))}</div>` : ''}
  </a>`;
}

function errorCard(m) {
  return `<a class="home-card is-error" href="#/${esc(m.key)}">
    <div class="home-card-head"><span class="home-card-title">${esc(m.title)}</span></div>
    <div class="home-card-metric"><b>—</b><span>读取失败</span></div>
    <div class="home-card-secondary">这个模块暂时读不到数据，其它模块不受影响</div>
  </a>`;
}

export function mount(root) {
  const entries = modules().filter(e => typeof e.loadData === 'function');
  root.innerHTML = `
    <div class="home-page">
      <div class="home-hero">
        <h2 class="home-hero-title">我的工作台</h2>
        <p class="home-hero-sub">所有模块的数据都存在本机，彼此独立。这里只做只读汇总，不读取明细。</p>
      </div>
      <div class="home-cards" id="homeCards">${entries.map(skeletonCard).join('')}</div>
    </div>`;
  void loadCards(root, entries);
}

async function loadCards(root, entries) {
  const results = await Promise.allSettled(entries.map(async entry => {
    const mod = await entry.loadData();
    if (!mod?.data || typeof mod.data.summary !== 'function') {
      throw new Error('模块缺少 data.summary()');
    }
    return await mod.data.summary();
  }));
  /* 异步读取期间用户可能已经切走 */
  if (!root.isConnected) return;
  const box = root.querySelector('#homeCards');
  if (!box) return;
  box.innerHTML = results.map((r, i) => {
    const m = entries[i].manifest;
    return r.status === 'fulfilled' ? cardHTML(m, r.value) : errorCard(m);
  }).join('');
}

export function unmount() {}
