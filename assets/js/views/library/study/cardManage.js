/*
 * 卡片管理逻辑：编辑 / 暂停 / 恢复 / 手动新建 / 「已掌握」派生判定（第四阶段A 契约 2 节）。
 *
 * 为什么单独成文件：这几件事的规则（尤其是「编辑不许碰调度字段」）一旦散落到
 * review.js 的按钮回调里，每个入口都要自己记得保护 due / interval / ease / reps，
 * 漏一个就会把用户的复习计划打乱，而这种破坏是静默的——卡片看起来还在，进度已经废了。
 * 所以把规则收进纯函数：调用方只能拿到一个「安全的新对象」，想改坏也没接口。
 *
 * 纯函数、零依赖（只用 uid 生成 id）、不碰 DOM 与 storage，才能用 node 直接跑验证。
 */

import { uid } from '../../../lib/ui.js';
import { normalizeCardType, normalizeSourceKind } from './cardSchema.js';

const DEFAULT_EASE = 2.5;
/* 「已掌握」的间隔门槛：SM-2 本身没有「掌握」概念，间隔长到 3 周实际就是记住了。
   这是 Anki 的常用口径，契约 1.3 定死 21 天。 */
const MASTERED_INTERVAL = 21;

/* 编辑白名单：只有「内容」可以改。
   调度字段（id / bookId / due / interval / ease / reps / lapses / state / createdAt）
   故意不在名单里——用户明确要求「编辑后复习进度不变」，白名单是唯一入口。 */
const EDITABLE_FIELDS = [
  'question',
  'answer',
  'keyPoints',
  'excerpt',
  'chapterId',
  'chapterTitle',
  'cfi',
  /* 阶段 3：卡片类型 / 来源类别 / 关联结构 / 重要程度（都是内容字段，不影响调度） */
  'type',
  'sourceKind',
  'concepts',
  'example',
  'counterfactual',
  'importance'
];

/* 暂停后可恢复的三个状态。'suspended' 不能作为恢复目标，
   'mastered' 只是展示态（契约 1.3），都不该写进 state。 */
const RESUMABLE_STATES = ['new', 'learning', 'review'];

/* 统一把输入压成去空白的字符串。卡片字段来自 textarea，用户很容易带上首尾空白，
   存库前不清掉，列表里就会出现「明明没改却显示已编辑」的假变更。 */
function asText(value) {
  return String(value == null ? '' : value).trim();
}

/* keyPoints 的唯一出口：必须是字符串数组。
   表单是一行一条，空行要丢掉，否则卡片上会出现空白要点。 */
function asKeyPoints(value) {
  if (!Array.isArray(value)) return [];
  return value.map(asText).filter(Boolean);
}

/* 读数值并兜底：null / undefined / '' 视为缺字段，
   避免 Number(null) === 0 把「没答过」误当成「reps 为 0 且 lastGrade 为 0」。 */
function num(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asCard(card) {
  return card && typeof card === 'object' ? card : {};
}

/**
 * 恢复目标状态推断（契约 1.1）。
 * 优先用 pausedFrom：它是暂停那一刻的真实状态，比按历史反推更准。
 * 没有 pausedFrom（旧数据，契约 1.2 不做迁移）时按复习历史推断：
 *   reps === 0      → 'new'       从没答对过，当作新卡重新进队列
 *   lastGrade < 3   → 'learning'  上次答错了，进重学
 *   其余            → 'review'    正常复习
 * 注意 reps === 0 排在 lastGrade 前面：答错时 scheduler 会把 reps 清零，
 * 所以「答错过且没再答对」的卡会落到 'new' 分支——这是契约规定的顺序，照做。
 * @param {object} card
 * @returns {'new'|'learning'|'review'}
 */
export function resumeTargetState(card) {
  const src = asCard(card);

  /* pausedFrom 只有是三个合法状态之一才采信：历史数据或手改过的库可能塞进
     任意字符串，直接回填会让 state 变成调度器不认识的值（scheduler 只认四个）。 */
  if (RESUMABLE_STATES.includes(src.pausedFrom)) return src.pausedFrom;

  const reps = Math.max(0, Math.floor(num(src.reps, 0)));
  if (reps === 0) return 'new';

  const grade = num(src.lastGrade, null);
  if (grade !== null && grade < 3) return 'learning';

  return 'review';
}

/**
 * 编辑卡片内容：只改白名单字段，调度状态原样保留。
 * 白名单外的 patch 字段静默忽略（不抛错）：调用方常把整张卡的表单数据传进来，
 * 里面本来就带着 id / due 之类，为此报错只会让调用方多写一层过滤。
 * @param {object} card  原卡片（不修改入参）
 * @param {object} patch 只取白名单里的字段
 * @returns {object} 新对象
 */
export function applyEdit(card, patch) {
  const src = asCard(card);
  const p = asCard(patch);
  const now = Date.now();
  /* 从原卡片展开：所有调度字段天然带上原值，白名单字段再逐个覆盖。
     这个顺序是「调度字段不被改」的根本保证——不存在任何一条路径能从 patch 写进 due。 */
  const next = { ...src };

  for (const key of EDITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(p, key)) continue;
    if (key === 'keyPoints' || key === 'concepts') next[key] = asKeyPoints(p[key]);
    else if (key === 'type') next.type = normalizeCardType(p.type);
    else if (key === 'sourceKind') next.sourceKind = normalizeSourceKind(p.sourceKind);
    else if (key === 'importance') next.importance = (p.importance === true || p.importance === 1 || p.importance === '1') ? 1 : 0;
    else next[key] = asText(p[key]);
  }

  /* 这里故意不校验 question/answer 是否为空：必填校验属于表单（契约 4 节，红字提示不关弹窗），
     本函数只管「能改哪些字段」。在这里再抛一次会让同一个错误有两个出口，
     调用方还得分辨该显示哪一条；而且测试常用只有调度字段的最小卡片做夹具，抛错会误伤。 */

  next.updatedAt = now;
  next.editedAt = now; // 契约 1.2 新增字段，列表据此显示「已编辑」
  return next;
}

/**
 * 暂停卡片（契约 0 节：删除的性质是暂停，卡片与进度都保留，可恢复）。
 * 幂等：已经暂停的再点一次不覆盖 pausedFrom，否则「暂停 → 暂停」会把
 * 第一次记下的真实来源状态冲成 'suspended'，之后就永远恢复不回去了。
 * @param {object} card
 * @returns {object} 新对象
 */
export function pauseCard(card) {
  const src = asCard(card);
  const now = Date.now();
  if (src.state === 'suspended') return { ...src, updatedAt: now };
  return { ...src, state: 'suspended', pausedFrom: src.state, updatedAt: now };
}

/**
 * 恢复暂停的卡片：state 由 resumeTargetState 推断，并清掉 pausedFrom。
 * 为什么要清：留着它会让下次暂停再恢复时读到上一次的旧值，
 * 而且一张正常卡带着 pausedFrom 在库里也会误导排查。
 * @param {object} card
 * @returns {object} 新对象
 */
export function resumeCard(card) {
  const src = asCard(card);
  const target = resumeTargetState(src);
  /* 用解构剔除 pausedFrom 而不是设成 undefined：JSON 序列化后 undefined 键会消失，
     不如当场删干净，避免库里出现 "pausedFrom": null 这种半吊子状态。 */
  const { pausedFrom, ...rest } = src;
  return { ...rest, state: target, updatedAt: Date.now() };
}

/**
 * 手动新建一张卡片（契约 2 节 + 4 节必填）。
 * 默认值全部对齐 cardGen 归一化后的新卡，这样手动卡和 AI 卡在调度器眼里没有区别。
 * @param {object} opts
 * @param {string} opts.bookId
 * @param {string} opts.question  必填
 * @param {string} opts.answer    必填
 * @param {string[]} [opts.keyPoints]
 * @param {string} [opts.excerpt]
 * @param {string} [opts.cfi]
 * @param {string} [opts.chapterId]      允许空字符串 = 通用卡片
 * @param {string} [opts.chapterTitle]   为空时按 chapterId 兜底
 * @returns {object} 新对象
 */
export function newCard({
  bookId,
  question,
  answer,
  keyPoints,
  excerpt,
  cfi,
  chapterId,
  chapterTitle,
  type,
  sourceKind,
  concepts,
  example,
  counterfactual,
  importance
} = {}) {
  const q = asText(question);
  const a = asText(answer);
  /* 必填校验抛中文错：调用方直接把 message 显示在字段下方（契约 4 节：不关闭表单）。 */
  if (!q) throw new Error('问题不能为空');
  if (!a) throw new Error('答案不能为空');

  const now = Date.now();
  const cid = asText(chapterId);
  /* 章节标题兜底：通用卡片固定写「通用」（契约 2 节）；
     有 chapterId 却没标题时，数字章节沿用 cardGen 的「第 N 章」命名，否则同样归「通用」。 */
  let title = asText(chapterTitle);
  if (!title) title = /^\d+$/.test(cid) ? `第 ${Number(cid) + 1} 章` : '通用';

  return {
    id: uid(),
    bookId: asText(bookId),
    chapterId: cid,
    chapterTitle: title,
    cfi: asText(cfi),
    question: q,
    answer: a,
    keyPoints: asKeyPoints(keyPoints),
    excerpt: asText(excerpt),
    /* 阶段 3：类型 / 来源 / 关联结构 / 重要程度（默认：概念理解卡 · 用户个人理解） */
    type: normalizeCardType(type),
    sourceKind: normalizeSourceKind(sourceKind, 'user'),
    concepts: asKeyPoints(concepts),
    example: asText(example),
    counterfactual: asText(counterfactual),
    importance: (importance === true || importance === 1 || importance === '1') ? 1 : 0,
    createdAt: now,
    /* 新卡立即到期：加完就能在复习页看到，否则用户会以为没保存成功 */
    due: now,
    interval: 0,
    ease: DEFAULT_EASE,
    reps: 0,
    lapses: 0,
    state: 'new',
    lastGrade: null,
    generatedBy: 'manual',
    updatedAt: now
  };
}

/**
 * 是否已掌握（契约 1.3）：派生态，不写进 state 字段。
 * 暂停的卡即使间隔再长也不算掌握——它当前不在复习队列里。
 * @param {object} card
 * @returns {boolean}
 */
export function isMastered(card) {
  const src = asCard(card);
  /* 缺 interval 时 Number(undefined) 是 NaN，比较结果为 false，正好是想要的默认 */
  return Number(src.interval) >= MASTERED_INTERVAL && src.state !== 'suspended';
}
