/* 数据接口 · 迁移导入 / 校验（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   POST /api/data/migration/import：分批导入（batchIndex=0 重置暂存区；收齐最后一批才整集合替换）；
     · 暂存区在服务端内存 MIGRATION_BUFFERS（key = module/collection）——中途失败目标文件保持原样；
     · 进程重启会丢暂存区，迁移可从 batchIndex=0 重来（幂等）；
     · 整集合替换走 repository.replaceAll（与并发单条 PUT/DELETE 同集合队列串行）；
     · 完成后在 writeQueue 的 file:manifest.json key 内记 migrations[] + lastMigration。
   GET/POST /api/data/migration/verify：返回实时 collectCounts。
   数据迁移 Stage 5 后这个入口也供「首次接管」的 importInBatches 与备份恢复 importAll 使用。 */
'use strict';

const dataStore = require('../dataStore.js');
const { HttpError } = require('./http.js');
const { COLLECTIONS, writeQueue, MANIFEST_QUEUE_KEY, repositoryFor } = require('./shared.js');
const { collectCounts } = require('./manifest.js');

/* 分批导入的暂存区：key = module/collection。
   为什么暂存在服务端内存：外部方案要求「收到最后一批时才原子覆盖」——
   中途失败时目标文件必须保持原样。分批先攒、最后一次性写，正好满足这个语义。
   进程重启会丢暂存区，迁移可以从 batchIndex=0 重来（幂等，见下）。 */
const MIGRATION_BUFFERS = new Map();

async function logMigration(dataDir, module, collection, count, durationMs) {
  /* manifest.json 是多集合同享的元数据：并发迁移日志的「读-改-写」同样要串行，
     否则两个集合同时完成导入时后写的那条会吞掉先写的那条迁移记录。
     用独立 key（file:manifest.json）排队，不占用任何集合的队列（避免与集合队列嵌套死锁）。 */
  await writeQueue.enqueue(MANIFEST_QUEUE_KEY, async () => {
    const man = (await dataStore.readJson(dataDir, 'manifest.json', {})) || {};
    const at = new Date().toISOString();
    man.migrations = Array.isArray(man.migrations) ? man.migrations : [];
    man.migrations.push({ at, module, collection, count, durationMs });
    /* lastMigration 是「最近一次完成的迁移」，Stage 6 完成后设置页要读它显示「可释放旧数据」 */
    man.lastMigration = { at, module, collection, count };
    await dataStore.atomicWrite(dataDir, 'manifest.json', man);
  });
}

async function handleMigrationImport(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '迁移导入只支持 POST');
  const body = await ctx.readBody(req);
  const module = String(body && body.module || '');
  const collection = String(body && body.collection || '');
  if (!COLLECTIONS[module] || !COLLECTIONS[module].has(collection)) {
    throw new HttpError(400, `未知的数据集合：${module}/${collection}`);
  }
  if (!Array.isArray(body.records)) throw new HttpError(400, 'records 必须是数组');
  const totalBatches = Number(body.totalBatches);
  const batchIndex = Number(body.batchIndex);
  if (!Number.isInteger(totalBatches) || totalBatches < 1 || totalBatches > 10000) {
    throw new HttpError(400, 'totalBatches 必须是 1–10000 的整数');
  }
  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= totalBatches) {
    throw new HttpError(400, 'batchIndex 必须是 0 到 totalBatches-1 的整数');
  }
  if (body.records.length > 5000) throw new HttpError(413, '单批最多 5000 条，请减小批次');

  const key = `${module}/${collection}`;
  /* batchIndex=0 表示「从头开始」：直接重置暂存区，使重复执行安全（幂等）。 */
  if (batchIndex === 0) MIGRATION_BUFFERS.set(key, { total: totalBatches, batches: new Map(), startedAt: Date.now() });
  const st = MIGRATION_BUFFERS.get(key);
  if (!st) throw new HttpError(409, '缺少起始批次，请从 batchIndex=0 重新导入');
  if (st.total !== totalBatches) {
    throw new HttpError(409, `totalBatches 与本次迁移不一致（已收到 ${st.total}），请从 batchIndex=0 重试`);
  }
  st.batches.set(batchIndex, body.records);
  if (st.batches.size < totalBatches) {
    return ctx.send(res, 200, { ok: true, done: false, received: st.batches.size, total: totalBatches });
  }

  /* 最后一批：按顺序拼接。不能依赖 Map 的插入顺序——批次可能并发到达。 */
  const all = [];
  for (let i = 0; i < totalBatches; i++) {
    const part = st.batches.get(i);
    if (!part) throw new HttpError(409, `缺少第 ${i} 批，请从 batchIndex=0 重新导入`);
    all.push(...part);
  }
  for (let i = 0; i < all.length; i++) {
    const r = all[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new HttpError(400, `第 ${i} 条记录不是对象`);
    if (typeof r.id !== 'string' || !r.id) throw new HttpError(400, `第 ${i} 条记录缺少字符串 id`);
  }
  const t0 = Date.now();
  /* 整集合替换也走该集合的写队列：与并发的单条 PUT/DELETE 串行，
     不会出现「导入写完、同时来的 PUT 又按旧数组写回」的覆盖。 */
  await repositoryFor(ctx.dataDir).replaceAll(module, collection, all);
  await logMigration(ctx.dataDir, module, collection, all.length, Date.now() - t0);
  MIGRATION_BUFFERS.delete(key);
  return ctx.send(res, 200, { ok: true, done: true, count: all.length });
}

async function handleMigrationVerify(req, res, ctx) {
  if (req.method !== 'POST' && req.method !== 'GET') throw new HttpError(405, '迁移校验只支持 GET / POST');
  const counts = await collectCounts(ctx.dataDir);
  return ctx.send(res, 200, { ok: true, counts });
}

module.exports = { MIGRATION_BUFFERS, logMigration, handleMigrationImport, handleMigrationVerify };
