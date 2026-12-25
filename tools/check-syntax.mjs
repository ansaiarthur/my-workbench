#!/usr/bin/env node
/* 全量语法检查（阶段 0 · 任务 0.1 的 lint）
   ────────────────────────────────────────────────────────────────
   项目没有 ESLint / Prettier，也不打算为了「有个 lint 命令」引入工具链
   （任务书明确：先评估成本，不要为了增加脚本而引入不必要的工具链）。
   这里做的是最低成本、最高收益的静态检查：对所有 JS/MJS 跑 `node --check`。

   为什么不是自己写解析器：`node --check` 就是 V8 的语法检查，零依赖、零误报。
   为什么直接对 .js 也能查 ESM：项目 package.json 没有 "type":"module"，
   但 Node ≥22.7 默认开启模块语法检测（detect-module）；实测本机 Node 26.12.1
   与 Electron 37 内置的 Node 22.21.1 都能直接 `node --check` 任意 assets/js 下的 .js 文件。
   若某个旧版 Node 不支持，回退路径是把它当 stdin + --input-type=module 再查一次。

   范围：assets/js、tools、electron、dataApi、根目录 *.js。不扫 node_modules / dist-desktop /
   data / .desktop-userdata / 过期文件 / screenshots。

   用法：node tools/check-syntax.mjs [--quiet] */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist-desktop', '.desktop-userdata', 'data', '过期文件', 'screenshots', '.git', 'tmp']);
const CONCURRENCY = 8;

function collect() {
  const files = [];
  const walk = dir => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
        walk(path.join(dir, ent.name));
      } else if (ent.isFile() && /\.(js|mjs)$/.test(ent.name)) {
        files.push(path.join(dir, ent.name));
      }
    }
  };
  /* dataApi/ 是阶段 5.2e 拆出的 CJS 模块目录（dataApi.js 入口的同级目录），纳入语法检查 */
  for (const d of ['assets/js', 'tools', 'electron', 'dataApi']) walk(path.join(ROOT, d));
  for (const ent of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (ent.isFile() && ent.name.endsWith('.js')) files.push(path.join(ROOT, ent.name));
  }
  return files.sort();
}

function checkFile(abs) {
  return new Promise(resolve => {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    const run = (args, input) => new Promise(done => {
      const p = spawn(process.execPath, args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
      let err = '';
      p.stderr.on('data', d => { err += d; });
      p.stdout.on('data', () => {});
      p.on('error', e => done({ code: 1, err: e.message }));
      p.on('close', code => done({ code, err }));
      if (input != null) p.stdin.end(input); else p.stdin.end();
    });

    (async () => {
      const first = await run(['--check', abs]);
      if (first.code === 0) return resolve({ rel, ok: true });
      /* 旧版 Node 不识别 .js 里的 ESM：用 stdin + --input-type=module 再确认一次。
         只有报「Cannot use import statement / Unexpected token 'export'」这类模块语法错时才回退，
         真正的语法错误不应被回退掩盖。 */
      if (/Cannot use import statement|Unexpected token 'export'|import\.meta/.test(first.err)) {
        const src = fs.readFileSync(abs, 'utf8');
        const second = await run(['--check', '--input-type=module'], src);
        if (second.code === 0) return resolve({ rel, ok: true });
        return resolve({ rel, ok: false, err: second.err });
      }
      resolve({ rel, ok: false, err: first.err });
    })();
  });
}

async function main() {
  const quiet = process.argv.includes('--quiet');
  const files = collect();
  const t0 = Date.now();
  const bad = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, files.length) }, async () => {
    while (i < files.length) {
      const f = files[i++];
      const r = await checkFile(f);
      if (!r.ok) bad.push(r);
    }
  });
  await Promise.all(workers);
  const ms = Date.now() - t0;
  if (!quiet) console.log(`语法检查：${files.length} 个文件，${bad.length} 个失败（${ms}ms）`);
  for (const b of bad) {
    console.error(`\n✗ ${b.rel}`);
    console.error(String(b.err || '').split(/\r?\n/).filter(Boolean).slice(0, 8).join('\n'));
  }
  if (!bad.length && !quiet) console.log('结果：PASS');
  return bad.length ? 1 : 0;
}

process.exitCode = await main();
