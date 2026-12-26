/* 首页：模块汇总 + 「今天的学习」入口（阶段 5）
   ────────────────────────────────────────────────────────────────
   首页不 import 任何模块的 store，只通过注册表的 loadData() 调各模块的
   data.summary()（只读投影）与图书馆的 data.todayLearning()。
   这样新增模块时首页**零改动**。

   失败隔离：Promise.allSettled，一个模块读失败只在它自己的卡片显示「—」，
   其余卡片照常显示；绝不让首页整体白屏。
   阶段 5：首屏先给一个明确行动（开始今天的回忆 / 继续上次阅读）——今天的学习区
   只用只读投影，不把首页变成数据仪表盘；点击后用一次性 sessionStorage 意图跳图书馆。 */
import { esc } from '../../lib/ui.js';
import { modules } from '../../shell/registry.js';
import { setLibraryIntent } from '../../lib/libraryIntent.js';

let rootEl = null;
let lastToday = null;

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

/* ---------- 阶段 5 · 今天的学习 ---------- */

function todayHTML(t) {
  if (!t) return '';
  const due = Number(t.dueCount) || 0;
  const s = Array.isArray(t.suggestions) ? t.suggestions : [];
  const lr = t.lastRead;
  const pq = t.pendingQuestion;
  const rec = t.recent || {};
  const progress = Math.round((Number(lr?.progress) || 0) * 100);
  const list = s.length
    ? `<ol class="home-today-list">${s.map(x => `<li class="home-today-item">
          <span class="home-today-q">${esc(x.question || '')}</span>
          <span class="home-today-meta">${esc(x.chapterTitle || '')}${x.bookTitle ? ' · 《' + esc(x.bookTitle) + '》' : ''}${x.overdueDays > 0 ? ' · 已逾期 ' + x.overdueDays + ' 天' : ''}${x.importance ? ' · ★ 重点' : ''}</span>
        </li>`).join('')}</ol>`
    : `<div class="home-today-empty">今天没有到期的知识点。可以继续上次阅读，或者读一章新的内容。</div>`;
  return `<section class="home-today" id="homeToday" aria-label="今天的学习">
    <div class="home-today-main">
      <div class="home-today-kicker">今天的学习</div>
      <h3 class="home-today-title">${due > 0 ? `今天有 ${due} 个到期回忆` : '今天没有到期的回忆'}</h3>
      <p class="home-today-sub">${due > 0
        ? `建议先完成 ${t.focusCount} 个重点（每日目标 ${t.dailyGoal} 个，可在「图书馆 → 设置 → 复习与记忆」调整）。剩下的留在后续队列。`
        : '读完章节后可以生成卡片，或者继续上次阅读。'}</p>
      ${list}
    </div>
    <div class="home-today-side">
      ${due > 0 ? '<button class="btn primary" data-act="home-start-review">开始今天的回忆</button>' : ''}
      ${lr ? '<button class="btn" data-act="home-continue">继续上次阅读</button>' : ''}
      ${due > 0 ? '<button class="btn sm" data-act="home-open-review">去复习页</button>' : ''}
      ${lr ? `<div class="home-today-last">上次读到：《${esc(lr.title)}》 ${progress}%</div>` : ''}
      ${pq ? `<div class="home-today-pending">待理解：${esc(pq.question)}${pq.chapterTitle ? ' · ' + esc(pq.chapterTitle) : ''}</div>` : ''}
      ${rec.reviewed7d ? `<div class="home-today-recent">近 7 天复习 ${rec.reviewed7d} 次 · 成功 ${rec.success7d} 次</div>` : ''}
      ${rec.understoodToday ? `<div class="home-today-recent">今天真正理解了：${esc(rec.understoodToday)}</div>` : ''}
    </div>
  </section>`;
}

function onHomeClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !rootEl || !rootEl.contains(el)) return;
  const act = el.dataset.act;
  if (act === 'home-start-review') { setLibraryIntent({ type: 'today-review' }); location.hash = '#/library'; }
  else if (act === 'home-open-review') { setLibraryIntent({ type: 'review' }); location.hash = '#/library'; }
  else if (act === 'home-continue') {
    const id = lastToday?.lastRead?.id;
    if (id) { setLibraryIntent({ type: 'open-book', bookId: id }); location.hash = '#/library'; }
  }
}

export function mount(root) {
  rootEl = root;
  lastToday = null;
  const entries = modules().filter(e => typeof e.loadData === 'function');
  root.innerHTML = `
    <div class="home-page">
      <div class="home-hero">
        <h2 class="home-hero-title">我的工作台</h2>
        <p class="home-hero-sub">所有模块的数据都存在本机，彼此独立。这里只做只读汇总，不读取明细。</p>
      </div>
      <div id="homeTodayBox"></div>
      <div class="home-cards" id="homeCards">${entries.map(skeletonCard).join('')}</div>
    </div>`;
  root.onclick = onHomeClick;
  void loadCards(root, entries);
  void loadToday(root, entries);
}

async function loadToday(root, entries) {
  const libEntry = entries.find(e => e.manifest.key === 'library');
  if (!libEntry) return;
  try {
    const mod = await libEntry.loadData();
    if (typeof mod?.data?.todayLearning !== 'function') return;
    const t = await mod.data.todayLearning();
    if (!root.isConnected) return;
    const box = root.querySelector('#homeTodayBox');
    if (!box) return;
    lastToday = t;
    box.innerHTML = todayHTML(t);
  } catch (e) {
    /* 今天的学习区是增强：读不到就留空，不影响下面的模块汇总卡 */
    console.warn('今天的学习读取失败：', e && e.message ? e.message : e);
  }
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

export function unmount() {
  if (rootEl) rootEl.onclick = null;
  rootEl = null;
  lastToday = null;
}
