/* 卡片类型 / 来源类别 / 关联结构（阶段 3：建立高质量卡片与来源记录）
   ────────────────────────────────────────────────────────────────
   需求 7.2 / 7.3：
     · 三种卡片类型：concept 概念理解卡 / mechanism 原理机制卡 / application 应用迁移卡；
     · 来源类别：book 书本知识 / ai AI 延伸讨论 / user 用户个人理解（+ unknown 来源未验证）；
     · 关联结构（可选）：concepts[] 关联概念 / example 现实例子 / counterfactual 反事实或应用问题。

   旧卡片没有这些字段：**不做迁移、不改旧记录**；读取处用这里的 `cardTypeOf` / `sourceKindOf` /
   `cardMetaOf` 给默认值（类型缺省 concept；来源有 excerpt → book，否则 unknown，不冒充书本原文）。
   本文件是纯函数（零依赖，可直接 node 跑）。 */

export const CARD_TYPES = Object.freeze(['concept', 'mechanism', 'application']);
export const CARD_TYPE_LABELS = Object.freeze({
  concept: '概念理解卡', mechanism: '原理机制卡', application: '应用迁移卡'
});
export const CARD_TYPE_NOTES = Object.freeze({
  concept: '用自己的语言解释一个概念，区分相近概念',
  mechanism: '解释某个现象为什么发生、关键因果关系是什么',
  application: '把知识应用到新场景、现实问题或反事实情境'
});

export const SOURCE_KINDS = Object.freeze(['book', 'ai', 'user', 'unknown']);
export const SOURCE_KIND_LABELS = Object.freeze({
  book: '书本知识', ai: 'AI 延伸讨论', user: '用户个人理解', unknown: '来源未验证'
});

export function normalizeCardType(v) {
  return CARD_TYPES.includes(v) ? v : 'concept';
}

export function normalizeSourceKind(v, fallback = 'unknown') {
  return SOURCE_KINDS.includes(v) ? v : fallback;
}

/* 读取处的默认值：旧卡没有 type → concept（最常见、最保守）。 */
export function cardTypeOf(card) {
  return normalizeCardType(card && card.type);
}

/* 旧卡没有 sourceKind：有 excerpt（原文摘录）→ book；没有 → unknown（来源未验证）。
   不把「AI 生成的旧卡」一律说成书本知识，也不把它误标为书籍原文。 */
export function sourceKindOf(card) {
  const k = card && card.sourceKind;
  if (SOURCE_KINDS.includes(k)) return k;
  return String(card && card.excerpt || '').trim() ? 'book' : 'unknown';
}

export function conceptsOf(card) {
  const arr = card && card.concepts;
  return Array.isArray(arr) ? arr.map(x => String(x == null ? '' : x).trim()).filter(Boolean) : [];
}

/* UI 用：一次拿全标签 / 关联结构（都带默认值，不抛错）。 */
export function cardMetaOf(card) {
  const c = card || {};
  const type = cardTypeOf(c);
  const sourceKind = sourceKindOf(c);
  return {
    type, typeLabel: CARD_TYPE_LABELS[type],
    sourceKind, sourceLabel: SOURCE_KIND_LABELS[sourceKind],
    concepts: conceptsOf(c),
    example: String(c.example == null ? '' : c.example).trim(),
    counterfactual: String(c.counterfactual == null ? '' : c.counterfactual).trim()
  };
}

/* 生成新卡时用：模型给的可选结构字段做归一化（不改变任何调度字段）。 */
export function normalizeCardExtras(src) {
  const s = src && typeof src === 'object' ? src : {};
  const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max || 400);
  const concepts = Array.isArray(s.concepts)
    ? s.concepts.map(x => text(x, 80)).filter(Boolean).slice(0, 6)
    : [];
  return {
    type: normalizeCardType(s.type),
    concepts,
    example: text(s.example, 300),
    counterfactual: text(s.counterfactual, 300)
  };
}
