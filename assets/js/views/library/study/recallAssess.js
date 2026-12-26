/* 阶段 4 · 记忆强化引擎：AI 回答质量评估（主动回忆的「对照参考答案」环节）
   ────────────────────────────────────────────────────────────────
   需求 6.1 / 12.5–12.6：
     · 不只做关键词匹配 —— 语义正确、措辞不同也算对；
     · 明确的核心要点 / 评分维度；
     · AI 不确定时标 uncertain → 交给用户确认，不能武断判错；
     · 只作参考，不把模型的置信语气当真实正确率。
   纯函数：buildRecallAssessMessages / normalizeRecallAssessment 可直接 node 跑单测；
   assessRecallAnswer 才真正调 llmClient（由 UI 层调用）。 */
import { llmClient } from '../../../lib/llmClient.js';
import { OUTCOMES } from './recallSchedule.js';

/* chatJSON 的期望结构（值写字段说明，和 chapterGuide / feynman 的约定一致）。 */
export const RECALL_ASSESS_SCHEMA = {
  quality: 'again | partial | good | strong | transfer 五档之一',
  covered: ['用户回忆中答对的核心含义（最多 4 条，没有就空数组）'],
  missed: ['最重要的遗漏（最多 4 条，没有就空数组）'],
  note: '一句话反馈（友好、不责备）',
  uncertain: false,
  confidence: 'low | medium | high'
};

export const RECALL_QUALITY_LEVELS = Object.freeze(['again', 'partial', 'good', 'strong', 'transfer']);

const SYSTEM = [
  '你是一名学习教练，正在帮用户做主动回忆练习。请只根据给出的「参考答案」和「关键要点」，判断用户的回忆覆盖了多少核心含义。',
  '规则：',
  '1. 语义正确但措辞不同的回答同样算对，不要只做关键词匹配。',
  '2. quality 五档：again（没想起来或核心概念错误）、partial（想起一部分但有重要遗漏）、good（基本准确，经过思考回忆出来）、strong（准确流畅，能用自己的话解释）、transfer（还能举例或迁移到新情境）。',
  '3. covered 列出用户答对的核心含义；missed 列出最重要的遗漏。各不超过 4 条，没有就空数组。',
  '4. note 用一句话说明理由，语气友好、不责备。',
  '5. 信息不足或无法判断时，把 uncertain 设为 true、confidence 设为 low，不要武断判错。',
  '6. 你的判断只是参考，不是绝对的能力测量。只输出 JSON。'
].join('\n');

/** 拼出评估请求。注意：【用户的回忆】是 mock-llm 识别「这是回忆评估请求」的标记。 */
export function buildRecallAssessMessages({ card, answer, hintsUsed = 0 } = {}) {
  const c = card && typeof card === 'object' ? card : {};
  const points = Array.isArray(c.keyPoints)
    ? c.keyPoints.map(x => String(x == null ? '' : x).trim()).filter(Boolean)
    : [];
  const used = Math.max(0, Math.floor(Number(hintsUsed) || 0));
  const user = [
    '【问题】',
    String(c.question || '').trim(),
    '',
    '【参考答案】',
    String(c.answer || '').trim(),
    '',
    points.length ? '【关键要点】\n' + points.map((p, i) => `${i + 1}. ${p}`).join('\n') : '【关键要点】\n（没有单独列出，请以上面的参考答案为准）',
    '',
    '【用户的回忆】',
    String(answer == null ? '' : answer).trim(),
    '',
    `【提示使用】${used > 0 ? `已看 ${used} 级提示` : '未看提示'}`
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: user }
  ];
}

const QUALITY_ALIASES = {
  none: 'again', wrong: 'again', no: 'again', fail: 'again', failed: 'again', forgotten: 'again',
  some: 'partial', partly: 'partial', incomplete: 'partial',
  basic: 'good', ok: 'good', correct: 'good', normal: 'good',
  strong: 'strong', excellent: 'strong', great: 'strong', fluent: 'strong',
  transfer: 'transfer', apply: 'transfer', application: 'transfer'
};
const CONFIDENCES = ['low', 'medium', 'high'];

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(x => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 4);
}

/**
 * 归一化模型返回：
 *   quality 非法 → partial + uncertain（不把无法判断当成判错）
 *   confidence=low → uncertain
 * 返回结构：{ quality, covered, missed, note, uncertain, confidence }
 */
export function normalizeRecallAssessment(data) {
  const s = data && typeof data === 'object' ? data : {};
  const raw = String(s.quality == null ? '' : s.quality).trim().toLowerCase();
  const quality = OUTCOMES.includes(raw) ? raw : (QUALITY_ALIASES[raw] || '');
  const confidence = CONFIDENCES.includes(String(s.confidence || '').toLowerCase())
    ? String(s.confidence).toLowerCase() : '';
  let uncertain = s.uncertain === true || confidence === 'low';
  let q = quality;
  if (!q) { q = 'partial'; uncertain = true; }
  return {
    quality: q,
    covered: cleanList(s.covered),
    missed: cleanList(s.missed),
    note: String(s.note == null ? '' : s.note).trim().slice(0, 300),
    uncertain,
    confidence: confidence || (uncertain ? 'low' : 'medium')
  };
}

/**
 * 调模型评估这次回忆。失败由调用方 catch（UI 会保留用户回答并允许自评）。
 * @returns {Promise<{quality:string,covered:string[],missed:string[],note:string,uncertain:boolean,confidence:string}>}
 */
export async function assessRecallAnswer({ card, answer, hintsUsed = 0 } = {}) {
  const { data } = await llmClient.chatJSON({
    messages: buildRecallAssessMessages({ card, answer, hintsUsed }),
    schemaHint: RECALL_ASSESS_SCHEMA
  });
  return normalizeRecallAssessment(data);
}
