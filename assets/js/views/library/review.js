/* 复习页 · 按书归总的文件夹（第二阶段契约 3.1–3.4）
   为什么首屏改成文件夹：全局队列把几本书的卡片混在一起，用户看不出「今天该复习哪本书」；
   按书归总后每本书的总量、待复习量、上次复习时间能单独判断。第一阶段的全局队列保留成
   「全部书籍」这个特殊入口（契约 0.1），考前突击、通勤路上仍需要跨书混合。
   为什么先写卡片再写日志：卡片是调度的真相，日志只是痕迹。顺序反了会出现
   「日志已记、卡片没更新」，第二天同一张卡还按旧间隔冒出来。
   为什么每日 30 张只提示不拦截：学习场景里硬拦体验差（契约 0 节决策）。 */
import { $, esc, toast, uid } from '../../lib/ui.js';
import { state, bus } from './state.js';
import { storage } from '../../lib/storage.js';
import { schedule, GRADE, dueLabel } from './study/scheduler.js';

const SOFT_CAP = 30;      // 仅用于出提示文案，不参与任何拦截判断
const QUEUE_LIMIT = 30;   // 一次最多取这么多张，避免一次拉全量
const DAY_MS = 86400000;

/* 四档自评的评分值必须来自 GRADE，这里的文案只负责显示 */
const GRADES = [
  { g: GRADE.AGAIN, name: '重来', note: '没想起来' },
  { g: GRADE.HARD, name: '困难', note: '很吃力' },
  { g: GRADE.GOOD, name: '良好', note: '基本答对' },
  { g: GRADE.EASY, name: '容易', note: '毫不费力' }
];

/* 状态中文名只在这里出现一次：卡片列表与将来任何视图都从这里取，避免两处文案漂移 */
const STATE_LABEL = { new: '新卡', learning: '学习中', review: '复习中', suspended: '已暂停' };

let host = null;
/* 每次挂载自增：异步回调只认最新一次，否则切走 Tab 后旧队列会回写进新界面 */
let seq = 0;

/* 两种视图状态（契约 3.1）：folders 是首屏文件夹列表，cards 是点进某本书之后。
   cardsMode 是 cards 视图内部的子状态——契约只规定了 folders/cards 两态，
   而「看全部卡片」与「复习队列」共用 cards 态，必须再分一层才不会混渲染。 */
let view = 'folders';     // folders | cards
let activeBookId = null;  // view==='cards' 时有效；null 表示「全部书籍」
let cardsMode = 'list';   // cards 视图内：list（看全部卡片，只读）| queue（复习队列）
let activeBook = null;    // 当前书的记录；书被删掉时为 null，用于顶部信息条与标题兜底
let cardList = [];        // 书内卡片列表的内存副本，展开答案时直接重绘、不重新查库
let listDueCount = 0;

let queue = [];
let pos = 0;
let total = 0;        // 当前范围内的到期总数（含本次已复习），剩余量用它减已复习数得出
let doneCount = 0;
let goodCount = 0;
let shownAt = 0;      // 问题出现的时刻，用于算 latencyMs
let revealed = false;
let excerptOpen = false;
let saving = false;
let expanded = new Set();  // 卡片列表里已展开答案的卡片 id

export function mountReview(root) {
  host = root || $('#libBody');
  if (!host) return;
  seq++;
  /* 每次进入复习 Tab 都回到文件夹首屏：契约把文件夹定为「首屏」，而不是记住上次位置 */
  view = 'folders';
  activeBookId = null;
  cardsMode = 'list';
  activeBook = null;
  cardList = [];
  listDueCount = 0;
  expanded = new Set();
  resetQueueState();
  host.onclick = onClick;
  void openFolders();
}

function resetQueueState() {
  queue = [];
  pos = 0;
  total = 0;
  doneCount = 0;
  goodCount = 0;
  revealed = false;
  excerptOpen = false;
  saving = false;
}

/* ---------- 文件夹列表（首屏） ---------- */
async function openFolders() {
  view = 'folders';
  cardsMode = 'list';
  activeBookId = null;
  activeBook = null;
  cardList = [];
  listDueCount = 0;
  expanded = new Set();
  resetQueueState();
  const token = ++seq;
  renderLoading('正在整理复习文件夹…');
  try {
    const now = Date.now();
    const [rows, allBooks, globalDue] = await Promise.all([
      storage.listCardsByBook(),
      storage.listBooks(),
      storage.countDueCards(now)
    ]);
    /* 书名一次查全表再按 id 取，不逐行 getBook：书一多就退化成 N+1 次事务。
       查不到的 bookId 说明书已被删除，交给 bookTitle 兜底成「已删除的书」 */
    const bookMap = new Map((Array.isArray(allBooks) ? allBooks : []).map(b => [b.id, b]));
    if (token !== seq) return;
    renderFolders(rows, rows.map(r => bookMap.get(r.bookId) || null), globalDue);
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
  }
}

function renderFolders(rows, books, globalDue) {
  if (!host) return;
  const now = Date.now();
  const head = `<div class="review-top">
      <div class="review-count">复习文件夹</div>
      <div class="review-pos">${rows.length} 本书有卡片</div>
    </div>`;
  /* 全部书籍入口始终在顶部：一张卡都没有时它仍要可达，用户才知道全局队列还在 */
  const allEntry = `<button class="review-all" data-act="all-review">
      <span class="review-all-info">
        <span class="review-all-t">全部书籍</span>
        <span class="review-all-m">跨书混合复习，考前突击或通勤路上用</span>
      </span>
      <span class="review-all-n">今日待复习 ${globalDue} 张 ›</span>
    </button>`;
  if (!rows.length) {
    host.innerHTML = `<div class="review-wrap">${head}${allEntry}<div class="review-card review-done">
        <div class="empty-ill">复</div>
        <div class="review-big">还没有任何卡片</div>
        <div class="hint mt6">在阅读器里读完一章后，点工具栏的『生成卡片』，这里就会出现这本书的文件夹。</div>
        <div class="review-foot"><button class="btn primary sm" data-act="shelf">去书库读书</button></div>
      </div></div>`;
    return;
  }
  /* 排序直接用 listCardsByBook 的顺序（待复习多的在前），UI 不再排一次，避免两处口径分叉 */
  const list = rows.map((r, i) => folderHTML(r, books[i], now)).join('');
  host.innerHTML = `<div class="review-wrap">${head}${allEntry}<div class="review-folders">${list}</div></div>`;
}

function folderHTML(row, book, now) {
  const totalCards = Number(row.total) || 0;
  const due = Number(row.dueCount) || 0;
  const bookId = row.bookId == null ? '' : String(row.bookId);
  return `<div class="review-folder">
      <div class="review-folder-info">
        <div class="review-folder-t">《${esc(bookTitle(book))}》</div>
        <div class="review-folder-m">
          <span>${totalCards} 张卡片</span>
          <i class="review-dot"></i>
          <span class="${due > 0 ? 'review-due-tag' : ''}">今日待复习 ${due} 张</span>
          <i class="review-dot"></i>
          <span>上次复习 ${esc(relTime(row.lastReviewedAt, now))}</span>
        </div>
      </div>
      <div class="review-folder-ops">
        <button class="btn sm primary" data-act="book-review" data-book="${esc(bookId)}">复习</button>
        <button class="btn sm" data-act="book-list" data-book="${esc(bookId)}">看全部卡片</button>
      </div>
    </div>`;
}

/* 上次复习用相对时间：绝对日期在「每天来一次」的场景里没有信息量，
   用户只关心隔了多久（契约 3.2 的示例就是「2 天前」） */
function relTime(ts, now) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '还没复习过';
  const diff = Math.max(0, now - t);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  /* 跨自然日才算「天」：昨晚 23 点与今早 1 点只隔 2 小时，说「1 天前」会显得久 */
  const days = Math.floor((startOfDay(now) - startOfDay(t)) / DAY_MS);
  if (days <= 0) return `${Math.floor(minutes / 60)} 小时前`;
  if (days === 1) return '昨天';
  if (days <= 30) return `${days} 天前`;
  const d = new Date(t);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/* ---------- 书内卡片列表（只读，本阶段不做编辑/删除） ---------- */
async function openCardList(bookId) {
  if (!bookId) { void openFolders(); return; }
  view = 'cards';
  cardsMode = 'list';
  activeBookId = String(bookId);
  activeBook = null;
  cardList = [];
  listDueCount = 0;
  expanded = new Set();
  resetQueueState();
  const token = ++seq;
  renderLoading('正在取这本书的卡片…');
  try {
    const now = Date.now();
    const [book, cards, due] = await Promise.all([
      storage.getBook(activeBookId).catch(() => null),
      storage.listCards(activeBookId),
      storage.countDueCardsByBook(activeBookId, now)
    ]);
    if (token !== seq) return;
    activeBook = book;
    listDueCount = due;
    /* 到期的排前面（今天就有活干），暂停的沉到最后（不参与复习，不该占据视线） */
    cardList = (Array.isArray(cards) ? cards : []).slice().sort((a, b) => {
      const sa = a.state === 'suspended' ? 1 : 0;
      const sb = b.state === 'suspended' ? 1 : 0;
      if (sa !== sb) return sa - sb;
      return (Number(a.due) || 0) - (Number(b.due) || 0);
    });
    renderCardList();
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
  }
}

function renderCardList() {
  if (!host) return;
  const now = Date.now();
  const bar = `<div class="review-bar">
      <button class="btn sm" data-act="back-folders">‹ 文件夹</button>
      <div class="review-bar-info">
        <div class="review-bar-t">《${esc(bookTitle(activeBook))}》</div>
        <div class="review-bar-m">共 ${cardList.length} 张卡片 · 今日待复习 ${listDueCount} 张</div>
      </div>
      <button class="btn sm primary" data-act="book-review" data-book="${esc(activeBookId || '')}">开始复习</button>
    </div>`;
  if (!cardList.length) {
    host.innerHTML = `<div class="review-wrap">${bar}<div class="review-card review-done">
        <div class="empty-ill">复</div>
        <div class="review-big">这本书还没有卡片</div>
        <div class="hint mt6">在阅读器里读完一章后，点工具栏的『生成卡片』。</div>
        <div class="review-foot"><button class="btn sm" data-act="shelf">去书库读书</button></div>
      </div></div>`;
    return;
  }
  const rows = cardList.map(c => cardRowHTML(c, now)).join('');
  host.innerHTML = `<div class="review-wrap">${bar}<div class="review-cardlist">${rows}</div></div>`;
}

function cardRowHTML(card, now) {
  const stateName = String(card.state || 'new');
  const label = STATE_LABEL[stateName] || '新卡';
  const dueText = stateName === 'suspended' ? '已暂停，不参与复习' : `下次复习：${dueLabel(card.due, now)}`;
  const open = expanded.has(card.id);
  return `<div class="review-citem" data-act="expand" data-id="${esc(card.id)}">
      <div class="review-cq">${esc(card.question || '这张卡片没有写问题')}</div>
      <div class="review-cmeta">
        <span class="review-state" data-s="${esc(stateName)}">${esc(label)}</span>
        <i class="review-dot"></i>
        <span>${esc(card.chapterTitle || '未命名章节')}</span>
        <i class="review-dot"></i>
        <span>${esc(dueText)}</span>
        <span class="review-hint">${open ? '收起答案' : '看答案'}</span>
      </div>
      ${open ? `<div class="review-cbody">${answerBodyHTML(card)}</div>` : ''}
    </div>`;
}

function toggleExpand(id) {
  if (!id) return;
  if (expanded.has(id)) expanded.delete(id);
  else expanded.add(id);
  /* 用内存里的副本重绘：再查一次库会让展开动作出现可感知的延迟 */
  renderCardList();
}

/* ---------- 复习队列（全局 / 书内共用同一套 UI 与评分） ---------- */
/* 从文件夹或书内列表点进来：开一轮新统计（fresh=true 会清空本轮完成数与正确率） */
async function startQueue(bookId) {
  expanded = new Set();
  await fetchQueue(bookId == null ? null : String(bookId), true);
}

/* 继续复习 / 重试 / 恢复备份后重载：保留本轮完成数与正确率 */
async function loadQueue() {
  await fetchQueue(activeBookId, false);
}

async function fetchQueue(bookId, fresh) {
  view = 'cards';
  cardsMode = 'queue';
  activeBookId = bookId || null;
  if (fresh) {
    resetQueueState();
    activeBook = null;
  }
  const token = ++seq;
  renderLoading('正在取今天的复习卡片…');
  try {
    const now = Date.now();
    /* 三个入口只差「向 storage 要哪个队列」，取数之后的渲染与评分完全共用 */
    const [book, count, rows] = await Promise.all([
      activeBookId ? storage.getBook(activeBookId).catch(() => null) : Promise.resolve(null),
      activeBookId ? storage.countDueCardsByBook(activeBookId, now) : storage.countDueCards(now),
      activeBookId
        ? storage.listDueCardsByBook(activeBookId, now, QUEUE_LIMIT)
        : storage.listDueCards(now, QUEUE_LIMIT)
    ]);
    if (token !== seq) return;
    activeBook = book;
    /* 继续复习时已复习数要加回来，否则「今日待复习」会凭空变少 */
    total = count + doneCount;
    queue = Array.isArray(rows) ? rows : [];
    pos = 0;
    announceDue();
    renderQueue();
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
  }
}

/* 事件沿用第一阶段的 { count }，另带 bookId：全局入口的 count 是全局剩余量，
   书内入口是这本书的剩余量，消费者靠 bookId 区分口径，不至于把书内数字当全局 */
function announceDue() {
  window.dispatchEvent(new CustomEvent('wb:review-due', {
    detail: { count: Math.max(0, total - doneCount), bookId: activeBookId }
  }));
}

/* 评分落库的唯一实现：全局队列、书内队列、完成后「继续复习」三个入口都走这里，
   差别只在 fetchQueue 取哪个队列。复制一份迟早会让两边的重试与事件语义分叉 */
async function applyGrade(grade) {
  if (saving) return;
  const card = queue[pos];
  if (!card) return;
  saving = true;
  setGradesDisabled(true);
  const now = Date.now();
  const latencyMs = Math.max(0, now - shownAt);
  try {
    const next = schedule(card, grade, now);
    await storage.putCard(next);
    await storage.putReviewLog({ id: uid(), cardId: card.id, ts: now, grade, mode: 'self', latencyMs });
    doneCount++;
    if (grade >= 3) goodCount++;
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    announceDue();
    pos++;
    saving = false;
    renderQueue();
  } catch (e) {
    /* 落库失败就别前进：让用户还能对同一张卡再评一次，而不是静默丢一张 */
    saving = false;
    setGradesDisabled(false);
    toast('评分没有存下来：' + (e && e.message ? e.message : e), 'warn');
  }
}

function renderQueue() {
  if (!host) return;
  if (pos < queue.length) { showCard(); return; }
  if (doneCount > 0) { void renderDone(); return; }
  renderQueueEmpty();
}

function showCard() {
  shownAt = Date.now();
  revealed = false;
  excerptOpen = false;
  paintCard();
}

function paintCard() {
  const card = queue[pos];
  if (!card || !host) return;
  host.innerHTML = `<div class="review-wrap">${topBar()}<div class="review-card">
      <div class="review-meta">
        <span>${esc(card.chapterTitle || '未命名章节')}</span>
        <i class="review-dot"></i>
        <span>${esc(dueLabel(card.due))}</span>
      </div>
      <div class="review-q">${esc(card.question || '这张卡片没有写问题')}</div>
      ${excerptHTML(card)}
      ${revealed ? answerHTML(card) : ''}
      <div class="review-actions">
        ${revealed ? gradeHTML() : '<button class="btn primary wide" data-act="reveal">显示答案</button>'}
      </div>
    </div></div>`;
}

/* 当前复习范围的名字：书内复习显示书名，全局复习显示「全部书籍」（契约 3.4 要求顶部标明） */
function scopeName() {
  return activeBookId ? `《${bookTitle(activeBook)}》` : '全部书籍';
}

function topBar() {
  const remaining = Math.max(0, total - doneCount);
  /* 超限只提示、照常复习：按钮和队列都不做任何裁剪 */
  const soft = total > SOFT_CAP
    ? `<div class="review-soft">今日到期 ${total} 张，已超过建议的 ${SOFT_CAP} 张，可以明天继续——想接着复习也没问题，不会拦你。</div>`
    : '';
  return `<div class="review-bar">
      <button class="btn sm" data-act="back-folders">‹ 文件夹</button>
      <div class="review-bar-info">
        <div class="review-count">今日待复习 <b>${remaining}</b> 张</div>
        <div class="review-pos">${esc(scopeName())} · 第 ${Math.min(pos + 1, queue.length)} / ${queue.length} 张</div>
      </div>
    </div>${soft}`;
}

function excerptHTML(card) {
  const text = String(card.excerpt == null ? '' : card.excerpt).trim();
  if (!text) return '';
  return `<div class="review-excerpt">
      <button class="review-toggle" data-act="toggle-excerpt">${excerptOpen ? '收起原文摘录' : '看原文摘录'}</button>
      ${excerptOpen ? `<blockquote class="review-quote">${esc(text)}</blockquote>` : ''}
    </div>`;
}

function keyPointsOf(card) {
  return Array.isArray(card.keyPoints)
    ? card.keyPoints.filter(p => p != null && String(p).trim())
    : [];
}

/* 答案 + 要点的公共片段：复习队列与只读卡片列表共用，避免两处各写一份 */
function answerBodyHTML(card) {
  const points = keyPointsOf(card);
  return `<div class="review-a">${esc(card.answer || '这张卡片没有写参考答案')}</div>
      ${points.length ? `<ol class="review-points">${points.map(p => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}`;
}

function answerHTML(card) {
  return `<div class="review-answer">${answerBodyHTML(card)}</div>`;
}

function gradeHTML() {
  return `<div class="review-grades">${GRADES.map(g =>
    `<button class="review-grade" data-act="grade" data-g="${g.g}"><span>${g.name}</span><small>${g.note}</small></button>`).join('')}</div>`;
}

function setGradesDisabled(disabled) {
  if (!host) return;
  host.querySelectorAll('[data-act="grade"]').forEach(b => { b.disabled = disabled; });
}

function renderLoading(text) {
  if (!host) return;
  host.innerHTML = `<div class="review-wrap"><div class="review-loading"><span class="spin"></span> ${esc(text || '正在读取…')}</div></div>`;
}

function renderQueueEmpty() {
  if (!host) return;
  const inBook = !!activeBookId;
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="empty-ill">复</div>
      <div class="review-big">${inBook ? `《${esc(bookTitle(activeBook))}》今天没有到期的卡片` : '今天没有到期的卡片'}</div>
      <div class="hint mt6">${inBook
        ? '换一本有到期卡片的书，或者回书库接着读。'
        : '读完章节后可以生成卡片，明天再来复习。'}</div>
      <div class="review-foot">
        <button class="btn sm" data-act="back-folders">‹ 回文件夹</button>
        <button class="btn sm" data-act="shelf">去书库读书</button>
      </div>
    </div></div>`;
}

async function renderDone() {
  const token = seq;
  const now = Date.now();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const tomorrow = dayStart.getTime() + DAY_MS;
  let stillDue = 0, tomorrowDue = 0;
  try {
    /* 完成页的「还有多少」「明天多少」必须跟着当前范围走：
       书内复习时给出全局数字，用户会以为这本书还有一堆没做完 */
    stillDue = activeBookId ? await storage.countDueCardsByBook(activeBookId, now) : await storage.countDueCards(now);
    tomorrowDue = activeBookId ? await storage.countDueCardsByBook(activeBookId, tomorrow) : await storage.countDueCards(tomorrow);
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
    return;
  }
  if (token !== seq || !host || !host.isConnected) return;
  const rate = doneCount ? Math.round((goodCount / doneCount) * 100) : 0;
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="review-big">这一轮复习完成了</div>
      <div class="hint mt6">${esc(scopeName())} · 间隔重复靠的是每天来一次，今天评过的卡片明天起会按新间隔出现。</div>
      <div class="review-stats">
        <div class="review-stat"><div class="review-n">${doneCount}</div><div class="review-l">本次完成</div></div>
        <div class="review-stat"><div class="review-n">${rate}%</div><div class="review-l">正确率（良好及以上）</div></div>
        <div class="review-stat"><div class="review-n">${tomorrowDue}</div><div class="review-l">明日预计复习</div></div>
      </div>
      ${stillDue > 0 ? `<div class="review-soft review-gap">${activeBookId ? '这本书' : '今天'}还有 ${stillDue} 张到期没复习，接着来或留到明天都行。</div>
        <div class="review-foot"><button class="btn primary sm" data-act="more">继续复习</button></div>` : ''}
      <div class="review-foot">
        <button class="btn sm" data-act="back-folders">‹ 回文件夹</button>
        <button class="btn sm" data-act="shelf">去书库读书</button>
      </div>
    </div></div>`;
}

function renderError(e) {
  if (!host) return;
  const upgrade = !!e && e.name === 'StorageUpgradeError';
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="review-big">复习暂时打不开</div>
      <div class="hint mt6">${esc(upgrade
        ? '存储升级失败，原有数据仍以只读保留；可以先重建存储再回来。'
        : '读取复习数据失败，稍后重试即可。')}</div>
      <div class="review-foot">
        <button class="btn sm" data-act="reload">重试</button>
        <button class="btn sm" data-act="back-folders">‹ 回文件夹</button>
      </div>
    </div></div>`;
}

/* 书已删除或取不到记录时的统一兜底文案（契约 3.2） */
function bookTitle(book) {
  return book && book.title ? String(book.title) : '已删除的书';
}

/* ---------- 事件（全部走委托，按钮只带 data-act） ---------- */
function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !host || !host.contains(el)) return;
  const act = el.dataset.act;
  if (act === 'reveal') { revealed = true; paintCard(); }
  else if (act === 'toggle-excerpt') { excerptOpen = !excerptOpen; paintCard(); }
  else if (act === 'grade') { void applyGrade(Number(el.dataset.g)); }
  else if (act === 'more') { void loadQueue(); }
  else if (act === 'reload') { void reloadCurrent(); }
  else if (act === 'shelf') bus.emit('goto-shelf');
  else if (act === 'all-review') { void startQueue(null); }
  else if (act === 'book-review') { void startQueue(el.dataset.book || null); }
  else if (act === 'book-list') { void openCardList(el.dataset.book || null); }
  else if (act === 'back-folders') { void openFolders(); }
  else if (act === 'expand') { toggleExpand(el.dataset.id); }
}

/* 恢复备份会整体替换卡片，队列里存的还是旧对象，必须丢掉重读 */
function reloadCurrent() {
  if (view === 'cards' && cardsMode === 'queue') return loadQueue();
  if (view === 'cards' && activeBookId) return openCardList(activeBookId);
  return openFolders();
}

window.addEventListener('wb:data-restored', () => {
  resetQueueState();
  cardList = [];
  expanded = new Set();
  if (!host || !host.isConnected || state.screen !== 'review') return;
  seq++;
  void reloadCurrent();
});
