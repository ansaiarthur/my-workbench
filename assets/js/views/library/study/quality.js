/*
 * 判断一道题是否在「考具体数字」。
 *
 * 为什么需要程序化兜底：prompt 里已经写了「不要考精确数字」，但模型的遵循度不稳定，
 * 实测会漏出「标普500 的年复合收益率是多少」这类题。用户明确反馈记不住这些细节，
 * 而复习卡与陪读题的价值是帮人掌握「为什么」和「怎么用」，不是记忆精度。
 *
 * 判定思路：只看问题文本（不看答案），因为考点在问句里。
 * 出现下面任一特征就认为是「考数字」：
 *   1. 问句里带百分比/收益率/年化等财务数字词
 *   2. 问句里有「多少 / 几 / 几个 / 几年 / 几倍」这类询问数量的疑问词
 *   3. 问句里出现裸的数值（如 7.1%、500、1993）
 *
 * 为什么不直接丢掉：题目可能只是「顺带提到」数字，未必在考它。
 * 所以这里只返回判定结果，由调用方决定是丢弃还是降级使用。
 */

/* 财务与统计里常被考的具体数字词 */
const NUMBER_WORDS = [
  '收益率', '年化', '复合收益', '涨幅', '跌幅', '利率', '市盈率', '净值',
  '占比', '百分比', '百分点', '比例', '费率', '佣金', '手续费'
];

/* 询问数量的疑问词。「几」单字容易误伤（「几乎」「几个道理」），所以用词组 */
const QUANTITY_ASK = [
  '多少', '几成', '几年', '几个', '几只', '几次', '几倍', '几位', '几份', '几周', '几个月',
  '多高', '多低', '多大比例', '什么比例', '什么数值'
];

/* 裸数值：7.1%、500 元、1993 年、3 倍、2/3 等 */
const BARE_NUMBER = /\d+(?:\.\d+)?\s*(?:%|％|元|美元|块|年|倍|个月|周|天|次|份|只|点|万亿|亿|万|千)?/;

/**
 * @param {string} question 题目文本
 * @returns {{ numeric: boolean, reason: string }}
 *   numeric 为 true 表示这题在考具体数字，建议丢弃或改写
 */
export function looksNumericQuestion(question) {
  const q = String(question == null ? '' : question);
  if (!q.trim()) return { numeric: false, reason: '' };

  for (const w of NUMBER_WORDS) {
    if (q.includes(w)) return { numeric: true, reason: '数字词:' + w };
  }
  for (const w of QUANTITY_ASK) {
    if (q.includes(w)) return { numeric: true, reason: '询问数量:' + w };
  }
  /* 裸数值：只有出现在问句主体里才算，避免「第 2 章」这类引用被误判。
     做法是先去掉「第 N 章/节/段/页」这种纯引用，再看还有没有数字。 */
  const stripped = q.replace(/第\s*\d+\s*[章节段页条课]/g, '');
  const m = stripped.match(BARE_NUMBER);
  if (m) return { numeric: true, reason: '裸数值:' + m[0] };
  return { numeric: false, reason: '' };
}

/**
 * 从一批卡片里剔除「考数字」的，返回保留的与剔除的。
 * 为什么不直接 filter 掉：调用方可能要提示用户「有 N 张因涉及具体数字被跳过」，
 * 静默丢弃会让人以为生成失败。
 * @param {object[]} cards 每项需有 question 字段
 * @returns {{ kept: object[], dropped: object[] }}
 */
export function splitNumericCards(cards) {
  const kept = [], dropped = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    if (looksNumericQuestion(c?.question).numeric) dropped.push(c);
    else kept.push(c);
  }
  return { kept, dropped };
}
