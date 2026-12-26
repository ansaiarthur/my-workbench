/* 复习页 · 按书归总的文件夹（第二阶段契约 3.1–3.4）
   为什么首屏改成文件夹：全局队列把几本书的卡片混在一起，用户看不出「今天该复习哪本书」；
   按书归总后每本书的总量、待复习量、上次复习时间能单独判断。第一阶段的全局队列保留成
   「全部书籍」这个特殊入口（契约 0.1），考前突击、通勤路上仍需要跨书混合。
   为什么先写卡片再写日志：卡片是调度的真相，日志只是痕迹。顺序反了会出现
   「日志已记、卡片没更新」，第二天同一张卡还按旧间隔冒出来。
   为什么每日 30 张只提示不拦截：学习场景里硬拦体验差（契约 0 节决策）。
   为什么书内列表要按章节分组：一本书几十张卡混排时，用户找不到「刚读的那一章」，
   也没法只对一章做批量操作；分组之后「本章待复习」才有意义（第四阶段A 契约 3.1）。
   为什么是暂停而不是删除：卡片背后是用户的阅读投入，删掉就找不回来；
   暂停只是让它退出队列，内容与 SM-2 进度全部保留（第四阶段A 契约 0 节）。 */
import { $, esc, toast, uid, modal, closeModal } from '../../lib/ui.js';
import { state, bus } from './state.js';
import { storage } from '../../lib/storage.js';
import { dueLabel } from './study/scheduler.js';
/* 编辑/暂停/恢复/新建的规则全部收在 cardManage 里：那边的白名单保证编辑碰不到
   due/interval/ease/reps，这里只负责把界面数据递过去，不自己拼调度字段 */
import { applyEdit, newCard, pauseCard, resumeCard, resumeTargetState, isMastered } from './study/cardManage.js';
import {
  CARD_TYPES, CARD_TYPE_LABELS, CARD_TYPE_NOTES,
  SOURCE_KINDS, SOURCE_KIND_LABELS, cardMetaOf
} from './study/cardSchema.js';
import { registerCache, CACHE_EVENTS } from '../../lib/cacheRegistry.js';
/* 阶段 4 · 记忆强化引擎：阶梯调度 / 每日重点队列 / AI 评估 / 逐级提示 / elaboration */
import { librarySettings } from './settings.js';
import {
  OUTCOMES, OUTCOME_LABELS, OUTCOME_NOTES,
  normalizeLadder, clampDailyGoal, buildDailyQueue,
  scheduleDecision, scheduleRecall, combineRecallOutcome,
  buildReviewLog, overdueDaysOf, explainDecision, snoozeCard
} from './study/recallSchedule.js';
import { assessRecallAnswer } from './study/recallAssess.js';
import { buildRecallHints, shownHintCount, hintButtonLabel } from './study/recallHints.js';
import {
  pickElaboration, nextElaborationKind, elaborationQuestion, ELABORATION_LABELS
} from './study/elaboration.js';

const SOFT_CAP = 30;      // 仅用于出提示文案，不参与任何拦截判断
const QUEUE_FETCH_LIMIT = 300; // 取到期卡片的上限（用于按优先级挑「今日重点」；超过的仍计入 total）
const DAY_MS = 86400000;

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
  resetListState();
  resetQueueState();
  host.onclick = onClick;
  host.oninput = onRecallInput;
  host.onkeydown = onRecallKeydown;
  /* 阶段 5：从首页「开始今天的回忆」进来 → 跳过文件夹首屏，直接进今日重点队列 */
  if (autoStartRequest) {
    const req = autoStartRequest;
    autoStartRequest = null;
    void startQueue(req.bookId == null ? null : String(req.bookId));
    return;
  }
  void openFolders();
}

/* 列表临时状态统一清空：选择集与「显示已暂停」都是这一屏的瞬时状态，
   跟着用户离开而保留会让下次进来看到一堆莫名的勾选 */
function resetListState() {
  showPaused = false;
  selected = new Set();
  activeChapKey = '';
  collapsedChaps = new Set();
  pausedToggleEl = null;
}

function resetQueueState() {
  queue = [];
  pos = 0;
  total = 0;
  doneCount = 0;
  goodCount = 0;
  excerptOpen = false;
  saving = false;
  recall = null;
  attemptId++;
  snoozedCount = 0;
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
  resetListState();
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

/* 聚合字段一律按数字兜底：masteredCount / pausedCount 是第四阶段B 新加的字段，
   万一某条聚合记录没带上（旧缓存、将来字段改名），按 0 处理比让整屏出现 NaN 好 */
function numOf(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/* 封面色相索引：书名哈希 → 0–7（契约 1.4）。
   为什么用书名而不是 bookId：bookId 是随机 uid，同一本书重新导入一次就换了颜色；
   书名稳定，所以同一本书永远同色。
   为什么这里只算索引、不拼颜色：颜色由 CSS 用主题变量合成（见 library.css 的
   .review-cover[data-cover]），切主题时 CSS 变量自动重算；若在 JS 里拼 HSL 字符串，
   不重新渲染就换不了色，3 套深色主题下会留下一屏刺眼亮块。
   为什么最后要做一次位混洗（h ^= h >>> 16）：纯 h*31 累加对中文书名的高位不敏感，
   实测 75 个书名卡方 5.11、同系列 12 卷撞出重复槽；混洗后卡方 3.40、8 个槽全用上。 */
function coverSlotOf(title) {
  const s = String(title == null ? '' : title);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  h ^= h >>> 16;
  /* 混洗后必须再 >>> 0：^ 的结果是有符号 32 位，直接 % 8 会得到负数索引 */
  return (h >>> 0) % 8;
}

/* 书籍状态（契约 2.6）。masteredCount 与 pausedCount 不相交（暂停卡即使间隔再长
   也不算掌握，见 cardManage.isMastered），所以「全部卡片都是 suspended 或 mastered」
   要写成两者之和等于总数；只写 masteredCount === total 会把全是暂停卡的书误判成学习中。
   顺序照契约：已掌握优先。全掌握的书理论上 dueCount 为 0，但系统时钟回拨等情况下
   可能出现「已掌握却到期」，此时仍以已掌握为准。 */
function bookStatusOf(row) {
  const totalCards = numOf(row.total);
  const mastered = numOf(row.masteredCount);
  const paused = numOf(row.pausedCount);
  if (totalCards > 0 && mastered + paused >= totalCards) return { key: 'mastered', label: '已掌握' };
  if (numOf(row.dueCount) > 0) return { key: 'review', label: '复习中' };
  return { key: 'learning', label: '学习中' };
}

/* 掌握度进度条比例。total 恒 > 0（没有卡片的书不会出现在 listCardsByBook 里），
   但这里仍挡住 0，避免出现 0/0 得到 NaN% 让整条进度条消失 */
function masteredPctOf(row) {
  const totalCards = numOf(row.total);
  if (totalCards <= 0) return 0;
  const pct = Math.round((numOf(row.masteredCount) / totalCards) * 100);
  return Math.min(100, Math.max(0, pct));
}

function renderFolders(rows, books, globalDue) {
  if (!host) return;
  const now = Date.now();
  /* 顶部通栏是第二阶段「全部书籍」入口的视觉升级，行为不变：点击仍是 startQueue(null)
     进全局混合队列。做成整条可点（一个 button）而不是「标题 + 小按钮」两段：
     这一条只有一个动作，整条可点比让用户瞄准右下角更省事，也避免在 button 里嵌 button。
     独立成一条横幅、不与封面混排，是为了让人一眼分清「全部书籍」不是某一本书的封面。 */
  const banner = `<button class="review-all review-shelf-top" data-act="all-review">
      <span class="review-shelf-top-info">
        <span class="review-shelf-top-t">全部书籍 · 今日混合复习</span>
        <span class="review-shelf-top-m">跨书混合复习，考前突击或通勤路上用</span>
      </span>
      <span class="review-shelf-top-act">
        <span class="review-shelf-due">今日待复习 <b>${esc(numOf(globalDue))}</b> 张</span>
        <span class="review-shelf-go">开始混合复习</span>
      </span>
    </button>`;
  if (!rows.length) {
    /* 一张卡都没有时通栏照旧在：用户得先知道全局队列这个入口还在（第二阶段 3.4） */
    host.innerHTML = `<div class="review-wrap review-shelf">${banner}
      <div class="review-card review-done">
        <div class="empty-ill">复</div>
        <div class="review-big">还没有任何卡片</div>
        <div class="hint mt6">在阅读器里读完一章后，点工具栏的『生成卡片』，这里就会出现这本书的复习卡片。</div>
        <div class="review-foot"><button class="btn primary sm" data-act="shelf">去书库读书</button></div>
      </div></div>`;
    return;
  }
  const head = `<div class="review-shelf-head">
      <div class="review-shelf-title">我的书架<span class="review-shelf-n">${rows.length} 本</span></div>
      <div class="review-shelf-note">按待复习数排序</div>
    </div>`;
  /* 排序直接用 listCardsByBook 的顺序（待复习多的在前），UI 不再排一次，避免两处口径分叉 */
  const list = rows.map((r, i) => folderHTML(r, books[i], now)).join('');
  host.innerHTML = `<div class="review-wrap review-shelf">${banner}${head}<div class="review-shelf-grid">${list}</div></div>`;
}

/* 一本书 = 书架上的一个横向任务卡（第四阶段B 契约 2.4 的视觉升级）。
   为什么书卡用 button 而不是 div：点进书内列表是这一屏唯一的主动作，
   原生 button 才能被键盘 Tab 到、回车触发；div 只能靠鼠标，等于把键盘用户挡在门外。
   颜色只写 data-cover 索引（0–7），具体色值由 CSS 用主题变量算，
   所以切主题时这一屏不用重绘。
   探针契约（_probe52 / _probe52d）依赖的旧结构全部保留：
   根 .review-shelf-book；书卡 .review-cover + data-cover + data-act="book-list" + data-book；
   内部 .review-cover-badge（仅 due>0）、.review-cover-bar > i（style.width=掌握度）、
   .review-cover-t（含《书名》）；.review-cover-tag[data-st] 位于 .review-shelf-book 内。 */
function folderHTML(row, book, now) {
  const bookId = row.bookId == null ? '' : String(row.bookId);
  const totalCards = numOf(row.total);
  const due = numOf(row.dueCount);
  const title = bookTitle(book);
  /* 契约 2.7 的边界：listCardsByBook 只返回有卡片的书，理论上不会有 0 张的书；
     真出现时给虚线占位，而不是画一个进度条为 0 的假卡片让人以为书里还有内容 */
  if (totalCards <= 0) {
    return `<div class="review-shelf-book">
      <div class="review-cover-empty" data-act="book-list" data-book="${esc(bookId)}">空书 · 暂无卡片</div>
      <div class="review-cover-meta">
        <div class="review-cover-m">0 张卡片 · 上次复习 ${esc(relTime(row.lastReviewedAt, now))}</div>
        <div class="review-cover-foot"><span class="review-cover-tag" data-st="learning">学习中</span></div>
      </div>
    </div>`;
  }
  const status = bookStatusOf(row);
  const pct = masteredPctOf(row);
  /* 角标只在 due>0 时输出：探针按这个节点判断「有到期才显示」；
     due=0 时用 .review-cover-zero 占住同样的数字位置，避免右侧跳动 */
  const dueNum = due > 0
    ? `<span class="review-cover-badge">${esc(due)}</span>`
    : '<span class="review-cover-zero">0</span>';
  return `<div class="review-shelf-book">
      <button type="button" class="review-cover" data-cover="${coverSlotOf(title)}" data-act="book-list" data-book="${esc(bookId)}">
        <span class="review-cover-main">
          <span class="review-cover-t">《${esc(title)}》</span>
          <span class="review-cover-m">${totalCards} 张卡片 · 上次复习 ${esc(relTime(row.lastReviewedAt, now))}</span>
          <span class="review-cover-progress">
            <span class="review-cover-bar"><i style="width:${pct}%"></i></span>
            <span class="review-cover-pct">掌握 ${pct}%</span>
          </span>
        </span>
        <span class="review-cover-side">
          <span class="review-cover-due">${dueNum}<span class="review-cover-due-l">待复习</span></span>
          <span class="review-cover-tag" data-st="${esc(status.key)}">${esc(status.label)}</span>
        </span>
      </button>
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

/* ---------- 书内卡片列表（第四阶段A：章节分组 / 复选框批量 / 编辑 / 暂停） ---------- */
/* 列表的临时 UI 状态都不落库：离开这一屏就该回到默认。
   尤其是 showPaused，如果记住上次的展开状态，用户下次进来会以为「卡片少了一半」。 */
let showPaused = false;          // 是否显示已暂停卡片（默认不显示，契约 3.4）
let selected = new Set();        // 已勾选的卡片 id，批量操作的唯一对象
let activeChapKey = '';          // 最近一次勾选所在的章节组，「全选本章」以它为准
let collapsedChaps = new Set();  // 被折叠的章节组 key
let pausedToggleEl = null;       // 「显示已暂停」开关的常驻节点，跨重绘复用（见 syncPausedToggle）

async function openCardList(bookId) {
  if (!bookId) { void openFolders(); return; }
  view = 'cards';
  cardsMode = 'list';
  activeBookId = String(bookId);
  activeBook = null;
  cardList = [];
  listDueCount = 0;
  expanded = new Set();
  resetListState();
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
    /* 这里不再排序：顺序完全由分组决定（组间章节序、组内 due 升序），
       在取数处再排一次只会让两处口径分叉（契约 3.1） */
    cardList = Array.isArray(cards) ? cards.slice() : [];
    renderCardList();
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
  }
}

/* 重新取数并重绘：编辑 / 暂停 / 恢复 / 批量操作之后统一走这里。
   为什么不直接改内存里的 cardList：setCardsState 是在事务里改库，
   内存副本若不同步就会在下次重绘时把旧 state 画回去，用户会以为操作没生效。 */
async function refreshCardList() {
  if (!activeBookId) return;
  const token = ++seq;
  try {
    const now = Date.now();
    const [cards, due] = await Promise.all([
      storage.listCards(activeBookId),
      storage.countDueCardsByBook(activeBookId, now)
    ]);
    if (token !== seq) return;
    cardList = Array.isArray(cards) ? cards.slice() : [];
    listDueCount = due;
    pruneListState();
    renderCardList();
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
  }
}

/* 库里的卡片可能被别的入口删掉（删书、恢复备份），
   选择集与展开集必须跟着收缩，否则会出现「已选 1 张」但一张都勾不上的鬼状态 */
function pruneListState() {
  const ids = new Set(cardList.map(c => c.id));
  for (const id of Array.from(selected)) if (!ids.has(id)) selected.delete(id);
  for (const id of Array.from(expanded)) if (!ids.has(id)) expanded.delete(id);
}

function findCard(id) {
  return cardList.find(c => c.id === id) || null;
}

/* 章节组的 key：chapterId 归一成字符串，空值（含 null/undefined/纯空白）统一成 ''
   表示「通用」——它们语义相同，分成多个组只会出现好几个「通用」标题 */
function chapKeyOf(card) {
  return card && card.chapterId != null ? String(card.chapterId).trim() : '';
}

/* 组间比较（契约 3.1）：数字 chapterId 按章节顺序升序；
   非数字的（历史数据里可能有 slug 式 id）排在数字之后、通用之前，按字典序稳定排列；
   通用组（chapterId 为空）永远最后——它不属于任何章节，位置固定才不会随卡片增减乱跳。 */
function compareChap(a, b) {
  const ae = a.chapterId === '' ? 1 : 0;
  const be = b.chapterId === '' ? 1 : 0;
  if (ae !== be) return ae - be;
  const an = /^\d+$/.test(a.chapterId) ? Number(a.chapterId) : null;
  const bn = /^\d+$/.test(b.chapterId) ? Number(b.chapterId) : null;
  if (an !== null && bn !== null) return an - bn;
  if (an !== null) return -1;
  if (bn !== null) return 1;
  return a.chapterId < b.chapterId ? -1 : a.chapterId > b.chapterId ? 1 : 0;
}

/* 分组：一次遍历建桶，避免对每个章节都 filter 一遍全表（卡片多时是 O(n²)）。
   组内按 due 升序——同一天的卡片里先到期先看，和队列的顺序保持一致。 */
function groupByChapter(cards) {
  const map = new Map();
  for (const card of cards) {
    const key = chapKeyOf(card);
    let group = map.get(key);
    if (!group) {
      group = { chapterId: key, title: '', cards: [] };
      map.set(key, group);
    }
    group.cards.push(card);
    /* 标题取组内第一张卡的非空值：同一章的卡片理论上标题一致，
       历史数据里个别卡缺标题时用别人补上，比整组显示「未命名章节」有用 */
    if (!group.title) group.title = String(card.chapterTitle || '').trim();
  }
  const groups = Array.from(map.values());
  for (const g of groups) {
    g.cards.sort((a, b) => (Number(a.due) || 0) - (Number(b.due) || 0));
  }
  groups.sort(compareChap);
  return groups;
}

/* 组标题统一成契约 3.1 的「第 N 章 · 标题」。
   麻烦在于卡片自带的 chapterTitle 两种写法都有：cardGen 拼的「第1章 开始」，
   以及阅读器直接抄的目录名「开始」。照搬第一种会得到「第 1 章 · 第1章 开始」，
   所以先把标题里自带的章节号前缀剥掉，再按统一格式拼一次——
   两种数据源最后都落到同一个样子，用户不用去分辨标题是怎么来的。 */
const CHAP_PREFIX_RE = /^第\s*[0-9一二三四五六七八九十百千]+\s*章[\s·:：,，、.\-—]*/;

function chapTitleOf(group) {
  if (group.chapterId === '') return '通用';
  const title = String(group.title || '').trim();
  const numeric = /^\d+$/.test(group.chapterId);
  /* 非数字 chapterId（历史数据里的 slug）没有可靠的章序号，直接用标题，
     硬拼「第 xxx 章」只会造出一个不存在的章节号 */
  if (!numeric) return title || group.chapterId;
  const n = Number(group.chapterId) + 1;
  const rest = title.replace(CHAP_PREFIX_RE, '').trim();
  return rest ? `第${n}章 · ${rest}` : `第${n}章`;
}

/* 当前列表里实际可见的卡片（「显示已暂停」关掉时排除暂停卡） */
function visibleCards() {
  return showPaused ? cardList : cardList.filter(c => c.state !== 'suspended');
}

function renderCardList() {
  if (!host) return;
  const now = Date.now();
  const pausedCount = cardList.filter(c => c.state === 'suspended').length;
  const bar = `<div class="review-bar">
      <button class="btn sm" data-act="back-folders">‹ 文件夹</button>
      <div class="review-bar-info">
        <div class="review-bar-t">《${esc(bookTitle(activeBook))}》</div>
        <div class="review-bar-m">共 ${cardList.length} 张卡片 · 今日待复习 ${listDueCount} 张${pausedCount ? ` · 已暂停 ${pausedCount} 张` : ''}</div>
      </div>
      <button class="btn sm" data-act="card-new">＋ 新建卡片</button>
      <button class="btn sm primary" data-act="book-review" data-book="${esc(activeBookId || '')}">开始复习</button>
    </div>`;
  if (!cardList.length) {
    host.innerHTML = `<div class="review-wrap">${bar}<div class="review-card review-done">
        <div class="empty-ill">复</div>
        <div class="review-big">这本书还没有卡片</div>
        <div class="hint mt6">在阅读器里读完一章后，点工具栏的『生成卡片』，也可以直接手动新建一张。</div>
        <div class="review-foot"><button class="btn sm" data-act="shelf">去书库读书</button></div>
      </div></div>`;
    return;
  }
  const visible = visibleCards();
  const groups = groupByChapter(visible);
  const body = groups.length
    ? groups.map(g => chapGroupHTML(g, now)).join('')
    : `<div class="review-card review-done">
        <div class="review-big">没有可显示的卡片</div>
        <div class="hint mt6">这本书的卡片都被暂停了。打开下面的开关可以看到它们并恢复。</div>
      </div>`;
  /* 外壳只建一次，之后只替换里面的内容：工具条与「显示已暂停」开关要跨刷新保住
     自己的 DOM 节点——暂停/编辑/批量操作后列表都会重画，若开关节点每次都被换掉，
     用户手停在上面会点空，浏览器也不会再给它保留焦点。 */
  ensureListShell();
  const barSlot = host.querySelector('.cl-bar');
  if (barSlot) barSlot.innerHTML = bar;
  const listSlot = host.querySelector('.cl-list');
  if (listSlot) listSlot.innerHTML = body;
  syncToolbar();
  syncPausedToggle(pausedCount);
}

function ensureListShell() {
  if (!host) return;
  if (host.querySelector('.cl-shell')) return;
  host.innerHTML = `<div class="review-wrap cl-shell">
      <div class="cl-bar"></div>
      <div class="cl-tools"></div>
      <div class="cl-paused"></div>
      <div class="cl-list"></div>
    </div>`;
}

/* 批量工具条：只有存在选中项时才出现，避免常态占一条视觉噪声 */
function toolbarHTML() {
  if (!selected.size) return '';
  return `<div class="card-toolbar">
      <span class="card-toolbar-n">已选 ${selected.size} 张</span>
      <span class="card-toolbar-sp"></span>
      <button class="btn sm" data-act="bulk-pause">暂停</button>
      <button class="btn sm" data-act="bulk-resume">恢复</button>
      <button class="btn sm" data-act="bulk-select-chap">全选本章</button>
      <button class="btn sm" data-act="bulk-clear">清空选择</button>
    </div>`;
}

function syncToolbar() {
  if (!host) return;
  const tools = host.querySelector('.cl-tools');
  if (tools) tools.innerHTML = toolbarHTML();
}

/* 「显示已暂停」开关做成常驻节点而不是每次重绘的字符串：
   列表刷新（暂停、编辑、批量操作之后都会刷新）若换掉这个节点，
   用户手刚停在上面时会点空，浏览器也不会再给它保留焦点。 */
function ensurePausedToggle() {
  if (pausedToggleEl) return pausedToggleEl;
  const label = document.createElement('label');
  label.className = 'card-paused-toggle';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.dataset.act = 'toggle-paused';
  const text = document.createElement('span');
  label.append(input, text);
  pausedToggleEl = label;
  return label;
}

/* 一张暂停卡都没有时不显示开关：点了没有任何反馈的开关比没有更糟 */
function syncPausedToggle(pausedCount) {
  if (!host) return;
  const slot = host.querySelector('.cl-paused');
  if (!slot) return;
  if (!pausedCount) { slot.innerHTML = ''; return; }
  const label = ensurePausedToggle();
  const input = label.querySelector('input');
  if (input) input.checked = showPaused;
  const text = label.querySelector('span');
  if (text) text.textContent = `显示已暂停（${pausedCount}）`;
  /* replaceChildren 而不是 append：resetListState 会丢掉节点引用，
     重建出来的新节点若只是 append，槽里就会叠出两个开关 */
  slot.replaceChildren(label);
}

function chapGroupHTML(group, now) {
  const key = group.chapterId;
  const collapsed = collapsedChaps.has(key);
  const dueInGroup = group.cards.filter(c => c.state !== 'suspended' && Number(c.due) <= now).length;
  const dueText = key === '' ? `待复习 ${dueInGroup}` : `本章待复习 ${dueInGroup}`;
  /* 「＋ 加入本章」把章节 id 带上，表单据此预选，省掉用户在下拉里翻找 */
  const addBtn = key === ''
    ? '<button class="btn sm" data-act="card-new" data-chap="">＋ 加入通用</button>'
    : `<button class="btn sm" data-act="card-new" data-chap="${esc(key)}">＋ 加入本章</button>`;
  const head = `<div class="card-chap">
      <button class="card-op" data-act="chap-toggle" data-chap="${esc(key)}">${collapsed ? '▸' : '▾'}</button>
      <span class="card-chap-t">${esc(chapTitleOf(group))}</span>
      <span class="card-chap-n">${esc(dueText)} · 共 ${group.cards.length} 张</span>
      <span class="card-chap-sp"></span>
      ${addBtn}
    </div>`;
  if (collapsed) return head;
  return head + group.cards.map(c => cardRowHTML(c, now)).join('');
}

function cardRowHTML(card, now) {
  const stateName = String(card.state || 'new');
  const paused = stateName === 'suspended';
  const open = expanded.has(card.id);
  const checked = selected.has(card.id);
  const dueText = paused ? '已暂停，不参与复习' : `下次复习：${dueLabel(card.due, now)}`;
  /* 章节名不再出现在卡片上（契约 3.1）：组标题已经说明了，重复只会让每行都变长 */
  /* 阶段 3：类型 / 来源标签（旧卡没有字段 → cardMetaOf 给默认值，不改旧记录） */
  const cm = cardMetaOf(card);
  const meta = [
    `<span class="review-state" data-s="${esc(stateName)}">${esc(STATE_LABEL[stateName] || '新卡')}</span>`,
    `<span class="card-type-tag" data-type="${esc(cm.type)}">${esc(cm.typeLabel)}</span>`,
    `<span class="card-source-tag" data-source="${esc(cm.sourceKind)}">${esc(cm.sourceLabel)}</span>`,
    card.importance === 1 ? '<span class="card-important">★ 重点</span>' : '',
    isMastered(card) ? '<span>已掌握</span>' : '',
    `<span>${esc(dueText)}</span>`,
    card.editedAt ? '<span>已编辑</span>' : ''
  ].filter(Boolean).join('<i class="review-dot"></i>');
  return `<div class="card-row${paused ? ' is-paused' : ''}${isMastered(card) ? ' is-mastered' : ''}" data-id="${esc(card.id)}">
      <label class="card-check"><input type="checkbox" data-act="select" data-id="${esc(card.id)}"${checked ? ' checked' : ''}></label>
      <div class="card-main">
        <div class="card-q">${esc(card.question || '这张卡片没有写问题')}</div>
        <div class="card-meta">${meta}</div>
        ${open ? `<div class="card-answer">${answerBodyHTML(card)}</div>` : ''}
      </div>
      <div class="card-ops">
        <div class="card-ops-main">
          <button class="card-op" data-act="expand" data-id="${esc(card.id)}">${open ? '收起答案' : '看答案'}</button>
          <button class="card-op" data-act="card-edit" data-id="${esc(card.id)}">编辑</button>
        </div>
        ${paused
          ? `<button class="card-op" data-act="card-resume" data-id="${esc(card.id)}">恢复</button>`
          : `<button class="card-op is-danger" data-act="card-pause" data-id="${esc(card.id)}">暂停</button>`}
      </div>
    </div>`;
}

function toggleExpand(id) {
  if (!id) return;
  if (expanded.has(id)) expanded.delete(id);
  else expanded.add(id);
  /* 用内存里的副本重绘：再查一次库会让展开动作出现可感知的延迟 */
  renderCardList();
}

function toggleChap(key) {
  const k = key == null ? '' : String(key);
  if (collapsedChaps.has(k)) collapsedChaps.delete(k);
  else collapsedChaps.add(k);
  renderCardList();
}

function toggleSelect(el) {
  const id = el.dataset.id;
  if (!id) return;
  if (el.checked) selected.add(id);
  else selected.delete(id);
  const card = findCard(id);
  if (card) activeChapKey = chapKeyOf(card);
  /* 这里只同步工具条，不重绘列表：复选框的勾选态由浏览器自己维护，
     整表重绘会把刚被点中的节点换掉，用户连着勾两张时第二次点击就落空了。
     工具条的「已选 N 张」必须立刻跟上，否则用户不知道自己的勾选生效没有。 */
  syncToolbar();
}

/* 全选本章：只选「最近一次勾选」所在的那一组（契约 3.2）。
   不选全部可见卡：用户勾了一张第 2 章的卡再说「全选本章」，意思显然是第 2 章。 */
function selectCurrentChapter() {
  const key = activeChapKey;
  const targets = visibleCards().filter(c => chapKeyOf(c) === key);
  if (!targets.length) { toast('这一章没有可选的卡片', 'warn'); return; }
  for (const c of targets) selected.add(c.id);
  renderCardList();
}

/* 批量改状态（契约 3.2）：一次事务提交，避免 N 张卡各开一个事务。
   暂停只有一个目标状态，一次调用即可；恢复则要按每张卡的历史推断目标状态
   （new / learning / review 三种），setCardsState 一次只能给一个 state，
   所以按目标状态分桶，最多三次事务——比逐张 putCard 少一个数量级。
   注意 setCardsState 只写 state，不碰 pausedFrom：批量恢复后库里会留下上一次
   暂停记下的 pausedFrom。这是可接受的——调度字段（due/interval/ease/reps）都没动，
   而下次「单张暂停」时 pauseCard 会用当时的真实 state 覆盖它（cardManage 的实现）。 */
async function bulkSetState(kind) {
  const ids = Array.from(selected);
  if (!ids.length) return;
  let updated = 0;
  try {
    if (kind === 'pause') {
      const res = await storage.setCardsState(ids, 'suspended');
      updated = Number(res && res.updated) || 0;
    } else {
      const buckets = new Map();
      for (const id of ids) {
        const card = findCard(id);
        /* 只有暂停中的卡能「恢复」：混选时把正常的卡跳过，
           否则会把一张复习中的卡改回 learning，白白打断它的间隔 */
        if (!card || card.state !== 'suspended') continue;
        const target = resumeTargetState(card);
        if (!buckets.has(target)) buckets.set(target, []);
        buckets.get(target).push(id);
      }
      for (const [target, list] of buckets) {
        const res = await storage.setCardsState(list, target);
        updated += Number(res && res.updated) || 0;
      }
    }
  } catch (e) {
    toast('批量操作没有存下来：' + (e && e.message ? e.message : e), 'warn');
    return;
  }
  selected = new Set();
  window.dispatchEvent(new CustomEvent('wb:cards-changed'));
  toast(kind === 'pause' ? `已暂停 ${updated} 张卡片` : `已恢复 ${updated} 张卡片`);
  await refreshCardList();
  announceListDue();
}

/* 暂停确认（契约 3.3 文案）：按钮写「暂停」而不是「确定」，
   因为「确定」在用户心里等于「不可撤销」，而这里恰恰是可恢复的 */
function confirmPause() {
  return new Promise(resolve => {
    const body = modal('暂停这张卡片？',
      '<div style="font-size:13px;line-height:1.8">暂停后它不会再出现在复习队列里，卡片和复习进度都保留，随时可以在「已暂停」里恢复。</div>',
      '<button class="btn sm" data-act="close-modal">取消</button><button class="btn sm primary" data-act="pause-yes">暂停</button>');
    const mask = body && body.closest('.modal-mask');
    if (!mask) { resolve(false); return; }
    mask.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'pause-yes') { closeModal(); resolve(true); }
      else if (act === 'close-modal' || e.target.classList.contains('modal-mask')) resolve(false);
    });
  });
}

async function pauseOne(id) {
  const card = findCard(id);
  if (!card || card.state === 'suspended') return;
  if (!await confirmPause()) return;
  try {
    await storage.putCard(pauseCard(card));
    selected.delete(id);
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    toast('已暂停，可在「已暂停」里恢复');
    await refreshCardList();
    announceListDue();
  } catch (e) {
    toast('暂停没有保存下来：' + (e && e.message ? e.message : e), 'warn');
  }
}

async function resumeOne(id) {
  const card = findCard(id);
  if (!card || card.state !== 'suspended') return;
  try {
    await storage.putCard(resumeCard(card));
    selected.delete(id);
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    toast('已恢复，会重新进入复习队列');
    await refreshCardList();
    announceListDue();
  } catch (e) {
    toast('恢复没有保存下来：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* 列表改动后同步「今日待复习」徽标。不能复用 announceDue：
   那个函数算的是队列的 total - doneCount，列表模式下这两个变量是 0，会报出 0 张。 */
function announceListDue() {
  window.dispatchEvent(new CustomEvent('wb:review-due', {
    detail: { count: Math.max(0, Number(listDueCount) || 0), bookId: activeBookId }
  }));
}

/* ---------- 新建 / 编辑表单（契约 4 节，两者共用一套） ---------- */
/* 章节下拉的选项来源：这本书里已经出现过的章节 + 「通用」。
   不读 TOC：卡片可能来自已改名的章节，用库里实际存在的 chapterId 才不会出现
   「选了某章但保存后落到通用」的错位。
   preselectTitle 只在编辑时给：让预选项带上这张卡自己的章节标题，
   否则保存时会被同组别的卡的标题顶替，用户没改章节却看到章节名变了。 */
function chapterOptionsHTML(preselect, preselectTitle) {
  const seen = new Map();
  for (const card of cardList) {
    const key = chapKeyOf(card);
    if (!seen.has(key)) seen.set(key, { chapterId: key, title: String(card.chapterTitle || '').trim() });
  }
  /* 「通用」永远在选项里（契约 4 节）：哪怕这本书现在一张通用卡都没有，
     用户也得能把一张卡移出章节，否则只能被迫挂到某一章下面 */
  if (!seen.has('')) seen.set('', { chapterId: '', title: '' });
  /* 预选值可能是库里还没有卡片的章节（编辑旧卡时可能），补一个选项：
     否则 select 会默默回落到第一项，用户没动下拉，保存后章节却被改掉 */
  if (!seen.has(preselect)) seen.set(preselect, { chapterId: preselect, title: '' });
  if (preselectTitle) seen.get(preselect).title = String(preselectTitle).trim();
  const groups = Array.from(seen.values());
  groups.sort(compareChap);
  return groups.map(g => {
    const selectedAttr = g.chapterId === preselect ? ' selected' : '';
    return `<option value="${esc(g.chapterId)}" data-title="${esc(g.title)}"${selectedAttr}>${esc(chapTitleOf(g))}</option>`;
  }).join('');
}

/* 章节标题兜底：下拉有时给不出标题（组里没有卡写过、或卡片本来就没写），
   这时按 chapterId 推一个默认名，保证卡片上永远有可读的章节名 */
function chapterTitleFor(chapterId, title) {
  const t = String(title == null ? '' : title).trim();
  if (t) return t;
  if (chapterId === '') return '通用';
  return /^\d+$/.test(chapterId) ? `第${Number(chapterId) + 1}章` : '通用';
}

/* 打开表单：mode='new' 新建，mode='edit' 编辑。
   标题与提交按钮文案不同，字段与校验完全共用——分开写两份必然有一边漏改。 */
function openCardForm({ mode, card, chapterId }) {
  /* 编辑请求却拿不到卡片（列表刚被别的入口刷新过）时直接放弃：
     若继续往下走会退化成「新建」，用户点「编辑」却得到一张空白新卡，很容易误存 */
  if (mode === 'edit' && !card) { toast('这张卡片已经不在列表里了', 'warn'); return; }
  const editing = mode === 'edit';
  const src = editing ? card : null;
  const preselect = editing ? chapKeyOf(card) : (chapterId == null ? '' : String(chapterId));
  const points = Array.isArray(src && src.keyPoints) ? src.keyPoints.join('\n') : '';
  /* 阶段 3：类型 / 来源 / 关联结构（旧卡缺字段时 cardMetaOf 给默认值） */
  const curMeta = editing ? cardMetaOf(src) : { type: 'concept', sourceKind: 'user', concepts: [], example: '', counterfactual: '' };
  const bodyHTML = `<div class="card-form">
      <label><span>问题<span class="req">*</span></span>
        <textarea id="cfQ" rows="3" placeholder="卡片正面，一句话提问">${esc(src ? src.question : '')}</textarea>
        <div class="card-form-err" id="cfQErr"></div>
      </label>
      <label><span>答案<span class="req">*</span></span>
        <textarea id="cfA" rows="4" placeholder="卡片背面，参考答案">${esc(src ? src.answer : '')}</textarea>
        <div class="card-form-err" id="cfAErr"></div>
      </label>
      <label><span>要点</span>
        <textarea id="cfK" rows="3" placeholder="每行一条">${esc(points)}</textarea>
        <div class="card-form-hint">每行一条，保存成要点列表；留空也可以。</div>
      </label>
      <label><span>原文摘录</span>
        <input id="cfX" placeholder="可选，书里的原句" value="${esc(src ? src.excerpt : '')}">
      </label>
      <label><span>所属章节</span>
        <select id="cfChap">${chapterOptionsHTML(preselect, editing ? src.chapterTitle : '')}</select>
        <div class="card-form-hint">不属于任何章节的卡片归到「通用」，一样会进入复习队列。</div>
      </label>
      <div class="row2">
        <label><span>卡片类型</span>
          <select id="cfType">${CARD_TYPES.map(t => `<option value="${t}"${curMeta.type === t ? ' selected' : ''} title="${esc(CARD_TYPE_NOTES[t])}">${esc(CARD_TYPE_LABELS[t])}</option>`).join('')}</select>
        </label>
        <label><span>来源类别</span>
          <select id="cfSrc">${SOURCE_KINDS.map(k => `<option value="${k}"${curMeta.sourceKind === k ? ' selected' : ''}>${esc(SOURCE_KIND_LABELS[k])}</option>`).join('')}</select>
        </label>
      </div>
      <label><span>关联概念</span>
        <input id="cfConcepts" placeholder="用逗号分隔，如：提取练习，间隔重复" value="${esc(curMeta.concepts.join('，'))}">
      </label>
      <label><span>现实例子（可选）</span>
        <textarea id="cfExample" rows="2" placeholder="这个知识点解释了什么现象？">${esc(curMeta.example)}</textarea>
      </label>
      <label><span>反事实 / 应用问题（可选）</span>
        <textarea id="cfCf" rows="2" placeholder="反过来会怎样？还能用在哪里？">${esc(curMeta.counterfactual)}</textarea>
      </label>
      <label class="set-check"><input type="checkbox" id="cfImp"${src && src.importance === 1 ? ' checked' : ''}><span>标为重点（复习队列优先）</span></label>
    </div>`;
  const footHTML = `<button class="btn sm" data-act="close-modal">取消</button>
      <button class="btn sm primary" data-act="card-save">${editing ? '保存' : '创建卡片'}</button>`;
  const body = modal(editing ? '编辑卡片' : '新建卡片', bodyHTML, footHTML);
  if (!body) return;
  const mask = body.closest('.modal-mask');
  const q = body.querySelector('#cfQ');
  if (q) q.focus();
  mask.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'card-save') void submitCardForm({ editing, card: src, mask });
  });
  /* 回车提交只拦单行输入框（原文摘录）：textarea 里回车是换行，
     在多行框上拦回车会让用户没法写分段答案 */
  mask.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target && e.target.id === 'cfX') {
      e.preventDefault();
      void submitCardForm({ editing, card: src, mask });
    }
  });
}

function fieldValue(mask, sel) {
  const el = mask.querySelector(sel);
  return el ? String(el.value == null ? '' : el.value).trim() : '';
}

function setFieldError(mask, sel, text) {
  const el = mask.querySelector(sel);
  if (el) el.textContent = text || '';
}

/* 提交：校验失败只在字段下方写红字，弹窗保持打开（契约 4 节）——
   关掉弹窗会让用户辛苦写的内容全丢，这是表单最不能犯的错 */
async function submitCardForm({ editing, card, mask }) {
  const question = fieldValue(mask, '#cfQ');
  const answer = fieldValue(mask, '#cfA');
  const keyRaw = fieldValue(mask, '#cfK');
  const excerpt = fieldValue(mask, '#cfX');
  /* 阶段 3：类型 / 来源 / 关联结构 / 重要程度 */
  const type = fieldValue(mask, '#cfType') || 'concept';
  const sourceKind = fieldValue(mask, '#cfSrc') || 'user';
  const concepts = fieldValue(mask, '#cfConcepts').split(/[，,、\n]/).map(s => s.trim()).filter(Boolean);
  const example = fieldValue(mask, '#cfExample');
  const counterfactual = fieldValue(mask, '#cfCf');
  const impEl = mask.querySelector('#cfImp');
  const importance = !!(impEl && impEl.checked);
  const sel = mask.querySelector('#cfChap');
  const chapterId = sel ? String(sel.value == null ? '' : sel.value) : '';
  const opt = sel && sel.selectedOptions && sel.selectedOptions[0];
  /* 标题跟着选中项走，兜底保证非空：卡片上没有章节名时列表分组会退化成一个空标题 */
  const chapterTitle = chapterTitleFor(chapterId, opt ? opt.dataset.title : '');

  let ok = true;
  setFieldError(mask, '#cfQErr', question ? '' : '问题不能为空');
  if (!question) ok = false;
  setFieldError(mask, '#cfAErr', answer ? '' : '答案不能为空');
  if (!answer) ok = false;
  if (!ok) return;

  const keyPoints = keyRaw ? keyRaw.split('\n').map(s => s.trim()).filter(Boolean) : [];
  const saveBtn = mask.querySelector('[data-act="card-save"]');
  if (saveBtn) saveBtn.disabled = true;
  try {
    let next;
    if (editing) {
      /* 编辑前重读一次库里的卡：applyEdit 是「展开原对象再覆盖白名单字段」，
         拿界面上的旧副本去展开，会把期间别处刚算好的 due/interval 覆盖回旧值 */
      const fresh = await storage.getCards([card.id]).then(list => (Array.isArray(list) && list[0]) || null).catch(() => null);
      next = applyEdit(fresh || card, { question, answer, keyPoints, excerpt, chapterId, chapterTitle, type, sourceKind, concepts, example, counterfactual, importance });
    } else {
      next = newCard({ bookId: activeBookId, question, answer, keyPoints, excerpt, chapterId, chapterTitle, type, sourceKind, concepts, example, counterfactual, importance });
    }
    await storage.putCard(next);
    closeModal();
    window.dispatchEvent(new CustomEvent('wb:cards-changed'));
    toast(editing ? '卡片已保存，复习进度不变' : '卡片已创建，可以马上复习');
    await refreshCardList();
    announceListDue();
  } catch (e) {
    /* 校验类错误来自 cardManage（必填抛中文），显示在字段下方并保持弹窗；
       存储类错误也留在这里提示，重试时用户不用重新填一遍 */
    const msg = e && e.message ? String(e.message) : String(e);
    if (/问题/.test(msg)) setFieldError(mask, '#cfQErr', msg);
    else if (/答案/.test(msg)) setFieldError(mask, '#cfAErr', msg);
    else toast('保存失败：' + msg, 'warn');
    if (saveBtn) saveBtn.disabled = false;
  }
}

/* ---------- 复习队列：主动回忆 → 提示 → 答案反馈 → 自评 → 调度 ----------
   阶段 4 起不再「看答案 → 四档自评」：先只显示问题（答案默认隐藏）→
   用户用自己的话回忆 / 我暂时想不起来 → 逐级提示（可选）→ 提交后 AI 对照
   关键要点评估 → 显示参考答案 → 自评回忆难度 → 按 1/3/7/16/35 阶梯安排。
   看过答案（未先尝试）→ 明确记为未提取成功（outcome=again），不能算成功主动回忆。 */

let recall = null;      // 当前卡的回忆状态（freshRecall 的形状）
let attemptId = 0;      // 当前卡的 AI 评估序号：换卡 / 重试后旧响应作废
let snoozedCount = 0;   // 本轮「稍后再来」的张数（空队列文案用）
let dailyGoal = 3;      // 本轮每日重点张数（librarySettings.study.memory.dailyGoal）
let autoStartRequest = null;  // 阶段 5：首页跳来的一次性「直接开今日重点队列」请求

/** 首页「开始今天的回忆」用：下次 mountReview 时直接进队列（bookId=null → 全局）。 */
export function requestReviewAutoStart({ bookId = null } = {}) {
  autoStartRequest = { bookId };
}

function freshRecall() {
  return {
    phase: 'recall',      // recall | assessing | feedback | done
    answer: '',           // 用户写的回忆（AI 失败时也不能丢）
    hintsUsed: 0,
    peeked: false,        // 没尝试就看了答案
    gaveUp: false,        // 点了「我暂时想不起来」
    ai: null,             // normalizeRecallAssessment 的结果
    aiError: '',
    selfRating: null,
    outcome: null,
    needsConfirm: false,
    aiCapped: false,
    decision: null,
    log: null,
    elaboration: null,
    elaborationAnswer: ''
  };
}

function memoryConfig() {
  let s = {};
  try { s = librarySettings.get() || {}; } catch { s = {}; }
  const mem = (s.study && s.study.memory) || {};
  return { ladder: normalizeLadder(mem.ladder), dailyGoal: clampDailyGoal(mem.dailyGoal) };
}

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
  renderLoading('正在排今天的重点复习…');
  try {
    const now = Date.now();
    dailyGoal = memoryConfig().dailyGoal;
    const [book, count, rows] = await Promise.all([
      activeBookId ? storage.getBook(activeBookId).catch(() => null) : Promise.resolve(null),
      activeBookId ? storage.countDueCardsByBook(activeBookId, now) : storage.countDueCards(now),
      activeBookId
        ? storage.listDueCardsByBook(activeBookId, now, QUEUE_FETCH_LIMIT)
        : storage.listDueCards(now, QUEUE_FETCH_LIMIT)
    ]);
    if (token !== seq) return;
    activeBook = book;
    /* 继续复习时已复习数要加回来，否则「今日待复习」会凭空变少 */
    total = count + doneCount;
    /* 阶段 4：只把「今日重点」前 dailyGoal 张放进本轮队列；其余留在后续队列。
       到期总数 total 仍来自 count（不是 queue.length）——不隐藏到期卡片。 */
    const dq = buildDailyQueue(Array.isArray(rows) ? rows : [], { now, dailyGoal });
    queue = dq.focus;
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

/* ---------- 渲染：按 recall.phase 分状态 ---------- */

function recallHTML(card) {
  if (!recall) return '';
  if (recall.phase === 'assessing') return assessingHTML();
  if (recall.phase === 'feedback') return feedbackHTML(card);
  if (recall.phase === 'done') return doneHTML(card);
  return recallPromptHTML(card);
}

function recallPromptHTML(card) {
  const hints = buildRecallHints(card);
  const shown = shownHintCount(recall.hintsUsed, hints.length);
  const hintList = shown > 0
    ? `<ol class="recall-hints">${hints.slice(0, shown).map(h => `<li>${esc(h)}</li>`).join('')}</ol>`
    : '';
  const hintBtn = shown < hints.length
    ? `<button class="btn" data-act="recall-hint">${esc(hintButtonLabel(recall.hintsUsed, hints.length))}</button>`
    : `<span class="hint recall-no-hint">没有更多提示了</span>`;
  return `<div class="recall-box recall-prompt">
      <div class="recall-tip">先合上书，用自己的话回忆一遍（大约 30 秒，不强制计时）。先作答，再看答案。</div>
      <textarea id="recallAnswer" class="inp recall-input" rows="4" placeholder="用自己的话写下你的回忆…">${esc(recall.answer)}</textarea>
      ${hintList}
      <div class="review-actions recall-actions">
        <button class="btn primary" data-act="recall-submit">提交我的回忆</button>
        <button class="btn" data-act="recall-cant">我暂时想不起来</button>
        ${hintBtn}
        <button class="btn" data-act="reveal">显示答案</button>
        <button class="btn" data-act="recall-snooze">稍后再来</button>
      </div>
      <div class="hint recall-boundary">你的回答只保存在本机；点「提交我的回忆」时，问题、参考答案和你的回答会发送到当前配置的模型服务做评估。</div>
    </div>`;
}

function assessingHTML() {
  return `<div class="recall-box">
      <div class="recall-your-answer"><span class="recall-k">你的回忆</span><div class="recall-a-text">${esc(recall.answer)}</div></div>
      <div class="recall-loading"><span class="spin"></span> 正在对照参考答案，看你的回忆覆盖了什么…</div>
    </div>`;
}

function aiAssessmentHTML() {
  const ai = recall.ai;
  if (ai) {
    const covered = Array.isArray(ai.covered) ? ai.covered : [];
    const missed = Array.isArray(ai.missed) ? ai.missed : [];
    return `<div class="recall-ai${ai.uncertain ? ' is-uncertain' : ''}">
        <div class="recall-ai-head">
          <span class="recall-ai-k">AI 参考评估</span>
          <span class="recall-ai-q" data-q="${esc(ai.quality)}">${esc(OUTCOME_LABELS[ai.quality] || ai.quality)}</span>
          ${ai.uncertain ? '<span class="recall-uncertain">AI 不确定，请以你的判断为准</span>' : ''}
        </div>
        ${covered.length ? `<div class="recall-ai-row"><span class="recall-ai-l">覆盖到的</span>${covered.map(x => `<span class="pill">${esc(x)}</span>`).join(' ')}</div>` : ''}
        ${missed.length ? `<div class="recall-ai-row"><span class="recall-ai-l">可能遗漏</span>${missed.map(x => `<span class="pill">${esc(x)}</span>`).join(' ')}</div>` : ''}
        ${ai.note ? `<div class="recall-ai-note">${esc(ai.note)}</div>` : ''}
        <div class="hint">AI 的评估只是参考，不是绝对的能力测量。</div>
      </div>`;
  }
  if (recall.aiError) {
    return `<div class="recall-ai recall-ai-error">
        <div class="recall-ai-k">AI 评估暂时不可用</div>
        <div class="recall-ai-note">${esc(recall.aiError)}</div>
        <div class="hint">你的回答没有丢。可以对照参考答案自评，也可以重试 AI 评估。</div>
        <button class="btn sm" data-act="recall-ai-retry">重试 AI 评估</button>
      </div>`;
  }
  return '';
}

function selfRateHTML() {
  const ai = recall.ai;
  const tip = ai && !ai.uncertain
    ? '最终结果会同时参考 AI 评估与你的自评，取更保守的一档。'
    : '以你的判断为准。';
  return `<div class="recall-selfrate">
      <div class="recall-rate-title">这次回忆有多难？选最接近的一项</div>
      <div class="review-grades recall-grades">${OUTCOMES.map(o =>
        `<button class="review-grade recall-rate" data-act="recall-rate" data-r="${o}"><span>${esc(OUTCOME_LABELS[o])}</span><small>${esc(OUTCOME_NOTES[o])}</small></button>`).join('')}</div>
      <div class="hint">${esc(tip)}</div>
    </div>`;
}

function feedbackHTML(card) {
  /* 看过答案 / 点了「想不起来」：没有成功回忆可言 → 只给「按未记住安排」一个出口。 */
  if (recall.peeked || recall.gaveUp) {
    const note = recall.peeked
      ? '你还没有尝试回忆就看了答案——这次不会记为成功回忆。下次先试着自己想一想。'
      : '没关系，想不起来很正常。先看看答案，明天会再安排一次。';
    return `<div class="recall-box">
        <div class="recall-peek-note">${esc(note)}</div>
        ${answerHTML(card)}${excerptHTML(card)}
        <div class="review-actions">
          <button class="btn primary" data-act="recall-peek-continue">按未记住安排（1 天后再来）</button>
        </div>
      </div>`;
  }
  return `<div class="recall-box">
      ${recall.answer
        ? `<div class="recall-your-answer"><span class="recall-k">你的回忆</span><div class="recall-a-text">${esc(recall.answer)}</div></div>`
        : ''}
      ${aiAssessmentHTML()}
      ${answerHTML(card)}${excerptHTML(card)}
      ${selfRateHTML()}
    </div>`;
}

function doneHTML(card) {
  const d = recall.decision || {};
  const elab = recall.elaboration;
  const rating = recall.peeked ? '看过答案（未记成功）' : (OUTCOME_LABELS[recall.outcome] || '');
  return `<div class="recall-box recall-done-box">
      <div class="recall-done-title">已记录这次回忆</div>
      <div class="recall-next-due">下次复习：<b>${esc(dueLabel(d.dueAfter))}</b> · ${esc(fmtDueDate(d.dueAfter))}</div>
      <div class="recall-decision-line">本次评价：<b>${esc(rating)}</b> · ${esc(explainDecision(d))}</div>
      ${recall.needsConfirm ? '<div class="hint">AI 不确定，已按你的自评记录。</div>' : ''}
      ${recall.aiCapped ? '<div class="hint">AI 评估比你自己的判断更保守，本次按更保守的一档安排。</div>' : ''}
      ${elab ? `<div class="recall-elab">
          <div class="recall-elab-head">再想一步（可选）· ${esc(elab.label)}</div>
          <div class="recall-elab-q">${esc(elab.question)}</div>
          <textarea id="recallElab" class="inp recall-elab-input" rows="2" placeholder="可写可不写；写下你的联想会随本次复习记录保存在本机">${esc(recall.elaborationAnswer)}</textarea>
          <div class="recall-elab-actions">
            <button class="btn sm" data-act="elab-switch">换一个角度</button>
            <span class="hint">只问一个，不想答可以直接「下一张」。</span>
          </div>
        </div>` : ''}
      <div class="review-actions"><button class="btn primary" data-act="recall-next">下一张</button></div>
    </div>`;
}

function fmtDueDate(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n)) return '';
  const d = new Date(n);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/* ---------- 主动回忆：交互动作 ---------- */

function recallCard() {
  return queue[pos] || null;
}

async function submitRecall() {
  if (saving || !recall || recall.phase !== 'recall') return;
  const card = recallCard();
  if (!card) return;
  const text = String(recall.answer || '').trim();
  if (!text) { toast('先写下你的回忆，或者点「我暂时想不起来」', 'warn'); return; }
  recall.answer = text;
  await runAssess(card);
}

async function runAssess(card) {
  recall.phase = 'assessing';
  recall.ai = null;
  recall.aiError = '';
  const my = ++attemptId;
  paintCard();
  try {
    const ai = await assessRecallAnswer({ card, answer: recall.answer, hintsUsed: recall.hintsUsed });
    if (my !== attemptId || !recall) return;
    recall.ai = ai;
  } catch (e) {
    if (my !== attemptId || !recall) return;
    recall.ai = null;
    recall.aiError = (e && e.message) ? String(e.message) : String(e);
  }
  if (my !== attemptId || !recall) return;
  recall.phase = 'feedback';
  paintCard();
}

function retryAssess() {
  if (saving || !recall || recall.phase !== 'feedback' || recall.peeked || recall.gaveUp) return;
  const card = recallCard();
  if (!card) return;
  void runAssess(card);
}

function showHint() {
  if (!recall || recall.phase !== 'recall') return;
  const hints = buildRecallHints(recallCard() || {});
  recall.hintsUsed = shownHintCount(recall.hintsUsed, hints.length) + 1;
  paintCard();
}

function cantRecall() {
  if (saving || !recall || recall.phase !== 'recall') return;
  recall.gaveUp = true;
  recall.phase = 'feedback';
  paintCard();
}

function peekAnswer() {
  if (saving || !recall || recall.phase !== 'recall') return;
  recall.peeked = true;
  recall.phase = 'feedback';
  paintCard();
}

async function snoozeCurrent() {
  if (saving || !recall || recall.phase !== 'recall') return;
  const card = recallCard();
  if (!card) return;
  saving = true;
  try {
    const next = snoozeCard(card, Date.now());
    await storage.putCard(next);
    queue[pos] = next;
    snoozedCount++;
    pos++;
    saving = false;
    attemptId++;
    toast('已延期到明天，先看下一张', 'ok');
    renderQueue();
  } catch (e) {
    saving = false;
    toast('延期失败：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* 看过答案 / 点「想不起来」→ 固定按未提取成功（again）安排：1 天后再来。 */
async function finishUnsuccessful() {
  if (saving || !recall || recall.phase !== 'feedback' || !(recall.peeked || recall.gaveUp)) return;
  const card = recallCard();
  if (!card) return;
  saving = true;
  const now = Date.now();
  const { ladder } = memoryConfig();
  const outcome = 'again';
  const decision = scheduleDecision(card, { outcome, now, ladder });
  const next = scheduleRecall(card, { outcome, now, ladder });
  const log = buildReviewLog({
    id: uid(), card, decision, outcome, selfRating: null, aiAssessment: null,
    userAnswer: recall.answer, hintsUsed: recall.hintsUsed,
    peeked: recall.peeked, latencyMs: now - shownAt, now
  });
  try {
    await storage.putCard(next);
    await storage.putReviewLog(log);
  } catch (e) {
    saving = false;
    toast('记录没有存下来：' + (e && e.message ? e.message : e), 'warn');
    return;
  }
  queue[pos] = next;
  recall.outcome = outcome;
  recall.decision = decision;
  recall.log = log;
  recall.elaboration = null;
  recall.phase = 'done';
  recall.needsConfirm = false;
  recall.aiCapped = false;
  doneCount++;
  saving = false;
  window.dispatchEvent(new CustomEvent('wb:cards-changed'));
  announceDue();
  paintCard();
}

async function rateRecall(rating) {
  if (saving || !recall || recall.phase !== 'feedback') return;
  if (recall.peeked || recall.gaveUp) return;
  if (!OUTCOMES.includes(rating)) return;
  const card = recallCard();
  if (!card) return;
  saving = true;
  const now = Date.now();
  const { ladder } = memoryConfig();
  const comb = combineRecallOutcome(rating, recall.ai);
  const outcome = comb.outcome;
  const decision = scheduleDecision(card, { outcome, now, ladder });
  const next = scheduleRecall(card, { outcome, now, ladder });
  const log = buildReviewLog({
    id: uid(), card, decision, outcome, selfRating: rating,
    aiAssessment: recall.ai || null, userAnswer: recall.answer,
    hintsUsed: recall.hintsUsed, peeked: false,
    latencyMs: now - shownAt, now
  });
  try {
    await storage.putCard(next);
    await storage.putReviewLog(log);
  } catch (e) {
    saving = false;
    toast('记录没有存下来：' + (e && e.message ? e.message : e), 'warn');
    return;
  }
  queue[pos] = next;
  recall.selfRating = rating;
  recall.outcome = outcome;
  recall.needsConfirm = comb.needsUserConfirm;
  recall.aiCapped = comb.aiCapped;
  recall.decision = decision;
  recall.log = log;
  recall.elaboration = pickElaboration(next, { outcome, seed: Math.max(0, (Number(next.reviewCount) || 1) - 1) });
  recall.elaborationAnswer = '';
  recall.phase = 'done';
  doneCount++;
  if (outcome === 'good' || outcome === 'strong' || outcome === 'transfer') goodCount++;
  saving = false;
  window.dispatchEvent(new CustomEvent('wb:cards-changed'));
  announceDue();
  paintCard();
}

async function nextCard() {
  if (saving || !recall || recall.phase !== 'done') return;
  const text = String(recall.elaborationAnswer || '').trim();
  if (recall.elaboration && recall.log && text) {
    saving = true;
    recall.log.elaboration = { ...recall.elaboration, answer: text.slice(0, 1000) };
    try { await storage.putReviewLog(recall.log); }
    catch (e) { saving = false; toast('联想没有存下来：' + (e && e.message ? e.message : e), 'warn'); return; }
    saving = false;
  }
  attemptId++;
  pos++;
  renderQueue();
}

function switchElaboration() {
  if (!recall || !recall.elaboration) return;
  const card = recallCard();
  if (!card) return;
  const kind = nextElaborationKind(card, recall.elaboration.kind);
  recall.elaboration = { kind, label: ELABORATION_LABELS[kind], question: elaborationQuestion(card, kind) };
  recall.elaborationAnswer = '';
  paintCard();
}

function onRecallInput(e) {
  if (!recall) return;
  if (e.target.id === 'recallAnswer') recall.answer = e.target.value;
  else if (e.target.id === 'recallElab') recall.elaborationAnswer = e.target.value;
}

function onRecallKeydown(e) {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
  if (e.target.id === 'recallAnswer') { e.preventDefault(); void submitRecall(); }
  else if (e.target.id === 'recallElab') { e.preventDefault(); void nextCard(); }
}

function renderQueue() {
  if (!host) return;
  if (pos < queue.length) { showCard(); return; }
  if (doneCount > 0) { void renderDone(); return; }
  renderQueueEmpty();
}

function showCard() {
  shownAt = Date.now();
  excerptOpen = false;
  recall = freshRecall();
  attemptId++;
  paintCard();
}

function paintCard() {
  const card = queue[pos];
  if (!card || !host) return;
  const overdue = overdueDaysOf(card, Date.now());
  host.innerHTML = `<div class="review-wrap">${topBar()}<div class="review-card">
      <div class="review-meta">
        <span>${esc(card.chapterTitle || '未命名章节')}</span>
        <i class="review-dot"></i>
        <span>${esc(dueLabel(card.due))}</span>
        ${overdue > 0 ? `<span class="review-overdue">已逾期 ${overdue} 天</span>` : ''}
        ${Number(card.importance) === 1 ? '<span class="card-important">★ 重点</span>' : ''}
      </div>
      <div class="review-q">${esc(card.question || '这张卡片没有写问题')}</div>
      ${recallHTML(card)}
    </div></div>`;
}

/* 当前复习范围的名字：书内复习显示书名，全局复习显示「全部书籍」（契约 3.4 要求顶部标明） */
function scopeName() {
  return activeBookId ? `《${bookTitle(activeBook)}》` : '全部书籍';
}

function topBar() {
  const remaining = Math.max(0, total - doneCount);
  const inRound = Math.min(pos + 1, queue.length);
  /* 超限只提示、照常复习：按钮和队列都不做任何裁剪 */
  const soft = total > SOFT_CAP
    ? `<div class="review-soft">今日到期 ${total} 张，已超过建议的 ${SOFT_CAP} 张，可以明天继续——想接着复习也没问题，不会拦你。</div>`
    : '';
  const rest = Math.max(0, remaining - (queue.length - pos));
  return `<div class="review-bar">
      <button class="btn sm" data-act="back-folders">‹ 文件夹</button>
      <div class="review-bar-info">
        <div class="review-count">今日待复习 <b>${remaining}</b> 张</div>
        <div class="review-pos">${esc(scopeName())} · 今日重点 ${inRound} / ${queue.length} 张 · 共 ${total} 张到期</div>
      </div>
    </div>
    <div class="review-focus-note">每日重点 ${dailyGoal} 张（可在「设置 → 复习与记忆」调整）· 还有 ${rest} 张到期留在后续队列</div>${soft}`;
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
  const cm = cardMetaOf(card);
  /* 阶段 3：关联概念 / 现实例子 / 反事实或应用问题（可选；旧卡没有就不显示） */
  const extras = [
    cm.concepts.length
      ? `<div class="review-extra review-extra-concepts"><span class="review-extra-k">关联概念</span>${cm.concepts.map(x => `<span class="pill">${esc(x)}</span>`).join(' ')}</div>`
      : '',
    cm.example
      ? `<div class="review-extra review-extra-example"><span class="review-extra-k">例子</span>${esc(cm.example)}</div>`
      : '',
    cm.counterfactual
      ? `<div class="review-extra review-extra-cf"><span class="review-extra-k">反事实 / 应用</span>${esc(cm.counterfactual)}</div>`
      : ''
  ].filter(Boolean).join('');
  return `<div class="review-a">${esc(card.answer || '这张卡片没有写参考答案')}</div>
      ${points.length ? `<ol class="review-points">${points.map(p => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}${extras}`;
}

function answerHTML(card) {
  return `<div class="review-answer">${answerBodyHTML(card)}</div>`;
}

function renderLoading(text) {
  if (!host) return;
  host.innerHTML = `<div class="review-wrap"><div class="review-loading"><span class="spin"></span> ${esc(text || '正在读取…')}</div></div>`;
}

function renderQueueEmpty() {
  if (!host) return;
  const inBook = !!activeBookId;
  const title = snoozedCount > 0
    ? '今天先到这里'
    : (inBook ? `《${esc(bookTitle(activeBook))}》今天没有到期的卡片` : '今天没有到期的卡片');
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="empty-ill">复</div>
      <div class="review-big">${title}</div>
      <div class="hint mt6">${snoozedCount > 0
        ? '剩下的已经延期到明天。'
        : (inBook ? '换一本有到期卡片的书，或者回书库接着读。' : '读完章节后可以生成卡片，明天再来复习。')}</div>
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
      <div class="review-big">${stillDue > 0 ? '今日重点复习完成' : '这一轮复习完成了'}</div>
      <div class="hint mt6">${esc(scopeName())} · 间隔重复靠的是每天来一次，今天评过的卡片会按新的间隔出现。</div>
      <div class="review-stats">
        <div class="review-stat"><div class="review-n">${doneCount}</div><div class="review-l">本次完成</div></div>
        <div class="review-stat"><div class="review-n">${rate}%</div><div class="review-l">正确率（良好及以上）</div></div>
        <div class="review-stat"><div class="review-n">${tomorrowDue}</div><div class="review-l">明日预计复习</div></div>
      </div>
      ${stillDue > 0 ? `<div class="review-soft review-gap">今日重点 ${dailyGoal} 张已完成。${activeBookId ? '这本书' : '今天'}还有 ${stillDue} 张到期，留在后续队列里——接着来或留到明天都行，没有隐藏。</div>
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
  if (act === 'reveal') { peekAnswer(); }
  else if (act === 'recall-hint') { showHint(); }
  else if (act === 'recall-submit') { void submitRecall(); }
  else if (act === 'recall-cant') { cantRecall(); }
  else if (act === 'recall-rate') { void rateRecall(el.dataset.r); }
  else if (act === 'recall-peek-continue') { void finishUnsuccessful(); }
  else if (act === 'recall-next') { void nextCard(); }
  else if (act === 'recall-snooze') { void snoozeCurrent(); }
  else if (act === 'recall-ai-retry') { retryAssess(); }
  else if (act === 'elab-switch') { switchElaboration(); }
  else if (act === 'toggle-excerpt') { excerptOpen = !excerptOpen; paintCard(); }
  else if (act === 'more') { void loadQueue(); }
  else if (act === 'reload') { void reloadCurrent(); }
  else if (act === 'shelf') bus.emit('goto-shelf');
  else if (act === 'all-review') { void startQueue(null); }
  else if (act === 'book-review') { void startQueue(el.dataset.book || null); }
  else if (act === 'book-list') { void openCardList(el.dataset.book || null); }
  else if (act === 'back-folders') { void openFolders(); }
  else if (act === 'expand') { toggleExpand(el.dataset.id); }
  /* --- 书内列表（第四阶段A）：只在 cardsMode==='list' 时可达，queue 分支不受影响 --- */
  else if (act === 'select') { toggleSelect(el); }
  else if (act === 'toggle-paused') { showPaused = !!el.checked; renderCardList(); }
  else if (act === 'chap-toggle') { toggleChap(el.dataset.chap); }
  else if (act === 'card-new') { openCardForm({ mode: 'new', chapterId: el.dataset.chap }); }
  else if (act === 'card-edit') { openCardForm({ mode: 'edit', card: findCard(el.dataset.id) }); }
  else if (act === 'card-pause') { void pauseOne(el.dataset.id); }
  else if (act === 'card-resume') { void resumeOne(el.dataset.id); }
  else if (act === 'bulk-pause') { void bulkSetState('pause'); }
  else if (act === 'bulk-resume') { void bulkSetState('resume'); }
  else if (act === 'bulk-select-chap') { selectCurrentChapter(); }
  else if (act === 'bulk-clear') { selected = new Set(); renderCardList(); }
}

/* 恢复备份会整体替换卡片，队列里存的还是旧对象，必须丢掉重读 */
function reloadCurrent() {
  if (view === 'cards' && cardsMode === 'queue') return loadQueue();
  if (view === 'cards' && activeBookId) return openCardList(activeBookId);
  return openFolders();
}

/* 阶段 4.4：复习页的内存缓存/瞬时状态失效登记到 CacheRegistry（与其他缓存同一入口）。
   恢复备份会整体换掉卡片集合：队列里存的是旧对象、选择集里的 id 可能已经不存在
   （不清空的话「已选 N 张」会指向一批再也勾不上的幽灵卡片），所以统一重置。 */
registerCache('library.review.state', {
  events: [CACHE_EVENTS.DATA_RESTORED],
  invalidate: () => {
    resetQueueState();
    cardList = [];
    expanded = new Set();
    resetListState();
  }
});
/* 视图刷新不是缓存失效：数据恢复后若正在复习页，重新拉数据重绘。
   （CacheRegistry 的 window 监听先于本监听注册，上面 reset 已先执行。） */
window.addEventListener(CACHE_EVENTS.DATA_RESTORED, () => {
  if (!host || !host.isConnected || state.screen !== 'review') return;
  seq++;
  void reloadCurrent();
});
