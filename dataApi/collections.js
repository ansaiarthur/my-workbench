/* 数据接口 · 集合读写 + 批量操作（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   GET  /api/data/<module>/<collection>            → repository.query（ids/since/filter/sort/分页/计数）
   PUT  /api/data/<module>/<collection>/<id>       → 单条 upsert（读-改-写整段进集合队列）
   DELETE 同路径                                    → 单条删除（不存在时 deleted:false）
   POST /api/data/<module>/<collection>/batch      → 批量 put/patch/delete（整批原子，一次落盘）
   batch 语义：按 ops 顺序应用（后面的 op 看得到前面结果）；结构校验在入队前；
   patch 目标不存在 → 404 整批不写；ops 上限 MAX_BATCH_OPS；空 ops → 400。
   注意：批量接口是「整批原子」的增量语义（put/patch/delete），不是整集合替换；
   整集合替换仍走 /api/data/migration/import 的最后一批写入。 */
'use strict';

const { parseCollectionQuery } = require('../collectionQuery.js');
const { HttpError, safeSegment } = require('./http.js');
const { COLLECTIONS, MAX_BATCH_OPS, repositoryFor } = require('./shared.js');

async function handleCollection(req, res, parts, ctx, query) {
  const [module, collection] = parts;
  const set = COLLECTIONS[module];
  if (!set || !set.has(collection)) throw new HttpError(404, `未知的数据集合：${module}/${collection}`);

  if (parts.length === 2 && req.method === 'GET') {
    /* 查询（阶段 4.2）：参数解析 → repository.query（缓存 + id 索引 + 等值索引 + 筛选/排序结果缓存）。
       语义与旧内联实现完全一致；参数格式错误仍是 400（如 filter 格式应为 字段:值）。 */
    let parsed;
    try {
      parsed = parseCollectionQuery({
        ids: query.get('ids'),
        since: query.get('since'),
        filter: query.get('filter'),
        sort: query.get('sort'),
        countOnly: query.get('countOnly') === '1',
        limit: query.get('limit'),
        offset: query.get('offset')
      });
    } catch (e) {
      throw new HttpError(400, e.message);
    }
    const result = await repositoryFor(ctx.dataDir).query(module, collection, parsed);
    return ctx.send(res, 200, result);
  }

  if (parts.length === 3) {
    /* 批量写入：POST /api/data/:module/:collection/batch（见下方 handleCollectionBatch）。
       放在单条 id 分支之前，因为 URL 第三段是固定字面量 batch 而不是记录 id。 */
    if (parts[2] === 'batch') {
      if (req.method !== 'POST') throw new HttpError(405, '批量接口只支持 POST');
      return await handleCollectionBatch(req, res, ctx, module, collection);
    }
    const id = safeSegment(parts[2], '记录 id');
    if (req.method === 'PUT') {
      const rec = await ctx.readBody(req);
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) throw new HttpError(400, '记录必须是 JSON 对象');
      /* id 以 URL 为准：body 里的 id 若不一致，静默改掉会让调用方以为写到了另一条。
         直接覆盖成 URL 的 id 并保留 body 其它字段，语义最可预期。 */
      const row = { ...rec, id };
      /* 读-改-写整段进同一个队列任务：并发 PUT 不同记录时不会互相覆盖（阶段 1） */
      const result = await repositoryFor(ctx.dataDir).mutate(module, collection, rows => {
        const i = rows.findIndex(r => r && String(r.id) === id);
        if (i >= 0) rows[i] = row; else rows.push(row);
        return { result: { ok: true, item: row } };
      });
      return ctx.send(res, 200, result);
    }
    if (req.method === 'DELETE') {
      const result = await repositoryFor(ctx.dataDir).mutate(module, collection, rows => {
        const next = rows.filter(r => !(r && String(r.id) === id));
        const deleted = next.length !== rows.length;
        if (!deleted) return { changed: false, result: { ok: true, deleted: false } };
        return { rows: next, result: { ok: true, deleted: true } };
      });
      return ctx.send(res, 200, result);
    }
    throw new HttpError(405, '单条记录只支持 PUT / DELETE');
  }

  throw new HttpError(404, '集合接口路径应为 /api/data/<module>/<collection>[/<id>]');
}

/* ---------- 批量写入（阶段 1） ----------
   POST /api/data/:module/:collection/batch
   body: { ops: [ { op:'put', record:{ id, ... } }
                | { op:'patch', id, patch:{ ... } }
                | { op:'delete', id } ] }
   整批 ops 在一个队列任务里「一次读 → 内存里按顺序应用 → 一次原子写」：
     · 批量与单条并发时不会互相覆盖（后执行的任务会读到前一个已落盘的结果）；
     · 一批 N 条修改只写一次文件，而不是 N 次 PUT 各写一遍全量 JSON；
     · 任一条 op 校验或应用失败 → 整批不落盘（不会半批生效）。
   结构校验（op 类型、id 合法性、record 形状）在入队前完成；「目标是否存在」只能在队列内
   读到最新数据后判断（patch 目标不存在 → 404，整批不写）。 */

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function normalizeBatchOp(raw, index) {
  const at = `ops[${index}]`;
  if (!isPlainObject(raw)) throw new HttpError(400, `${at} 必须是对象`);
  if (raw.op === 'put') {
    if (!isPlainObject(raw.record)) throw new HttpError(400, `${at}.record 必须是对象`);
    if (typeof raw.record.id !== 'string' || !raw.record.id) throw new HttpError(400, `${at}.record.id 必须是非空字符串`);
    const id = safeSegment(raw.record.id, `${at}.record.id`);
    return { op: 'put', id, record: { ...raw.record, id } };
  }
  if (raw.op === 'patch') {
    if (typeof raw.id !== 'string' || !raw.id) throw new HttpError(400, `${at}.id 必须是非空字符串`);
    if (!isPlainObject(raw.patch)) throw new HttpError(400, `${at}.patch 必须是对象`);
    const id = safeSegment(raw.id, `${at}.id`);
    return { op: 'patch', id, patch: raw.patch };
  }
  if (raw.op === 'delete') {
    if (typeof raw.id !== 'string' || !raw.id) throw new HttpError(400, `${at}.id 必须是非空字符串`);
    return { op: 'delete', id: safeSegment(raw.id, `${at}.id`) };
  }
  throw new HttpError(400, `${at}.op 只支持 put / patch / delete`);
}

/* 在内存里把 ops 应用到 rows（rows 是 readCollection 刚解析出的新数组，可安全就地改）。
   顺序语义：按 ops 顺序逐条应用，后面的 op 能看到前面 op 的结果。 */
function applyBatchOps(rows, ops) {
  const counts = { put: 0, patch: 0, delete: 0, deleted: 0 };
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i];
    if (o.op === 'put') {
      const idx = rows.findIndex(r => r && String(r.id) === o.id);
      if (idx >= 0) rows[idx] = o.record; else rows.push(o.record);
      counts.put++;
    } else if (o.op === 'patch') {
      const idx = rows.findIndex(r => r && String(r.id) === o.id);
      if (idx < 0) throw new HttpError(404, `批量 patch 的目标记录不存在：${o.id}（ops[${i}]）`);
      /* 合并式 patch：保留未提到的字段（例如卡片调度状态），id 以 op 为准不可改 */
      rows[idx] = { ...rows[idx], ...o.patch, id: o.id };
      counts.patch++;
    } else {
      const idx = rows.findIndex(r => r && String(r.id) === o.id);
      if (idx >= 0) { rows.splice(idx, 1); counts.deleted++; }
      counts.delete++;
    }
  }
  return counts;
}

async function handleCollectionBatch(req, res, ctx, module, collection) {
  const body = await ctx.readBody(req);
  if (!isPlainObject(body) || !Array.isArray(body.ops)) throw new HttpError(400, '批量请求体应为 { ops: [...] }');
  if (body.ops.length === 0) throw new HttpError(400, 'ops 不能为空');
  if (body.ops.length > MAX_BATCH_OPS) throw new HttpError(413, `单次批量最多 ${MAX_BATCH_OPS} 条（收到 ${body.ops.length}）`);
  const normalized = body.ops.map((o, i) => normalizeBatchOp(o, i));
  const result = await repositoryFor(ctx.dataDir).mutate(module, collection, rows => {
    const counts = applyBatchOps(rows, normalized);
    return { result: { ok: true, applied: normalized.length, total: rows.length, counts } };
  });
  return ctx.send(res, 200, result);
}

module.exports = {
  handleCollection, handleCollectionBatch, isPlainObject, normalizeBatchOp, applyBatchOps
};
