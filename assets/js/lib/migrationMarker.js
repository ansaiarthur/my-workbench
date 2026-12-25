/* 旧 IndexedDB → 本地服务：迁移完成标记与编排（阶段 5.4）
   ────────────────────────────────────────────────────────────────
   服务端 data/manifest.json 里的标记（只有「迁移 + 校验成功」后才写入）：
     migrationVersion : 1            —— 第一代「旧 IndexedDB → 服务端」迁移完成标记
                                        （此前项目只有 dataVersion=1 与 migrations[] 日志，没有版本化标记；
                                        以后迁移规则变化时递增，与 dataVersion 区分）
     completedAt      : ISO 时间      —— 最近一次模块迁移成功完成的时间
     legacySource     : 'indexeddb'
     migration        : {
       version, legacySource, status: 'in_progress' | 'completed',
       startedAt, completedAt, snapshot: 'backups/pre-migration-….zip',
       modules: { library|notes|tasks: { status, startedAt, completedAt, snapshot,
                                         legacyCounts, fingerprint } }
     }
   本模块（浏览器端）的职责：
     · stableFingerprint(counts)：把旧库各 store 的 count() 变成稳定指纹；
     · runMarkedMigration(...)：启动时的迁移编排——
         ① GET /api/data/manifest；
         ② 旧库 count()（只数条数，不读记录体）→ 指纹；
         ③ manifest 里该模块 status='completed' 且 fingerprint 相同 → 跳过（不读记录、不上传、
            不写盘、不拍快照）——「已成功完成的迁移不在每次启动时重复扫描旧库」；
         ④ 否则（首次 / 旧库有变化 / 上次 in_progress 中断）→
            POST /api/data/migration/begin（先拍迁移前快照 + 写 in_progress）
            → migrate()（幂等按 id 合并）
            → 重新 GET manifest + verify() 校验
            → POST /api/data/migration/complete（服务端再独立核对 count ≥ 旧库 count 后才写完成标记）。
     · 指纹不一致（例如回滚到 idb 模式又写了新数据、或另一浏览器有旧数据）→ 不会凭标记跳过，
       会重新迁移补缺（「不允许仅凭标记忽略尚未迁移的旧数据」）。
     · 中断恢复：begin 写 in_progress + snapshot；中途失败时不会写 completed；下次启动看到
       in_progress 或指纹不一致 → 重跑，begin 会复用未完成的快照，不重复拍。
   本文件不依赖 DOM / IndexedDB：request / legacyCounts / migrate / verify 由各 store 注入。 */

export const MIGRATION_VERSION = 1;
export const LEGACY_SOURCE = 'indexeddb';

/* 稳定指纹：只保留计数键（排序），值收敛成非负整数；同样的 counts 永远得到同样的字符串 */
export function stableFingerprint(counts) {
  const src = counts && typeof counts === 'object' ? counts : {};
  const out = {};
  for (const k of Object.keys(src).sort()) {
    const n = Number(src[k]);
    out[k] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return JSON.stringify(out);
}

/**
 * 执行（或跳过）一个模块的旧库迁移。
 * @param {object} opts
 * @param {string} opts.module               'library' | 'notes' | 'tasks'
 * @param {(method:string,url:string,body?:any)=>Promise<any>} opts.request  带令牌的 JSON 请求（失败时 throw）
 * @param {()=>Promise<object>} opts.legacyCounts  旧库各 store 的 count()（轻量，不读记录体）
 * @param {(ctx:{legacyCounts:object})=>Promise<{eligibleCounts?:object, [k:string]:any}>} opts.migrate
 *        幂等迁移：按 id 合并旧库 → 服务端；返回可验证的 eligibleCounts 与任意附加信息
 * @param {(ctx:{legacyCounts:object, eligibleCounts:object, manifest:object, extra:object})=>Promise<{ok:boolean, reason?:string}>} opts.verify
 * @returns {Promise<{skipped:boolean, reason?:string, resumed?:boolean, snapshot?:string, completedAt?:string}>}
 */
export async function runMarkedMigration({ module, request, legacyCounts, migrate, verify }) {
  const manifest = await request('GET', '/api/data/manifest');
  const mig = manifest && manifest.migration;
  const mod = mig && mig.modules && mig.modules[module];

  let counts;
  try { counts = await legacyCounts(); } catch { counts = {}; }
  counts = counts && typeof counts === 'object' ? counts : {};
  const fingerprint = stableFingerprint(counts);

  /* ① 已完成且旧库指纹未变 → 跳过（不读记录、不上传、不拍快照、不写 manifest） */
  if (mod && mod.status === 'completed' && mod.fingerprint === fingerprint) {
    return { skipped: true, reason: 'fingerprint-unchanged', migrationVersion: manifest.migrationVersion || MIGRATION_VERSION };
  }

  /* ② 需要迁移：先拍快照并标 in_progress（begin 会复用未完成迁移的快照） */
  const begin = await request('POST', '/api/data/migration/begin', {
    module, legacySource: LEGACY_SOURCE, legacyCounts: counts
  });

  /* ③ 幂等迁移（按 id 合并；失败会抛出，不会走到 complete） */
  const extra = (await migrate({ legacyCounts: counts })) || {};
  const eligibleCounts = extra.eligibleCounts || counts;

  /* ④ 客户端校验（服务端 counts 与旧库对照 + 各模块附加校验） */
  const after = await request('GET', '/api/data/manifest');
  const check = await verify({ legacyCounts: counts, eligibleCounts, manifest: after, extra });
  if (!check || !check.ok) {
    throw new Error('迁移校验失败：' + ((check && check.reason) || '未知原因'));
  }

  /* ⑤ 校验通过后才写完成标记（服务端 complete 还会再独立核对一次 count） */
  const done = await request('POST', '/api/data/migration/complete', {
    module, legacySource: LEGACY_SOURCE, legacyCounts: eligibleCounts, fingerprint
  });
  return {
    skipped: false,
    resumed: !!(begin && begin.resumed),
    snapshot: (begin && begin.snapshot) || null,
    completedAt: (done && done.completedAt) || null,
    migrationVersion: (done && done.migrationVersion) || MIGRATION_VERSION
  };
}
