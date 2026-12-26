/* 费曼式理解验证 · 诊断 Prompt 与归一化（阶段 2）
   ────────────────────────────────────────────────────────────────
   需求 5.2–5.4：
     · 反馈必须包含三部分：你理解正确的部分（correct）/ 最重要的一个盲区（gap）/ 下一步引导（nextStep）；
     · 一次针对性追问（followUp）+ 重新解释（round 1）→ 再判断是否达到当前理解目标（goalMet）；
     · 理解状态四档：尚未理解 unknown / 部分理解 partial / 基本理解 basic / 能够迁移 transfer；
     · 这是参考性的学习反馈，不是绝对客观的能力测量 —— UI 必须写清，且用户可修正。

   本文件是纯函数（零依赖，可直接 node 跑）：不 import 任何模块。
   chapterGuide.js 的 assessGuideAnswer 用 buildDiagnosisMessages / normalizeDiagnosis。 */

export const UNDERSTANDING_LEVELS = Object.freeze(['unknown', 'partial', 'basic', 'transfer']);
export const UNDERSTANDING_LABELS = Object.freeze({
  unknown: '尚未理解', partial: '部分理解', basic: '基本理解', transfer: '能够迁移'
});
export const UNDERSTANDING_NOTES = Object.freeze({
  unknown: '核心概念有明显错误或无法解释',
  partial: '理解主要方向，但存在重要遗漏',
  basic: '能够正确解释核心机制',
  transfer: '可以举例、解释新情境或进行反事实推演'
});

function clamp(v, max) {
  const s = String(v == null ? '' : v).trim();
  if (!max || s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

/* chatJSON 的期望结构：值写成「字段说明字符串」 */
export const DIAGNOSIS_SCHEMA = {
  correct: ['你理解正确的部分（具体，尽量引用读者的话）'],
  gap: '当前最值得修正的「一个」遗漏、错误或概念混淆；没有就留空字符串',
  nextStep: '一句简短解释或一个引导问题，帮助读者继续思考',
  followUp: '针对盲区的一个具体追问（让读者重新解释）；没有盲区就留空字符串',
  understanding: '只能取 unknown | partial | basic | transfer',
  understandingReason: '为什么给这个状态（一句，引用读者回答作证据）',
  goalMet: true
};

/* 模型输出不可信：数组/字符串都收；understanding 只认四档（非法 → unknown，不瞎猜）。 */
export function normalizeDiagnosis(data) {
  const src = data && typeof data === 'object' ? data : {};
  const arr = v => Array.isArray(v)
    ? v.map(x => clamp(x, 240)).filter(Boolean).slice(0, 4)
    : (typeof v === 'string' && v.trim() ? [clamp(v, 240)] : []);
  const level = UNDERSTANDING_LEVELS.includes(src.understanding) ? src.understanding : 'unknown';
  return {
    correct: arr(src.correct),
    gap: clamp(src.gap, 240),
    nextStep: clamp(src.nextStep, 240),
    followUp: clamp(src.followUp, 240),
    understanding: level,
    understandingReason: clamp(src.understandingReason, 200),
    goalMet: src.goalMet === true
  };
}

const SYSTEM = `你是一位学习教练，正在做费曼式理解验证：读者要「用自己的话解释」一个问题，而不是复述原文。
请只输出 JSON，字段如下：
- correct：2-4 条「你理解正确的部分」，具体指出读者已经掌握的内容（尽量引用读者的原话）
- gap：只指出「最重要的一个」盲区（一个遗漏、错误或概念混淆）。没有明显盲区就留空字符串；不要一次列很多问题
- nextStep：「下一步引导」——一句简短解释或一个引导问题，帮助读者继续思考
- followUp：针对这个盲区的一个具体追问（读者重新解释时用）；没有盲区就留空字符串
- understanding：读者当前的理解状态，只能取 unknown | partial | basic | transfer
  · unknown = 尚未理解：核心概念有明显错误或无法解释
  · partial = 部分理解：理解主要方向，但存在重要遗漏
  · basic = 基本理解：能够正确解释核心机制
  · transfer = 能够迁移：能举例、解释新情境或进行反事实推演
- understandingReason：给这个状态的一句理由（引用读者的回答作证据）
- goalMet：是否达到本次理解目标（true / false）
注意：这是参考性的学习反馈，不是绝对客观的能力测量；不确定时宁可保守并说明理由。
不要空泛地说「回答正确」，也不要一次列出大量问题。`;

/* 首轮：读者第一次用自己的话解释；第二轮：看过反馈与追问后的重新解释。
   注意标记：首轮用「【读者解释】」、第二轮用「【读者的重新解释】」——
   tools/mock-llm.js 靠这两个标记（以及 companion 的「【用户的解释】」）区分请求。 */
export function buildDiagnosisMessages({ question, goal = '', answer, round = 0, previous = null, followUp = '', reference = '' } = {}) {
  const ref = reference ? `【参考解释（只用于对照，不要把整段复述给读者）】\n${clamp(reference, 1200)}\n` : '';
  let user;
  if (round > 0) {
    const prev = previous || {};
    user = `【练习问题】${question || '（未提供）'}
【练习目标】${goal || '（未提供）'}
【上一轮反馈】
- 你理解正确的部分：${(Array.isArray(prev.correct) ? prev.correct : []).join('；') || '（无）'}
- 最重要的盲区：${prev.gap || '（无）'}
【追问】${followUp || '（未提供）'}
${ref}
【读者的重新解释】
${answer}

请结合上一轮与这次重新解释，重新判断读者的理解状态（是否达到当前理解目标），按同样的 JSON 结构输出。`;
  } else {
    user = `【练习问题】${question || '（未提供）'}
【练习目标】${goal || '（未提供）'}
${ref}
【读者解释】
${answer}

请按上面的 JSON 结构输出诊断。`;
  }
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
}
