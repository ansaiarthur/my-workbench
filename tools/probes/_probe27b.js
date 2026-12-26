/* 探针 27b（阶段 5.1 · Web Worker 可行性评估）：大书全文索引构建耗时拆解 + Worker 文本往返开销
   ────────────────────────────────────────────────────────────────
   与探针 27 的区别：27 测「导入 → 建好索引」端到端（4s / maxGap 81–105ms）；
   27b 只拆 buildIndex：makeBook 解析、逐章 DOM 取文本、真实 buildIndex 总耗时与主线程停顿、
   同量 chunks 的存储写入、空循环让出（每章一个 setTimeout 0）开销、切词估算、以及
   「全部章节正文 postMessage 进 Worker 再回来」的 structured clone 往返成本。
   只读 assets/_big-book.epub（2000 章 / 1.77MB）；通过临时 dataDir 的 server 跑（不碰真实 data/）。
   结果见 docs/PHASE-5-1-REPORT-20261225.md §5。 */
import { makeBook } from '../../assets/js/foliate/view.js';
import { buildIndex } from '../../assets/js/views/library/search.js';
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const now = () => performance.now();

try {
  const blob = await (await fetch('/assets/_big-book.epub')).blob();
  const file = new File([blob], '大红书-27b.epub', { type: 'application/epub+zip' });
  log('file=' + (file.size / 1048576).toFixed(2) + 'MB');

  /* 1) makeBook：EPUB 解压 + 解析（foliate 用 DOMParser；Worker 里没有 DOM） */
  const tParse0 = now();
  const b = await makeBook(file);
  const parseMs = now() - tParse0;
  const sections = b.sections || [];
  log('parseMs=' + parseMs.toFixed(0) + ' chapters=' + sections.length);

  /* 2) 逐章 DOM 解析 + 纯文本提取（buildIndex 里最重的部分） */
  const texts = [];
  let domMs = 0, maxChapterMs = 0, textChars = 0;
  for (let i = 0; i < sections.length; i++) {
    const t0 = now();
    let text = '';
    try {
      const doc = await sections[i].createDocument();
      text = (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
    } catch { /* 与 buildIndex 一致：解析失败跳过 */ }
    const d = now() - t0;
    domMs += d;
    if (d > maxChapterMs) maxChapterMs = d;
    texts.push(text);
    textChars += text.length;
  }
  log('domMs=' + domMs.toFixed(0) + ' maxChapterMs=' + maxChapterMs.toFixed(1) + ' textChars=' + textChars);

  /* 3) 真实 buildIndex（传入已解析 b，避免重复 makeBook）：总耗时 + 事件循环最大停顿 + 实际让出等待 */
  const bookId = 'probe27b-' + Date.now().toString(36);
  let maxGap = 0, last = Date.now();
  const tick = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 20);
  let progressCount = 0, lastProgress = null;
  let yieldWaitMs = 0, yieldCalls = 0, timingBuild = false;
  const origSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    if (timingBuild && ms === 0) {
      const t0 = now();
      return origSetTimeout(() => { yieldWaitMs += now() - t0; yieldCalls++; fn(...args); }, 0);
    }
    return origSetTimeout(fn, ms, ...args);
  };
  const tBuild0 = now();
  timingBuild = true;
  const r = await buildIndex(bookId, file, p => { progressCount++; lastProgress = p; }, b);
  const buildTotalMs = now() - tBuild0;
  timingBuild = false;
  window.setTimeout = origSetTimeout;
  clearInterval(tick);
  log('buildTotalMs=' + buildTotalMs.toFixed(0) + ' maxGap=' + maxGap + ' chunks=' + r.chunks.length + ' words=' + r.words + ' progress=' + progressCount + ' lastFinished=' + !!lastProgress?.finished);

  /* 4) 存储写入：同量 chunks 再 put 一次（server 模式 = 一次 PUT /api/data/library/index/<id>） */
  const tStore0 = now();
  await storage.putChunks(bookId, r.chunks);
  const storageMs = now() - tStore0;
  log('storageMs=' + storageMs.toFixed(0) + ' chunksJsonKB=' + Math.round(JSON.stringify(r.chunks).length / 1024));

  /* 5) 切词 CPU 直接量：复刻 search.js 的 sliceText + tokens（纯函数，逐字一致）跑一遍全部章节文本，
        并核对切出的块数 === 真实 buildIndex 的块数。 */
  const tokens = text => {
    const s = String(text).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
    const out = new Set();
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (/\w/.test(c) && /[a-z0-9]/.test(c)) {
        let j = i;
        while (j < s.length && /[a-z0-9]/.test(s[j])) j++;
        if (j - i > 1) out.add(s.slice(i, j));
        i = j - 1;
      } else {
        out.add(c);
        if (i + 1 < s.length) out.add(s.slice(i, i + 2));
      }
    }
    return Array.from(out).slice(0, 160);
  };
  const sliceText = (text, size) => {
    const parts = text.split(/(?<=[。！？；!?;])|\n+/).map(s => s.trim()).filter(Boolean);
    const out = [];
    let buf = '', overlap = '';
    for (const p of parts) {
      if ((buf + p).length > size && buf) {
        out.push(overlap + buf);
        overlap = buf.slice(-Math.min(60, buf.length));
        buf = p;
      } else buf += p;
    }
    if (buf.trim()) out.push(overlap + buf);
    return out.length ? out : [text.slice(0, size)];
  };
  const tTok0 = now();
  let tokenChunks = 0, tokenCount = 0;
  for (const text of texts) {
    if (!text) continue;
    for (const part of sliceText(text, 500)) {
      tokenChunks++;
      tokenCount += tokens(part).length;
    }
  }
  const tokenizeMs = now() - tTok0;
  const otherMs = Math.max(0, buildTotalMs - domMs - storageMs - yieldWaitMs);
  log('yieldWaitMs=' + yieldWaitMs.toFixed(0) + ' yieldCalls=' + yieldCalls
    + ' tokenizeMs=' + tokenizeMs.toFixed(0) + ' tokenChunks=' + tokenChunks + ' matchChunks=' + (tokenChunks === r.chunks.length)
    + ' otherMs(build-dom-storage-yield)=' + otherMs.toFixed(0)
    + ' share(dom)=' + Math.round(domMs / buildTotalMs * 100) + '% share(token)=' + Math.round(tokenizeMs / buildTotalMs * 100)
    + '% share(storage)=' + Math.round(storageMs / buildTotalMs * 100) + '% share(yield)=' + Math.round(yieldWaitMs / buildTotalMs * 100) + '%');

  /* 6) Worker 文本往返：主线程把全部章节正文 postMessage 进 Worker（structured clone），Worker 只回一个数字。
     这是「主线程 DOM 抽文本 → Worker 切词」方案绕不开的拷贝成本。CSP 已允许 worker-src blob:。 */
  const workerSrc = 'self.onmessage = e => { let n = 0; for (const s of e.data) n += s.length; self.postMessage(n); };';
  const wurl = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));
  const worker = new Worker(wurl);
  const tW0 = now();
  const workerRoundtripMs = await new Promise(resolve => {
    worker.onmessage = () => resolve(now() - tW0);
    worker.postMessage(texts);
  });
  worker.terminate();
  URL.revokeObjectURL(wurl);
  log('workerRoundtripMs=' + workerRoundtripMs.toFixed(1) + ' textChars=' + textChars + ' worker=' + (typeof Worker !== 'undefined'));
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
