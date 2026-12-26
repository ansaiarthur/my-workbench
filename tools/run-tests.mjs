#!/usr/bin/env node
/* 统一测试入口（阶段 0 · 任务 0.1）
   ────────────────────────────────────────────────────────────────
   项目坚持零依赖：不引入 jest / vitest，只用 Node 内置能力。
   每个 *.test.mjs 仍是「node 直接跑」的独立脚本（退出码 0 = 通过），
   本脚本负责：发现 → 归入套件 → 串行执行 → 汇总真实通过/失败数量。

   用法：
     node tools/run-tests.mjs                 # 全量
     node tools/run-tests.mjs storage         # 只跑存储层
     node tools/run-tests.mjs storage zip     # 可组合
     node tools/run-tests.mjs --list          # 只列出套件与文件

   套件划分（新增测试文件必须归入其中之一，否则脚本报「未归类」并失败——
   防止新测试写了却没人跑）：
     storage —— 服务端数据层：dataStore（路径/原子写）+ dataApi（接口/并发/备份恢复）
     zip     —— ZIP 读写与安全边界
     library —— 图书馆纯函数（复习调度/章节引导/统计）+ 通用 LRU 缓存
     notes   —— 随手记纯函数（列/排序、Markdown）
     tasks   —— 任务管理 store
     tools   —— 其它工具脚本自测（默认落在 tools/*.test.mjs）

   为什么不并发跑：测试文件会各自起临时 server / 临时目录，串行更稳、输出更可读；
   全量目前 < 10 秒，并发收益可忽略。 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 显式清单 + 自动发现双保险：自动发现负责不漏，显式归组负责分类明确。 */
const SUITES = {
  storage: [
    'tools/dataStore.test.mjs',
    'tools/dataApi.test.mjs',
    'tools/dataConcurrency.test.mjs',
    'tools/dataDirLock.test.mjs',
    'tools/restoreTransaction.test.mjs',
    'tools/collectionRepository.test.mjs',
    'tools/collectionQuery.test.mjs',
    'tools/perfStorage.test.mjs',
    'tools/migrationMarker.test.mjs'
  ],
  zip: ['tools/zipStore.test.mjs', 'tools/zipSecurity.test.mjs'],
  library: [
    'assets/js/lib/lruCache.test.mjs',
    'assets/js/views/library/study/scheduler.test.mjs',
    'assets/js/views/library/study/chapterEnd.test.mjs',
    'assets/js/views/library/study/reviewStats.test.mjs',
    'assets/js/views/library/study/locate.test.mjs',
    'assets/js/views/library/study/anchor.test.mjs',
    'assets/js/views/library/study/cardGen.test.mjs',
    'assets/js/views/library/study/cardManage.test.mjs',
    'assets/js/views/library/study/companion.test.mjs',
    'assets/js/views/library/study/quality.test.mjs',
    'assets/js/views/library/study/chapterGuide.test.mjs',
    'assets/js/views/library/study/feynman.test.mjs',
    'assets/js/views/library/study/cardSchema.test.mjs',
    'assets/js/views/library/study/recallSchedule.test.mjs',
    'assets/js/views/library/study/recallAssess.test.mjs',
    'assets/js/views/library/study/recallHints.test.mjs',
    'assets/js/views/library/study/elaboration.test.mjs',
    'assets/js/views/library/study/todayLearning.test.mjs',
    'assets/js/views/library/study/learningProfile.test.mjs',
    'tools/aiContext.test.mjs'
  ],
  notes: [
    'assets/js/views/notes/columns.test.mjs',
    'assets/js/views/notes/markdown.test.mjs'
  ],
  tasks: ['assets/js/views/tasks/taskStore.test.mjs'],
  backup: ['tools/backupRedaction.test.mjs'],
  security: ['tools/webFetchGuard.test.mjs'],
  client: ['tools/batchClient.test.mjs'],
  cache: ['tools/cacheRegistry.test.mjs', 'tools/cacheRegistryWiring.test.mjs'],
  settings: ['tools/settingsConflict.test.mjs', 'tools/settingsSyncClient.test.mjs'],
  tools: ['tools/styleLoader.test.mjs']
};

/* 自动发现：assets/js 与 tools 下所有 *.test.mjs（不扫 probes 的历史验证页）。 */
function discoverTests() {
  const found = [];
  const walk = dir => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === 'probes' || ent.name.startsWith('.')) continue;
        walk(abs);
      } else if (ent.isFile() && ent.name.endsWith('.test.mjs')) {
        found.push(path.relative(ROOT, abs).split(path.sep).join('/'));
      }
    }
  };
  walk(path.join(ROOT, 'assets', 'js'));
  walk(path.join(ROOT, 'tools'));
  return found.sort();
}

/* 未显式归组、且落在 tools/ 下的自测文件归入 tools 套件。 */
function buildPlan() {
  const discovered = discoverTests();
  const known = new Set(Object.values(SUITES).flat());
  const unassigned = [];
  for (const rel of discovered) {
    if (known.has(rel)) continue;
    if (rel.startsWith('tools/')) { SUITES.tools.push(rel); known.add(rel); }
    else unassigned.push(rel);
  }
  return { discovered, unassigned };
}

/* 各测试文件自带汇总行的格式并不统一（历史原因，不强行改写原测试）：
     "91 通过，0 失败" / "111 passed, 0 failed" / "通过 11/11 个用例"
   解析不到数量不算失败（以退出码为准），只是汇总里少一个数字。 */
function parseCounts(out) {
  let m = out.match(/(\d+)\s*通过[，,]\s*(\d+)\s*失败/);
  if (m) return { pass: +m[1], fail: +m[2] };
  m = out.match(/(\d+)\s+passed,\s*(\d+)\s+failed/);
  if (m) return { pass: +m[1], fail: +m[2] };
  m = out.match(/通过\s*(\d+)\s*\/\s*(\d+)\s*个用例/);
  if (m) return { pass: +m[1], fail: Math.max(0, +m[2] - +m[1]) };
  return null;
}

function main() {
  const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const listOnly = process.argv.includes('--list');
  const { discovered, unassigned } = buildPlan();
  const suiteNames = Object.keys(SUITES).filter(s => SUITES[s].length > 0);

  if (listOnly) {
    for (const s of suiteNames) {
      console.log(`[${s}]`);
      for (const f of SUITES[s]) console.log('  ' + f);
    }
    return 0;
  }

  if (unassigned.length) {
    console.error('以下测试文件没有归入任何套件（请加入 tools/run-tests.mjs 的 SUITES）：');
    for (const f of unassigned) console.error('  - ' + f);
    return 1;
  }
  for (const s of suiteNames) {
    for (const f of SUITES[s]) {
      if (!discovered.includes(f)) {
        console.error(`套件 ${s} 声明的测试文件不存在：${f}`);
        return 1;
      }
    }
  }

  const wanted = args.length ? args : suiteNames;
  for (const s of wanted) {
    if (!suiteNames.includes(s)) {
      console.error(`未知套件：${s}。可用：${suiteNames.join(' / ')}`);
      return 1;
    }
  }

  const totals = { files: 0, failedFiles: 0, pass: 0, fail: 0, assertionsKnown: 0, ms: 0 };
  for (const s of wanted) {
    console.log(`\n── 套件 ${s} ──────────────────────────────────────────`);
    for (const rel of SUITES[s]) {
      const t0 = Date.now();
      const r = spawnSync(process.execPath, [rel], { cwd: ROOT, encoding: 'utf8', env: process.env });
      const ms = Date.now() - t0;
      const out = String(r.stdout || '') + String(r.stderr || '');
      const counts = parseCounts(out);
      const crashed = r.status !== 0 || r.error;
      totals.files++;
      totals.ms += ms;
      if (counts) {
        totals.pass += counts.pass;
        totals.fail += counts.fail;
        totals.assertionsKnown++;
      }
      if (crashed) {
        totals.failedFiles++;
        console.log(`✗ ${rel} — 退出码 ${r.status}${r.error ? ' / ' + r.error.message : ''} (${ms}ms)`);
        const tail = out.split(/\r?\n/).filter(Boolean).slice(-25);
        for (const line of tail) console.log('    ' + line);
      } else {
        const detail = counts ? `${counts.pass} 通过 / ${counts.fail} 失败` : '通过（无数量汇总）';
        console.log(`✓ ${rel} — ${detail} (${ms}ms)`);
      }
    }
  }

  const anyFail = totals.failedFiles > 0 || totals.fail > 0;
  console.log('\n══════════════════════════════════════════════════════');
  console.log(`测试文件：${totals.files} 个（失败 ${totals.failedFiles}）`);
  console.log(`断言：${totals.pass} 通过 / ${totals.fail} 失败（${totals.assertionsKnown}/${totals.files} 个文件可解析数量）`);
  console.log(`耗时：${(totals.ms / 1000).toFixed(1)}s`);
  console.log(anyFail ? '结果：FAIL' : '结果：PASS');
  return anyFail ? 1 : 0;
}

process.exitCode = main();
