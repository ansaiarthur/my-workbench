/* 图书馆存储层 · IndexedDB 卡片查询 / 聚合 / 批量（阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   从 IndexedDB 读卡片的几种专用路径：
     · cardsByBook：按书聚合（总数 / 待复习 / 已掌握 / 暂停 / 最近复习）——一次遍历，不做 N+1；
       IDB 与 Server 两个适配器的 listCardsByBook 都用它（纯聚合，输入由调用方取数）。
     · dueCardsByBook / countDueByBook：书内到期队列（bookId 索引 + suspended 过滤）。
     · setCardsStateBulk：批量暂停/恢复（一次 readwrite 事务，事务提交后才回填缓存）。
     · getCardsBulk：批量按 id 取（一次只读事务发 N 个 get + 缓存合并）。
   基础连接 / 事务 / 缓存 / 超时重试在 idbCore.js。 */
import { all, tx, openDB, cache, withTimeout, isUpgradeError } from './idbCore.js';

/* 「已掌握」的间隔门槛，必须与 cardManage.js 的 MASTERED_INTERVAL 保持同一个值。
   为什么不从那里 import：storage 是数据层，cardManage 在 views 层，数据层反向依赖视图
   会把视图代码拖进每个调用 storage 的地方，层级就烂了。
   代价是这个字面量存在两处，所以判定条件（含 state !== 'suspended' 与「缺失 interval 不算掌握」）
   都照抄 isMastered，一旦那边改口径，这里必须同步，否则书架进度条会和书内「已掌握」标签对不上。 */
const MASTERED_INTERVAL = 21;
/* 与 cardManage.js 的 isMastered 逐字对应：Number(undefined) 是 NaN，比较结果为 false，
   正好就是「旧卡片没有 interval，按 0 处理即不掌握」；暂停的卡即使间隔再长也不算掌握。 */
function isMasteredCard(card) {
  return Number(card.interval) >= MASTERED_INTERVAL && card.state !== 'suspended';
}

/* 文件夹列表必须「一次遍历聚合」：书的数量远小于卡片数，全表读一次在内存里分组，
   比逐本查 bookId 索引（N+1 次事务）快一个量级，也不会随书变多线性变慢 */
export async function cardsByBook(now, fetchCards, fetchLogs) {
  const cards = fetchCards ? await fetchCards() : await all('cards');
  /* cardId → bookId 映射顺手建好：reviewLogs 只存 cardId，没有 bookId，
     不先建这张表就只能逐本去查日志，又回到 N+1 */
  const bookOfCard = new Map();
  const agg = new Map();
  for (const c of cards) {
    /* 没有 bookId 的卡片归不到任何文件夹，只能不计入 */
    if (!c.bookId) continue;
    bookOfCard.set(c.id, c.bookId);
    let row = agg.get(c.bookId);
    if (!row) {
      /* masteredCount / pausedCount 与 total 在同一趟循环里累加：
         统计口径天然一致，也不会为多两个字段再读一次库或再遍历一次卡片 */
      row = { bookId: c.bookId, total: 0, dueCount: 0, masteredCount: 0, pausedCount: 0, lastReviewedAt: null };
      agg.set(c.bookId, row);
    }
    row.total++;
    /* 与 listDueCards 同一套口径：suspended 不算待复习，否则文件夹数字和队列对不上 */
    if (c.state !== 'suspended' && typeof c.due === 'number' && c.due <= now) row.dueCount++;
    /* 暂停与掌握互斥：isMastered 里带 state !== 'suspended'，所以一张 interval 很长的暂停卡
       只进 pausedCount。两条判定分开写而不是 if/else，是为了让「暂停优先」这件事由
       isMastered 自己表达，避免以后改口径时漏改这个分支 */
    if (c.state === 'suspended') row.pausedCount++;
    if (isMasteredCard(c)) row.masteredCount++;
  }
  if (!agg.size) return [];
  const logs = fetchLogs ? await fetchLogs() : await all('reviewLogs');
  for (const l of logs) {
    const bookId = bookOfCard.get(l.cardId);
    /* 卡片已被删掉的残留日志归不了书，跳过而不是伪造一个分组 */
    if (!bookId) continue;
    const row = agg.get(bookId);
    if (!row || typeof l.ts !== 'number') continue;
    if (row.lastReviewedAt === null || l.ts > row.lastReviewedAt) row.lastReviewedAt = l.ts;
  }
  /* 待复习多的书排前面，其次卡片多的：首屏先看到今天有活干的书 */
  return Array.from(agg.values()).sort((a, b) => b.dueCount - a.dueCount || b.total - a.total);
}
/* 书内队列走 bookId 索引：全库卡片越多、书越多，扫 due 索引再筛 bookId 只会越来越慢 */
export async function dueCardsByBook(bookId, now, cap) {
  /* 复用 all()：bookId 索引、缓存合并、超时重试、迁移错误上抛都在里面；
     刚 put 还没落盘的卡片必须进队列，否则生成完卡片点进书里是空的 */
  const rows = await all('cards', bookId);
  const list = rows
    .filter(r => r.state !== 'suspended' && typeof r.due === 'number' && r.due <= now)
    .sort((a, b) => a.due - b.due);
  return cap === Infinity ? list : list.slice(0, cap);
}
export async function countDueByBook(bookId, now) {
  /* 与书内队列共用同一份过滤逻辑：索引 count 数不了 suspended（第一阶段踩过），
     单独写一条计数路径迟早会和队列长度对不上 */
  const list = await dueCardsByBook(bookId, now, Infinity);
  return list.length;
}

/* 批量改状态：一次事务内「先读后写」。put() 是「缓存立即生效 + 后台各自落盘」，
   批量走它就会变成 N 个事务排队，几十张卡时能明显感觉到卡顿；这里必须用一个
   readwrite 事务把所有写攒起来，由 IndexedDB 一次性提交或一次性回滚。 */
export async function setCardsStateBulk(ids, state) {
  /* 同一批里重复的 id 只写一次：否则 updated 会把同一张卡数两遍，调用方的
     「已暂停 N 张」提示就会比实际多 */
  const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
  if (!list.length) return { updated: 0 };
  try {
    const out = await tx('cards', 'readwrite', os => {
      /* 统计对象要等到 t.oncomplete 才被取走，所以在请求回调里累加是安全的；
         事务一旦 abort 就走 catch 分支，这些数字不会被当成成功返回 */
      const stat = { updated: 0, written: [] };
      for (const id of list) {
        const rq = os.get(id);
        rq.onsuccess = () => {
          const rec = rq.result;
          /* 别的标签页可能刚把这张卡删了：跳过而不是抛错，否则一张脏 id 会让整批失败。
             同时也不清缓存——缓存里可能正躺着一张「已 put 但还没落盘」的新卡 */
          if (!rec) return;
          /* 展开原记录再改 state：due/interval/ease/reps/lapses 是 SM-2 的调度状态，
             改状态不能顺手把它们洗掉，否则复习进度全丢 */
          const next = { ...rec, state };
          os.put(next);
          stat.written.push(next);
          stat.updated++;
        };
      }
      return stat;
    });
    /* 事务提交后才回填缓存：先写缓存再落盘的话，写失败时界面会显示一个并不存在的结果 */
    for (const rec of out.written) cache.set('cards:' + rec.id, rec);
    return { updated: out.updated };
  } catch (e) {
    /* 迁移失败不是「没改成」，降级成 { updated: 0 } 会让 UI 以为只是没选中卡片，
       必须往上抛给「只读，可重建」的提示；普通读写失败才按现有设计降级 */
    if (isUpgradeError(e)) throw e;
    return { updated: 0 };
  }
}

/* 批量取：一次只读事务里发 N 个 get，而不是 N 次 getCard（每次都要新开事务）。
   不用 getAll 全表再筛：卡片上万时那会把整表读进内存。 */
function readCardsByIds(ids) {
  return new Promise((ok, no) => {
    openDB().then(d => {
      const t = d.transaction('cards', 'readonly');
      const os = t.objectStore('cards');
      const out = [];
      let left = ids.length;
      for (const id of ids) {
        const rq = os.get(id);
        rq.onsuccess = () => {
          /* 别的标签页删掉的卡在这里取不到，直接跳过：返回数组比输入短是正常的 */
          if (rq.result) out.push(rq.result);
          /* 全部请求回调完再 ok；先到先 push，所以顺序与 ids 不一致，调用方按 id 自己认 */
          if (--left === 0) ok(out);
        };
        rq.onerror = () => no(rq.error);
      }
      t.onabort = () => no(t.error);
    }).catch(no);
  });
}

export async function getCardsBulk(ids) {
  const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => id != null))) : [];
  if (!list.length) return [];
  /* 与 allBy 同款重试：受限环境里首次读事务可能不回调，别把「没读到」当成「卡片没了」 */
  let rows = null;
  try { rows = await withTimeout(readCardsByIds(list), 1200, null); }
  catch (e) { if (isUpgradeError(e)) throw e; rows = null; }
  if (rows === null) {
    try { rows = await withTimeout(readCardsByIds(list), 2500, null); }
    catch (e) { if (isUpgradeError(e)) throw e; rows = null; }
  }
  if (rows === null) rows = [];
  /* 刚 put 还没落盘的卡只存在于缓存里，必须合并进来，否则编辑完刷新看到的还是旧内容 */
  const merged = new Map(rows.map(r => [r.id, r]));
  for (const id of list) {
    const k = 'cards:' + id;
    if (cache.has(k)) merged.set(id, cache.get(k));
  }
  return Array.from(merged.values());
}
