/* 数据接口 · manifest 与集合计数（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   collectCounts：各集合的记录数（manifest 与 migration/verify 共用）。
   阶段 4.1 起走 repository.count()：命中读缓存时只做一次 stat，不读盘不解析；
   只有缓存未命中（首次 / 文件被外部改动）才真正读文件。
   getManifest：GET /api/data/manifest → manifest.json 内容 + 实时 counts。 */
'use strict';

const dataStore = require('../dataStore.js');
const { COLLECTIONS, repositoryFor } = require('./shared.js');

async function collectCounts(dataDir) {
  const repo = repositoryFor(dataDir);
  const counts = {};
  for (const [mod, set] of Object.entries(COLLECTIONS)) {
    counts[mod] = {};
    for (const col of set) {
      counts[mod][col] = await repo.count(mod, col);
    }
  }
  return counts;
}

async function getManifest(res, ctx) {
  const m = await dataStore.readJson(ctx.dataDir, 'manifest.json', null);
  const counts = await collectCounts(ctx.dataDir);
  ctx.send(res, 200, { ...(m || {}), counts });
}

module.exports = { collectCounts, getManifest };
