/* 图书馆模块入口：模块内五个 Tab（书库 / 复习 / 统计 / 技能 / 设置）+ 阅读器 + 全库搜索 */
import { $, esc, modal, closeModal, toast } from '../../lib/ui.js';
import { state, bus, data } from './state.js';
import { mountShelf, importFiles, ensureDemoBook } from './shelf.js';
import { enterReader, leaveReader } from './reader.js';
import { mountStats } from './stats.js';
import { mountReview, requestReviewAutoStart } from './review.js';
import { mountSkills, mountSettings, ensureSkills } from './ai.js';
import { search } from './search.js';
import { setCrossSearch } from '../../lib/crossSearch.js';
import manifest from './manifest.js';
import { ensureStyles } from '../../shell/styles.js';
import { takeLibraryIntent } from '../../lib/libraryIntent.js';

export const meta = { key: 'library', title: '图书馆', sub: '本地书库 · AI 可对话' };
const TABS = [['shelf', '书库'], ['review', '复习'], ['stats', '统计'], ['skills', '技能'], ['settings', '设置']];
/* 阶段 9：5 个 Tab 的专属 CSS（manifest.tabStyles 声明）。redraw 前按 Tab await 对应文件，
   加载完才写 DOM —— 与模块级 styles（library.css / library-ui.css，由 registry.loadModule 加载）一起，
   保证渲染时样式已经到位，不会出现「先裸 HTML、后样式到位」的闪烁。 */
const TAB_STYLES = manifest.tabStyles || {};
let gTimer = null, viewRoot = null;
/* 模块级监听的解绑函数。空数组表示尚未绑定；mount 可被反复调用（探针），
   所以绑定要幂等，unmount 后置空以便下次重绑。 */
let offBus = [];

function bindGlobalHandlers() {
  if (offBus.length) return;
  const onSearch = () => openGlobalSearch();
  offBus = [
    bus.on('open-book', id => { void enterReader(viewRoot, id); }),
    bus.on('goto-shelf', () => { state.screen = 'shelf'; void redraw(viewRoot); }),
    bus.on('annotations-changed', () => { if (state.screen !== 'reader') void redraw(viewRoot); }),
    bus.on('skills-changed', () => void redraw(viewRoot)),
    () => window.removeEventListener('wb:global-search', onSearch)
  ];
  window.addEventListener('wb:global-search', onSearch);
}

export function mount(root) {
  viewRoot = root;   // bus 回调不能写死 #view：挂载根可能叫别的 id（探针/未来嵌壳）
  bindGlobalHandlers();
  ensureSkills();
  ensureDemoBook();
  /* 阶段 5：首页「开始今天的回忆 / 继续上次阅读」的一次性意图（sessionStorage，用完即删） */
  const intent = takeLibraryIntent();
  if (intent && intent.type === 'open-book' && intent.bookId) { void enterReader(root, intent.bookId); return; }
  if (intent && (intent.type === 'today-review' || intent.type === 'review-book')) {
    state.screen = 'review';
    requestReviewAutoStart({ bookId: intent.type === 'review-book' ? (intent.bookId || null) : null });
  } else if (intent && intent.type === 'review') {
    state.screen = 'review';
  }
  if (state.screen === 'reader' && state.bookId) { void enterReader(root, state.bookId); return; }
  void redraw(root);
}

/* 模块契约：壳切走时调用。
   阅读器必须关掉 foliate 的视图（它持有 iframe / 观察器），
   否则切走再切回来会多一份实例。 */
export function unmount() {
  for (const off of offBus) { try { off(); } catch {} }
  offBus = [];
  clearTimeout(gTimer);
  if (state.screen === 'reader') { try { leaveReader(); } catch {} }
  viewRoot = null;
}

/* 阶段 9 起 redraw 是 async：先 await 当前 Tab 的专属 CSS，再写 DOM。
   drawToken 防乱序（连点两个 Tab：只有最后一次生效）；await 期间若已卸载 / 已进阅读器，也要放弃。 */
let drawToken = 0;
async function redraw(root) {
  if (!root) return;
  state.screen = state.screen === 'reader' ? 'shelf' : state.screen;
  const screen = state.screen;
  const token = ++drawToken;
  await ensureStyles(TAB_STYLES[screen] || []);
  if (token !== drawToken || viewRoot !== root || state.screen !== screen) return;
  root.className = 'view lib-view';
  root.innerHTML = `<div class="tabbar" id="libTabs">${TABS.map(([k, n]) =>
    `<div class="tab ${screen === k ? 'on' : ''}" data-tab="${k}">${n}</div>`).join('')}</div><div id="libBody" class="lib-page lib-page-${screen}"></div>`;
  const body = $('#libBody');
  if (screen === 'shelf') mountShelf(body);
  else if (screen === 'review') mountReview(body);
  else if (screen === 'stats') mountStats(body);
  else if (screen === 'skills') mountSkills(body);
  else if (screen === 'settings') mountSettings(body);
  $('#libTabs').onclick = e => {
    const t = e.target.closest('[data-tab]'); if (!t) return;
    state.screen = t.dataset.tab;
    void redraw(root);
  };
}

function openGlobalSearch() {
  const body = modal('全库搜索', `
    <label class="field"><span>搜索所有书的正文（导入时已建立本地索引）</span>
      <input id="gSearch" placeholder="输入关键词，如：重读、注意力"></label>
    <div id="gResults" style="max-height:46vh;overflow-y:auto"></div>
    <div class="gsearch-jump" id="gsearchJump">
      <span class="hint">跨模块快捷跳转（只传关键词，各模块数据仍各自独立）：</span>
      <button class="btn sm" data-jump="notes">在随手记中搜索</button>
      <button class="btn sm" data-jump="tasks">在任务中搜索</button>
    </div>`);
  const mask = body.closest('.modal-mask');
  const results = $('#gResults');
  const run = async q => {
    const jumpLabel = { notes: '随手记', tasks: '任务' };
    document.querySelectorAll('#gsearchJump [data-jump]').forEach(b => {
      const label = jumpLabel[b.dataset.jump] || b.dataset.jump;
      b.textContent = q.trim() ? `在${label}中搜索「${q.trim().slice(0, 16)}」` : `在${label}中搜索`;
    });
    if (!q.trim()) { results.innerHTML = '<div class="empty">输入关键词开始搜索</div>'; return; }
    results.innerHTML = '<div class="empty"><span class="spin"></span> 检索中…</div>';
    const rows = await search(q, 'all');
    results.innerHTML = rows.length
      ? rows.slice(0, 30).map(r => `<div class="sr-item" data-href="${esc(r.href)}" data-book="${esc(r.bookId)}">
          <div class="c">《${esc(r.bookTitle)}》 · ${esc(r.chapter)}</div>
          <div>${esc(r.excerpt)}</div></div>`).join('')
      : '<div class="empty">没有找到相关内容</div>';
  };
  body.addEventListener('input', e => {
    if (e.target.id !== 'gSearch') return;
    clearTimeout(gTimer);
    gTimer = setTimeout(() => run(e.target.value), 220);
  });
  mask.addEventListener('click', async e => {
    const jump = e.target.closest('[data-jump]');
    if (jump) {
      const q = ($('#gSearch')?.value || '').trim();
      if (!q) { toast('先输入关键词，再跳去别的模块搜索', 'warn'); return; }
      setCrossSearch(jump.dataset.jump, q);
      closeModal();
      location.hash = '#/' + jump.dataset.jump;
      return;
    }
    const item = e.target.closest('[data-book]'); if (!item) return;
    closeModal();
    const root = document.querySelector('#view') || document.querySelector('.view');
    /* 同一本书就不用重新打开（重开会丢掉当前位置，也白白重建阅读器） */
    let ok = true;
    if (item.dataset.book !== state.bookId) ok = await enterReader(root, item.dataset.book);
    if (ok) { try { await state.view.goTo(item.dataset.href); } catch { toast('已打开书籍，但定位失败', 'warn'); } }
  });
  setTimeout(() => $('#gSearch')?.focus(), 30);
}

export { importFiles };
