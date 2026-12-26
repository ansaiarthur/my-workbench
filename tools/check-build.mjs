#!/usr/bin/env node
/* 构建完整性检查（阶段 0 · 任务 0.2「验证项目构建」的零依赖部分）
   ────────────────────────────────────────────────────────────────
   为什么不直接在 CI 里跑 `electron-builder --win nsis`：
     · 安装包构建只支持 Windows 目标（NSIS），GitHub Actions 的 ubuntu 跑不了；
     · electron-builder 会下载 Electron 二进制（上百 MB），每次 CI 都跑成本高且易受网络影响；
     · 真正容易在提交前坏掉的是「入口文件没了 / 静态资源路径写错 / import 指向不存在的文件」，
       这些问题不需要打包就能发现。
   所以这里做的是构建前的静态完整性检查（`npm run build:check`）：
     1. package.json 的 main 与 electron-builder 的 files 清单都能落到真实文件；
     2. index.html 引用的本地 CSS / JS / 图片都存在；
     3. assets/js 下所有相对 import / export ... from / 动态 import() 都能解析到真实文件；
     4. electron 主进程的 require('./x') 相对路径都存在。
   真正的安装包构建仍是 Windows 本地/发布流程：`npm run desktop:dist`。

   用法：node tools/check-build.mjs [--verbose] */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* manifest 是 ESM 且 package.json 没有 type:module → 动态 import 会打类型警告（预期噪声） */
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERBOSE = process.argv.includes('--verbose');
let pass = 0, fail = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass++; if (VERBOSE) console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

console.log('\n[1] package.json 入口与打包文件清单');
check('package.json main 指向真实文件', !!pkg.main && fs.existsSync(path.join(ROOT, pkg.main)), pkg.main);
check('electron-builder 输出目录不是源码目录', pkg.build && pkg.build.directories && pkg.build.directories.output === 'dist-desktop');

function globMatch(pattern) {
  /* 只支持本项目 files 清单用到的两种形态：`a/b.js` 与 `dir/**` / `dir/**` 前缀通配 */
  if (pattern.includes('**')) {
    const base = pattern.split('**')[0].replace(/\/$/, '');
    const abs = path.join(ROOT, base);
    if (!fs.existsSync(abs)) return false;
    if (!fs.statSync(abs).isDirectory()) return false;
    return fs.readdirSync(abs).length > 0;
  }
  return fs.existsSync(path.join(ROOT, pattern));
}
for (const pat of (pkg.build && pkg.build.files) || []) {
  check(`build.files 条目有实际文件：${pat}`, globMatch(pat));
}

/* 打包清单必须覆盖运行时真正会 require 的根级 CJS（阶段 5.2e 拆出 dataApi/ 等之后踩过的坑）：
   根目录的 *.js 全部在 files 里；dataApi/ 目录要打进去。 */
const listedExact = new Set(((pkg.build && pkg.build.files) || []).filter(p => !p.includes('**')));
const rootJs = fs.readdirSync(ROOT).filter(f => f.endsWith('.js') && fs.statSync(path.join(ROOT, f)).isFile());
for (const f of rootJs) {
  check(`build.files 覆盖根级 CJS：${f}`, listedExact.has(f));
}
check('build.files 包含 dataApi/ 目录', ((pkg.build && pkg.build.files) || []).some(p => p.startsWith('dataApi/**')));

console.log('\n[2] index.html 本地资源引用');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1])
  .filter(u => !/^(https?:|data:|#|mailto:)/.test(u));
check('index.html 至少引用一个本地脚本/样式', refs.length > 0);
for (const ref of refs) {
  check(`index.html 引用存在：${ref}`, fs.existsSync(path.join(ROOT, ref.replace(/^\.?\//, '').split(/[?#]/)[0])));
}
check('index.html 有 type=module 的 app.js 入口', /<script[^>]+type="module"[^>]+src="assets\/js\/app\.js"/.test(html));

console.log('\n[3] assets/js 相对 import / export 解析');
function walkJs(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(abs, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(abs);
  }
  return out;
}
const STATIC_IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

/* 已知被裁剪、但上游代码里仍留着动态 import 的分支：
   不属于构建错误，单独列出说明（见 THIRD_PARTY_NOTICES.md）。 */
const KNOWN_TRIMMED_DYNAMIC = [
  {
    file: 'assets/js/foliate/view.js',
    spec: './pdf.js',
    reason: 'PDF 支持已裁剪（上游 foliate-js 的 pdf.js 未随库分发）；只有用户拖入 PDF 时才会走到该分支，EPUB 路径不受影响'
  }
];
const trimmedHits = [];
let staticCount = 0, dynamicCount = 0;
let missingImport = 0;
for (const file of walkJs(path.join(ROOT, 'assets', 'js'))) {
  const src = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const checkSpec = (spec, kind) => {
    if (!spec || !spec.startsWith('.')) return;   // 裸模块名（本项目没有）不查
    const target = path.resolve(path.dirname(file), spec);
    const exists = fs.existsSync(target) && fs.statSync(target).isFile();
    if (exists) return;
    if (kind === 'dynamic') {
      const known = KNOWN_TRIMMED_DYNAMIC.find(k => k.file === rel && k.spec === spec);
      if (known) { trimmedHits.push(`${rel} → ${spec}：${known.reason}`); return; }
    }
    missingImport++;
    check(`${rel} 的 ${kind === 'dynamic' ? '动态 ' : ''}import 目标存在：${spec}`, false, target);
  };
  for (const m of src.matchAll(STATIC_IMPORT_RE)) { staticCount++; checkSpec(m[1], 'static'); }
  for (const m of src.matchAll(DYNAMIC_IMPORT_RE)) { dynamicCount++; checkSpec(m[1], 'dynamic'); }
}
check(`assets/js 相对 import 全部可解析（静态 ${staticCount} 条 + 动态 ${dynamicCount} 条，缺失 ${missingImport} 条）`, missingImport === 0);
for (const t of trimmedHits) console.log('  ℹ 已知裁剪（不算失败）' + t);

console.log('\n[4] electron 主进程相对 require');
for (const name of ['main.js', 'launch.js', 'updater.js', 'preload.js']) {
  const abs = path.join(ROOT, 'electron', name);
  if (!fs.existsSync(abs)) continue;
  const src = fs.readFileSync(abs, 'utf8');
  for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
    const target = path.resolve(path.dirname(abs), m[1]);
    check(`electron/${name} require 目标存在：${m[1]}`, fs.existsSync(target) || fs.existsSync(target + '.js'));
  }
}

console.log('\n[5] 模块 manifest.styles（阶段 9 CSS 按需加载）');
const cssDir = path.join(ROOT, 'assets', 'css');
const allCss = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).sort();
const PUBLIC_CSS = ['main.css', 'shell.css'];
const declaredCss = new Set();
for (const m of ['home', 'library', 'notes', 'tasks']) {
  const mod = await import(pathToFileURL(path.join(ROOT, 'assets/js/views', m, 'manifest.js')).href);
  const man = mod.default || {};
  check(`${m}.manifest.styles 是字符串数组`, Array.isArray(man.styles) && man.styles.every(s => typeof s === 'string'));
  for (const f of man.styles || []) {
    check(`${m}.manifest.styles 引用的 CSS 存在：assets/css/${f}`, fs.existsSync(path.join(cssDir, f)));
    declaredCss.add(f);
  }
  if (man.tabStyles !== undefined) {
    check(`${m}.manifest.tabStyles 是对象`, !!man.tabStyles && typeof man.tabStyles === 'object' && !Array.isArray(man.tabStyles));
    for (const list of Object.values(man.tabStyles || {})) {
      for (const f of Array.isArray(list) ? list : []) {
        check(`${m}.manifest.tabStyles 引用的 CSS 存在：assets/css/${f}`, fs.existsSync(path.join(cssDir, f)));
        declaredCss.add(f);
      }
    }
  }
}
for (const f of PUBLIC_CSS) {
  check(`公共 CSS 仍由 index.html 静态加载：${f}`, new RegExp(`<link[^>]+href="assets/css/${f.replace('.', '\\.')}"`).test(html));
}
for (const f of declaredCss) check(`manifest 声明的 CSS 不是公共样式：${f}`, !PUBLIC_CSS.includes(f));
for (const f of allCss) check(`assets/css/${f} 有归属（公共样式或 manifest 声明）`, PUBLIC_CSS.includes(f) || declaredCss.has(f));

console.log('\n══════════════════════════════════════════════════════');
console.log(`构建完整性检查：${pass} 通过 / ${fail} 失败`);
console.log(fail ? '结果：FAIL' : '结果：PASS');
process.exitCode = fail ? 1 : 0;
