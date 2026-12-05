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
/* 上一章整书进度要超过这个值才算「读过」，过滤从目录直接跳章的情况（契约 1.2） */
const PREV_FRACTION_MIN = 0.8;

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
 * 为什么要求 prevFraction > 0.8：从目录跳到第 10 章时 prevIndex 是第 9 章，
 *   但 prevFraction 可能只有 0.1，不能认为「读完了第 9 章」。
 *
 * 【近似的局限，务必知悉】prevFraction 是整书进度，不是单章进度（契约 1.2 的已知简化）。
 * 因此存在两类误判：
 *  1. 漏触发（假阴性）：从目录直接跳到整书 60% 的位置时，prevFraction 只有 0.6，
 *     即使上一章其实已经读完，也会被判成「没读完」而漏掉这次提问。
 *  2. 误触发（假阳性）：在读一本 10 章的书、当前在第 3 章时，整书进度已经到 0.85，
 *     此后随便翻到下一章都会满足 > 0.8，哪怕第 3 章只看了一页。
 * 真正的修法是按单章滚动位置算章内进度（foliate 的 section 内 fraction），
 * 留给第三阶段 B 或后续改进；本阶段按契约先用整书进度近似。
 */
function checkNextChapter(ctx) {
  return ctx.prevIndex !== null
    && ctx.currIndex > ctx.prevIndex
    && ctx.prevFraction > PREV_FRACTION_MIN;
}

/* TODO(第三阶段B): 本章读完 —— 用单章进度（章内首尾 CFI / 章节滚动位置）替代整书进度，
   章内进度 > 阈值（例如 0.95）即判定读完，可解决上面 nextChapter 的两类误判。
   依赖 foliate 的 section 内位置信息，第三阶段 B 才做 CFI 定位，故本阶段不实现。 */
function checkProgressDone(_ctx) {
  return false; /* 未实现：永远不判定结束，避免半成品逻辑误触发提问 */
}

/* TODO(第三阶段B): 滚动到底 —— 在 scrolled 流下监听文档滚动，容器滚动到距底部 N px
   以内即判定读完；paginated 流下没有「底」的概念，需要退化为翻到最后一页。
   依赖 renderer 的滚动事件与各文档高度，属于阅读器内部状态，故本阶段不实现。 */
function checkScrollBottom(_ctx) {
  return false; /* 未实现 */
}

/* TODO(第三阶段B): 停留够久 —— 用 ctx.prevDwellMs 与 settings.study.trigger.dwellTime.ms
   比较，超过阈值即判定结束（配合 dwellTime.enabled 开关）。需要先在 reader 侧可靠地
   累计「在同一章内的可见时长」（切后台/失焦应暂停计时），故本阶段不实现。 */
function checkDwellTime(_ctx) {
  return false; /* 未实现 */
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
 *   currFraction / prevDwellMs / flow / settings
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
