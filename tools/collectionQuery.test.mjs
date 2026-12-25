/* 阶段 4 · 任务 4.2 测试：查询解析 / 索引 / 筛选排序分页缓存 / 与旧实现随机对拍
   ────────────────────────────────────────────────────────────────
   · 第 1 节：解析函数单测（filter / sort / offset-limit / ids / since / recordTime）
   · 第 2 节：随机对拍 —— 用「旧 dataApi 内联实现」逐行复刻的参考实现，与新的
     parseCollectionQuery + repository.query 对 2 组数据（普通 / 含怪异行）各跑 250 组随机查询，
     结果必须逐字节一致（items/total/offset/limit 或 {total}）。
   · 第 3 节：索引与缓存 —— id 索引命中、等值索引命中、排序/筛选缓存命中、分页拼接一致、
     写入后缓存失效（不返回旧排序/旧筛选）、外部修改后失效、缓存条数有界。
   · 第 4 节：HTTP 集成 —— 真实 server 上按 query string 走一遍，与参考实现一致；错误 filter → 400；
     limit/offset 夹取、countOnly 形状、分页翻页。

   运行：node tools/collectionQuery.test.mjs */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const require = createRequire(import.meta.url);
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataStore = require(path.join(WORK, 'dataStore.js'));
const cq = require(path.join(WORK, 'collectionQuery.js'));
const { createCollectionRepository } = require(path.join(WORK, 'collectionRepository.js'));
const { startServer } = require(path.join(WORK, 'server.js'));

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

/* ══════════ 参考实现：旧 dataApi 内联查询逻辑的逐行复刻（用于对拍） ══════════ */
function refRecordTime(rec) {
  for (const k of ['updatedAt', 'ts', 'startedAt', 'addedAt', 'createdAt', 'doneAt']) {
    const v = rec && rec[k];
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}
function referenceQuery(rows, raw) {
  let filtered = rows;
  if (raw.ids) {
    const want = new Set(String(raw.ids).split(',').map(s => s.trim()).filter(Boolean));
    filtered = filtered.filter(r => r && want.has(String(r.id)));
  }
  if (raw.since) {
    filtered = filtered.filter(r => { const t = refRecordTime(r); return t && t >= raw.since; });
  }
  if (raw.filter) {
    const conds = String(raw.filter).split(',').map(s => s.trim()).filter(Boolean).map(s => {
      const i = s.indexOf(':');
      if (i <= 0) throw new Error('bad filter');
      const key = s.slice(0, i);
      let op = '=', val = s.slice(i + 1);
      for (const cand of ['<=', '>=', '<', '>']) {
        if (val.startsWith(cand)) { op = cand; val = val.slice(cand.length); break; }
      }
      return { key, op, val };
    });
    filtered = filtered.filter(r => conds.every(({ key, op, val }) => {
      if (!r) return false;
      const actual = r[key];
      if (op === '=') {
        if (typeof actual === 'boolean' || typeof actual === 'number') return String(actual) === val;
        return String(actual == null ? '' : actual) === val;
      }
      const a = Number(actual), b = Number(val);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      if (op === '<=') return a <= b;
      if (op === '>=') return a >= b;
      if (op === '<') return a < b;
      return a > b;
    }));
  }
  if (raw.sort) {
    const specs = String(raw.sort).split(',').filter(Boolean).map(s => {
      const neg = s.startsWith('-');
      return { key: neg ? s.slice(1) : s, neg };
    });
    filtered = filtered.slice().sort((a, b) => {
      for (const { key, neg } of specs) {
        let av = a?.[key], bv = b?.[key];
        if (typeof av === 'boolean') av = av ? 1 : 0;
        if (typeof bv === 'boolean') bv = bv ? 1 : 0;
        if (av == null) av = '';
        if (bv == null) bv = '';
        const cmp = (typeof av === 'number' && typeof bv === 'number')
          ? av - bv : String(av).localeCompare(String(bv), 'zh-CN');
        if (cmp) return neg ? -cmp : cmp;
      }
      return 0;
    });
  }
  if (raw.countOnly === '1') return { total: filtered.length };
  const limit = Math.min(1000, Math.max(1, Number(raw.limit) || 200));
  const offset = Math.max(0, Number(raw.offset) || 0);
  return { items: filtered.slice(offset, offset + limit), total: filtered.length, offset, limit };
}

/* 确定性伪随机（mulberry32） */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

function makeRows(seed, n) {
  const r = rng(seed);
  const states = ['new', 'learning', 'review', 'paused'];
  const books = ['b1', 'b2', 'b3', 'B1', ''];
  const titles = ['复利效应', 'Alpha', 'beta', '间隔重复', '记忆 曲线', 'Zeta', '中文标题', '123', 'a1', 'A1', 'b2'];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const hasDue = r() > 0.15;
    const hasTitle = r() > 0.1;
    const row = {
      id: `c${i}`,
      pinned: r() > 0.7,
      updatedAt: `2026-12-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}T${String(Math.floor(r() * 24)).padStart(2, '0')}:00:00Z`,
      due: hasDue ? Math.floor(r() * 1000) : undefined,
      state: pick(r, states),
      bookId: pick(r, books),
      done: r() > 0.5,
      recycledAt: r() > 0.8 ? `2026-12-20T00:00:00Z` : '',
      title: hasTitle ? pick(r, titles) : undefined,
      priority: Math.floor(r() * 5),
      mix: pick(r, [1, '1', true, 'true', null, '', 0, false, 'x'])
    };
    if (r() < 0.08) delete row.priority;
    rows.push(row);
  }
  return rows;
}

/* 怪异数据：null 行 / 缺 id / 重复 id / 原始值行 / 类型混杂 */
function makeWeirdRows() {
  return [
    null,
    { id: 'a', due: 10, pinned: true, updatedAt: '2026-12-02T00:00:00Z', mix: 1 },
    { id: 'a', due: 20, pinned: false, updatedAt: '2026-12-01T00:00:00Z', mix: '1' },
    { id: 'b', due: 5, pinned: false, updatedAt: '2026-12-03T00:00:00Z', mix: true },
    { noId: true, due: 30, pinned: true, mix: null },
    0, '', false, 42, 'str',
    { id: 1, due: '10', pinned: 'true', updatedAt: 20261201, mix: 'x' },
    { id: '1', due: 100, pinned: true, updatedAt: '2026-11-30T00:00:00Z', mix: '' },
    { id: 'c', due: null, pinned: null, updatedAt: '2026-12-05T00:00:00Z' }
  ];
}

const FIELD_POOL = ['id', 'pinned', 'updatedAt', 'due', 'state', 'bookId', 'done', 'recycledAt', 'title', 'priority', 'mix', 'noSuchField'];
const SORT_FIELDS = ['pinned', 'updatedAt', 'due', 'title', 'priority', 'state', 'bookId', 'mix', 'done', 'noSuchField'];
const OPS = ['=', '<=', '>=', '<', '>'];
const VALS = ['true', 'false', '1', '0', '10', '20', '100', '999', 'b1', 'b2', 'B1', '', 'new', 'review', 'paused', '2026-12-01', '2026-12-15T00:00:00Z', '复利效应', 'x', 'truee', 'null', 'undefined'];

function randomRawQuery(r, idsPool) {
  const raw = {};
  if (r() < 0.3) {
    const k = Math.floor(r() * 5);
    const arr = [];
    for (let i = 0; i < k; i++) arr.push(r() < 0.8 ? pick(r, idsPool) : 'nope-' + Math.floor(r() * 5));
    raw.ids = arr.join(',');
  }
  if (r() < 0.25) raw.since = pick(r, ['2026-12-01T00:00:00Z', '2026-12-10', '2026-12-25T00:00:00Z', '2026-01-01']);
  if (r() < 0.6) {
    const k = 1 + Math.floor(r() * 3);
    const parts = [];
    for (let i = 0; i < k; i++) parts.push(`${pick(r, FIELD_POOL)}:${pick(r, OPS)}${pick(r, VALS)}`);
    raw.filter = parts.join(',');
  }
  if (r() < 0.6) {
    const k = 1 + Math.floor(r() * 3);
    const parts = [];
    for (let i = 0; i < k; i++) parts.push((r() < 0.45 ? '-' : '') + pick(r, SORT_FIELDS));
    raw.sort = parts.join(',');
  }
  if (r() < 0.25) raw.countOnly = '1';
  if (r() < 0.8) raw.limit = pick(r, ['1', '2', '3', '5', '10', '200', '1000', '0', '-5', 'abc', '2000']);
  if (r() < 0.7) raw.offset = pick(r, ['0', '1', '2', '3', '5', '10', '-3', 'xyz']);
  return raw;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-query-test-'));
  try {
    /* ══════════ 1. 解析函数单测 ══════════ */
    console.log('\n[1] 解析函数');
    eq('filter 单条件', cq.parseFilterString('done:false'), [{ key: 'done', op: '=', val: 'false' }]);
    eq('filter 多条件 + 比较符', cq.parseFilterString('due:<=100,pinned:true,title:>='), [
      { key: 'due', op: '<=', val: '100' }, { key: 'pinned', op: '=', val: 'true' }, { key: 'title', op: '>=', val: '' }
    ]);
    eq('filter 空值（recycledAt:）', cq.parseFilterString('recycledAt:'), [{ key: 'recycledAt', op: '=', val: '' }]);
    eq('filter 空字符串 → []', cq.parseFilterString(''), []);
    let ferr = null;
    try { cq.parseFilterString('bad'); } catch (e) { ferr = e; }
    ok('filter 格式错误 → 抛错', !!ferr && /filter 格式应为/.test(ferr.message));
    eq('sort 解析', cq.parseSortString('-pinned,-updatedAt,id'), [{ key: 'pinned', neg: true }, { key: 'updatedAt', neg: true }, { key: 'id', neg: false }]);
    eq('sort 空 → []', cq.parseSortString(''), []);
    eq('offset/limit 默认值', cq.parseOffsetLimit(undefined, undefined), { offset: 0, limit: 200 });
    eq('limit 上限 1000', cq.parseOffsetLimit('5000', '0'), { offset: 0, limit: 1000 });
    eq('limit 0 → 200（Number||200 语义）', cq.parseOffsetLimit('0', '0').limit, 200);
    eq('limit 非数字 → 200；offset 负数 → 0', cq.parseOffsetLimit('abc', '-9'), { offset: 0, limit: 200 });
    eq('parseCollectionQuery：ids 去重去空、countOnly、since', cq.parseCollectionQuery({ ids: ' a , b ,a,,', since: '2026-12-01', countOnly: '1', limit: '5', offset: '2' }),
      { ids: ['a', 'b'], since: '2026-12-01', conditions: [], sort: [], offset: 2, limit: 5, countOnly: true });
    eq('parseCollectionQuery：无参数默认', cq.parseCollectionQuery({}), { ids: null, since: null, conditions: [], sort: [], offset: 0, limit: 200, countOnly: false });
    eq('recordTime 字段优先级', cq.recordTime({ createdAt: 'c', updatedAt: 'u', ts: 5 }), 'u');
    eq('recordTime 数字时间转字符串', cq.recordTime({ startedAt: 123 }), '123');
    eq('recordTime 无时间 → 空串', cq.recordTime({ id: 'x' }), '');

    /* ══════════ 2. 随机对拍（旧实现 vs 新查询引擎） ══════════ */
    console.log('\n[2] 随机对拍：旧内联实现 vs repository.query');
    const dir = path.join(tmpRoot, 'repo');
    await dataStore.ensureDataDir(dir);
    const repo = createCollectionRepository({ dataDir: dir });

    const datasets = [
      ['普通数据 80 行', makeRows(20261225, 80), makeRows(20261225, 80).map(r => r.id)],
      ['怪异数据（null/重复 id/缺字段/原始值行）', makeWeirdRows(), ['a', 'b', 'c', '1', 'undefined', 'nope']]
    ];
    let parityCount = 0;
    for (const [label, rows, idsPool] of datasets) {
      await repo.replaceAll('library', 'cards', rows);
      const r = rng(label.length * 7919 + 17);
      let mismatches = 0;
      for (let i = 0; i < 250; i++) {
        const raw = randomRawQuery(r, idsPool);
        let got, want;
        try {
          const parsed = cq.parseCollectionQuery(raw);
          got = await repo.query('library', 'cards', parsed);
        } catch (e) { got = { __err: e.message }; }
        try { want = referenceQuery(rows, raw); } catch (e) { want = { __err: e.message }; }
        parityCount++;
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          mismatches++;
          if (mismatches <= 3) {
            ok(`对拍一致 [${label}] #${i} raw=${JSON.stringify(raw)}`, false, `新=${JSON.stringify(got).slice(0, 300)} 旧=${JSON.stringify(want).slice(0, 300)}`);
          }
        }
      }
      ok(`随机对拍 ${label}：250 组查询结果与旧实现完全一致`, mismatches === 0, `${mismatches} 组不一致`);
    }
    console.log(`  对拍共 ${parityCount} 组查询`);

    /* ══════════ 3. 索引 / 查询缓存 ══════════ */
    console.log('\n[3] 索引与查询缓存');
    const rows3 = makeRows(777, 60);
    await repo.replaceAll('library', 'cards', rows3);
    {
      const before = repo.stats();
      const ids = [rows3[5].id, rows3[1].id, rows3[9].id];
      const r1 = await repo.query('library', 'cards', cq.parseCollectionQuery({ ids: [ids[0], ids[2], ids[1]].join(',') }));
      const r2 = await repo.query('library', 'cards', cq.parseCollectionQuery({ ids: [ids[2], ids[0], ids[1]].join(',') }));
      const s = repo.stats();
      ok('ids 查询使用 id 索引（idIndexHits 增加）', s.idIndexHits > before.idIndexHits, JSON.stringify([before.idIndexHits, s.idIndexHits]));
      const wantOrder = [rows3[1].id, rows3[5].id, rows3[9].id];
      eq('ids 结果按 rows 原顺序（与 ids 书写顺序无关）', [r1.items.map(x => x.id), r2.items.map(x => x.id)], [wantOrder, wantOrder]);
      eq('ids 查询 total 正确', [r1.total, r2.total], [3, 3]);
    }
    {
      const before = repo.stats();
      const qcBefore = before.queryCacheEntries;
      const q1 = cq.parseCollectionQuery({ filter: 'state:review,done:true', sort: '-due,id', limit: '5' });
      const a = await repo.query('library', 'cards', q1);
      const s1 = repo.stats();
      const b = await repo.query('library', 'cards', q1);
      const c = await repo.query('library', 'cards', cq.parseCollectionQuery({ filter: 'state:review,done:true', sort: '-due,id', limit: '5', offset: '5' }));
      const s2 = repo.stats();
      ok('等值条件建索引（eqIndexBuilds 增加）', s1.eqIndexBuilds > before.eqIndexBuilds, `${before.eqIndexBuilds} → ${s1.eqIndexBuilds}`);
      eq('首次查询结果正确', a.items.length, Math.min(5, a.total));
      eq('相同查询第二次 + 换页都命中筛选缓存（2 次 hit）', s2.queryHits - s1.queryHits, 2);
      eq('相同查询+排序第二次命中排序缓存（换页也命中）', s2.sortHits - s1.sortHits, 2);
      eq('换页结果正确（total 不变、无重复）', c.total, a.total);
      eq('筛选缓存新增 1 条（该筛选条件）', s2.queryCacheEntries, qcBefore + 1);
      eq('排序缓存条数（该集合）', repo.stats().sortCacheEntries, 1);
    }
    {
      /* 分页拼接 = 全量排序结果（稳定顺序，无重复/遗漏） */
      const full = await repo.query('library', 'cards', cq.parseCollectionQuery({ sort: '-pinned,-updatedAt,id', limit: '1000' }));
      const collected = [];
      for (let off = 0; off < full.total; off += 7) {
        const p = await repo.query('library', 'cards', cq.parseCollectionQuery({ sort: '-pinned,-updatedAt,id', limit: '7', offset: String(off) }));
        collected.push(...p.items.map(x => x.id));
      }
      eq('分页拼接与全量排序结果一致', collected, full.items.map(x => x.id));
      eq('分页拼接长度 = total', collected.length, full.total);
    }
    {
      /* 写入后查询缓存必须失效（不返回旧排序/旧筛选） */
      const q = cq.parseCollectionQuery({ filter: 'state:paused', sort: 'due,id' });
      const a = await repo.query('library', 'cards', q);
      const hitsAfterA = repo.stats().queryHits;
      await repo.mutate('library', 'cards', rows => {
        const i = rows.findIndex(x => x.id === rows3[0].id);
        rows[i] = { ...rows[i], state: 'paused', due: -1 };
        return { result: i };
      });
      const b = await repo.query('library', 'cards', q);
      ok('写入后筛选/排序结果反映新数据（缓存失效）', b.total === a.total + (rows3[0].state === 'paused' ? 0 : 1) && b.items.some(x => x.id === rows3[0].id && x.due === -1), JSON.stringify({ before: a.total, after: b.total, first: b.items[0] && b.items[0].id }));
      ok('写入后 queryHits 不增长（换了新快照，不再命中旧筛选缓存）', repo.stats().queryHits === hitsAfterA, `${hitsAfterA} → ${repo.stats().queryHits}`);
    }
    {
      /* 外部改文件 → 查询看到新数据 */
      const abs = path.join(dir, 'library', 'collections', 'cards.json');
      fs.writeFileSync(abs, JSON.stringify([{ id: 'only', state: 'paused', due: 1 }]));
      const q = cq.parseCollectionQuery({ filter: 'state:paused', sort: 'due' });
      const r = await repo.query('library', 'cards', q);
      eq('外部改文件后查询结果反映新内容', r.items.map(x => x.id), ['only']);
    }
    {
      /* 缓存条数有界：40 个不同 filter → 筛选缓存 ≤32；25 个不同 sort → 排序缓存 ≤16 */
      await repo.replaceAll('library', 'cards', makeRows(999, 30));
      for (let i = 0; i < 40; i++) {
        await repo.query('library', 'cards', cq.parseCollectionQuery({ filter: `priority:${i % 5},state:${['new', 'review', 'paused', 'learning'][i % 4]},title:${i}` }));
      }
      const s = repo.stats();
      ok('筛选结果缓存有界（≤32）', s.queryCacheEntries <= 32 && s.queryCacheEntries > 0, String(s.queryCacheEntries));
      for (let i = 0; i < 25; i++) {
        await repo.query('library', 'cards', cq.parseCollectionQuery({ sort: `priority,${SORT_FIELDS[i % SORT_FIELDS.length]}`, limit: '3' }));
      }
      const s2 = repo.stats();
      ok('排序缓存有界（≤16）', s2.sortCacheEntries <= 16 && s2.sortCacheEntries > 0, String(s2.sortCacheEntries));
      /* 20 个不同字段的等值查询 → 等值索引字段数 ≤16 */
      for (let i = 0; i < 20; i++) {
        await repo.query('library', 'cards', cq.parseCollectionQuery({ filter: `field${i}:x` }));
      }
      ok('等值索引字段数有界（≤16）', repo.stats().eqIndexFields <= 16, String(repo.stats().eqIndexFields));
    }

    /* ══════════ 4. HTTP 集成 ══════════ */
    console.log('\n[4] HTTP 集成：query string → 与参考实现一致');
    const dataDir = path.join(tmpRoot, 'data');
    let server = null;
    let token = '', base = '';
    function raw(method, p, { body, headers = {} } = {}) {
      return new Promise((resolve, reject) => {
        const u = new URL(base + p);
        const h = { ...headers };
        if (token) h['x-wb-token'] = token;
        let payload = null;
        if (body !== undefined) {
          payload = Buffer.from(JSON.stringify(body), 'utf8');
          if (!h['Content-Type']) h['Content-Type'] = 'application/json';
        }
        if (payload) h['Content-Length'] = payload.length;
        const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h }, res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch { /* 非 JSON */ }
            resolve({ status: res.statusCode, json, text });
          });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
      });
    }
    try {
      server = startServer({ port: 0, dataDir });
      await new Promise(r => server.once('listening', r));
      await server.dataReady;
      base = 'http://127.0.0.1:' + server.address().port;
      token = (/name="wb-token" content="([0-9a-f]+)"/.exec((await raw('GET', '/')).text) || [])[1] || '';
      const seedRows = makeRows(4242, 120);
      const imp = await raw('POST', '/api/data/migration/import', { body: { module: 'library', collection: 'cards', records: seedRows, batchIndex: 0, totalBatches: 1 } });
      eq('种子导入 → 200', imp.status, 200);

      const httpCases = [
        { label: '默认分页', raw: {} },
        { label: 'limit/offset', raw: { limit: '5', offset: '10' } },
        { label: 'limit 超上限夹取', raw: { limit: '9999' } },
        { label: 'limit 非法 → 200', raw: { limit: 'abc', offset: '2' } },
        { label: 'ids 顺序无关 + 保留 rows 顺序', raw: { ids: seedRows.slice(10, 20).reverse().map(x => x.id).join(',') } },
        { label: 'since', raw: { since: '2026-12-10T00:00:00Z' } },
        { label: 'filter 等值', raw: { filter: 'state:review,done:true' } },
        { label: 'filter 数值范围', raw: { filter: 'due:<=300' } },
        { label: 'filter + sort + 分页', raw: { filter: 'pinned:true', sort: '-due,id', limit: '4', offset: '4' } },
        { label: 'sort 中文 + 布尔 + 数字', raw: { sort: '-pinned,title,-priority,id', limit: '15', offset: '3' } },
        { label: 'countOnly + filter', raw: { countOnly: '1', filter: 'done:false,due:>=100' } },
        { label: 'countOnly 无筛选', raw: { countOnly: '1' } },
        { label: '综合（ids+since+filter+sort）', raw: { ids: seedRows.slice(0, 60).map(x => x.id).join(','), since: '2026-12-05', filter: 'pinned:true', sort: '-updatedAt', limit: '7', offset: '1' } }
      ];
      for (const c of httpCases) {
        const qs = new URLSearchParams(c.raw).toString();
        const resp = await raw('GET', '/api/data/library/cards' + (qs ? '?' + qs : ''));
        const want = referenceQuery(seedRows, c.raw);
        eq(`HTTP 结果与参考实现一致：${c.label}`, resp.json, want);
        eq(`HTTP 状态 200：${c.label}`, resp.status, 200);
      }
      eq('HTTP 响应形状：默认 {items,total,offset,limit}', Object.keys((await raw('GET', '/api/data/library/cards?limit=1')).json).sort(), ['items', 'limit', 'offset', 'total']);
      eq('HTTP countOnly 响应形状：{total}', Object.keys((await raw('GET', '/api/data/library/cards?countOnly=1')).json), ['total']);
      const bad = await raw('GET', '/api/data/library/cards?filter=bad');
      eq('HTTP 非法 filter → 400', bad.status, 400);
      ok('HTTP 非法 filter 错误文案保持', /filter 格式应为 字段:值/.test(bad.json && bad.json.error || ''), bad.text);

      /* 写后 HTTP 查询立即反映（筛选/排序缓存失效） */
      const p = await raw('PUT', '/api/data/library/cards/new-hot', { body: { id: 'new-hot', pinned: true, state: 'paused', due: -5, updatedAt: '2026-12-31T00:00:00Z' } });
      eq('写入新记录 → 200', p.status, 200);
      const neg = await raw('GET', '/api/data/library/cards?filter=pinned:true,due:%3C%3D-1&sort=due&limit=3');
      eq('写后按 due 升序（仅负 due）首条 = 新记录（due=-5）', neg.json.items[0] && neg.json.items[0].id, 'new-hot');
      const allPinned = await raw('GET', '/api/data/library/cards?filter=pinned:true&sort=due&limit=1000');
      eq('写后 pinned 列表包含新记录（旧筛选缓存未返回旧结果）', allPinned.json.items.some(x => x.id === 'new-hot'), true);
      const cnt = await raw('GET', '/api/data/library/cards?countOnly=1&filter=state:paused');
      eq('写后 countOnly 统计包含新记录', cnt.json.total, seedRows.filter(x => x.state === 'paused').length + 1);
    } finally {
      if (server) await new Promise(r => server.close(r));
    }
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
}

try {
  await main();
} catch (e) {
  fail++;
  failures.push('未捕获异常: ' + (e && e.stack || e));
  console.log('ERR:', e && e.stack || e);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('失败项：\n  ' + failures.join('\n  ')); process.exit(1); }
