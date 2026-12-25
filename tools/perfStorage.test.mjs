/* 阶段 4 · 任务 4.7 测试：存储性能基准工具（tools/perf-storage.js）
   ────────────────────────────────────────────────────────────────
   基准工具本身也要有回归，保证「量出来的数字可信、可重复」：
     [1] 数据生成：确定性（同 seed 两次完全一致；不同规模前缀一致）、id 唯一、
         卡片/任务字段形状与真实数据模块（study/cardGen.js、views/tasks/taskStore.js）一致、
         due / state / done 分布合理。
     [2] 统计口径：summarize 的 min / median / mean / P95（线性插值）/ max。
     [3] 参数解析：默认值、自定义值、--json 缺省路径、非法参数报错。
     [4] 进程内端到端冒烟（120 / 240 条）：仓库层 + HTTP 层都跑通；六类查询 × 冷/热、
         单条 PUT、batch100、文件体积、内存检查点齐全且为正；240 条文件体积 > 120 条；
         临时目录默认清理；formatReport 输出含关键表；报告可 JSON 往返。
     [5] CLI 隔离模式冒烟（40 条）：两个独立子进程（seed → measure）跑通并写出 --json；
         meta.isolated=true；临时目录清理。
   全部使用 os.tmpdir() 临时目录并清理，不触碰项目 data/。
   运行：node tools/perfStorage.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const perf = require(path.join(WORK, 'tools', 'perf-storage.js'));

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  ok(name, a === e, `实际 ${a}，期望 ${e}`);
}
function throws(name, fn) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  ok(name, threw, '期望抛错但没有');
}

const CARD_QUERY_NAMES = ['list', 'page', 'sortedPage', 'filterDue', 'filterEq', 'ids40'];
const MEM_KEYS = [
  'baseline', 'repoCardsLoaded', 'repoTasksLoaded', 'repoAfterQueries', 'repoAfterWrites', 'repoAfterClose',
  'httpCardsLoaded', 'httpTasksLoaded', 'httpAfterQueries', 'httpAfterWrites', 'httpAfterClose'
];

async function main() {
  /* ══════════ [1] 数据生成：确定性 + 形状 + 分布 ══════════ */
  console.log('[1] 数据生成');
  const cardsA = perf.buildCards(60, 123);
  const cardsB = perf.buildCards(60, 123);
  eq('buildCards 同 seed 两次一致', JSON.stringify(cardsA), JSON.stringify(cardsB));
  const cardsBig = perf.buildCards(180, 123);
  eq('buildCards 规模变大前缀不变', JSON.stringify(cardsBig.slice(0, 60)), JSON.stringify(cardsA));
  eq('buildCards 条数正确', cardsBig.length, 180);
  eq('buildCards id 唯一', new Set(cardsBig.map(r => r.id)).size, 180);

  const c0 = cardsA[0];
  const cardFields = ['id', 'bookId', 'chapterId', 'chapterTitle', 'cfi', 'question', 'answer', 'keyPoints',
    'excerpt', 'createdAt', 'due', 'interval', 'ease', 'reps', 'lapses', 'state', 'lastGrade', 'generatedBy', 'updatedAt'];
  ok('卡片字段齐全（对齐 cardGen.normalizeCard）', cardFields.every(k => k in c0), '缺字段：' + cardFields.filter(k => !(k in c0)).join(','));
  ok('卡片 keyPoints 为 2–4 条数组', Array.isArray(c0.keyPoints) && c0.keyPoints.length >= 2 && c0.keyPoints.length <= 4);
  ok('卡片 state 取值合法', cardsA.every(r => ['new', 'learning', 'review', 'paused'].includes(r.state)));
  ok('卡片 due / updatedAt / createdAt 为数字', cardsA.every(r => [r.due, r.createdAt, r.updatedAt].every(v => typeof v === 'number' && Number.isFinite(v))));
  ok('卡片 lastGrade 为 null 或数字', cardsA.every(r => r.lastGrade === null || typeof r.lastGrade === 'number'));
  const dueCnt = cardsBig.filter(r => r.due <= perf.BASE_NOW).length;
  ok('卡片约 62% 已到期（供 due:<=now 过滤）', dueCnt > 60 && dueCnt < 150, `到期 ${dueCnt}/180`);
  const reviewCnt = cardsBig.filter(r => r.state === 'review').length;
  ok('卡片存在 review 状态（供 state:review 过滤）', reviewCnt > 0 && reviewCnt < 180, `review ${reviewCnt}/180`);

  const tasksA = perf.buildTasks(60, 456);
  const tasksB = perf.buildTasks(60, 456);
  eq('buildTasks 同 seed 两次一致', JSON.stringify(tasksA), JSON.stringify(tasksB));
  const tasksBig = perf.buildTasks(180, 456);
  eq('buildTasks 规模变大前缀不变', JSON.stringify(tasksBig.slice(0, 60)), JSON.stringify(tasksA));
  eq('buildTasks id 唯一', new Set(tasksBig.map(r => r.id)).size, 180);
  const t0 = tasksA[0];
  const taskFields = ['id', 'title', 'note', 'due', 'priority', 'done', 'doneAt', 'createdAt', 'updatedAt'];
  ok('任务字段齐全（对齐 taskStore.normalizeTask）', taskFields.every(k => k in t0), '缺字段：' + taskFields.filter(k => !(k in t0)).join(','));
  ok('任务 due 为 YYYY-MM-DD 或空串', tasksBig.every(r => r.due === '' || /^\d{4}-\d{2}-\d{2}$/.test(r.due)));
  ok('任务 priority 取值合法', tasksBig.every(r => ['low', 'normal', 'high'].includes(r.priority)));
  ok('任务 done 为布尔且 doneAt 与之一致', tasksBig.every(r => typeof r.done === 'boolean' && (r.done ? r.doneAt !== '' : r.doneAt === '')));
  const undoneCnt = tasksBig.filter(r => r.done === false).length;
  ok('任务约 62% 未完成（供 done:false 过滤）', undoneCnt > 80 && undoneCnt < 150, `未完成 ${undoneCnt}/180`);

  /* ══════════ [2] summarize 统计口径 ══════════ */
  console.log('[2] summarize 统计口径');
  const s1 = perf.summarize([5, 1, 3, 2, 4]);
  eq('summarize n/min/max/median/mean', [s1.n, s1.min, s1.max, s1.median, s1.mean], [5, 1, 5, 3, 3]);
  eq('summarize P95 线性插值（[1..5] → 4.8）', s1.p95, 4.8);
  eq('summarize 保留原始样本顺序', s1.values, [5, 1, 3, 2, 4]);
  const s2 = perf.summarize([10]);
  eq('summarize 单样本', [s2.n, s2.median, s2.p95, s2.min, s2.max], [1, 10, 10, 10, 10]);
  const s3 = perf.summarize([1, 2]);
  eq('summarize 两样本 median/p95', [s3.median, s3.p95], [1.5, 1.95]);
  eq('summarize 空数组返回 null', perf.summarize([]), null);

  /* ══════════ [3] parseArgs ══════════ */
  console.log('[3] parseArgs');
  const d = perf.parseArgs([]);
  eq('默认 scales', d.scales, [1000, 10000, 50000]);
  eq('默认 warmup/reps/cold/writes/batch', [d.warmup, d.reps, d.coldReps, d.writeReps, d.batchSize], [3, 7, 3, 5, 100]);
  eq('默认 jsonPath/keepTemp/help', [d.jsonPath, d.keepTemp, d.help], [null, false, false]);
  const c = perf.parseArgs(['--scales', '1000,10000', '--json', 'out.json', '--warmup', '1', '--reps', '2', '--cold', '1', '--writes', '3', '--batch', '50', '--keep-temp']);
  eq('自定义 scales/json/warmup/reps/cold/writes/batch/keepTemp', [c.scales, c.jsonPath, c.warmup, c.reps, c.coldReps, c.writeReps, c.batchSize, c.keepTemp], [[1000, 10000], 'out.json', 1, 2, 1, 3, 50, true]);
  eq('--json 不带路径 → 空串（用默认日期文件名）', perf.parseArgs(['--json']).jsonPath, '');
  eq('--warmup 0 合法', perf.parseArgs(['--warmup', '0']).warmup, 0);
  ok('--help 被识别', perf.parseArgs(['--help']).help === true);
  throws('--scales 非数字报错', () => perf.parseArgs(['--scales', 'abc']));
  throws('--scales 0 报错', () => perf.parseArgs(['--scales', '0']));
  throws('--reps 0 报错', () => perf.parseArgs(['--reps', '0']));
  throws('--warmup -1 报错', () => perf.parseArgs(['--warmup', '-1']));
  throws('规模小于 writes+1 报错', () => perf.parseArgs(['--scales', '3', '--writes', '5']));
  throws('未知参数报错', () => perf.parseArgs(['--nope']));
  throws('缺少 --scales 值报错', () => perf.parseArgs(['--scales']));

  /* ══════════ [4] 进程内端到端冒烟（120 / 240 条） ══════════ */
  console.log('[4] 进程内端到端冒烟');
  let tmpRootSeen = null;
  const report = await perf.runBenchmark({
    scales: [120, 240], warmup: 1, reps: 2, coldReps: 1, writeReps: 1, batchSize: 100,
    log: () => {}, onTempRoot: p => { tmpRootSeen = p; }
  });
  ok('onTempRoot 收到临时目录', typeof tmpRootSeen === 'string' && path.basename(tmpRootSeen).startsWith('mw-perf-storage-'));
  ok('默认清理临时目录', tmpRootSeen && !fs.existsSync(tmpRootSeen));
  eq('report.meta.config.scales', report.meta.config.scales, [120, 240]);
  eq('report.scales 两个规模', Object.keys(report.scales), ['120', '240']);

  for (const n of [120, 240]) {
    const s = report.scales[String(n)];
    const tag = `${n} 条`;
    eq(`${tag} records`, s.records, n);
    ok(`${tag} 文件体积为正`, s.files.cards.seedBytes > 0 && s.files.tasks.seedBytes > 0 && s.files.cards.afterWritesBytes > 0);
    ok(`${tag} 初始写入耗时为正`, s.seed.cardsMs > 0 && s.seed.tasksMs > 0);
    ok(`${tag} 仓库冷读为正`, s.repo.cards.coldReadMs > 0 && s.repo.tasks.coldReadMs > 0);
    ok(`${tag} HTTP 首请求/启动耗时为正`, s.http.cards.firstRequestMs > 0 && s.serverStartMs > 0);

    for (const layer of ['repo', 'http']) {
      for (const q of CARD_QUERY_NAMES) {
        const r = s[layer].cards.queries[q];
        ok(`${tag} ${layer} cards.${q} 冷/热样本齐全`, !!r && r.cold.n === 1 && r.hot.n === 2 && r.cold.median > 0 && r.hot.median > 0 && r.cold.values.length === 1 && r.hot.values.length === 2);
      }
      const tq = s[layer].tasks.queries.filterDone;
      ok(`${tag} ${layer} tasks.filterDone 冷/热样本齐全`, !!tq && tq.cold.n === 1 && tq.hot.n === 2 && tq.cold.median > 0 && tq.hot.median > 0);
      for (const col of ['cards', 'tasks']) {
        const w = s[layer][col].writes;
        ok(`${tag} ${layer} ${col} 单条 PUT 指标齐全`, w.singlePut.coldFirstMs > 0 && w.singlePut.warm.n === 1 && w.singlePut.warm.median > 0 && w.singlePut.payloadBytes > 0);
        ok(`${tag} ${layer} ${col} batch100 指标齐全`, w.batch100.coldFirstMs > 0 && w.batch100.warm.n === 1 && w.batch100.warm.median > 0 && w.batch100.payloadBytes > 0 && w.batch100.size === 100);
      }
    }

    const ck = s.memory.checkpoints;
    ok(`${tag} 内存检查点齐全`, MEM_KEYS.every(k => ck[k] && ck[k].rss > 0 && ck[k].heapUsed > 0 && ck[k].heapTotal > 0));
    ok(`${tag} baseline 含 external/arrayBuffers`, typeof ck.baseline.external === 'number' && typeof ck.baseline.arrayBuffers === 'number');
    ok(`${tag} 仓库统计有写入/查询计数`, s.repoStats.writes >= 4 && s.repoStats.queries >= 10 && s.repoStats.writeFailures === 0);
  }
  ok('240 条 cards 文件大于 120 条', report.scales['240'].files.cards.seedBytes > report.scales['120'].files.cards.seedBytes);
  ok('240 条 tasks 文件大于 120 条', report.scales['240'].files.tasks.seedBytes > report.scales['120'].files.tasks.seedBytes);
  ok('仓库层 list 热查询中位数 < 冷查询中位数',
    report.scales['240'].repo.cards.queries.list.hot.median < report.scales['240'].repo.cards.queries.list.cold.median,
    `热 ${report.scales['240'].repo.cards.queries.list.hot.median} vs 冷 ${report.scales['240'].repo.cards.queries.list.cold.median}`);

  const lines = [];
  perf.formatReport(report, line => lines.push(String(line)));
  const text = lines.join('\n');
  ok('formatReport 输出标题与关键表', text.includes('存储性能基准') && text.includes('峰值 RSS 增量') && text.includes('cards.list 冷') && text.includes('batch100 热'));
  ok('formatReport 含体积/内存/写入段', text.includes('JSON 文件体积') && text.includes('内存占用') && text.includes('写入耗时'));
  const roundTrip = JSON.parse(perf.buildReportJson(report));
  eq('报告 JSON 往返后规模键不变', Object.keys(roundTrip.scales), ['120', '240']);
  eq('报告 JSON 往返后查询统计不变', roundTrip.scales['240'].http.cards.queries.sortedPage.hot, report.scales['240'].http.cards.queries.sortedPage.hot);

  /* ══════════ [5] CLI 隔离模式冒烟（40 条） ══════════ */
  console.log('[5] CLI 隔离模式冒烟');
  const cliTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-perf-test-'));
  const cliJson = path.join(cliTmp, 'out.json');
  const beforeTmp = new Set(fs.readdirSync(os.tmpdir()).filter(x => x.startsWith('mw-perf-storage-')));
  try {
    const r = spawnSync(process.execPath, [
      path.join(WORK, 'tools', 'perf-storage.js'),
      '--scales', '40', '--warmup', '1', '--reps', '2', '--cold', '1', '--writes', '1', '--batch', '10',
      '--json', cliJson
    ], { cwd: WORK, encoding: 'utf8', timeout: 90000 });
    ok('CLI 退出码 0', r.status === 0, `status=${r.status} stderr=${String(r.stderr || '').slice(-300)}`);
    ok('CLI stdout 含隔离模式说明与结果标题', /独立子进程/.test(r.stdout || '') && /存储性能基准/.test(r.stdout || ''));
    ok('CLI 写出 JSON 文件', fs.existsSync(cliJson));
    if (fs.existsSync(cliJson)) {
      const j = JSON.parse(fs.readFileSync(cliJson, 'utf8'));
      ok('CLI meta.isolated=true 且 gcExposed=true', j.meta.isolated === true && j.meta.gcExposed === true);
      eq('CLI 规模键', Object.keys(j.scales), ['40']);
      eq('CLI 40 条 records/batch size', [j.scales['40'].records, j.scales['40'].http.cards.writes.batch100.size], [40, 10]);
      ok('CLI 40 条查询/写入/内存指标齐全', j.scales['40'].repo.cards.queries.list.cold.median > 0 && j.scales['40'].http.cards.writes.singlePut.warm.median > 0 && j.scales['40'].memory.checkpoints.baseline.rss > 0);
    }
    const leftovers = fs.readdirSync(os.tmpdir()).filter(x => x.startsWith('mw-perf-storage-') && !beforeTmp.has(x));
    eq('CLI 结束清理临时目录', leftovers.length, 0);
    const h = spawnSync(process.execPath, [path.join(WORK, 'tools', 'perf-storage.js'), '--help'], { cwd: WORK, encoding: 'utf8', timeout: 20000 });
    ok('--help 退出码 0 且列出选项', h.status === 0 && /--scales/.test(h.stdout || '') && /--json/.test(h.stdout || ''));
  } finally {
    fs.rmSync(cliTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  console.log(`\n${pass} 通过，${fail} 失败`);
  if (failures.length) console.log('失败项：\n  - ' + failures.join('\n  - '));
  process.exitCode = fail ? 1 : 0;
}

main().catch(err => {
  console.error('测试异常：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
