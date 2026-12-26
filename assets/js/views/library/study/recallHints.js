/* 阶段 4 · 主动回忆的逐级提示（纯函数）
   ────────────────────────────────────────────────────────────────
   需求 6.1：用户想不起来时，可以先显示逐级提示，再显示完整答案。
   提示只给「方向 / 结构 / 关键词」，不直接给出完整答案；每一级都比上一级多透露一点。
   提示来自卡片已有的字段（concepts / excerpt / type / keyPoints / answer），不额外调模型。 */
import { cardMetaOf, CARD_TYPE_LABELS, CARD_TYPE_NOTES } from './cardSchema.js';

function clip(text, max) {
  const s = String(text == null ? '' : text).trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/**
 * 返回 1–3 条提示（从模糊到具体）。空卡也至少给一条方向提示，不会抛错。
 * @param {object} card
 * @returns {string[]}
 */
export function buildRecallHints(card) {
  const c = card && typeof card === 'object' ? card : {};
  const cm = cardMetaOf(c);
  const keyPoints = Array.isArray(c.keyPoints)
    ? c.keyPoints.map(x => String(x == null ? '' : x).trim()).filter(Boolean)
    : [];
  const answer = String(c.answer == null ? '' : c.answer).trim();
  const excerpt = String(c.excerpt == null ? '' : c.excerpt).trim();
  const hints = [];

  /* 第 1 级：方向（类型 / 关联概念 / 原文语境），不涉及答案本身。 */
  if (cm.concepts.length) {
    hints.push(`想一想它和这些概念的关系：${cm.concepts.join('、')}`);
  } else if (excerpt) {
    hints.push(`回到原文的语境想一想：「${clip(excerpt, 50)}」`);
  } else {
    hints.push(`这是一张「${CARD_TYPE_LABELS[cm.type]}」——${CARD_TYPE_NOTES[cm.type]}。`);
  }

  /* 第 2 级：结构（要点条数 + 第一条的开头），不直接给完整要点。 */
  if (keyPoints.length) {
    const first = keyPoints[0];
    const n = Math.min(8, Math.max(2, Math.floor(first.length / 3)));
    hints.push(`关键要点共 ${keyPoints.length} 条。第一条的开头是「${first.slice(0, n)}…」`);
  } else if (answer) {
    hints.push(`参考答案的开头是「${clip(answer, 16)}」`);
  }

  /* 第 3 级：关键词骨架（每条要点的前几个字），仍不是完整答案。 */
  if (keyPoints.length) {
    hints.push(`试着围绕这些关键词展开：${keyPoints.map(p => clip(p, 10)).join(' / ')}`);
  }

  return hints;
}

/** 第 n 次点「看一点提示」之后显示几条（0-based 输入，钳在 [0, total]）。 */
export function shownHintCount(hintsUsed, total) {
  const t = Math.max(0, Math.floor(Number(total) || 0));
  const n = Math.max(0, Math.floor(Number(hintsUsed) || 0));
  return Math.min(t, n);
}

export function hintButtonLabel(hintsUsed, total) {
  const t = Math.max(0, Math.floor(Number(total) || 0));
  const shown = shownHintCount(hintsUsed, t);
  if (shown >= t) return '没有更多提示了';
  return `看一点提示（${shown + 1}/${t}）`;
}
