/* 集合查询解析与比较器（阶段 4.2）
   ────────────────────────────────────────────────────────────────
   把原来内联在 dataApi.js 的 GET 查询逻辑（ids / since / filter / sort / 分页）
   抽成纯函数，语义与原实现逐条对齐（`tools/collectionQuery.test.mjs` 用随机对拍固定）：

     · ids   ：`?ids=a,b` → 只保留 id 命中集合的行，**保持 rows 原顺序**（忽略 ids 顺序与重复）。
     · since ：`recordTime(r)` 非空且 `>= since`（字符串比较；字段取 updatedAt/ts/startedAt/addedAt/createdAt/doneAt 首个有值者）。
     · filter：`filter=k:v,k2:v2` 多条件 AND；值支持 `<= >= < >` 数值比较前缀。
         '=' 规则：actual 为 boolean/number → String(actual) === val；
                   其余 → String(actual ?? '') === val。
         数值比较：Number(actual)、Number(val) 都有限才比较，否则不匹配。
     · sort  ：`sort=-pinned,-updatedAt,id`；布尔→1/0；null/undefined→''；
         两边都是 number → 数值差；否则 `Intl.Collator('zh-CN')` 比较字符串；'-' 为降序。
         （与 String.prototype.localeCompare(..., 'zh-CN') 默认参数等价；Collator 复用更快。）
     · offset/limit：limit = min(1000, max(1, Number(limit) || 200))；offset = max(0, Number(offset) || 0)。
     · countOnly：只返回 { total }。

   本文件不含缓存/索引（索引与查询缓存见 collectionRepository.js 的 query()）。 */

'use strict';

const collator = new Intl.Collator('zh-CN');

/* `since` 比较用：记录里常见的时间字段不统一，取第一个存在的；都没有就返回 ''（不参与匹配）。 */
function recordTime(rec) {
  for (const k of ['updatedAt', 'ts', 'startedAt', 'addedAt', 'createdAt', 'doneAt']) {
    const v = rec && rec[k];
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

/* 解析 filter 字符串 → [{key, op, val}]；格式错误抛 Error（dataApi 捕获转 400）。 */
function parseFilterString(filter) {
  if (!filter) return [];
  return String(filter).split(',').map(s => s.trim()).filter(Boolean).map(s => {
    const i = s.indexOf(':');
    if (i <= 0) throw new Error(`filter 格式应为 字段:值 —— ${s}`);
    const key = s.slice(0, i);
    let op = '=', val = s.slice(i + 1);
    for (const cand of ['<=', '>=', '<', '>']) {
      if (val.startsWith(cand)) { op = cand; val = val.slice(cand.length); break; }
    }
    return { key, op, val };
  });
}

/* 解析 sort 字符串 → [{key, neg}] */
function parseSortString(sort) {
  if (!sort) return [];
  return String(sort).split(',').filter(Boolean).map(s => {
    const neg = s.startsWith('-');
    return { key: neg ? s.slice(1) : s, neg };
  });
}

/* 与原 parseOffsetLimit 完全一致的夹取规则 */
function parseOffsetLimit(limitRaw, offsetRaw) {
  const limit = Math.min(1000, Math.max(1, Number(limitRaw) || 200));
  const offset = Math.max(0, Number(offsetRaw) || 0);
  return { offset, limit };
}

/** 把 HTTP query 参数解析成 repository.query() 需要的结构（纯函数，可单测） */
function parseCollectionQuery({ ids, since, filter, sort, countOnly, limit, offset } = {}) {
  let idsList = null;
  if (ids) {
    const list = String(ids).split(',').map(s => s.trim()).filter(Boolean);
    idsList = Array.from(new Set(list));
  }
  const conditions = parseFilterString(filter);
  const sortSpecs = parseSortString(sort);
  const { offset: off, limit: lim } = parseOffsetLimit(limit, offset);
  return {
    ids: idsList,
    since: since ? String(since) : null,
    conditions,
    sort: sortSpecs,
    offset: off,
    limit: lim,
    countOnly: countOnly === true || countOnly === '1'
  };
}

/* 单个 filter 条件求值（与原 dataApi 内联 predicate 一致） */
function matchCondition(row, { key, op, val }) {
  if (!row) return false;
  const actual = row[key];
  if (op === '=') {
    if (typeof actual === 'boolean' || typeof actual === 'number') return String(actual) === val;
    return String(actual == null ? '' : actual) === val;
  }
  const a = Number(actual), b = Number(val);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (op === '<=') return a <= b;
  if (op === '>=') return a >= b;
  if (op === '<') return a < b;
  return a > b;
}

/* 排序值归一：布尔→1/0；null/undefined→''；其余原样 */
function normalizeSortValue(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v == null) return '';
  return v;
}

/* 与原 sort comparator 等价（共用 Collator 实例；稳定排序由 Array#sort 保证） */
function compareBySpecs(a, b, specs) {
  for (const { key, neg } of specs) {
    const av = normalizeSortValue(a == null ? undefined : a[key]);
    const bv = normalizeSortValue(b == null ? undefined : b[key]);
    const cmp = (typeof av === 'number' && typeof bv === 'number')
      ? av - bv : collator.compare(String(av), String(bv));
    if (cmp) return neg ? -cmp : cmp;
  }
  return 0;
}

function makeSortKey(specs) {
  return specs.map(s => (s.neg ? '-' : '') + s.key).join(',');
}

/* base 查询缓存键：ids（去重排序）+ since + 条件列表。仅影响「筛选结果」，不影响顺序/分页。 */
function makeBaseKey(ids, since, conditions) {
  return JSON.stringify([
    ids ? Array.from(new Set(ids)).sort() : null,
    since || null,
    conditions.map(c => [c.key, c.op, c.val])
  ]);
}

module.exports = {
  recordTime,
  parseFilterString,
  parseSortString,
  parseOffsetLimit,
  parseCollectionQuery,
  matchCondition,
  normalizeSortValue,
  compareBySpecs,
  makeSortKey,
  makeBaseKey,
  collator
};
