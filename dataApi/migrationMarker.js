/* 数据接口 · 迁移完成标记（阶段 5.4）
   ────────────────────────────────────────────────────────────────
   两个端点（都走 writeQueue 的 file:manifest.json key 串行，避免并发迁移互相覆盖）：
     POST /api/data/migration/begin    { module, legacySource:'indexeddb', legacyCounts }
       · 迁移前快照：zipDirectory（跳过 .server.lock 与 backups）→ backups/pre-migration-<时间>-<模块>.zip
         （快照是完整 data/ 的副本，含设置原文；不进备份、不参与 pruneBackups 的 backup-* 淘汰）；
       · 写 manifest.migration：modules[module].status='in_progress' + startedAt + snapshot + legacyCounts；
         若该模块已是 in_progress 且快照文件还在 → 复用快照（resumed:true），不重复拍；
       · 不写顶层 migrationVersion / completedAt —— 完成标记只能在 complete 成功后才出现。
     POST /api/data/migration/complete { module, legacySource, legacyCounts(eligible), fingerprint }
       · 服务端独立校验：collectCounts 的实时条数 ≥ 客户端上报的旧库条数（逐集合）→ 不满足 409，不写标记；
       · 通过后写 manifest：modules[module].status='completed' + completedAt + legacyCounts + fingerprint；
         migration.status（还有 in_progress 模块则 in_progress，否则 completed）/
         startedAt / completedAt / snapshot；顶层 migrationVersion=1、legacySource='indexeddb'、completedAt。
   迁移版本号：1 = 第一代「旧 IndexedDB → 本地服务」迁移完成标记（此前只有 dataVersion=1 与
   migrations[] 导入日志，没有版本化完成标记；以后迁移规则变化时递增，与 dataVersion 区分）。
   说明：chunks 不在 COLLECTIONS 里（按书拆 index 文件，没有 count 接口）→ complete 只核对各集合 +
   books；chunks 由客户端在 verify 里回读本次上传的索引确认非空，通过后才会调 complete。 */
'use strict';

const fsp = require('fs').promises;
const dataStore = require('../dataStore.js');
const zipStore = require('../zipStore.js');
const { SERVER_LOCK_NAME } = require('../dataDirLock.js');
const { HttpError } = require('./http.js');
const { writeQueue, MANIFEST_QUEUE_KEY, COLLECTIONS } = require('./shared.js');
const { collectCounts } = require('./manifest.js');

const MIGRATION_VERSION = 1;
const LEGACY_SOURCE = 'indexeddb';
const MODULES = ['library', 'notes', 'tasks'];

function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

function legacyCountKeys(module) {
  if (module === 'library') return [...COLLECTIONS.library, 'chunks'];
  return [...COLLECTIONS[module]];
}

/* 旧库条数只收「该模块合法的集合键」，值收敛为非负整数；缺省补 0 */
function normalizeLegacyCounts(module, raw) {
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
    throw new HttpError(400, 'legacyCounts 必须是对象');
  }
  const src = isPlainObject(raw) ? raw : {};
  const out = {};
  for (const k of legacyCountKeys(module)) {
    const v = src[k] === undefined ? 0 : Number(src[k]);
    if (!Number.isFinite(v) || v < 0) throw new HttpError(400, `legacyCounts.${k} 必须是非负数字`);
    out[k] = Math.floor(v);
  }
  return out;
}

async function readManifest(dataDir) {
  const m = await dataStore.readJson(dataDir, 'manifest.json', {});
  return isPlainObject(m) ? m : {};
}

function snapStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}

async function snapshotExists(dataDir, rel) {
  if (typeof rel !== 'string' || !rel) return false;
  try { const st = await fsp.stat(dataStore.inDataRoot(dataDir, rel)); return st.isFile(); } catch { return false; }
}

/* 由 modules 汇总出 migration 对象（不改顶层完成字段；顶层只在 complete 里写） */
function buildMigration(modules, snapshot) {
  const all = Object.values(modules).filter(isPlainObject);
  const inProgress = all.some(m => m.status === 'in_progress');
  const completed = all.filter(m => m.status === 'completed' && m.completedAt);
  const starts = all.map(m => m.startedAt).filter(Boolean).sort();
  const dones = completed.map(m => m.completedAt).sort();
  const snaps = all.map(m => m.snapshot).filter(Boolean);
  return {
    status: inProgress || !completed.length ? 'in_progress' : 'completed',
    startedAt: starts[0] || null,
    completedAt: dones.length ? dones[dones.length - 1] : null,
    snapshot: snapshot || snaps[snaps.length - 1] || null,
    modules
  };
}

async function handleMigrationBegin(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '迁移 begin 只支持 POST');
  const body = await ctx.readBody(req);
  if (!isPlainObject(body)) throw new HttpError(400, '请求体必须是 JSON 对象');
  const module = String(body.module || '');
  if (!MODULES.includes(module)) throw new HttpError(400, `未知的迁移模块：${module}`);
  if (body.legacySource !== LEGACY_SOURCE) throw new HttpError(400, `legacySource 只支持 ${LEGACY_SOURCE}`);
  const legacyCounts = normalizeLegacyCounts(module, body.legacyCounts);

  const out = await writeQueue.enqueue(MANIFEST_QUEUE_KEY, async () => {
    const man = await readManifest(ctx.dataDir);
    const prevMig = isPlainObject(man.migration) ? man.migration : {};
    const prevModules = isPlainObject(prevMig.modules) ? prevMig.modules : {};
    const prev = isPlainObject(prevModules[module]) ? prevModules[module] : null;

    let snapshot = null, resumed = false;
    if (prev && prev.status === 'in_progress' && await snapshotExists(ctx.dataDir, prev.snapshot)) {
      snapshot = prev.snapshot; resumed = true;   // 中断后恢复：复用上次快照
    }
    if (!snapshot) {
      /* 迁移前快照：完整 data/ 的 zip（不含锁与历史备份）；先拍再改任何数据 */
      const buf = await zipStore.zipDirectory(ctx.dataDir, { skipRootNames: [SERVER_LOCK_NAME, 'backups'] });
      snapshot = `backups/pre-migration-${snapStamp()}-${module}.zip`;
      await dataStore.atomicWrite(ctx.dataDir, snapshot, buf);
    }

    const at = new Date().toISOString();
    const modules = { ...prevModules };
    modules[module] = {
      ...(prev || {}),
      status: 'in_progress',
      startedAt: (prev && prev.status === 'in_progress' && prev.startedAt) || at,
      completedAt: null,
      snapshot,
      legacySource: LEGACY_SOURCE,
      legacyCounts
    };
    man.migration = buildMigration(modules, snapshot);
    await dataStore.atomicWrite(ctx.dataDir, 'manifest.json', man);
    return { ok: true, module, status: 'in_progress', snapshot, resumed, startedAt: modules[module].startedAt };
  });
  return ctx.send(res, 200, out);
}

async function handleMigrationComplete(req, res, ctx) {
  if (req.method !== 'POST') throw new HttpError(405, '迁移 complete 只支持 POST');
  const body = await ctx.readBody(req);
  if (!isPlainObject(body)) throw new HttpError(400, '请求体必须是 JSON 对象');
  const module = String(body.module || '');
  if (!MODULES.includes(module)) throw new HttpError(400, `未知的迁移模块：${module}`);
  if (body.legacySource !== LEGACY_SOURCE) throw new HttpError(400, `legacySource 只支持 ${LEGACY_SOURCE}`);
  const legacyCounts = normalizeLegacyCounts(module, body.legacyCounts);
  const fingerprint = typeof body.fingerprint === 'string' ? body.fingerprint : '';
  if (!fingerprint || fingerprint.length > 2000) throw new HttpError(400, 'fingerprint 必须是非空字符串（≤2000 字符）');

  const out = await writeQueue.enqueue(MANIFEST_QUEUE_KEY, async () => {
    /* ① 服务端独立校验：实时 count 必须 ≥ 客户端上报的旧库条数，不通过不写标记 */
    const counts = await collectCounts(ctx.dataDir);
    const bad = [];
    for (const col of COLLECTIONS[module]) {
      const need = legacyCounts[col] || 0;
      const have = Number(counts[module] && counts[module][col]) || 0;
      if (have < need) bad.push(`${col} 服务端 ${have} < 旧库 ${need}`);
    }
    if (bad.length) throw new HttpError(409, '迁移校验未通过，未写入完成标记：' + bad.join('；'));

    const man = await readManifest(ctx.dataDir);
    const prevMig = isPlainObject(man.migration) ? man.migration : {};
    const prevModules = isPlainObject(prevMig.modules) ? prevMig.modules : {};
    const prev = isPlainObject(prevModules[module]) ? prevModules[module] : {};
    const at = new Date().toISOString();
    const modules = {
      ...prevModules,
      [module]: {
        ...prev,
        status: 'completed',
        startedAt: prev.startedAt || at,
        completedAt: at,
        legacySource: LEGACY_SOURCE,
        legacyCounts,
        fingerprint,
        snapshot: prev.snapshot || null
      }
    };
    const mig = buildMigration(modules, prev.snapshot || null);
    mig.version = MIGRATION_VERSION;
    mig.legacySource = LEGACY_SOURCE;
    /* 顶层完成标记：只有走到这里（迁移 + 校验成功）才写 */
    man.migrationVersion = MIGRATION_VERSION;
    man.legacySource = LEGACY_SOURCE;
    man.completedAt = at;
    man.migration = mig;
    await dataStore.atomicWrite(ctx.dataDir, 'manifest.json', man);
    return {
      ok: true, module, status: mig.status, migrationVersion: MIGRATION_VERSION,
      legacySource: LEGACY_SOURCE, completedAt: at, snapshot: modules[module].snapshot
    };
  });
  return ctx.send(res, 200, out);
}

module.exports = {
  MIGRATION_VERSION, LEGACY_SOURCE, MODULES,
  normalizeLegacyCounts, handleMigrationBegin, handleMigrationComplete
};
