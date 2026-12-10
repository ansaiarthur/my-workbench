/* 书库：批量导入、元数据解析、哈希去重、网格 / 列表、筛选排序、书籍管理 */
import { makeBook } from '../../foliate/view.js';
import { fileSource } from '../../lib/fileSource.js';
import { $, esc, toast, modal, closeModal, setModalFoot, confirmBox, promptBox, uid, fmtTime, fmtSize, today } from '../../lib/ui.js';
import { state, bus, data } from './state.js';
import { buildIndex } from './search.js';

let rootEl = null;
/* 搜索框重绘防抖：旧实现每输入一个字符就整块重绘，输入节点被替换、焦点掉到 body。
   现在只更新 state，200ms 后统一重绘，并在重绘后恢复焦点与选区；IME 组字期间不重绘。 */
let searchTimer = null;
let composing = false;
/* 文件夹浮窗：记录当前浮窗、外部点击/ESC 监听，以及异步打开时的竞态序号。 */
let folderPop = null;
let folderPopCleanup = null;
let folderPopSeq = 0;
const fmt = x => !x ? '' : (typeof x === 'string' ? x : (typeof x === 'object' ? String(x[Object.keys(x)[0]] ?? '') : String(x)));
const fmtA = x => Array.isArray(x) ? x.map(fmt).filter(Boolean).join(' / ') : fmt(x);
const statusText = b => b.status === 'done' ? '已读完' : b.status === 'reading' ? '在读' : '未读';

function scheduleSearchRender(delay = 200) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    if (composing) return;   // 组字结束时会再排一次
    render();
  }, delay);
}

export function mountShelf(root) {
  if (rootEl !== root) {
    composing = false;
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  rootEl = root;
  render();
}

function blankBook(file, hash, title, author) {
  return {
    id: uid(), hash, title, author, publisher: '', published: '', language: '', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '',
    chapters: 0, words: 0, indexed: false
  };
}

/* 先入库让用户立刻看到书，元数据 / 封面 / 全文索引在后台补：大书导入期间界面不阻塞 */
async function enrich(rec, file, quiet) {
  try {
    const b = await makeBook(file);
    const m = b.metadata || {};
    const ident = m.identifier || m.isbn || '';
    rec.isbn = typeof ident === 'object' ? String(ident.value || ident.ISBN || '') : String(ident);
    rec.publisher = fmt(m.publisher) || '';
    rec.published = fmt(m.published || m.date) || '';
    rec.language = fmt(m.language) || '';
    rec.chapters = b.sections?.length || 0;
    if (fmt(m.title)) rec.title = fmt(m.title);
    if (fmtA(m.author)) rec.author = fmtA(m.author);
    try {
      rec.cover = await Promise.race([
        Promise.resolve(b.getCover?.()),
        new Promise(ok => setTimeout(() => ok(null), 1200))
      ]) || null;
    } catch {}
    await data.saveBook(rec); render();
    const r = await buildIndex(rec.id, file, p => {
      const el = document.querySelector(`[data-idx="${rec.id}"]`);
      if (el && !p.finished) el.textContent = `建索引中 ${p.done}/${p.total}`;
    }, b);
    rec.words = r.words; rec.chapters = r.chapters; rec.indexed = true;
    await data.saveBook(rec); render();
    if (!quiet) toast(`《${rec.title}》已建好全文索引（${r.chunks.length} 块）`, 'ok');
  } catch (e) { console.warn('补全书籍信息失败', e); }
}

export async function ensureDemoBook() {
  const books = await data.books();
  if (books.length) return;
  try {
    const res = await fetch('/demo-book.epub');
    if (!res.ok) throw new Error('http ' + res.status);
    const file = new File([await res.blob()], '深读练习册.epub', { type: 'application/epub+zip' });
    /* 哈希必须与手动导入同一套（真实文件哈希），否则用户手动导入示例书无法去重 */
    const hash = await fileSource.hash(file);
    /* 拉取+哈希耗时后再查一次：all() 超时返回空列表的竞态下，避免重复入库 */
    const dup = (await data.books()).find(b => b.hash === hash);
    if (dup) return;
    const rec = blankBook(file, hash, '深读练习册', '工作台示例');
    await data.saveBook(rec);
    render();
    enrich(rec, file, true);
  } catch (e) {
    console.warn('示例书载入失败', e);
    toast('示例书未自动载入，可点「导入 EPUB」', 'warn');
  }
}

export async function importFiles(files, quiet = false) {
  const list = Array.from(files || []).filter(f => /\.epub$/i.test(f.name));
  if (!list.length) { toast('目前只支持 EPUB 格式', 'warn'); return; }
  let added = 0;
  for (const file of list) {
    try {
      const hash = await fileSource.hash(file);
      const dup = (await data.books()).find(b => b.hash === hash);
      if (dup) { toast(`《${dup.title}》已在书库，跳过重复导入`, 'warn'); continue; }
      const rec = blankBook(file, hash, file.name.replace(/\.epub$/i, '') || '未命名', '未知作者');
      await data.saveBook(rec);
      added++;
      render();
      enrich(rec, file, quiet);
    } catch (e) {
      console.error(e);
      toast(`《${file.name}》导入失败：${e.message || e}`, 'warn');
    }
  }
  if (added && !quiet) toast(`已导入 ${added} 本`, 'ok');
}

function coverHTML(b, small = false) {
  const url = b.cover instanceof Blob ? URL.createObjectURL(b.cover) : (typeof b.cover === 'string' ? b.cover : '');
  const inner = url ? `<img src="${esc(url)}" alt="">` : '';
  const style = `background:linear-gradient(135deg, var(--accent), var(--accent-hover));color:var(--on-accent)`;
  if (small) return `<div class="rc" style="${style}">${inner || esc((b.title || '书').slice(0, 4))}</div>`;
  return `<div class="book-cover" style="${style}">
    ${inner}
    ${url ? '' : `<div class="bt">${esc((b.title || '未命名').slice(0, 14))}</div><div class="ba">${esc((b.author || '').slice(0, 16))}</div>`}
    ${b.fav ? '<span style="position:absolute;top:8px;left:8px;font-size:13px">★</span>' : ''}
  </div>`;
}
function bookOps(b) {
  return `<button class="btn sm book-del" data-act="book-menu" data-id="${esc(b.id)}" title="更多操作">···</button>`;
}
/* ---------- 分组（文件夹） ----------
   用 book.group 作为组名，不另建「分组表」：一本书只属于一个组，
   group 已经是字符串字段且已同步到服务端，再维护一份组清单只会多一个需要同步的数据源。
   重命名 = 批量改组内书的 group；解散 = 把组内书的 group 清空。 */

function collectGroups(books) {
  const map = new Map();
  for (const b of books) {
    const g = String(b.group || '').trim();
    if (!g) continue;
    if (!map.has(g)) map.set(g, []);
    map.get(g).push(b);
  }
  return map;
}

async function setGroup(ids, group) {
  for (const id of ids) {
    const b = await data.book(id);
    if (!b) continue;
    b.group = group;
    await data.saveBook(b);
  }
}

function folderCardHTML(name, books) {
  /* 文件夹封面用书库内最多 4 本真实封面拼贴，让用户不打开就知道里面大概有什么。
     书籍数量超过 4 时在右下角显示 +N，避免把 20 本全塞进一张卡片。 */
  const preview = books.slice(0, 4);
  const extra = Math.max(0, books.length - preview.length);
  return `<div class="folder-card" data-act="open-group" data-group="${esc(name)}" data-drop-group="${esc(name)}"
      role="button" tabindex="0" aria-haspopup="dialog" aria-label="打开分组 ${esc(name)}，共 ${books.length} 本">
    <button class="btn sm book-del" data-act="folder-menu" data-group="${esc(name)}" title="分组操作">···</button>
    <div class="folder-stack">
      <div class="folder-back f2"></div>
      <div class="folder-back f1"></div>
      <div class="folder-covers" data-count="${preview.length}">
        ${preview.map(b => `<div class="folder-mini">${coverHTML(b, true)}</div>`).join('')}
      </div>
      ${extra ? `<span class="folder-more">+${extra}</span>` : ''}
    </div>
    <div class="folder-info">
      <div class="book-name" title="${esc(name)}">${esc(name)}</div>
      <div class="book-meta">${books.length} 本</div>
    </div>
  </div>`;
}

function folderRowHTML(name, books) {
  return `<div class="book-row folder-row" data-act="open-group" data-group="${esc(name)}" data-drop-group="${esc(name)}">
    <div class="rc folder-ico">▤</div>
    <div class="ri"><div class="rt">${esc(name)}</div><div class="rm">分组 · ${books.length} 本</div></div>
    <button class="btn sm book-del" data-act="folder-menu" data-group="${esc(name)}" title="分组操作">···</button>
  </div>`;
}

function bookCardHTML(b) {
  return `<div class="book" data-act="book-open" data-id="${esc(b.id)}" draggable="true" data-drag-id="${esc(b.id)}">
    ${bookOps(b)}
    ${coverHTML(b)}
    <div class="book-info">
      <div class="book-name" title="${esc(b.title)}">${esc(b.title)}</div>
      <div class="book-meta">${esc(b.author)} · ${statusText(b)}${b.progress ? ' ' + Math.round(b.progress * 100) + '%' : ''}</div>
      <div class="mini-progress"><i style="width:${Math.round((b.progress || 0) * 100)}%"></i></div>
    </div>
    <div class="book-meta book-foot" data-idx="${esc(b.id)}">${b.indexed ? `${fmtSize(b.size)} · ${b.chapters} 章` : '建索引中…'}</div>
  </div>`;
}

function bookRowHTML(b) {
  return `<div class="book-row" data-act="book-open" data-id="${esc(b.id)}" draggable="true" data-drag-id="${esc(b.id)}">
    ${coverHTML(b, true)}
    <div class="ri"><div class="rt">${esc(b.title)}</div>
      <div class="rm">${esc(b.author)} · ${esc(statusText(b))} · ${b.chapters} 章 · ${fmtSize(b.size)}</div></div>
    <div class="rp"><div class="mini-progress"><i style="width:${Math.round((b.progress || 0) * 100)}%"></i></div>
      <div class="rm" style="text-align:right">${Math.round((b.progress || 0) * 100)}% · ${fmtTime(b.lastOpen)}</div></div>
    ${bookOps(b)}
  </div>`;
}

/* 拖拽落点处理。三种目标：
   · data-drop-group：拖到文件夹卡片上 → 加入该组
   · data-drag-id：拖到另一本书上 → 弹框起名，两本一起建组
   · data-drop-root：拖到面包屑「我的书库」上 → 移出分组 */
async function applyDrop(dragId, target) {
  if (target.dataset.dropGroup !== undefined) {
    await setGroup([dragId], target.dataset.dropGroup);
    toast(`已加入「${target.dataset.dropGroup}」`, 'ok');
    return;
  }
  if (target.dataset.dropRoot) {
    await setGroup([dragId], '');
    toast('已移出分组', 'ok');
    return;
  }
  const targetId = target.dataset.dragId;
  if (!targetId || targetId === dragId) return;
  const targetBook = await data.book(targetId);
  const name = await promptBox('新建分组', '给分组起个名字，两本书会一起放进去', targetBook?.title || '', '如：2026 书单');
  if (!name) return;
  await setGroup([dragId, targetId], name);
  toast(`已新建分组「${name}」`, 'ok');
}

async function folderMenu(group) {
  const books = (await data.books()).filter(b => String(b.group || '').trim() === group);
  modal(`分组：${group}`,
    `<div class="hint">共 ${books.length} 本书。重命名会同时更新组内所有书；解散不会删书，只是把它们放回书库根层。</div>`,
    `<button class="btn sm" data-act="close-modal">关闭</button>
     <button class="btn sm" data-act="group-rename">重命名</button>
     <button class="btn sm danger" data-act="group-delete">解散分组</button>`);
  const mask = document.querySelector('.modal-mask');
  mask.addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'group-rename') {
      const name = await promptBox('重命名分组', '新名称', group, '如：2026 书单');
      if (!name || name === group) return;
      await setGroup(books.map(b => b.id), name);
      toast(`已重命名为「${name}」`, 'ok');
      render();
    } else if (act === 'group-delete') {
      const yes = await confirmBox('解散分组', `确定解散「${group}」吗？组内 ${books.length} 本书会回到书库根层，不会被删除。`);
      if (!yes) return;
      await setGroup(books.map(b => b.id), '');
      toast('分组已解散', 'ok');
      render();
    }
  });
}

/* ---------- 文件夹浮窗 ----------
   点击文件夹不再切到「组内页面」，而是在文件夹卡片旁弹出浮窗：
   - 浮窗里直接列出组内书卡，书卡可拖拽；
   - 拖到浮窗底部「移出分组」区、书库空白处或另一个文件夹，都走现有 applyDrop 逻辑；
   - 这样不需要先进入一个页面才能把书取出来。 */
function closeFolderPop() {
  folderPopSeq++;
  if (folderPopCleanup) { folderPopCleanup(); folderPopCleanup = null; }
  if (folderPop) { folderPop.remove(); folderPop = null; }
  if (rootEl) rootEl.removeAttribute('data-drop-root');
}

function folderPopItemHTML(b) {
  const status = statusText(b);
  return `<div class="folder-pop-item" draggable="true" data-drag-id="${esc(b.id)}" data-act="book-open" data-id="${esc(b.id)}"
      title="点击打开《${esc(b.title)}》；拖动可移出分组">
    <div class="folder-pop-cover">${coverHTML(b, true)}</div>
    <div class="folder-pop-info">
      <div class="folder-pop-book">${esc(b.title)}</div>
      <div class="folder-pop-meta">${esc(b.author || '未知作者')} · ${status}${b.progress ? ' ' + Math.round(b.progress * 100) + '%' : ''}</div>
    </div>
    <span class="folder-pop-grip" aria-hidden="true">⠿</span>
  </div>`;
}

async function openFolderPop(name, anchor) {
  if (!rootEl || !anchor) return;
  closeFolderPop();
  const seq = folderPopSeq;
  const books = (await data.books())
    .filter(b => String(b.group || '').trim() === name)
    .sort((a, b) => (b.lastOpen || b.addedAt || 0) - (a.lastOpen || a.addedAt || 0));
  if (seq !== folderPopSeq || !rootEl) return;

  const pop = document.createElement('div');
  pop.className = 'folder-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', `分组 ${name}`);
  pop.innerHTML = `
    <div class="folder-pop-head">
      <div class="folder-pop-head-main">
        <div class="folder-pop-title" title="${esc(name)}">${esc(name)}</div>
        <div class="folder-pop-sub">${books.length} 本 · 拖动书卡可移出分组</div>
      </div>
      <button type="button" class="icon-btn folder-pop-close" data-act="folder-pop-close" title="关闭" aria-label="关闭">×</button>
    </div>
    <div class="folder-pop-list">${books.length ? books.map(folderPopItemHTML).join('') : '<div class="empty">这个分组暂时没有书</div>'}</div>
    <div class="folder-pop-drop" data-drop-root="1">拖到这里移出「${esc(name)}」</div>`;
  rootEl.appendChild(pop);
  folderPop = pop;
  rootEl.setAttribute('data-drop-root', '1');

  /* 浮窗宽度按视口收窄。优先放在文件夹卡片右侧（不遮挡顶部工具栏）；
     右侧放不下时退到左侧，再放不下就放到卡片下方/上方并夹在视口内。 */
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(380, window.innerWidth - 24);
  pop.style.width = `${width}px`;
  const popRect = pop.getBoundingClientRect();
  let left = rect.right + 12;
  let top = Math.min(rect.top, Math.max(12, window.innerHeight - popRect.height - 12));
  if (left + width > window.innerWidth - 12) {
    left = rect.left - width - 12;
    if (left < 12) {
      left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - width - 12));
      top = rect.bottom + 8;
      if (top + popRect.height > window.innerHeight - 12) top = Math.max(12, rect.top - popRect.height - 8);
    }
  }
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  const onDocPointer = e => {
    if (!folderPop) return;
    if (e.target.closest('.folder-pop') || e.target.closest('.folder-card') || e.target.closest('.folder-row')) return;
    closeFolderPop();
  };
  const onKey = e => { if (e.key === 'Escape') closeFolderPop(); };
  const view = rootEl.closest('.view');
  const onScroll = () => closeFolderPop();
  document.addEventListener('pointerdown', onDocPointer, true);
  document.addEventListener('keydown', onKey);
  view?.addEventListener('scroll', onScroll, { once: true, passive: true });
  folderPopCleanup = () => {
    document.removeEventListener('pointerdown', onDocPointer, true);
    document.removeEventListener('keydown', onKey);
    view?.removeEventListener('scroll', onScroll);
  };
}

async function render() {
  if (!rootEl) return;
  closeFolderPop();
  /* IME 组字期间绝不重绘：重绘会销毁正在组字的输入节点，中文输入直接中断 */
  if (composing) { scheduleSearchRender(); return; }
  const books = await data.books();
  const q = (state.shelfQuery || '').toLowerCase();
  const filter = state.shelfFilter || 'all';
  const view = state.shelfView || 'grid';
  const tag = state.shelfTag || '';
  const groups = collectGroups(books);
  /* 组被改名/解散后不要停在空文件夹里 */
  if (state.shelfGroup && !groups.has(state.shelfGroup)) state.shelfGroup = '';

  const matches = b => {
    if (filter === 'fav' && !b.fav) return false;
    if (['reading', 'unread', 'done'].includes(filter) && (b.status || 'unread') !== filter) return false;
    if (tag && !(b.tags || []).includes(tag)) return false;
    if (q && !(`${b.title} ${b.author} ${(b.tags || []).join(' ')}`.toLowerCase().includes(q))) return false;
    return true;
  };

  /* 搜索/筛选/标签激活时一律平铺：用户在找书，不该再被文件夹挡一层 */
  const searching = !!q || filter !== 'all' || !!tag;
  const inGroup = !searching && !!state.shelfGroup;
  let list = books.filter(matches);
  if (inGroup) list = list.filter(b => String(b.group || '').trim() === state.shelfGroup);
  list.sort((a, b) => (b.lastOpen || b.addedAt || 0) - (a.lastOpen || a.addedAt || 0));

  const recent = books.filter(b => b.status === 'reading').sort((a, b) => (b.lastOpen || 0) - (a.lastOpen || 0))[0];
  const ungrouped = books.filter(b => !String(b.group || '').trim());

  /* 标签条：按出现次数取前 10 个，够用又不至于占满一行 */
  const tagCount = new Map();
  for (const b of books) for (const t of (b.tags || [])) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const topTags = Array.from(tagCount.entries())
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, 10).map(x => x[0]);

  const shownBooks = searching ? list : inGroup ? list : ungrouped;
  const showFolders = !searching && !inGroup;
  const gridInner = [
    ...(showFolders ? Array.from(groups.entries()).map(([name, bs]) => folderCardHTML(name, bs)) : []),
    ...shownBooks.map(bookCardHTML)
  ].join('');
  const listInner = [
    ...(showFolders ? Array.from(groups.entries()).map(([name, bs]) => folderRowHTML(name, bs)) : []),
    ...shownBooks.map(bookRowHTML)
  ].join('');
  const isEmpty = (searching || inGroup) ? !list.length : (!groups.size && !ungrouped.length);

  /* 重绘前记住搜索框焦点与选区：innerHTML 整块替换会销毁输入节点（activeElement 掉到 body），
     重绘完成后必须把焦点和光标放回同一个位置，用户才能连续输入。 */
  const prevSearch = rootEl.querySelector('#shelfSearch');
  const searchFocused = !!prevSearch && document.activeElement === prevSearch;
  const selStart = searchFocused ? prevSearch.selectionStart : null;
  const selEnd = searchFocused ? prevSearch.selectionEnd : null;

  const filterPills = [['all', '全部'], ['reading', '在读'], ['unread', '未读'], ['done', '已读完'], ['fav', '收藏']]
    .map(([k, n]) => `<span class="pill shelf-filter-pill ${filter === k ? 'on' : ''}" data-act="filter" data-k="${k}">${n}</span>`).join('');
  const tagsHTML = topTags.length ? `<span class="shelf-tools-sep" aria-hidden="true"></span>
    <div class="shelf-tags"><span class="hint shelf-tags-label">标签</span>${topTags.map(t =>
      `<span class="pill tag ${tag === t ? 'on' : ''}" data-act="tag" data-t="${esc(t)}">#${esc(t)}</span>`).join('')}
      ${tag ? '<span class="pill" data-act="tag" data-t="">清除 ×</span>' : ''}</div>` : '';
  const heroHTML = recent && !searching && !inGroup ? `<div class="shelf-hero">
      ${coverHTML(recent, true)}
      <div class="shelf-hero-info">
        <div class="shelf-hero-kicker">继续阅读</div>
        <div class="shelf-hero-title" title="${esc(recent.title)}">${esc(recent.title)}</div>
        <div class="shelf-hero-meta">${esc(recent.author)} · 已读 ${Math.round((recent.progress || 0) * 100)}% · ${fmtTime(recent.lastOpen)}</div>
        <div class="mini-progress"><i style="width:${Math.round((recent.progress || 0) * 100)}%"></i></div>
      </div>
      <button class="btn primary sm shelf-hero-go" data-act="book-open" data-id="${esc(recent.id)}">继续读</button>
    </div>` : '';

  rootEl.innerHTML = `
    ${heroHTML}
    <div class="shelf-tools">
      <div class="shelf-tools-main">
        <button class="btn primary sm" data-act="import">导入 EPUB</button>
        <input id="shelfSearch" class="inp shelf-search" type="text" autocomplete="off" spellcheck="false" placeholder="搜索书名 / 作者 / 标签" value="${esc(state.shelfQuery || '')}">
        <div class="shelf-view-switch" role="group" aria-label="视图切换">
          <button class="btn sm ${view === 'grid' ? 'on' : ''}" data-act="view" data-v="grid" aria-pressed="${view === 'grid'}">封面墙</button>
          <button class="btn sm ${view === 'list' ? 'on' : ''}" data-act="view" data-v="list" aria-pressed="${view === 'list'}">列表</button>
        </div>
      </div>
      <div class="shelf-tools-filter">
        <div class="shelf-filters">${filterPills}</div>
        ${tagsHTML}
      </div>
    </div>
    ${inGroup ? `<div class="shelf-crumb"><span class="pill" data-act="root" data-drop-root="1">← 我的书库</span><span class="crumb-sep">/</span><b>${esc(state.shelfGroup)}</b><span class="hint" style="margin-left:8px">把书拖到这里可移出分组</span></div>` : ''}
    <div class="section-title">${inGroup ? esc(state.shelfGroup) : '我的书库'} <span class="hint">共 ${books.length} 本 · 当前显示 ${searching ? list.length : inGroup ? list.length : (groups.size ? groups.size + ' 个分组 · ' : '') + ungrouped.length + ' 本'}</span></div>
    ${isEmpty ? `<div class="card"><div class="empty"><div class="empty-ill">书</div>
        <div style="font-size:14px;color:var(--text)">${searching ? '没有符合筛选条件的书' : '书库还是空的'}</div>
        <div style="margin-top:6px">把 EPUB 拖进窗口，或点「导入 EPUB」开始</div></div></div>`
      : (view === 'grid' ? `<div class="book-grid">${gridInner}</div>` : `<div class="book-list">${listInner}</div>`)}
    <div class="hint mt16">文件哈希去重，重复导入会提示而不是静默覆盖。书籍与索引都存储在本地服务目录（data/），首次导入会自动建立全文索引。把一本书拖到另一本书上可以新建分组。</div>`;

  if (searchFocused) {
    const nextSearch = rootEl.querySelector('#shelfSearch');
    if (nextSearch) {
      nextSearch.focus({ preventScroll: true });
      try {
        const s = selStart == null ? nextSearch.value.length : selStart;
        nextSearch.setSelectionRange(s, selEnd == null ? s : selEnd);
      } catch { /* 某些输入类型不支持 setSelectionRange */ }
    }
  }

  rootEl.onclick = async e => {
    const fm = e.target.closest('[data-act="folder-menu"]');
    if (fm) { e.stopPropagation(); e.preventDefault(); closeFolderPop(); folderMenu(fm.dataset.group); return; }
    const bm = e.target.closest('[data-act="book-menu"]');
    if (bm) { e.stopPropagation(); e.preventDefault(); bookMenu(bm.dataset.id); return; }
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act;
    if (act === 'folder-pop-close') { closeFolderPop(); return; }
    if (act === 'import') { $('#fileInput').click(); }
    else if (act === 'view') { state.shelfView = el.dataset.v; render(); }
    else if (act === 'filter') { state.shelfFilter = el.dataset.k; render(); }
    else if (act === 'tag') { const t = el.dataset.t; state.shelfTag = state.shelfTag === t ? '' : t; render(); }
    else if (act === 'open-group') { void openFolderPop(el.dataset.group, el); }
    else if (act === 'root') { state.shelfGroup = ''; render(); }
    else if (act === 'book-open') { closeFolderPop(); bus.emit('open-book', el.dataset.id); }
  };
  rootEl.onkeydown = e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.folder-card[data-act="open-group"]');
    if (card && e.target === card) {
      e.preventDefault();
      void openFolderPop(card.dataset.group, card);
    }
  };
  rootEl.oninput = e => {
    if (e.target.id !== 'shelfSearch') return;
    state.shelfQuery = e.target.value;
    if (e.isComposing || composing) return;   // 组字中：先不重绘，等 compositionend
    scheduleSearchRender();
  };
  rootEl.oncompositionstart = e => {
    if (e.target.id === 'shelfSearch') composing = true;
  };
  rootEl.oncompositionend = e => {
    if (e.target.id !== 'shelfSearch') return;
    composing = false;
    state.shelfQuery = e.target.value;
    scheduleSearchRender();
  };

  /* 拖拽归组：监听挂在容器上，不给每张卡片单独挂 dragover——
     随手记的拖拽抖动就是「每一行都监听」导致的，这里直接避开。 */
  rootEl.ondragstart = e => {
    const card = e.target.closest('[data-drag-id]');
    if (!card) return;
    state.__dragId = card.dataset.dragId;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', card.dataset.dragId); } catch { /* 某些环境只读 */ }
    card.classList.add('dragging');
  };
  rootEl.ondragend = () => {
    state.__dragId = null;
    rootEl.querySelectorAll('.drop-target').forEach(n => n.classList.remove('drop-target'));
    rootEl.querySelectorAll('.dragging').forEach(n => n.classList.remove('dragging'));
  };
  rootEl.ondragover = e => {
    if (!state.__dragId) return;
    const t = e.target.closest('[data-drop-group],[data-drag-id],[data-drop-root]');
    if (!t || t.dataset.dragId === state.__dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    rootEl.querySelectorAll('.drop-target').forEach(n => n.classList.remove('drop-target'));
    t.classList.add('drop-target');
  };
  rootEl.ondrop = async e => {
    const id = state.__dragId;
    if (!id) return;
    const t = e.target.closest('[data-drop-group],[data-drag-id],[data-drop-root]');
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    state.__dragId = null;
    try { await applyDrop(id, t); }
    catch (err) { toast('操作失败：' + (err.message || err), 'warn'); }
    finally { render(); }
  };

  const fileInput = $('#fileInput');
  if (fileInput && !fileInput.__bound) {
    fileInput.__bound = true;
    fileInput.addEventListener('change', () => { if (fileInput.files.length) importFiles(fileInput.files); fileInput.value = ''; });
  }
  const hint = $('#dropHint');
  if (hint && !hint.__bound) {
    hint.__bound = true;
    /* 这些监听挂在 document 上，图书馆卸载时不会自动解绑。
       所以每个处理器都必须自己判断「当前是不是图书馆路由」——
       否则在随手记里拖便签也会弹出「松手把 EPUB 放进书架」全屏遮罩，
       把拖拽整个挡住（用户实测：进过图书馆再回随手记就会出现）。
       刷新后直接落在 #/notes 时不弹，正是因为图书馆从没挂载过。 */
    const inLibrary = () => (location.hash.replace(/^#\//, '') || 'home').startsWith('library');
    /* 只有「从系统拖文件进来」才该弹导入遮罩。内部拖书归组也走 HTML5 drag，
       遮罩是 position:fixed; inset:0; z-index:700，一出现就盖住整个书架，
       书卡收不到 dragover/drop —— 用户实测「拖了没反应」。

       ⚠ 不能用 dataTransfer.types 里有没有 'Files' 判断：书卡里有 <img> 封面，
       拖动卡片时浏览器会把图片本身作为文件塞进 drag data，types 里就带上了 'Files'。
       结果就是「有封面的书拖不动、没封面的示例书偶尔能成功」。
       可靠做法是看我们自己在 dragstart 里设的 state.__dragId。 */
    const isFileDrag = e => {
      if (state.__dragId) return false;                 // 内部拖书，永远不弹遮罩
      return Array.from(e.dataTransfer?.types || []).includes('Files');
    };
    let depth = 0;
    const resetHint = () => { depth = 0; hint.hidden = true; };
    /* 拖拽可能在窗口外结束，dragend 不一定回到容器上；在 document 上兜底清标记，
       否则标记残留会让下一次真正的文件拖拽也不弹遮罩。 */
    document.addEventListener('dragend', () => { state.__dragId = null; }, true);
    document.addEventListener('dragenter', e => {
      if (!inLibrary() || !isFileDrag(e)) return;
      e.preventDefault(); if (++depth === 1) hint.hidden = false;
    });
    document.addEventListener('dragleave', e => {
      if (!inLibrary() || !isFileDrag(e)) return;
      e.preventDefault(); if (--depth <= 0) resetHint();
    });
    document.addEventListener('dragover', e => {
      if (!inLibrary()) return;
      if (isFileDrag(e)) e.preventDefault();
    });
    document.addEventListener('drop', e => {
      if (!inLibrary() || !isFileDrag(e)) return;
      e.preventDefault(); resetHint();
      if (e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
    });
    /* 离开图书馆时把可能已经弹出的遮罩收掉，否则它会一直盖在随手记上 */
    window.addEventListener('hashchange', () => { if (!inLibrary()) resetHint(); });
  }
}

async function bookMenu(id) {
  const b = await data.book(id); if (!b) return;
  const body = modal('书籍管理', `
    <div class="kv"><span class="k">书名</span><span>${esc(b.title)}</span></div>
    <div class="kv"><span class="k">作者</span><span>${esc(b.author)}</span></div>
    <div class="kv"><span class="k">出版社 / 出版日期</span><span>${esc(b.publisher || '—')} / ${esc(b.published || '—')}</span></div>
    <div class="kv"><span class="k">语言 / ISBN</span><span>${esc(b.language || '—')} / ${esc(b.isbn || '—')}</span></div>
    <div class="kv"><span class="k">章节 / 字数 / 大小</span><span>${b.chapters} 章 / ${b.words || 0} 字 / ${fmtSize(b.size)}</span></div>
    <div class="kv"><span class="k">加入时间</span><span>${fmtTime(b.addedAt)}</span></div>
    <label class="field mt12"><span>重命名</span><input id="bkTitle" value="${esc(b.title)}"></label>
    <div class="row2">
      <label class="field"><span>分组 / 书单</span><input id="bkGroup" value="${esc(b.group || '')}" placeholder="如：2026 书单"></label>
      <label class="field"><span>标签（逗号分隔）</span><input id="bkTags" value="${esc((b.tags || []).join(', '))}"></label>
    </div>
    <div style="display:flex;gap:8px;margin-top:6px">
      <button class="btn sm" data-act="bk-fav">${b.fav ? '取消收藏' : '收藏'}</button>
      <button class="btn sm" data-act="bk-status">标记为${b.status === 'done' ? '在读' : '已读完'}</button>
    </div>`,
    `<button class="btn sm danger" data-act="bk-del">删除这本书</button>
     <button class="btn sm" data-act="close-modal">取消</button>
     <button class="btn primary sm" data-act="bk-save">保存</button>`);
  body.closest('.modal-mask').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'bk-save') {
      b.title = $('#bkTitle').value.trim() || b.title;
      b.group = $('#bkGroup').value.trim();
      b.tags = $('#bkTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      await data.saveBook(b); closeModal(); render(); toast('已保存', 'ok');
    } else if (act === 'bk-fav') { b.fav = !b.fav; await data.saveBook(b); closeModal(); render(); }
    else if (act === 'bk-status') { b.status = b.status === 'done' ? 'reading' : 'done'; await data.saveBook(b); closeModal(); render(); }
    else if (act === 'bk-del') {
      if (await confirmBox('删除书籍', `确定删除《${b.title}》吗？它的标注、书签、会话和索引也会一并删除，此操作无法撤销。`)) {
        await data.removeBook(b.id); closeModal(); render(); toast('已删除');
      }
    }
  });
}