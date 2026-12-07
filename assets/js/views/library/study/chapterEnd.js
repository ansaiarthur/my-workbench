/*
 * 章节结束判定（第三阶段A 契约 1.1 / 1.2 / 1.4）。
 * 为什么单独成模块：用户明确要求「保留以后更改判据的冗余」，判定逻辑一旦内联在
 * reader.js 的 onRelocate 里，以后换判据就得改阅读器主流程。这里做成策略表 +
 * 统一入口，新增判据只加一个函数、不动调用方。
 * 纯函数、零依赖、不碰 DOM 与存储，才能用 node 直接跑验证。
 */

/* 判据注册表：key 同时是 settings.study.trigger.strategy 的取值与返回值里的 reason。
   name 只用于 UI / 日志展示。check(ctx) 返回布尔（是否判定为「这一章读完了」）。 */
export const STRATEGIES = {
  nextChapter:  { name: '翻到下一章', check: checkNextChapter },
  progressDone: { name: '本章读完',   check: checkProgressDone },
  scrollBottom: { name: '滚动到底',   check: checkScrollBottom },
  dwellTime:    { name: '停留够久',   check: checkDwellTime }
};

const DEFAULT_STRATEGY = 'nextChapter';
/* 上一章章内进度要超过这个值才算「读过」，过滤从目录直接跳章的情况。
   旧版拿整书 fraction 近似，这里优先用 sectionFraction；没有时回退旧值兼容探针/旧调用。 */
const PREV_FRACTION_MIN = 0.8;
const PROGRESS_DONE_MIN = 0.95;

/* 最近一次已触发过的章节 index。为什么放模块内而不是返回值里：
   契约约定「同一章只触发一次」，调用方（reader.js）不该被迫记住这个状态，
   否则每个调用点都要自己实现去重。 */
let lastTriggeredChapter = null;

/* 未知策略名只警告一次。每次 relocate 都 console.warn 会把控制台刷满，
   反而掩盖真正的问题。按名字记录，换一个错名字仍会再提示一次。 */
const warnedStrategies = new Set();

/**
 * 默认策略：翻到下一章，且上一章确实读过。
 * 为什么要求 currIndex > prevIndex：往回翻是复习前文，不该打断提问（契约 1.2）。
 * 为什么用 sectionFraction：它表示「上一章章内进度」，不是整书 fraction。
 * 从目录跳到整书 60% 时，如果上一章已经读到章末，sectionFraction 仍接近 1，
 * 不会因为整书 fraction=0.6 漏触发；短书后段也不会因为整书 fraction>0.8 就误触发。
 *
 * 兼容：旧调用/测试没有 sectionFraction 时回退到整书 prevFraction（保持原行为）。
 */
function prevProgress(ctx) {
  return Number.isFinite(ctx.prevSectionFraction) ? ctx.prevSectionFraction : ctx.prevFraction;
}

function checkNextChapter(ctx) {
  return ctx.prevIndex !== null
    && ctx.currIndex > ctx.prevIndex
    && prevProgress(ctx) > PREV_FRACTION_MIN;
}

/* 本章读完：有章内进度就按章内 95% 判断；没有旧字段时回退整书进度。
   reader.js 从 foliate 的 relocate 事件读取 sectionFraction，见 foliate/view.js。 */
function checkProgressDone(ctx) {
  if (ctx.prevIndex === null || ctx.currIndex === null || ctx.currIndex <= ctx.prevIndex) return false;
  return prevProgress(ctx) >= PROGRESS_DONE_MIN;
}

/* 滚动到底 —— 需要 reader 侧提供「当前文档是否在底部」；当前没有可靠的
   per-document 底部状态，故仍不启用，避免半成品逻辑误触发提问。 */
function checkScrollBottom(_ctx) {
  return false; /* 未实现 */
}

/* 停留够久 —— reader 已把上一次 relocate 到本次的间隔放进 prevDwellMs。
   只有用户在设置里显式开启 dwellTime 才生效；默认关闭，不会改变现有行为。 */
function checkDwellTime(ctx) {
  const s = ctx.settings && typeof ctx.settings === 'object' ? ctx.settings : {};
  const study = s.study && typeof s.study === 'object' ? s.study : s;
  const trigger = study.trigger && typeof study.trigger === 'object' ? study.trigger : {};
  const dwell = trigger.dwellTime && typeof trigger.dwellTime === 'object' ? trigger.dwellTime : {};
  const ms = Number(dwell.ms);
  return dwell.enabled === true && Number.isFinite(ms) && ms > 0 && ctx.prevDwellMs >= ms;
}

/** 从 ctx.settings 里取策略名。兼容两种传入形状：整份 settings 或已是 settings.study。 */
function resolveStrategyName(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const study = s.study && typeof s.study === 'object' ? s.study : s;
  const trigger = study.trigger && typeof study.trigger === 'object' ? study.trigger : {};
  const raw = trigger.strategy;
  return typeof raw === 'string' && raw ? raw : DEFAULT_STRATEGY;
}

/** 取判据：名字不存在时降级到默认策略并只警告一次（契约要求可替换，但不允许直接崩）。 */
function pickStrategy(name) {
  const key = name;
  if (STRATEGIES[key]) return { key, strategy: STRATEGIES[key] };
  if (!warnedStrategies.has(key)) {
    warnedStrategies.add(key);
    console.warn(`[chapterEnd] 未知的章节结束策略「${key}」，已降级为 ${DEFAULT_STRATEGY}`);
  }
  return { key: DEFAULT_STRATEGY, strategy: STRATEGIES[DEFAULT_STRATEGY] };
}

/** 把可能缺失/越界的进度值收敛到 [0,1]；NaN 视为 0，宁可漏触发也不要误触发。 */
function toFraction(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * 主入口：reader 每次 relocate 调用一次。
 * @param {object} ctx 契约 1.1 的固定字段：prevIndex / currIndex / prevFraction /
 *   currFraction / prevDwellMs / flow / settings；P2 追加可选 prevSectionFraction
 *   （上一章的章内进度，0–1）。
 * @returns {{ended: boolean, chapterIndex: number|null, reason: string}}
 *   chapterIndex 是「被判定为读完」的那一章，即 prevIndex —— 提问要针对刚读完的章节，
 *   而不是刚翻到的 currIndex。ended 为 false 时 chapterIndex 仅作参考。
 */
export function onChapterRelocate(ctx) {
  if (!ctx || typeof ctx !== 'object') {
    return { ended: false, chapterIndex: null, reason: 'invalid' };
  }

  const { key, strategy } = pickStrategy(resolveStrategyName(ctx.settings));

  const prevIndex = Number.isInteger(ctx.prevIndex) ? ctx.prevIndex : null;
  const currIndex = Number.isInteger(ctx.currIndex) ? ctx.currIndex : null;

  /* 往回翻（含跳回同一章）必须清掉去重标记：否则「第 3 章读完 → 翻到第 4 章 → 翻回第 3 章
     → 再翻到第 4 章」时，第 3 章会因为仍在 lastTriggeredChapter 里而被误判为重复触发，
     用户会少一次提问。清掉后重新读到章末可以正常再触发一次。 */
  if (prevIndex !== null && currIndex !== null && currIndex < prevIndex) {
    lastTriggeredChapter = null;
    return { ended: false, chapterIndex: prevIndex, reason: key };
  }

  const normalized = {
    prevIndex,
    currIndex,
    prevFraction: toFraction(ctx.prevFraction),
    currFraction: toFraction(ctx.currFraction),
    /* 章内进度：缺失时保留 null，策略里回退到整书 prevFraction；
       0 是合法值，不能和「缺失」混为一谈。 */
    prevSectionFraction: Number.isFinite(Number(ctx.prevSectionFraction))
      ? toFraction(ctx.prevSectionFraction) : null,
    prevDwellMs: Number.isFinite(Number(ctx.prevDwellMs)) ? Number(ctx.prevDwellMs) : 0,
    flow: ctx.flow === 'scrolled' ? 'scrolled' : 'paginated',
    settings: ctx.settings || {}
  };

  let ended = false;
  try {
    ended = strategy.check(normalized) === true;
  } catch (e) {
    /* 判据内部出错不能把阅读器带崩：当作「没读完」，下一章还能再试 */
    console.warn(`[chapterEnd] 策略「${key}」执行出错，按未结束处理`, e);
    ended = false;
  }
  if (!ended) return { ended: false, chapterIndex: prevIndex, reason: key };

  /* 被判定读完的是上一章。首次 relocate 时 prevIndex 为 null，没有可提问的章节。 */
  const chapterIndex = prevIndex;
  if (chapterIndex === null) return { ended: false, chapterIndex: null, reason: key };

  /* 同一章只触发一次：判据通过但这一章已经问过了，直接吞掉。 */
  if (chapterIndex === lastTriggeredChapter) {
    return { ended: false, chapterIndex, reason: key };
  }
  lastTriggeredChapter = chapterIndex;
  return { ended: true, chapterIndex, reason: key };
}

/** 仅供测试 / 换书时重置去重状态；正常流程不需要调用。 */
export function resetChapterEndState() {
  lastTriggeredChapter = null;
  warnedStrategies.clear();
}
