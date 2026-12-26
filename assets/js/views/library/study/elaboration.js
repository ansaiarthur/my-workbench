/* 阶段 4 · elaboration（意义与结构）三类引导（纯函数）
   ────────────────────────────────────────────────────────────────
   需求 6.3：
     1. phenomenon  —— 解释了什么现象？
     2. connection  —— 与已有知识有什么关系？
     3. counterfactual —— 反过来会怎样？
   适用策略：
     · 概念卡优先「现象 / 相近概念」；原理机制卡优先「为什么 / 条件反过来」；
       应用迁移卡优先「换一个场景怎么用」。
     · 只有本次回忆成功（good / strong / transfer）才给一项 elaboration；
       想不起或只想起一部分时先完成基础回忆，不叠加追问。
     · 一次只给一个问题（不要求同时回答三个）；可换一个角度 / 跳过。
   模板只使用卡片已有字段（concepts / example / counterfactual），不额外调模型。 */
import { cardMetaOf, cardTypeOf } from './cardSchema.js';

export const ELABORATION_KINDS = Object.freeze(['phenomenon', 'connection', 'counterfactual']);
export const ELABORATION_LABELS = Object.freeze({
  phenomenon: '解释现象',
  connection: '已有知识的关系',
  counterfactual: '反事实推演'
});
export const ELABORATION_NOTES = Object.freeze({
  phenomenon: '这个知识点能解释现实中的什么现象、行为或问题？',
  connection: '它和你已经知道的哪个观点相同、不同或矛盾？',
  counterfactual: '如果把前提、条件或因果方向反过来，会发生什么？'
});

/* 按卡片类型决定优先问哪一种（只是一次的顺序，不是每次三问）。 */
const PREFERRED = {
  concept: ['phenomenon', 'connection', 'counterfactual'],
  mechanism: ['counterfactual', 'phenomenon', 'connection'],
  application: ['connection', 'counterfactual', 'phenomenon']
};
const SUCCESS_OUTCOMES = ['good', 'strong', 'transfer'];

/** 给定卡片 + 一种 elaboration，返回问题文本（不抛错）。 */
export function elaborationQuestion(card, kind) {
  const c = card && typeof card === 'object' ? card : {};
  const cm = cardMetaOf(c);
  const type = cardTypeOf(c);
  if (kind === 'phenomenon') {
    if (type === 'application') return '这类做法能解释现实中的什么现象或问题？换个领域还成立吗？';
    return '这个知识点能解释现实中的什么现象、行为或问题？';
  }
  if (kind === 'connection') {
    if (cm.concepts.length) return `它和「${cm.concepts[0]}」有什么关系——相同、不同，还是矛盾？`;
    return ELABORATION_NOTES.connection;
  }
  /* counterfactual：卡片自己带的反事实 / 应用问题最贴切，直接用；没有就用通用模板。 */
  if (cm.counterfactual) return cm.counterfactual;
  if (type === 'application') return '换一个场景：在另一个情境里，你会怎样用上它？';
  if (type === 'mechanism') return '如果前提或条件反过来，还会发生吗？为什么？';
  return ELABORATION_NOTES.counterfactual;
}

/** 三种角度的问题列表（UI 的「换一个角度」用；每次只显示其中一个）。 */
export function elaborationCandidates(card) {
  return ELABORATION_KINDS.map(kind => ({
    kind,
    label: ELABORATION_LABELS[kind],
    question: elaborationQuestion(card, kind)
  }));
}

/**
 * 按本次结果挑一个 elaboration：只有成功回忆才返回对象，否则 null。
 * seed（如 reviewCount）只影响先问哪一种，不会改变「只问一个」。
 * @returns {{kind:string,label:string,question:string}|null}
 */
export function pickElaboration(card, { outcome, seed = 0 } = {}) {
  if (!SUCCESS_OUTCOMES.includes(outcome)) return null;
  const order = PREFERRED[cardTypeOf(card)] || ELABORATION_KINDS;
  const i = ((Math.floor(Number(seed) || 0) % order.length) + order.length) % order.length;
  const kind = order[i];
  return { kind, label: ELABORATION_LABELS[kind], question: elaborationQuestion(card, kind) };
}

/** 换一个角度：按卡片类型的优先顺序，取当前这一种的下一种（循环）。 */
export function nextElaborationKind(card, currentKind) {
  const order = PREFERRED[cardTypeOf(card)] || ELABORATION_KINDS;
  const i = order.indexOf(currentKind);
  return order[(i + 1 + order.length) % order.length];
}
