/* 数据接口 · 备份（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   POST /api/data/backup  body 可选 { includeSecrets?: boolean }（默认 false = 脱敏）
     · zipDirectory 打包整个 dataDir，跳过 .server.lock 与 backups/（否则每次备份把旧备份再打进去）；
     · 默认把 settings/*.json 里的 apiKey/tavilyKey 等清空为 ''（保留字段形状），
       只有显式 includeSecrets:true 才保留明文；响应返回 redacted 列表；
     · 写 data/backups/backup-<stamp>.zip 后 pruneBackups：只保留最近 KEEP_BACKUPS 份 backup-*.zip，
       pre-restore-* 目录不参与淘汰（恢复前的后悔药）。
   备份与恢复语义：这是整库「快照」，不是增量；恢复走 restore.js（restoreEngine）。 */
'use strict';

const fsp = require('fs').promises;
const path = require('path');
const dataStore = require('../dataStore.js');
const { SERVER_LOCK_NAME } = require('../dataDirLock.js');
const { HttpError } = require('./http.js');
const { KEEP_BACKUPS } = require('./shared.js');

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function handleBackup(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '备份只支持 POST');
  const zipStore = require('../zipStore.js');
  const { redactSecretsWithReport } = require('../dataSecrets.js');
  /* 可选 body：{ includeSecrets?: boolean }（默认 false = 剔除 apiKey 等敏感字段） */
  let body = {};
  try { body = await ctx.readBody(req); } catch (e) { throw new HttpError(400, e.message || '请求体不是合法 JSON'); }
  const includeSecrets = !!(body && body.includeSecrets === true);

  /* 跳过运行期文件与历史备份：
       · .server.lock 是单写者锁，不属于用户数据；
       · backups/ 里的历史 zip 不进新备份——旧实现没排除它，每次备份都会把之前的备份再打进去
         （体积滚雪球），恢复时又会被跳过，毫无意义。 */
  let buf = await zipStore.zipDirectory(ctx.dataDir, { skipRootNames: [SERVER_LOCK_NAME, 'backups'] });

  /* 默认脱敏：settings/*.json 里的 apiKey / tavilyKey 等清空为 ''（保留字段形状）。
     只有显式 includeSecrets:true 才保留明文。 */
  const redacted = [];
  if (!includeSecrets) {
    const entries = zipStore.readZip(buf);
    let changed = false;
    for (const e of entries) {
      if (!/^settings\/[a-z0-9_-]+\.json$/i.test(e.name)) continue;
      let obj;
      try { obj = JSON.parse(e.data.toString('utf8').replace(/^\uFEFF/, '')); } catch { continue; }
      const r = redactSecretsWithReport(obj);
      if (r.redacted.length) {
        e.data = Buffer.from(JSON.stringify(r.value, null, 2), 'utf8');
        const scope = e.name.slice('settings/'.length, -'.json'.length);
        for (const k of r.redacted) redacted.push(`${scope}.${k}`);
        changed = true;
      }
    }
    if (changed) buf = zipStore.createZip(entries);
  }

  const name = `backup-${stamp()}.zip`;
  const rel = `backups/${name}`;
  await dataStore.atomicWrite(ctx.dataDir, rel, buf);
  await pruneBackups(ctx.dataDir);
  return ctx.send(res, 200, { ok: true, file: rel, size: buf.length, includeSecrets, redacted });
}

/* 只保留最近 KEEP_BACKUPS 份 backup-*.zip。pre-restore-* 目录不参与淘汰：
   那是「恢复前的后悔药」，删掉就失去了恢复失败时的退路。 */
async function pruneBackups(dataDir) {
  const dir = path.join(dataDir, 'backups');
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return; }
  const zips = names.filter(n => /^backup-.*\.zip$/.test(n)).sort();
  const extra = zips.slice(0, Math.max(0, zips.length - KEEP_BACKUPS));
  for (const n of extra) {
    try { await fsp.rm(path.join(dir, n), { force: true }); } catch { /* 清理失败不阻断备份本身 */ }
  }
}

module.exports = { stamp, handleBackup, pruneBackups };
