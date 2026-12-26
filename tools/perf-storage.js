#!/usr/bin/env node
/* 阶段 4 · 任务 4.7：存储性能基准（JSON 存储；1,000 / 10,000 / 50,000 条）
   ────────────────────────────────────────────────────────────────
   目的：用真实数据量、真实落盘、真实 HTTP 链路量化当前 JSON 存储的性能曲线，
   为「何时正式迁移 SQLite」（docs/SQLITE-MIGRATION-DESIGN.md §2）提供实测依据。
   不是微基准：写路径走真实 dataStore.atomicWrite（tmp → fsync → rename），
   查询走 4.1 的 CollectionRepository 读缓存 + 4.2 的查询索引/结果缓存。

   测什么（每个规模 N 条）：
     · 数据集：library/cards（主集合，字段同 study/cardGen.js 的 normalizeCard 输出）
              + tasks/tasks（对照集合，字段同 views/tasks/taskStore.js 的 normalizeTask 输出）。
       两个集合都是确定性伪随机生成（mulberry32，seed 固定）：同一规模每次跑数据完全一致；
       规模变大只追加记录，前 N 条的分布不变（同 seed 按 index 生成，不依赖总数）。
     · 查询（cards）：list / page / sortedPage / filterDue / filterEq / ids40；
       （tasks）：filterDone。
       每项分别测「冷」与「热」：
         冷 = 清空仓库读缓存后立即执行（含 stat、读盘、JSON.parse、建索引/排序、查询）；
         热 = 同一查询先预热 warmup 次，再正式跑 reps 次（命中读缓存 + 查询结果缓存）。
     · 写入（cards + tasks 各一组）：
         单条 PUT：改一条已有记录（完整记录 PUT；更新 reps/updatedAt 等小字段）；
                   coldFirst = 清缓存后的首次写（含读盘解析 + 全量序列化 + fsync + rename）；
                   warm = 之后连续写 writeReps 条不同记录。
         批量 patch：一次 POST /batch 带 batchSize（默认 100）条 patch（一次读 → 改 → 一次原子写）；
                   coldFirst + warm 口径同上。
     · JSON 文件体积：fs.statSync 的字节数（dataStore 写的是紧凑 JSON，无缩进）。
     · 内存占用：process.memoryUsage() 的 rss / heapUsed / heapTotal / external；
                 每个阶段先 global.gc() 再采样；同时给出相对 baseline（空载进程）的增量。
                 CLI 正式模式每个规模用两个独立子进程：seed 子进程只负责生成 + 落盘，
                 measure 子进程是全新进程（仅加载模块，尚未碰数据集）→ baseline 干净；
                 npm run perf:storage 已带 --expose-gc（子进程也会带）。

   两层测量（结果互相对照）：
     · repo：进程内直接 createCollectionRepository({ dataDir }) 调 read / query / mutate，
             反映存储引擎本身的成本（不含 HTTP 解析/序列化）。
     · http：真实 startServer({ port: 0, dataDir }) + keep-alive 单连接请求 /api/data/*，
             含 HTTP 往返、请求/响应 JSON 序列化，是端到端口径。

   统计口径：
     · 每次测量用 process.hrtime.bigint() 计时（纳秒精度，转 ms）。
     · 一组样本输出 n / min / median / mean / p95 / max + 全部原始值（JSON 里保留）。
     · P95 = 线性插值分位数（rank = (n-1)*0.95；与 Excel PERCENTILE.INC 一致）。
     · cold 重复 coldReps 次（默认 3）；hot 预热 warmup 次（默认 3）+ 正式 reps 次（默认 7）；
       写 warm 正式 writeReps 次（默认 5；每次都是全量落盘，50k 时较贵）；coldFirst 为单次样本。

   数据安全：只在 os.tmpdir() 下建 mw-perf-storage-* 临时目录（dataDir 也在其中），
   跑完删除（--keep-temp 可保留排障）；不读写项目 data/ 或 .desktop-userdata/。

   用法：
     npm run perf:storage
     node --expose-gc tools/perf-storage.js --scales 1000,10000,50000 --json docs/perf-storage-20261225.json
     node tools/perf-storage.js --scales 200 --warmup 1 --reps 2 --cold 1 --writes 1   # 快速冒烟
   选项：
     --scales <a,b,c>   记录数规模（默认 1000,10000,50000）
     --json [path]      把完整结果写入 JSON（不给 path → docs/perf-storage-<YYYYMMDD>.json）
     --warmup <n>       热查询预热次数（默认 3，可为 0）
     --reps <n>         热查询正式次数（默认 7）
     --cold <n>         冷查询重复次数（默认 3）
     --writes <n>       写基准正式次数（默认 5；规模必须 ≥ writes+1）
     --batch <n>        每批 patch 条数（默认 100）
     --keep-temp        保留临时数据目录（排障用；默认删除）
     --help             显示本说明

   作为模块被测试 require 时导出：buildCards / buildTasks / summarize / parseArgs /
   runBenchmark / buildReportJson / formatReport。 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { createCollectionRepository } = require('../collectionRepository.js');
const { parseCollectionQuery } = require('../collectionQuery.js');
const { startServer } = require('../server.js');
const dataApi = require('../dataApi.js');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_SCALES = [1000, 10000, 50000];
const DEFAULT_WARMUP = 3;
const DEFAULT_REPS = 7;
const DEFAULT_COLD_REPS = 3;
const DEFAULT_WRITE_REPS = 5;
const BATCH_SIZE = 100;
const CARD_SEED = 20261225;
const TASK_SEED = 20261226;
/* 固定基准时刻：2026-12-25 12:00:00 +08:00。数据生成与 due:<=now 过滤都用它，避免跨天漂移。 */
const BASE_NOW = Date.parse('2026-12-25T04:00:00Z');
const DAY = 86400000;
const MB = 1024 * 1024;

const CARD_QUERY_NAMES = ['list', 'page', 'sortedPage', 'filterDue', 'filterEq', 'ids40'];
const TASK_QUERY_NAMES = ['filterDone'];

/* ══════════════════════════════════════════════════════════════
   一、确定性数据生成（mulberry32；同 seed 同 index → 同记录）
   ══════════════════════════════════════════════════════════════ */

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const isoAt = ms => new Date(ms).toISOString();
const dateAt = ms => isoAt(ms).slice(0, 10);

const BOOKS = [
  { id: 'book-01', title: '思考，快与慢' },
  { id: 'book-02', title: '学习之道' },
  { id: 'book-03', title: '刻意练习' },
  { id: 'book-04', title: '认知天性' },
  { id: 'book-05', title: '如何阅读一本书' },
  { id: 'book-06', title: '深度工作' },
  { id: 'book-07', title: '费曼物理学讲义' },
  { id: 'book-08', title: '人类简史' }
];
const CHAPTER_TITLES = [
  '直觉与偏差', '锚定效应', '可用性启发', '复利的数学', '记忆的曲线', '检索练习',
  '间隔效应', '交错学习', '费曼技巧', '元认知监控', '工作记忆的边界', '迁移与类比'
];
const Q_OPEN = ['为什么', '请解释', '如何理解', '什么情况下', '用自己的话说说', '比较一下', '举例说明'];
const Q_CORE = [
  '间隔重复比集中复习更能巩固长期记忆',
  '锚定效应会怎样影响日常判断',
  '检索练习为什么比反复阅读更有效',
  '工作记忆的容量限制如何影响阅读理解',
  '交错学习在什么条件下优于分块练习',
  '复利效应在知识积累中的表现',
  '费曼技巧为什么能暴露理解漏洞',
  '迁移与类比在解决问题时的作用',
  '元认知监控如何改善学习计划',
  '遗忘曲线与复习时机的对应关系'
];
const Q_TAIL = ['？', '？请结合书中的例子说明。', '？它和相邻概念有什么区别？', '？可以怎样用到自己的学习中？'];
const A_LEAD = ['核心在于', '关键在于', '可以这样理解：', '简单说，', '作者强调的是，'];
const A_CORE = [
  '每一次主动提取都会重新巩固记忆痕迹，并让下一次提取更容易',
  '大脑更依赖最先获得的信息作为参照点，后续估计会围绕它调整',
  '被动重读带来熟悉感，但并不训练从记忆中取回信息的能力',
  '同时处理的信息组块有限，超过上限后理解与保持都会明显下降',
  '把不同类型的题目混在一起会迫使大脑反复辨别策略，从而加深编码',
  '小的增量持续叠加，时间越长差距越明显',
  '用自己的话讲不清楚，往往说明只记住了术语而没有建立联系',
  '新问题与旧经验共享结构时，类比能降低理解与迁移的成本',
  '定期回顾自己的理解程度，能及时调整学习策略与时间分配',
  '复习安排在快要遗忘之前，比完全忘记后再学更省力'
];
const A_TAIL = [
  '因此，理解机制比死记结论更重要。',
  '这也解释了为什么分散练习更有效。',
  '把它应用到自己的学习中，可以先从每周一次回顾开始。',
  '所以复习时应先尝试回忆，再核对答案。',
  '这一点在长周期学习中尤其明显。'
];
const KEY_POINTS = [
  '主动提取优于被动重读', '先回忆再看答案', '间隔安排复习', '用自己的话复述',
  '找出概念之间的区别', '联系已有经验', '关注遗忘发生的时机', '交错练习不同类型',
  '用例子检验理解', '记录容易混淆的地方', '把大问题拆成小步骤', '及时反馈与纠正'
];
const EXCERPTS = [
  '记忆不是一次写入就固定不变，每一次提取都会让它重新变得可塑。',
  '熟悉并不等于掌握，能在没有提示的情况下想起来才算真正学会。',
  '把学习分散到不同时间，比在一天里反复阅读同一段材料更有效。',
  '当新知识与已有经验建立联系时，理解会变得更牢固也更容易迁移。',
  '我们高估了自己对材料的掌握程度，因为重读带来的流畅感很具有迷惑性。',
  '在快要忘记的时候进行复习，可以用最少的力气获得最好的保持效果。',
  '把不同类型的问题混在一起练习，能训练大脑判断该使用哪种方法。',
  '尝试向别人解释一个概念，往往能立刻发现自己在哪些地方含糊不清。',
  '最先接触到的数字会像锚一样，影响我们之后对价格的判断。',
  '工作记忆一次只能处理少量信息，理解长句时需要先把前面的内容组块。'
];
const CARD_STATES = ['new', 'learning', 'review', 'review', 'review', 'paused'];

/* 卡片形状对齐 assets/js/views/library/study/cardGen.js 的 normalizeCard 输出：
   id/bookId/chapterId/chapterTitle/cfi/question/answer/keyPoints/excerpt/
   createdAt/due/interval/ease/reps/lapses/state/lastGrade/generatedBy/updatedAt。 */
function buildCards(n, seed = CARD_SEED) {
  const r = makeRng(seed);
  const rows = new Array(n);
  for (let i = 0; i < n; i++) {
    const book = pick(r, BOOKS);
    const chapterIndex = Math.floor(r() * 120);
    const state = pick(r, CARD_STATES);
    const createdAt = BASE_NOW - Math.floor(r() * 180 * DAY) - Math.floor(r() * DAY);
    /* 约 62% 已到期（due <= BASE_NOW），其余在将来 —— 供 filter=due:<=now 到期队列使用 */
    const due = r() < 0.62
      ? BASE_NOW - Math.floor(r() * 30 * DAY) + Math.floor(r() * DAY)
      : BASE_NOW + Math.floor((1 + r() * 60) * DAY);
    const kpCount = 2 + Math.floor(r() * 3);
    const keyPoints = [];
    for (let k = 0; k < kpCount; k++) keyPoints.push(pick(r, KEY_POINTS));
    const qCore = Math.floor(r() * Q_CORE.length);
    rows[i] = {
      id: 'c' + i,
      bookId: book.id,
      chapterId: String(chapterIndex),
      chapterTitle: `第 ${chapterIndex + 1} 章 · ${CHAPTER_TITLES[chapterIndex % CHAPTER_TITLES.length]}`,
      cfi: `epubcfi(/6/${(chapterIndex + 1) * 2}!/4/2/2:${Math.floor(r() * 400)}/${Math.floor(r() * 20)})`,
      question: `${pick(r, Q_OPEN)}${Q_CORE[qCore]}${pick(r, Q_TAIL)}`,
      answer: `${pick(r, A_LEAD)}${A_CORE[qCore]}。${pick(r, A_TAIL)}`,
      keyPoints,
      excerpt: pick(r, EXCERPTS),
      createdAt,
      due,
      interval: [0, 1, 3, 7, 16, 35][Math.floor(r() * 6)],
      ease: Math.round((2.1 + r() * 0.8) * 100) / 100,
      reps: Math.floor(r() * 9),
      lapses: Math.floor(r() * 3),
      state,
      lastGrade: state === 'new' ? null : [0, 2, 4, 5][Math.floor(r() * 4)],
      generatedBy: r() < 0.82 ? 'ai' : 'manual',
      updatedAt: createdAt + Math.floor(r() * 30 * DAY)
    };
  }
  return rows;
}

const TASK_TITLES = [
  '整理本周读书笔记', '复习间隔重复卡片', '完成章节练习', '写学习周总结', '梳理概念图',
  '回看标注与摘录', '准备下周阅读计划', '整理错题与易混点', '听一节课程回放', '清理收件箱'
];
const TASK_NOTES = [
  '先完成到期卡片，再把新章节的要点补进笔记。',
  '注意区分「熟悉」与「能回忆起来」，复习时先不看答案。',
  '把这一章的核心概念用自己的话写成一两句话。',
  '把上周没完成的迁移到本周，不要堆积。',
  '整理时顺手给重要的段落加上标注。',
  '预留 25 分钟专注时间，手机放到另一个房间。'
];

/* 任务形状对齐 assets/js/views/tasks/taskStore.js 的 normalizeTask 输出：
   id/title/note/due/priority/done/doneAt/createdAt/updatedAt（时间均为 ISO 字符串）。 */
function buildTasks(n, seed = TASK_SEED) {
  const r = makeRng(seed);
  const rows = new Array(n);
  for (let i = 0; i < n; i++) {
    const done = r() < 0.38; // 约 62% 未完成，供 filter=done:false 使用
    const createdAt = BASE_NOW - Math.floor(r() * 120 * DAY) - Math.floor(r() * DAY);
    const updatedAt = createdAt + Math.floor(r() * 20 * DAY);
    const hasDue = r() < 0.72;
    rows[i] = {
      id: 't' + i,
      title: `${pick(r, TASK_TITLES)} #${i}`,
      note: r() < 0.55 ? pick(r, TASK_NOTES) : '',
      due: hasDue ? dateAt(BASE_NOW + Math.floor((r() * 40 - 15) * DAY)) : '',
      priority: ['low', 'normal', 'normal', 'high'][Math.floor(r() * 4)],
      done,
      doneAt: done ? isoAt(updatedAt) : '',
      createdAt: isoAt(createdAt),
      updatedAt: isoAt(updatedAt)
    };
  }
  return rows;
}

/* ══════════════════════════════════════════════════════════════
   二、计时 / 统计 / 采样小工具
   ══════════════════════════════════════════════════════════════ */

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}
function round(x, digits = 3) {
  if (!Number.isFinite(x)) return x;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

/* 一组耗时样本 → 统计摘要。P95 用线性插值分位数（rank = (n-1) * 0.95）。 */
function summarize(values) {
  const n = values.length;
  if (!n) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const quantile = p => {
    if (n === 1) return sorted[0];
    const rank = (n - 1) * p;
    const lo = Math.floor(rank);
    const hi = Math.ceil(rank);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
  };
  return {
    n,
    min: round(sorted[0]),
    median: round(quantile(0.5)),
    mean: round(sum / n),
    p95: round(quantile(0.95)),
    max: round(sorted[n - 1]),
    values: values.map(v => round(v))
  };
}

function gcNow() {
  if (typeof global.gc === 'function') {
    try { global.gc(); global.gc(); } catch { /* GC 失败不影响测量流程 */ }
  }
}
function sampleMemory() {
  const m = process.memoryUsage();
  return { rss: m.rss, heapTotal: m.heapTotal, heapUsed: m.heapUsed, external: m.external, arrayBuffers: m.arrayBuffers };
}

function parseQs(qs) {
  const sp = new URLSearchParams(qs);
  return parseCollectionQuery({
    ids: sp.get('ids'),
    since: sp.get('since'),
    filter: sp.get('filter'),
    sort: sp.get('sort'),
    countOnly: sp.get('countOnly') === '1',
    limit: sp.get('limit'),
    offset: sp.get('offset')
  });
}

function pickTargets(rows, count) {
  const n = rows.length;
  const used = new Set();
  const out = [];
  for (let k = 0; k < count; k++) {
    let idx = Math.min(n - 1, Math.floor((k + 0.5) * n / count));
    while (used.has(idx) && used.size < n) idx = (idx + 1) % n;
    used.add(idx);
    out.push({ id: rows[idx].id, record: rows[idx] });
  }
  return out;
}
function pickIds(rows, count) {
  const n = rows.length;
  const used = new Set();
  const out = [];
  for (let k = 0; k < count; k++) {
    let idx = Math.floor((k + 0.5) * n / count);
    while (used.has(idx)) idx = (idx + 1) % n;
    used.add(idx);
    out.push(rows[idx].id);
  }
  return out;
}
function pickBatchIds(rows, batchSize, batches) {
  const n = rows.length;
  const bs = Math.min(batchSize, n);
  const out = [];
  for (let b = 0; b < batches; b++) {
    const ids = [];
    const start = (b * bs) % n;
    for (let k = 0; k < bs; k++) ids.push(rows[(start + k) % n].id);
    out.push(ids);
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════
   三、查询基准（repo 层 / HTTP 层共用同一组查询定义）
   ══════════════════════════════════════════════════════════════ */

function makeCardQueries(n, sampleIds) {
  const mid = Math.floor(n / 2);
  const sortedOffset = Math.min(1000, mid);
  return [
    {
      name: 'list',
      qs: 'limit=200',
      check: r => r.total === n && r.items.length === Math.min(200, n)
    },
    {
      name: 'page',
      qs: `limit=200&offset=${mid}`,
      check: r => r.offset === mid && r.total === n && r.items.length === Math.min(200, Math.max(0, n - mid))
    },
    {
      name: 'sortedPage',
      qs: `sort=${encodeURIComponent('-updatedAt,id')}&limit=100&offset=${sortedOffset}`,
      check: r => r.offset === sortedOffset && r.total === n && r.items.length === Math.min(100, Math.max(0, n - sortedOffset))
    },
    {
      name: 'filterDue',
      qs: `filter=${encodeURIComponent('due:<=' + BASE_NOW)}&limit=200`,
      check: r => r.total > 0 && r.total < n && r.items.length === Math.min(200, r.total)
    },
    {
      name: 'filterEq',
      qs: `filter=${encodeURIComponent('state:review')}&limit=200`,
      check: r => r.total > 0 && r.total < n && r.items.length === Math.min(200, r.total)
    },
    {
      name: 'ids40',
      qs: `ids=${sampleIds.map(encodeURIComponent).join(',')}`,
      check: r => r.total === sampleIds.length && r.items.length === sampleIds.length
    }
  ];
}
function makeTaskQueries(n) {
  return [
    {
      name: 'filterDone',
      qs: `filter=${encodeURIComponent('done:false')}&limit=200`,
      check: r => r.total > 0 && r.total < n && r.items.length === Math.min(200, r.total)
    }
  ];
}

function queryDesc() {
  return {
    list: 'GET ?limit=200（无筛选、无排序）',
    page: 'GET ?limit=200&offset=<N/2>（中段分页）',
    sortedPage: 'GET ?sort=-updatedAt,id&limit=100&offset=min(1000,N/2)（排序分页）',
    filterDue: `GET ?filter=due:<=${BASE_NOW}&limit=200（到期范围筛选；线性扫内存数组）`,
    filterEq: 'GET ?filter=state:review&limit=200（等值索引 + 筛选缓存）',
    ids40: 'GET ?ids=<40 个 id>（id 索引）',
    filterDone: 'GET ?filter=done:false&limit=200（tasks 等值索引）'
  };
}

async function measureRepoQueries(repo, module, collection, queries, opts) {
  const out = {};
  for (const q of queries) {
    const parsed = parseQs(q.qs);
    const check = res => { if (!q.check(res)) throw new Error(`仓库层查询结果不符合预期：${module}/${collection} ${q.name}（${q.qs}）`); };
    const cold = [];
    for (let i = 0; i < opts.coldReps; i++) {
      repo.invalidateAll();
      const t0 = nowMs();
      const res = await repo.query(module, collection, parsed);
      cold.push(nowMs() - t0);
      check(res);
    }
    for (let i = 0; i < opts.warmup; i++) check(await repo.query(module, collection, parsed));
    const hot = [];
    for (let i = 0; i < opts.reps; i++) {
      const t0 = nowMs();
      const res = await repo.query(module, collection, parsed);
      hot.push(nowMs() - t0);
      check(res);
    }
    out[q.name] = { cold: summarize(cold), hot: summarize(hot) };
  }
  return out;
}

async function measureHttpQueries(ctx, module, collection, queries, opts) {
  const out = {};
  for (const q of queries) {
    const p = `/api/data/${module}/${collection}?${q.qs}`;
    const check = res => {
      if (res.status !== 200) throw new Error(`HTTP 查询失败：${module}/${collection} ${q.name} → ${res.status} ${res.text.slice(0, 160)}`);
      if (!q.check(res.json)) throw new Error(`HTTP 查询结果不符合预期：${module}/${collection} ${q.name}（${q.qs}）`);
    };
    const cold = [];
    for (let i = 0; i < opts.coldReps; i++) {
      dataApi.invalidateAllCollectionCaches();
      const t0 = nowMs();
      const res = await ctx.request('GET', p);
      cold.push(nowMs() - t0);
      check(res);
    }
    for (let i = 0; i < opts.warmup; i++) check(await ctx.request('GET', p));
    const hot = [];
    for (let i = 0; i < opts.reps; i++) {
      const t0 = nowMs();
      const res = await ctx.request('GET', p);
      hot.push(nowMs() - t0);
      check(res);
    }
    out[q.name] = { cold: summarize(cold), hot: summarize(hot) };
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════
   四、写入基准（单条 PUT / 100 条 batch patch）
   ══════════════════════════════════════════════════════════════ */

/* 单条 PUT 的「小修改」：保留完整记录，只动少量调度/时间字段（模拟复习评分后的保存）。 */
function cardSinglePatch(record, rep) {
  return { reps: (Number(record.reps) || 0) + 1, lastGrade: 4, updatedAt: BASE_NOW + (rep + 1) * 1000 };
}
function taskSinglePatch(record, rep) {
  return { priority: 'high', updatedAt: isoAt(BASE_NOW + (rep + 1) * 1000) };
}
/* 批量 patch：cards 批量改 state（对应 storage.setCardsState）；tasks 批量标记完成。 */
function cardBatchPatch(rep) {
  return { state: 'review', updatedAt: BASE_NOW + 100000 + rep * 1000 };
}
function taskBatchPatch(rep) {
  return { done: true, doneAt: isoAt(BASE_NOW + 200000 + rep * 1000), updatedAt: isoAt(BASE_NOW + 200000 + rep * 1000) };
}

function cardVerifySingle(row, base, rep) {
  return !!row && row.reps === (Number(base.reps) || 0) + 1 && row.lastGrade === 4 && row.updatedAt === BASE_NOW + (rep + 1) * 1000;
}
function taskVerifySingle(row, base, rep) {
  return !!row && row.priority === 'high' && row.updatedAt === isoAt(BASE_NOW + (rep + 1) * 1000);
}
function cardVerifyBatch(row, rep) {
  return !!row && row.state === 'review' && row.updatedAt === BASE_NOW + 100000 + rep * 1000;
}
function taskVerifyBatch(row, rep) {
  return !!row && row.done === true && row.updatedAt === isoAt(BASE_NOW + 200000 + rep * 1000);
}

async function measureRepoWrites(repo, module, collection, opts, spec) {
  const { targets, batchIds, singlePatch, batchPatch, verifySingle, verifyBatch } = spec;
  const single = { coldFirstMs: 0, warm: null, payloadBytes: 0 };
  const batch = { coldFirstMs: 0, warm: null, payloadBytes: 0, size: batchIds[0].length };

  const putOne = async (target, rep) => {
    const body = { ...target.record, ...singlePatch(target.record, rep), id: target.id };
    const t0 = nowMs();
    await repo.mutate(module, collection, rows => {
      const i = rows.findIndex(r => r && String(r.id) === target.id);
      if (i < 0) throw new Error(`单条 PUT 目标不存在：${module}/${collection}/${target.id}`);
      rows[i] = body;
      return { result: { ok: true, item: body } };
    });
    return nowMs() - t0;
  };

  repo.invalidateAll();
  single.coldFirstMs = round(await putOne(targets[0], 0));
  const warmSingle = [];
  for (let k = 0; k < opts.writeReps; k++) warmSingle.push(await putOne(targets[k + 1], k + 1));
  single.warm = summarize(warmSingle);
  single.payloadBytes = Buffer.byteLength(JSON.stringify({ ...targets[0].record, ...singlePatch(targets[0].record, 0), id: targets[0].id }), 'utf8');

  const lastTarget = targets[opts.writeReps];
  const checkSingle = await repo.query(module, collection, parseQs(`ids=${encodeURIComponent(lastTarget.id)}`));
  if (!verifySingle(checkSingle.items[0], lastTarget.record, opts.writeReps)) {
    throw new Error(`仓库层单条 PUT 校验失败：${module}/${collection}/${lastTarget.id}`);
  }

  const runBatch = async (ids, rep) => {
    const ops = ids.map(id => ({ op: 'patch', id, patch: batchPatch(rep) }));
    const t0 = nowMs();
    await repo.mutate(module, collection, rows => {
      for (let k = 0; k < ops.length; k++) {
        const o = ops[k];
        const i = rows.findIndex(r => r && String(r.id) === o.id);
        if (i < 0) throw new Error(`批量 patch 目标不存在：${module}/${collection}/${o.id}`);
        rows[i] = { ...rows[i], ...o.patch, id: o.id };
      }
      return { result: { ok: true, applied: ops.length } };
    });
    return nowMs() - t0;
  };

  repo.invalidateAll();
  batch.coldFirstMs = round(await runBatch(batchIds[0], 0));
  const warmBatch = [];
  for (let k = 0; k < opts.writeReps; k++) warmBatch.push(await runBatch(batchIds[k + 1], k + 1));
  batch.warm = summarize(warmBatch);
  batch.payloadBytes = Buffer.byteLength(JSON.stringify({ ops: batchIds[0].map(id => ({ op: 'patch', id, patch: batchPatch(0) })) }), 'utf8');

  const lastBatch = batchIds[opts.writeReps];
  const checkBatch = await repo.query(module, collection, parseQs('ids=' + lastBatch.map(encodeURIComponent).join(',')));
  if (checkBatch.items.length !== lastBatch.length || !checkBatch.items.every(r => verifyBatch(r, opts.writeReps))) {
    throw new Error(`仓库层批量 patch 校验失败：${module}/${collection}`);
  }

  return { singlePut: single, batch100: batch };
}

async function measureHttpWrites(ctx, module, collection, opts, spec) {
  const { targets, batchIds, singlePatch, batchPatch, verifySingle, verifyBatch } = spec;
  const single = { coldFirstMs: 0, warm: null, payloadBytes: 0 };
  const batch = { coldFirstMs: 0, warm: null, payloadBytes: 0, size: batchIds[0].length };

  const putOne = async (target, rep) => {
    const body = { ...target.record, ...singlePatch(target.record, rep), id: target.id };
    const t0 = nowMs();
    const res = await ctx.request('PUT', `/api/data/${module}/${collection}/${encodeURIComponent(target.id)}`, body);
    const ms = nowMs() - t0;
    if (res.status !== 200 || !res.json || res.json.ok !== true) {
      throw new Error(`HTTP PUT 失败：${module}/${collection}/${target.id} → ${res.status} ${res.text.slice(0, 160)}`);
    }
    return ms;
  };

  dataApi.invalidateAllCollectionCaches();
  single.coldFirstMs = round(await putOne(targets[0], 0));
  const warmSingle = [];
  for (let k = 0; k < opts.writeReps; k++) warmSingle.push(await putOne(targets[k + 1], k + 1));
  single.warm = summarize(warmSingle);
  single.payloadBytes = Buffer.byteLength(JSON.stringify({ ...targets[0].record, ...singlePatch(targets[0].record, 0), id: targets[0].id }), 'utf8');

  /* 单条 PUT 读回校验要在批量 patch 之前做：batch 的 id 集合可能覆盖到单条目标（同一记录被后续 patch 改写）。 */
  const lastTarget = targets[opts.writeReps];
  const checkSingle = await ctx.request('GET', `/api/data/${module}/${collection}?ids=${encodeURIComponent(lastTarget.id)}`);
  if (checkSingle.status !== 200 || !verifySingle(checkSingle.json.items[0], lastTarget.record, opts.writeReps)) {
    throw new Error(`HTTP 单条 PUT 读回校验失败：${module}/${collection}/${lastTarget.id}`);
  }

  const runBatch = async (ids, rep) => {
    const ops = ids.map(id => ({ op: 'patch', id, patch: batchPatch(rep) }));
    const body = { ops };
    const t0 = nowMs();
    const res = await ctx.request('POST', `/api/data/${module}/${collection}/batch`, body);
    const ms = nowMs() - t0;
    if (res.status !== 200 || !res.json || res.json.ok !== true || res.json.applied !== ops.length) {
      throw new Error(`HTTP batch 失败：${module}/${collection} → ${res.status} ${res.text.slice(0, 160)}`);
    }
    return ms;
  };

  dataApi.invalidateAllCollectionCaches();
  batch.coldFirstMs = round(await runBatch(batchIds[0], 0));
  const warmBatch = [];
  for (let k = 0; k < opts.writeReps; k++) warmBatch.push(await runBatch(batchIds[k + 1], k + 1));
  batch.warm = summarize(warmBatch);
  batch.payloadBytes = Buffer.byteLength(JSON.stringify({ ops: batchIds[0].map(id => ({ op: 'patch', id, patch: batchPatch(0) })) }), 'utf8');

  /* 最后一批 patch 通过 HTTP 读回校验 */
  const lastBatch = batchIds[opts.writeReps];
  const checkBatch = await ctx.request('GET', `/api/data/${module}/${collection}?ids=${lastBatch.map(encodeURIComponent).join(',')}`);
  if (checkBatch.status !== 200 || checkBatch.json.items.length !== lastBatch.length || !checkBatch.json.items.every(r => verifyBatch(r, opts.writeReps))) {
    throw new Error(`HTTP 批量 patch 读回校验失败：${module}/${collection}`);
  }

  return { singlePut: single, batch100: batch };
}

/* ══════════════════════════════════════════════════════════════
   五、HTTP 小工具（真实 server + keep-alive）
   ══════════════════════════════════════════════════════════════ */

function createHttpContext(port, token) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  function request(method, p, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
      const headers = { 'x-wb-token': token };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const req = http.request({ host: '127.0.0.1', port, path: p, method, headers, agent }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }
  return { request, close: () => agent.destroy() };
}

function fetchToken(port) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/' }, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', c => { s += c; });
      res.on('end', () => {
        const m = /name="wb-token" content="([0-9a-f]+)"/.exec(s);
        if (m) resolve(m[1]); else reject(new Error('未能从首页 meta 取到 wb-token'));
      });
    });
    req.on('error', reject);
  });
}

/* startServer 会在控制台打印数据目录/启动地址；基准输出里用不到，临时静默这几行。 */
async function startServerQuiet({ port, dataDir }) {
  const origLog = console.log;
  console.log = (...args) => {
    const first = String(args[0] || '');
    if (first.startsWith('我的工作台已启动') || first.startsWith('联网出口：') || first.startsWith('数据目录：')) return;
    origLog(...args);
  };
  let server;
  try {
    server = startServer({ port, dataDir });
    await new Promise((resolve, reject) => {
      const onErr = err => { server.removeListener('listening', onListen); reject(err); };
      const onListen = () => { server.removeListener('error', onErr); resolve(); };
      server.once('error', onErr);
      server.once('listening', onListen);
    });
    await server.dataReady;
  } finally {
    console.log = origLog;
  }
  return server;
}
function closeServer(server) {
  return new Promise(resolve => {
    try { server.close(() => resolve()); } catch { resolve(); }
  });
}

/* ══════════════════════════════════════════════════════════════
   六、数据准备（seedScale）与单规模测量（measureScale）
   ────────────────────────────────────────────────────────────────
   为什么把「生成 + 初始落盘」和「测量」拆成两步：
     · CLI 为每个规模启动两个独立子进程：先 seed 子进程写临时 dataDir，
       再 measure 子进程（全新进程、尚未加载任何数据集）开始采样内存。
     · 这样 memory.checkpoints.baseline 是真正的「空载」进程内存（只含 Node 与模块加载），
       不会被生成 5 万条对象时的分配 / V8 堆保留污染。
     · 进程内直接调用 runBenchmark()（测试用）时两步在同一进程里顺序执行，口径相同但
       baseline 会包含已释放堆的 RSS 保留（测试只校验字段存在与流程跑通，不比较绝对值）。
   ══════════════════════════════════════════════════════════════ */

const CARDS_REL = 'library/collections/cards.json';
const TASKS_REL = 'tasks/tasks.json';

function safeRemoveDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch { /* 清理失败不覆盖基准结果；runBenchmark 结束时还会再试 */ }
}

/* 第一步：生成确定性数据 + 初始写入（replaceAll = 迁移导入语义：一次序列化 + 一次原子写），
   保存 pristine 副本与写入目标样本（seed-meta），供 measure 子进程使用。 */
async function seedScale({ n, dataDir, pristineDir, opts }) {
  const log = opts.log || (() => {});
  log(`  · 生成 ${n.toLocaleString('en-US')} 条 cards + ${n.toLocaleString('en-US')} 条 tasks（确定性伪随机）…`);
  const cards = buildCards(n, CARD_SEED);
  const tasks = buildTasks(n, TASK_SEED);

  const seedMeta = {
    n,
    cardTargets: pickTargets(cards, opts.writeReps + 1),
    taskTargets: pickTargets(tasks, opts.writeReps + 1),
    cardBatches: pickBatchIds(cards, opts.batchSize, opts.writeReps + 1),
    taskBatches: pickBatchIds(tasks, opts.batchSize, opts.writeReps + 1),
    cardSampleIds: pickIds(cards, Math.min(40, n))
  };

  let seedRepo = createCollectionRepository({ dataDir });
  let t0 = nowMs();
  await seedRepo.replaceAll('library', 'cards', cards);
  const seedCardsMs = nowMs() - t0;
  t0 = nowMs();
  await seedRepo.replaceAll('tasks', 'tasks', tasks);
  const seedTasksMs = nowMs() - t0;
  await seedRepo.waitForIdle();
  seedRepo = null;

  const cardsAbs = path.join(dataDir, CARDS_REL);
  const tasksAbs = path.join(dataDir, TASKS_REL);
  fs.mkdirSync(pristineDir, { recursive: true });
  fs.copyFileSync(cardsAbs, path.join(pristineDir, 'cards.json'));
  fs.copyFileSync(tasksAbs, path.join(pristineDir, 'tasks.json'));

  seedMeta.seed = { cardsMs: round(seedCardsMs), tasksMs: round(seedTasksMs) };
  seedMeta.files = {
    cards: { path: CARDS_REL, seedBytes: fs.statSync(cardsAbs).size },
    tasks: { path: TASKS_REL, seedBytes: fs.statSync(tasksAbs).size }
  };
  return seedMeta;
}

/* 第二步：在（隔离模式下的全新）进程里测量：baseline 内存 → 仓库层 → 恢复 pristine → HTTP 层。 */
async function measureScale({ n, dataDir, pristineDir, seedMeta, opts }) {
  const log = opts.log || (() => {});
  const result = { records: n, seed: seedMeta.seed };
  const { cardTargets, taskTargets, cardBatches, taskBatches, cardSampleIds } = seedMeta;
  const cardsAbs = path.join(dataDir, CARDS_REL);
  const tasksAbs = path.join(dataDir, TASKS_REL);

  /* baseline：本进程此刻尚未加载任何数据集（隔离模式 = 空载进程内存） */
  gcNow();
  result.memory = { gcExposed: typeof global.gc === 'function', checkpoints: {} };
  result.memory.checkpoints.baseline = sampleMemory();

  /* ── 1) 仓库层：进程内直接调用 createCollectionRepository ── */
  log('  · 仓库层（repo.read / query / mutate 直接调用）…');
  let repo = createCollectionRepository({ dataDir });
  const repoResult = { cards: {}, tasks: {} };

  let t0 = nowMs();
  await repo.read('library', 'cards');
  repoResult.cards.coldReadMs = round(nowMs() - t0);
  gcNow();
  result.memory.checkpoints.repoCardsLoaded = sampleMemory();

  t0 = nowMs();
  await repo.read('tasks', 'tasks');
  repoResult.tasks.coldReadMs = round(nowMs() - t0);
  gcNow();
  result.memory.checkpoints.repoTasksLoaded = sampleMemory();

  repoResult.cards.queries = await measureRepoQueries(repo, 'library', 'cards', makeCardQueries(n, cardSampleIds), opts);
  repoResult.tasks.queries = await measureRepoQueries(repo, 'tasks', 'tasks', makeTaskQueries(n), opts);
  gcNow();
  result.memory.checkpoints.repoAfterQueries = sampleMemory();

  repoResult.cards.writes = await measureRepoWrites(repo, 'library', 'cards', opts, {
    targets: cardTargets, batchIds: cardBatches,
    singlePatch: cardSinglePatch, batchPatch: cardBatchPatch,
    verifySingle: cardVerifySingle, verifyBatch: cardVerifyBatch
  });
  repoResult.tasks.writes = await measureRepoWrites(repo, 'tasks', 'tasks', opts, {
    targets: taskTargets, batchIds: taskBatches,
    singlePatch: taskSinglePatch, batchPatch: taskBatchPatch,
    verifySingle: taskVerifySingle, verifyBatch: taskVerifyBatch
  });
  gcNow();
  result.memory.checkpoints.repoAfterWrites = sampleMemory();
  result.repoStats = repo.stats();
  repo = null;
  gcNow();
  result.memory.checkpoints.repoAfterClose = sampleMemory();
  result.repo = repoResult;

  /* ── 3) 恢复 pristine 文件，起真实 server 做 HTTP 端到端 ── */
  fs.copyFileSync(path.join(pristineDir, 'cards.json'), cardsAbs);
  fs.copyFileSync(path.join(pristineDir, 'tasks.json'), tasksAbs);
  log('  · HTTP 端到端（startServer port:0，keep-alive 单连接）…');

  const tStart = nowMs();
  const server = await startServerQuiet({ port: 0, dataDir });
  const serverStartMs = nowMs() - tStart;
  const port = server.address().port;
  const token = await fetchToken(port);
  const ctx = createHttpContext(port, token);
  const httpResult = { cards: {}, tasks: {} };
  try {
    /* 启动后的第一个数据请求（冷；含 keep-alive 建连） */
    t0 = nowMs();
    let res = await ctx.request('GET', '/api/data/library/cards?limit=200');
    httpResult.cards.firstRequestMs = round(nowMs() - t0);
    if (res.status !== 200 || !res.json || res.json.items.length !== Math.min(200, n)) {
      throw new Error(`HTTP 首次请求失败：${res.status} ${res.text.slice(0, 160)}`);
    }
    gcNow();
    result.memory.checkpoints.httpCardsLoaded = sampleMemory();

    res = await ctx.request('GET', '/api/data/tasks/tasks?limit=200');
    if (res.status !== 200 || !res.json || res.json.items.length !== Math.min(200, n)) {
      throw new Error(`HTTP tasks 首次请求失败：${res.status} ${res.text.slice(0, 160)}`);
    }
    gcNow();
    result.memory.checkpoints.httpTasksLoaded = sampleMemory();

    httpResult.cards.queries = await measureHttpQueries(ctx, 'library', 'cards', makeCardQueries(n, cardSampleIds), opts);
    httpResult.tasks.queries = await measureHttpQueries(ctx, 'tasks', 'tasks', makeTaskQueries(n), opts);
    gcNow();
    result.memory.checkpoints.httpAfterQueries = sampleMemory();

    httpResult.cards.writes = await measureHttpWrites(ctx, 'library', 'cards', opts, {
      targets: cardTargets, batchIds: cardBatches,
      singlePatch: cardSinglePatch, batchPatch: cardBatchPatch,
      verifySingle: cardVerifySingle, verifyBatch: cardVerifyBatch
    });
    httpResult.tasks.writes = await measureHttpWrites(ctx, 'tasks', 'tasks', opts, {
      targets: taskTargets, batchIds: taskBatches,
      singlePatch: taskSinglePatch, batchPatch: taskBatchPatch,
      verifySingle: taskVerifySingle, verifyBatch: taskVerifyBatch
    });
    gcNow();
    result.memory.checkpoints.httpAfterWrites = sampleMemory();
  } finally {
    ctx.close();
    await closeServer(server);
  }
  gcNow();
  result.memory.checkpoints.httpAfterClose = sampleMemory();
  result.http = httpResult;
  result.serverStartMs = round(serverStartMs);

  result.files = {
    cards: {
      path: CARDS_REL,
      seedBytes: seedMeta.files.cards.seedBytes,
      afterWritesBytes: fs.statSync(cardsAbs).size
    },
    tasks: {
      path: TASKS_REL,
      seedBytes: seedMeta.files.tasks.seedBytes,
      afterWritesBytes: fs.statSync(tasksAbs).size
    }
  };

  return result;
}

/* ══════════════════════════════════════════════════════════════
   七、选项解析 / 运行入口 / 报告元数据
   ══════════════════════════════════════════════════════════════ */

function intOption(name, raw, { min = 0 } = {}) {
  const v = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isInteger(v) || v < min) {
    throw new Error(`${name} 需要 ≥ ${min} 的整数（收到 ${raw === undefined ? '空' : raw}）`);
  }
  return v;
}

function defaultJsonPath(now = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return path.join(ROOT, 'docs', `perf-storage-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.json`);
}

function parseArgs(argv = []) {
  const out = {
    scales: DEFAULT_SCALES.slice(),
    jsonPath: null,
    warmup: DEFAULT_WARMUP,
    reps: DEFAULT_REPS,
    coldReps: DEFAULT_COLD_REPS,
    writeReps: DEFAULT_WRITE_REPS,
    batchSize: BATCH_SIZE,
    keepTemp: false,
    help: false,
    /* 以下为内部子进程参数（CLI 隔离模式用，不属于公开选项） */
    internalMode: null,
    internalScale: null,
    dataDir: null,
    pristineDir: null,
    seedMetaPath: null,
    outPath: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--keep-temp') out.keepTemp = true;
    else if (a === '--scales') {
      const v = argv[++i];
      if (v === undefined) throw new Error('--scales 需要逗号分隔的整数，如 1000,10000,50000');
      const list = v.split(',').map(s => s.trim());
      if (!list.length || list.some(s => !/^\d+$/.test(s))) throw new Error(`--scales 需要逗号分隔的正整数（收到 ${v}）`);
      out.scales = list.map(Number);
    } else if (a === '--json') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out.jsonPath = next; i++; } else out.jsonPath = '';
    } else if (a === '--warmup') out.warmup = intOption('--warmup', argv[++i], { min: 0 });
    else if (a === '--reps') out.reps = intOption('--reps', argv[++i], { min: 1 });
    else if (a === '--cold') out.coldReps = intOption('--cold', argv[++i], { min: 1 });
    else if (a === '--writes') out.writeReps = intOption('--writes', argv[++i], { min: 1 });
    else if (a === '--batch') out.batchSize = intOption('--batch', argv[++i], { min: 1 });
    else if (a === '--internal-seed' || a === '--internal-measure') {
      out.internalMode = a === '--internal-seed' ? 'seed' : 'measure';
      out.internalScale = intOption(a, argv[++i], { min: 1 });
    } else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--pristine-dir') out.pristineDir = argv[++i];
    else if (a === '--seed-meta') out.seedMetaPath = argv[++i];
    else if (a === '--out') out.outPath = argv[++i];
    else throw new Error(`未知参数：${a}（--help 查看用法）`);
  }
  if (!out.help && !out.internalMode) {
    if (!out.scales.length) throw new Error('--scales 不能为空');
    for (const n of out.scales) {
      if (!Number.isInteger(n) || n < 1) throw new Error(`--scales 只能包含正整数（收到 ${n}）`);
      if (n < out.writeReps + 1) throw new Error(`规模 ${n} 太小：至少需要 writes+1 = ${out.writeReps + 1} 条记录（单条 PUT 每次写不同记录）`);
    }
  }
  return out;
}

function buildMeta(opts, isolated = false) {
  const cpus = os.cpus();
  return {
    tool: 'tools/perf-storage.js',
    phase: '4.7',
    generatedAt: isoLocal(),
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus.length ? String(cpus[0].model || '').trim() : '',
    cpuCount: cpus.length,
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
    gcExposed: typeof global.gc === 'function' || isolated,
    isolated,
    argv: process.argv.slice(2),
    config: {
      scales: opts.scales,
      warmup: opts.warmup,
      queryReps: opts.reps,
      coldReps: opts.coldReps,
      writeReps: opts.writeReps,
      batchSize: opts.batchSize,
      baseNow: BASE_NOW,
      baseNowIso: isoAt(BASE_NOW),
      cardSeed: CARD_SEED,
      taskSeed: TASK_SEED,
      dataset: {
        cards: 'library/cards（字段同 study/cardGen.js normalizeCard；约 62% due<=now；state 约 52% review）',
        tasks: 'tasks/tasks（字段同 taskStore.js normalizeTask；约 62% done=false）'
      }
    },
    methodology: {
      dataGen: 'mulberry32 确定性伪随机；同 seed 按 index 生成，规模变大只追加记录（前 N 条一致）；文本长度模拟真实中文卡片/任务。',
      repoLayer: '进程内直接 createCollectionRepository({dataDir}) 调 read / query / mutate，不含 HTTP。',
      httpLayer: '真实 startServer({port:0,dataDir})；http.Agent keep-alive 单连接；计时含 HTTP 往返、请求/响应 JSON 序列化。',
      cold: '先清空仓库读缓存（repo.invalidateAll / dataApi.invalidateAllCollectionCaches），立即执行查询；含 stat、读盘、JSON.parse、建索引/排序；重复 coldReps 次。',
      hot: '同一查询连续执行：预热 warmup 次后正式 reps 次；命中读缓存 + 筛选/排序结果缓存。',
      singlePut: 'PUT 一条已有记录（完整记录，仅改 reps/lastGrade/updatedAt 等小字段）；coldFirst = 清缓存后首次写（含读盘解析 + 全量序列化 + fsync + rename）；warm = 之后写 writeReps 条不同记录。',
      batch100: '一次 POST /batch 带 batchSize 条 patch（一次读 → 内存应用 → 一次原子写）；coldFirst + warm 口径同单条 PUT。',
      statistics: 'process.hrtime.bigint() 计时；median 为中位数；P95 为线性插值分位数（rank=(n-1)*0.95）；JSON 保留全部原始样本。',
      memory: 'process.memoryUsage()；每个规模在独立子进程中测量（--expose-gc）：seed 子进程先落盘，全新的 measure 子进程再采样，baseline = 空载进程内存（仅 Node + 模块加载）；每阶段先 global.gc() 再采样；RSS 含 V8 堆与分配器保留，heapUsed 更接近数据实际占用。',
      fileSize: 'fs.statSync 的 JSON 文件字节数（dataStore.atomicWrite 写紧凑 JSON，无缩进）。',
      queries: queryDesc()
    }
  };
}

function isoLocal(d = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function safeRemoveTmp(tmpRoot) {
  const abs = path.resolve(tmpRoot);
  const base = path.resolve(os.tmpdir()) + path.sep;
  if (!abs.startsWith(base) || !path.basename(abs).startsWith('mw-perf-storage-')) {
    throw new Error(`拒绝清理非基准临时目录：${abs}`);
  }
  fs.rmSync(abs, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function normalizeRunOptions(options = {}) {
  const opts = {
    scales: DEFAULT_SCALES.slice(),
    warmup: DEFAULT_WARMUP,
    reps: DEFAULT_REPS,
    coldReps: DEFAULT_COLD_REPS,
    writeReps: DEFAULT_WRITE_REPS,
    batchSize: BATCH_SIZE,
    keepTemp: false,
    log: null,
    onTempRoot: null,
    ...options
  };
  if (!opts.log) opts.log = () => {};
  if (!Array.isArray(opts.scales) || !opts.scales.length) throw new Error('scales 必须是非空数组');
  for (const n of opts.scales) {
    if (!Number.isInteger(n) || n < opts.writeReps + 1) {
      throw new Error(`规模 ${n} 不合法：需要整数且 ≥ writeReps+1（${opts.writeReps + 1}）`);
    }
  }
  return opts;
}

/**
 * 进程内跑完整基准（测试 / 编程调用用），返回报告对象（可直接 JSON.stringify）。
 * 注意：进程内模式所有规模共享一个进程，内存 baseline 会带上此前规模的 RSS 保留；
 * 正式基准请走 CLI（默认每个规模独立子进程，内存口径更干净）。
 * @param {object} [options] 见文件头；测试可传 scales / warmup / reps / coldReps / writeReps / batchSize / keepTemp / log / onTempRoot
 */
async function runBenchmark(options = {}) {
  const opts = normalizeRunOptions(options);
  const report = { meta: buildMeta(opts), scales: {} };
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-perf-storage-'));
  if (typeof opts.onTempRoot === 'function') opts.onTempRoot(tmpRoot);
  try {
    for (const n of opts.scales) {
      opts.log(`\n▶ 规模 ${n.toLocaleString('en-US')} 条`);
      const scaleRoot = path.join(tmpRoot, `scale-${n}`);
      const dataDir = path.join(scaleRoot, 'data');
      const pristineDir = path.join(scaleRoot, 'pristine');
      const seedMeta = await seedScale({ n, dataDir, pristineDir, opts });
      report.scales[String(n)] = await measureScale({ n, dataDir, pristineDir, seedMeta, opts });
      if (!opts.keepTemp) safeRemoveDir(scaleRoot);
      opts.log(`  ✓ ${n.toLocaleString('en-US')} 条完成`);
    }
  } finally {
    if (!opts.keepTemp) {
      try { safeRemoveTmp(tmpRoot); } catch { /* 清理失败不覆盖结果 */ }
    } else {
      opts.log(`\n（--keep-temp）临时目录保留在：${tmpRoot}`);
    }
  }
  return report;
}

/* 子进程（--expose-gc）：stdout/stderr 转发给父进程；退出码非 0 即失败。 */
function spawnChild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--expose-gc', __filename, ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => process.stdout.write(d));
    child.stderr.on('data', d => { stderr += d; process.stderr.write(d); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`子进程退出码 ${code}（${args[0]} ${args[1] || ''}）${stderr ? '：' + stderr.trim().split(/\r?\n/).slice(-3).join(' | ') : ''}`));
    });
  });
}

/* CLI 正式模式：每个规模两个独立子进程 —— seed 落盘 → 全新进程测量（内存 baseline 干净）。 */
async function runIsolated(args) {
  const opts = normalizeRunOptions({
    scales: args.scales,
    warmup: args.warmup,
    reps: args.reps,
    coldReps: args.coldReps,
    writeReps: args.writeReps,
    batchSize: args.batchSize,
    keepTemp: args.keepTemp,
    log: line => console.log(line)
  });
  const report = { meta: buildMeta(opts, true), scales: {} };
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-perf-storage-'));
  const common = [
    '--warmup', String(opts.warmup), '--reps', String(opts.reps), '--cold', String(opts.coldReps),
    '--writes', String(opts.writeReps), '--batch', String(opts.batchSize)
  ];
  try {
    for (const n of opts.scales) {
      console.log(`\n▶ 规模 ${n.toLocaleString('en-US')} 条（独立子进程：先 seed 落盘，再在新进程里测量）`);
      const scaleRoot = path.join(tmpRoot, `scale-${n}`);
      const dataDir = path.join(scaleRoot, 'data');
      const pristineDir = path.join(scaleRoot, 'pristine');
      const seedMetaFile = path.join(scaleRoot, 'seed-meta.json');
      const outFile = path.join(scaleRoot, 'result.json');
      fs.mkdirSync(scaleRoot, { recursive: true });
      await spawnChild(['--internal-seed', String(n), '--data-dir', dataDir, '--pristine-dir', pristineDir, '--seed-meta', seedMetaFile, ...common]);
      await spawnChild(['--internal-measure', String(n), '--data-dir', dataDir, '--pristine-dir', pristineDir, '--seed-meta', seedMetaFile, '--out', outFile, ...common]);
      report.scales[String(n)] = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      if (!opts.keepTemp) safeRemoveDir(scaleRoot);
      console.log(`  ✓ ${n.toLocaleString('en-US')} 条完成`);
    }
  } finally {
    if (!opts.keepTemp) {
      try { safeRemoveTmp(tmpRoot); } catch { /* 清理失败不覆盖结果 */ }
    } else {
      console.log(`\n（--keep-temp）临时目录保留在：${tmpRoot}`);
    }
  }
  return report;
}

/* ══════════════════════════════════════════════════════════════
   八、控制台表格输出
   ══════════════════════════════════════════════════════════════ */

function dispWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    const wide = c >= 0x1100 && (
      c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff)
    );
    w += wide ? 2 : 1;
  }
  return w;
}
function padCell(s, width) {
  s = String(s);
  return s + ' '.repeat(Math.max(0, width - dispWidth(s)));
}
function printTable(headers, rows, out = console.log) {
  const widths = headers.map((h, i) => Math.max(dispWidth(h), ...rows.map(r => dispWidth(r[i] === undefined ? '' : r[i]))));
  const line = arr => '  ' + arr.map((c, i) => padCell(c === undefined ? '' : c, widths[i])).join('  ');
  out(line(headers));
  out('  ' + widths.map(w => '─'.repeat(w)).join('  '));
  for (const r of rows) out(line(r));
  out('');
}
function fmtMs(x) {
  if (!Number.isFinite(x)) return '—';
  if (x >= 100) return x.toFixed(0);
  if (x >= 10) return x.toFixed(1);
  return x.toFixed(2);
}
function fmtCell(stats) {
  if (!stats) return '—';
  return `${fmtMs(stats.median)} / ${fmtMs(stats.p95)}`;
}
function fmtSize(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes >= MB) return (bytes / MB).toFixed(2) + ' MB';
  return (bytes / 1024).toFixed(1) + ' KB';
}
function fmtMB(bytes) {
  return (bytes / MB).toFixed(1) + ' MB';
}
function fmtDelta(bytes) {
  const sign = bytes >= 0 ? '+' : '';
  return `${sign}${(bytes / MB).toFixed(1)} MB`;
}

function formatReport(report, out = console.log) {
  const { meta, scales } = report;
  const keys = Object.keys(scales);
  const head = keys.map(k => Number(k).toLocaleString('en-US'));
  out('\n' + '═'.repeat(84));
  out(`存储性能基准 · 阶段 4.7（JSON 存储；规模 ${head.join(' / ')} 条）`);
  out(`时间：${meta.generatedAt} · 环境：Node ${meta.node} · ${meta.platform} ${meta.arch} · ${meta.cpuModel} × ${meta.cpuCount} · 内存 ${fmtMB(meta.totalMemBytes)}`);
  out(`口径：冷 = 清空仓库缓存后 ×${meta.config.coldReps}；热 = 预热 ${meta.config.warmup} 次后 ×${meta.config.queryReps}；写 = 冷首写 + 热 ${meta.config.writeReps} 次；batch = ${meta.config.batchSize} 条 patch`);
  out(`统计：中位数 / P95（ms，P95 线性插值）；GC：${meta.gcExposed ? '已启用（' + (meta.isolated ? '每个规模独立子进程 --expose-gc' : '--expose-gc') + '）' : '未启用（建议 npm run perf:storage）'}`);
  out(`隔离：${meta.isolated ? '每个规模 = seed 子进程 + 全新 measure 子进程（baseline 为空载进程内存）' : '进程内连续跑各规模（测试/编程调用口径）'}`);
  out('═'.repeat(84));

  out('\n【1】JSON 文件体积与初始写入');
  printTable(['项目', ...head], [
    ['library/cards 体积', ...keys.map(k => fmtSize(scales[k].files.cards.seedBytes))],
    ['tasks 体积', ...keys.map(k => fmtSize(scales[k].files.tasks.seedBytes))],
    ['初始写入 cards（replaceAll）', ...keys.map(k => fmtMs(scales[k].seed.cardsMs) + ' ms')],
    ['初始写入 tasks（replaceAll）', ...keys.map(k => fmtMs(scales[k].seed.tasksMs) + ' ms')],
    ['仓库冷读 cards（repo.read）', ...keys.map(k => fmtMs(scales[k].repo.cards.coldReadMs) + ' ms')],
    ['仓库冷读 tasks（repo.read）', ...keys.map(k => fmtMs(scales[k].repo.tasks.coldReadMs) + ' ms')],
    ['HTTP 首请求 cards（启动后首次）', ...keys.map(k => fmtMs(scales[k].http.cards.firstRequestMs) + ' ms')]
  ], out);

  out('【2】内存占用（GC 后采样；Δ 相对 baseline 空载进程：RSS / heapUsed）');
  const memRows = [];
  memRows.push(['baseline 空载绝对值（RSS / heapUsed）', ...keys.map(k => {
    const b = scales[k].memory.checkpoints.baseline;
    return `${fmtMB(b.rss)} / ${fmtMB(b.heapUsed)}`;
  })]);
  const delta = (k, name) => {
    const c = scales[k].memory.checkpoints;
    if (!c.baseline || !c[name]) return '—';
    return `${fmtDelta(c[name].rss - c.baseline.rss)} / ${fmtDelta(c[name].heapUsed - c.baseline.heapUsed)}`;
  };
  const peak = (k, field) => {
    const c = scales[k].memory.checkpoints;
    const base = c.baseline[field];
    let max = 0;
    for (const [name, v] of Object.entries(c)) {
      if (name === 'baseline' || !v || !Number.isFinite(v[field])) continue;
      max = Math.max(max, v[field] - base);
    }
    return fmtDelta(max);
  };
  memRows.push(['仓库层 仅 cards 已加载', ...keys.map(k => delta(k, 'repoCardsLoaded'))]);
  memRows.push(['仓库层 cards+tasks 已加载', ...keys.map(k => delta(k, 'repoTasksLoaded'))]);
  memRows.push(['HTTP 层 仅 cards 已加载', ...keys.map(k => delta(k, 'httpCardsLoaded'))]);
  memRows.push(['HTTP 层 cards+tasks 已加载', ...keys.map(k => delta(k, 'httpTasksLoaded'))]);
  memRows.push(['峰值 RSS 增量（所有检查点最大）', ...keys.map(k => peak(k, 'rss'))]);
  memRows.push(['峰值 heapUsed 增量（所有检查点最大）', ...keys.map(k => peak(k, 'heapUsed'))]);
  memRows.push(['全部关闭后', ...keys.map(k => delta(k, 'httpAfterClose'))]);
  printTable(['检查点', ...head], memRows, out);
  out('  注：峰值 RSS 出现在查询/写入后（含 V8 堆扩容与保留页）；活跃 heapUsed 峰值出现在 cards+tasks 刚加载时；');
  out('      查询阶段反复 invalidateAll 后只剩最后查询的集合缓存，逐检查点原始值见 JSON。\n');

  for (const layer of ['http', 'repo']) {
    const title = layer === 'http'
      ? '【3】HTTP 端到端查询（真实 server + keep-alive；中位数 / P95，ms）'
      : '【4】Repository 查询（进程内直接调用；中位数 / P95，ms）';
    out(title);
    const rows = [];
    for (const q of CARD_QUERY_NAMES) {
      rows.push([`cards.${q} 冷`, ...keys.map(k => fmtCell(scales[k][layer].cards.queries[q].cold))]);
      rows.push([`cards.${q} 热`, ...keys.map(k => fmtCell(scales[k][layer].cards.queries[q].hot))]);
    }
    for (const q of TASK_QUERY_NAMES) {
      rows.push([`tasks.${q} 冷`, ...keys.map(k => fmtCell(scales[k][layer].tasks.queries[q].cold))]);
      rows.push([`tasks.${q} 热`, ...keys.map(k => fmtCell(scales[k][layer].tasks.queries[q].hot))]);
    }
    printTable(['查询', ...head], rows, out);
  }

  out('【5】写入耗时（ms；冷首写 = 清缓存后单次样本；热 = 中位数 / P95）');
  const writeRows = [];
  const batchLabel = `batch${meta.config.batchSize}`;
  for (const layer of ['http', 'repo']) {
    const tag = layer === 'http' ? 'HTTP' : 'repo';
    for (const [col, cn] of [['cards', 'cards'], ['tasks', 'tasks']]) {
      const w = scales[keys[0]][layer][col].writes;
      if (!w) continue;
      const get = (k, kind) => scales[k][layer][col].writes[kind];
      writeRows.push([`${tag} ${cn} 单条 PUT 冷首写`, ...keys.map(k => fmtMs(get(k, 'singlePut').coldFirstMs))]);
      writeRows.push([`${tag} ${cn} 单条 PUT 热`, ...keys.map(k => fmtCell(get(k, 'singlePut').warm))]);
      writeRows.push([`${tag} ${cn} ${batchLabel} 冷首写`, ...keys.map(k => fmtMs(get(k, 'batch100').coldFirstMs))]);
      writeRows.push([`${tag} ${cn} ${batchLabel} 热`, ...keys.map(k => fmtCell(get(k, 'batch100').warm))]);
    }
  }
  printTable(['写入', ...head], writeRows, out);

  out(`【6】写入请求体大小（字节；batch 实际条数取 min(${meta.config.batchSize}, N)）`);
  printTable(['项目', ...head], [
    ['单条 PUT 请求体', ...keys.map(k => String(scales[k].http.cards.writes.singlePut.payloadBytes))],
    [`${batchLabel} 请求体（cards）`, ...keys.map(k => String(scales[k].http.cards.writes.batch100.payloadBytes))],
    ['batch 实际条数', ...keys.map(k => String(scales[k].http.cards.writes.batch100.size))]
  ], out);
}

function buildReportJson(report) {
  return JSON.stringify(report, null, 2) + '\n';
}

/* ══════════════════════════════════════════════════════════════
   九、CLI
   ══════════════════════════════════════════════════════════════ */

function printHelp() {
  console.log([
    '存储性能基准（阶段 4.7）· 零依赖 Node 脚本',
    '',
    '用法：',
    '  npm run perf:storage                 # 默认 1000,10000,50000；只打印表格',
    '  node --expose-gc tools/perf-storage.js --json docs/perf-storage-20261225.json',
    '  node tools/perf-storage.js --scales 200 --warmup 1 --reps 2 --cold 1 --writes 1',
    '',
    '选项：',
    '  --scales <a,b,c>   记录数规模（默认 1000,10000,50000）',
    '  --json [path]      写完整 JSON 结果（不给 path → docs/perf-storage-<YYYYMMDD>.json）',
    '  --warmup <n>       热查询预热次数（默认 3，可为 0）',
    '  --reps <n>         热查询正式次数（默认 7）',
    '  --cold <n>         冷查询重复次数（默认 3）',
    '  --writes <n>       写基准正式次数（默认 5）',
    '  --batch <n>        每批 patch 条数（默认 100）',
    '  --keep-temp        保留临时数据目录（排障用）',
    '  --help             显示本说明',
    '',
    '测量方式：每个规模启动两个独立子进程（seed 落盘 → 全新进程测量），内存 baseline 为空载进程；',
    '          仓库层（直接调 createCollectionRepository）与 HTTP 层（真实 server + keep-alive）各测一遍。',
    '数据安全：只在 os.tmpdir() 下创建 mw-perf-storage-* 临时目录并在结束时删除；不触碰项目 data/。'
  ].join('\n'));
}

/* 内部：seed 子进程 —— 只生成并落盘，把写入目标样本写到 --seed-meta。 */
async function runSeedChild(args) {
  if (!args.dataDir || !args.pristineDir || !args.seedMetaPath) throw new Error('内部 seed 模式缺少 --data-dir / --pristine-dir / --seed-meta');
  const opts = normalizeRunOptions({
    scales: [args.internalScale], warmup: args.warmup, reps: args.reps, coldReps: args.coldReps,
    writeReps: args.writeReps, batchSize: args.batchSize, log: line => console.log(line)
  });
  const seedMeta = await seedScale({ n: args.internalScale, dataDir: args.dataDir, pristineDir: args.pristineDir, opts });
  fs.mkdirSync(path.dirname(args.seedMetaPath), { recursive: true });
  fs.writeFileSync(args.seedMetaPath, JSON.stringify(seedMeta), 'utf8');
  return 0;
}

/* 内部：measure 子进程 —— 全新进程里测量，结果写到 --out（单规模 result JSON）。 */
async function runMeasureChild(args) {
  if (!args.dataDir || !args.pristineDir || !args.seedMetaPath || !args.outPath) throw new Error('内部 measure 模式缺少 --data-dir / --pristine-dir / --seed-meta / --out');
  const opts = normalizeRunOptions({
    scales: [args.internalScale], warmup: args.warmup, reps: args.reps, coldReps: args.coldReps,
    writeReps: args.writeReps, batchSize: args.batchSize, log: line => console.log(line)
  });
  const seedMeta = JSON.parse(fs.readFileSync(args.seedMetaPath, 'utf8'));
  const result = await measureScale({ n: args.internalScale, dataDir: args.dataDir, pristineDir: args.pristineDir, seedMeta, opts });
  fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
  fs.writeFileSync(args.outPath, JSON.stringify(result), 'utf8');
  return 0;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error('参数错误：' + err.message);
    return 2;
  }
  if (args.help) { printHelp(); return 0; }
  if (args.internalMode === 'seed') return await runSeedChild(args);
  if (args.internalMode === 'measure') return await runMeasureChild(args);

  let jsonPath = args.jsonPath;
  if (jsonPath === '') jsonPath = defaultJsonPath();
  if (jsonPath) jsonPath = path.resolve(process.cwd(), jsonPath);

  const t0 = Date.now();
  const report = await runIsolated(args);
  formatReport(report, line => console.log(line));

  if (jsonPath) {
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, buildReportJson(report), 'utf8');
    console.log(`JSON 结果：${jsonPath}（${fmtSize(fs.statSync(jsonPath).size)}）`);
  }
  console.log(`总耗时：${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return 0;
}

module.exports = {
  DEFAULT_SCALES, BATCH_SIZE, BASE_NOW,
  buildCards, buildTasks,
  summarize, parseQs, parseArgs,
  runBenchmark, buildReportJson, formatReport
};

if (require.main === module) {
  main().then(code => { process.exitCode = code; }).catch(err => {
    console.error('基准运行失败：' + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  });
}
