/* 数据接口 · 恢复（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   POST /api/data/restore：body 直接上传 zip（Content-Type: application/zip|octet-stream，512MB 上限）
   或 JSON { file: 'backups/xxx.zip' }（只允许 backups/ 下的 zip，避免变成读服务器任意文件）。
   事务化恢复（阶段 2）：
     1) 关闸（dataGate.runExclusive）→ 新到的数据请求一律 503；等已在处理的请求结束；
     2) 等写队列清空（writeQueue + 各 dataDir 的集合写队列）；
     3) restoreEngine.performRestore：只读校验 → staging → 快照 → 覆盖 → 校验 → 切换 → 清理；
        任何失败自动回滚（或留下 journal 让下次启动恢复）。
     校验失败时当前数据一个字节都不会改。finally 里 invalidateAllCollectionCaches()：
     成功/回滚/失败后集合读缓存都可能与磁盘不一致 → 全部作废。
   GATE_BUSY → 409；isRestoreError → HttpError(e.status || 500)。
   _restoreHooks 来自 shared.js（与 dataApi.js 导出同一对象），供测试注入故障。 */
'use strict';

const fsp = require('fs').promises;
const dataStore = require('../dataStore.js');
const { HttpError, readRawBody } = require('./http.js');
const {
  dataGate, _restoreHooks, waitForAllWritesIdle, invalidateAllCollectionCaches
} = require('./shared.js');

async function handleRestore(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '恢复只支持 POST');
  const restoreEngine = require('../restoreEngine.js');
  const ct = String(req.headers['content-type'] || '');
  let buf;
  if (/application\/zip|application\/octet-stream/i.test(ct)) {
    buf = await readRawBody(req);
  } else {
    const body = await ctx.readBody(req);
    const file = String(body && body.file || '');
    if (!file) throw new HttpError(400, '请提供 { file } 或直接上传 zip');
    /* 只允许从 backups/ 下取 zip：允许任意路径等于把「恢复」变成「读服务器任意文件」。 */
    if (!/^backups\/[^/\\]+\.zip$/.test(file)) throw new HttpError(400, 'file 必须形如 backups/xxx.zip');
    buf = await fsp.readFile(dataStore.inDataRoot(ctx.dataDir, file));
  }

  let result;
  try {
    result = await dataGate.runExclusive(async () => {
      /* 等 manifest 队列 + 各 dataDir 的集合写队列都清空（已在排队的集合写入先完成） */
      await waitForAllWritesIdle();
      try {
        return await restoreEngine.performRestore({ dataDir: ctx.dataDir, zipBuffer: buf, hooks: _restoreHooks });
      } finally {
        /* 成功（目录已切换）、回滚或失败：集合读缓存都可能与磁盘不一致 → 全部作废，
           下次读重新从盘加载。写队列在恢复期间是空的（新请求被闸门 503），不会丢写。 */
        invalidateAllCollectionCaches();
      }
    });
  } catch (e) {
    if (e && e.code === 'GATE_BUSY') throw new HttpError(409, e.message);
    if (e && e.isRestoreError) throw new HttpError(e.status || 500, e.message);
    throw e;
  }
  return ctx.send(res, 200, result);
}

module.exports = { handleRestore };
