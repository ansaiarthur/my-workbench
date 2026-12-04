/* 复习页 · 自评模式（契约 3.2）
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

let host = null;
/* 每次挂载自增：异步回调只认最新一次，否则切走 Tab 后旧队列会回写进新界面 */
let seq = 0;
let queue = [];
let pos = 0;
let total = 0;        // 今日到期总数（含本次已复习），剩余量用它减已复习数得出
let doneCount = 0;
let goodCount = 0;
let shownAt = 0;      // 问题出现的时刻，用于算 latencyMs
let revealed = false;
let excerptOpen = false;
let saving = false;

export function mountReview(root) {
  host = root || $('#libBody');
  if (!host) return;
  seq++;
  queue = []; pos = 0; total = 0; doneCount = 0; goodCount = 0;
  revealed = false; excerptOpen = false; saving = false;
  host.onclick = onClick;
  void load();
}

/* ---------- 数据 ---------- */
async function load() {
  const token = seq;
  renderLoading();
  try {
    const now = Date.now();
    const [count, rows] = await Promise.all([
      storage.countDueCards(now),
      storage.listDueCards(now, QUEUE_LIMIT)
    ]);
    if (token !== seq) return;
    /* 继续复习时已复习数要加回来，否则「今日待复习」会凭空变少 */
    total = count + doneCount;
    queue = rows;
    pos = 0;
    announceDue();
    render();
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
  }
}

function announceDue() {
  window.dispatchEvent(new CustomEvent('wb:review-due', { detail: { count: Math.max(0, total - doneCount) } }));
}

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
    render();
  } catch (e) {
    /* 落库失败就别前进：让用户还能对同一张卡再评一次，而不是静默丢一张 */
    saving = false;
    setGradesDisabled(false);
    toast('评分没有存下来：' + (e && e.message ? e.message : e), 'warn');
  }
}

/* ---------- 渲染 ---------- */
function render() {
  if (!host) return;
  if (pos < queue.length) { showCard(); return; }
  if (doneCount > 0) { void renderDone(); return; }
  renderEmpty();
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

function topBar() {
  const remaining = Math.max(0, total - doneCount);
  /* 超限只提示、照常复习：按钮和队列都不做任何裁剪 */
  const soft = total > SOFT_CAP
    ? `<div class="review-soft">今日到期 ${total} 张，已超过建议的 ${SOFT_CAP} 张，可以明天继续——想接着复习也没问题，不会拦你。</div>`
    : '';
  return `<div class="review-top">
      <div class="review-count">今日待复习 <b>${remaining}</b> 张</div>
      <div class="review-pos">第 ${Math.min(pos + 1, queue.length)} / ${queue.length} 张</div>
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

function answerHTML(card) {
  const points = Array.isArray(card.keyPoints)
    ? card.keyPoints.filter(p => p != null && String(p).trim())
    : [];
  return `<div class="review-answer">
      <div class="review-a">${esc(card.answer || '这张卡片没有写参考答案')}</div>
      ${points.length ? `<ol class="review-points">${points.map(p => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}
    </div>`;
}

function gradeHTML() {
  return `<div class="review-grades">${GRADES.map(g =>
    `<button class="review-grade" data-act="grade" data-g="${g.g}"><span>${g.name}</span><small>${g.note}</small></button>`).join('')}</div>`;
}

function setGradesDisabled(disabled) {
  if (!host) return;
  host.querySelectorAll('[data-act="grade"]').forEach(b => { b.disabled = disabled; });
}

function renderLoading() {
  if (!host) return;
  host.innerHTML = `<div class="review-wrap"><div class="review-loading"><span class="spin"></span> 正在取今天的复习卡片…</div></div>`;
}

function renderEmpty() {
  if (!host) return;
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="empty-ill">复</div>
      <div class="review-big">今天没有到期的卡片</div>
      <div class="hint mt6">读完章节后可以生成卡片，明天再来复习。</div>
      <div class="review-foot"><button class="btn primary sm" data-act="shelf">去书库读书</button></div>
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
    stillDue = await storage.countDueCards(now);
    tomorrowDue = await storage.countDueCards(tomorrow);
  } catch (e) {
    if (token !== seq) return;
    renderError(e);
    return;
  }
  if (token !== seq || !host || !host.isConnected) return;
  const rate = doneCount ? Math.round((goodCount / doneCount) * 100) : 0;
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="review-big">这一轮复习完成了</div>
      <div class="hint mt6">间隔重复靠的是每天来一次，今天评过的卡片明天起会按新间隔出现。</div>
      <div class="review-stats">
        <div class="review-stat"><div class="review-n">${doneCount}</div><div class="review-l">本次完成</div></div>
        <div class="review-stat"><div class="review-n">${rate}%</div><div class="review-l">正确率（良好及以上）</div></div>
        <div class="review-stat"><div class="review-n">${tomorrowDue}</div><div class="review-l">明日预计复习</div></div>
      </div>
      ${stillDue > 0 ? `<div class="review-soft review-gap">今天还有 ${stillDue} 张到期没复习，接着来或留到明天都行。</div>
        <div class="review-foot"><button class="btn primary sm" data-act="more">继续复习</button></div>` : ''}
      <div class="review-foot"><button class="btn sm" data-act="shelf">去书库读书</button></div>
    </div></div>`;
}

function renderError(e) {
  if (!host) return;
  const upgrade = !!e && e.name === 'StorageUpgradeError';
  host.innerHTML = `<div class="review-wrap"><div class="review-card review-done">
      <div class="review-big">复习暂时打不开</div>
      <div class="hint mt6">${esc(upgrade
        ? '存储升级失败，原有数据仍以只读保留；可以先重建存储再回来。'
        : '读取复习队列失败，稍后重试即可。')}</div>
      <div class="review-foot"><button class="btn sm" data-act="reload">重试</button></div>
    </div></div>`;
}

/* ---------- 事件 ---------- */
function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !host || !host.contains(el)) return;
  const act = el.dataset.act;
  if (act === 'reveal') { revealed = true; paintCard(); }
  else if (act === 'toggle-excerpt') { excerptOpen = !excerptOpen; paintCard(); }
  else if (act === 'grade') { void applyGrade(Number(el.dataset.g)); }
  else if (act === 'more' || act === 'reload') { void load(); }
  else if (act === 'shelf') bus.emit('goto-shelf');
}

/* 恢复备份会整体替换卡片，队列里存的还是旧对象，必须丢掉重读 */
window.addEventListener('wb:data-restored', () => {
  queue = [];
  pos = 0;
  total = 0;
  doneCount = 0;
  goodCount = 0;
  saving = false;
  if (!host || !host.isConnected || state.screen !== 'review') return;
  seq++;
  void load();
});
