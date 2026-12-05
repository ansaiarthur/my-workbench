/* 探针 44：摘录 → CFI 匹配率实验（第三阶段B 前置验证）
   目的：先测「模型返回的原文摘录」能在章节文本里定位到多少比例，再决定实现方案。
   实验内容：
     ① 精确匹配（原文逐字）
     ② 模型常见改写：去掉首尾标点、省略号、空白归一、繁简/标点差异
     ③ 部分匹配（摘录只取原文的一部分，或原文比摘录长）
     ④ 模糊匹配（Levenshtein 相似度）
   不做任何写库，纯测量。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 匹配算法（候选方案，用于对比成功率）---------- */
function norm(s) {
  return String(s || '')
    .replace(/\s+/g, '')                    // 空白全去（中文换行会插空格）
    .replace(/[「」『』""''《》〈〉]/g, '')  // 引号类
    .replace(/[，。！？；：、…—－\-·]/g, ''); // 标点
}

/* 方案 A：归一化后精确查找 */
function matchExact(haystack, needle) {
  const h = norm(haystack), n = norm(needle);
  if (!n) return null;
  const i = h.indexOf(n);
  return i < 0 ? null : { start: i, len: n.length, method: 'exact' };
}

/* 方案 B：取摘录的前 N 字做前缀查找（模型常只摘半句或多写尾巴） */
function matchPrefix(haystack, needle, take = 12) {
  const h = norm(haystack), n = norm(needle);
  if (!n) return null;
  const probe = n.slice(0, Math.min(take, n.length));
  if (probe.length < 6) return null;
  const i = h.indexOf(probe);
  return i < 0 ? null : { start: i, len: probe.length, method: 'prefix' };
}

/* 方案 C：滑窗模糊匹配。
   为什么不能只按「字符重合数」算：中文里「夜晚的灯下最适合记事」和它的倒序
   字符完全相同，纯计数会给出 1.0 的错误高分，把不相关内容判成命中。
   改为看「最长公共连续片段」占比——顺序错了就断，倒序/乱序自然得低分。 */
function lcsLen(a, b) {
  /* 只求长度，滚动数组省内存 */
  const n = b.length;
  let prev = new Uint16Array(n + 1), cur = new Uint16Array(n + 1);
  let best = 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      } else cur[j] = 0;
    }
    const t = prev; prev = cur; cur = t;
    cur.fill(0);
  }
  return best;
}
function matchFuzzy(haystack, needle, minRatio = 0.6) {
  const h = norm(haystack), n = norm(needle);
  if (!n || n.length < 8) return null;
  const win = Math.min(n.length, h.length);
  if (win < 8) return null;
  const step = Math.max(1, Math.floor(win / 8));
  let best = { start: -1, score: 0 };
  for (let i = 0; i + win <= h.length; i += step) {
    const seg = h.slice(i, i + win);
    const score = lcsLen(n, seg) / Math.max(seg.length, n.length);
    if (score > best.score) best = { start: i, score };
    if (score >= 0.95) break;
  }
  return best.score >= minRatio ? { start: best.start, len: win, method: 'fuzzy:' + best.score.toFixed(2) } : null;
}

/* 三级降级：精确 → 前缀 → 模糊 */
function locate(haystack, needle) {
  return matchExact(haystack, needle) || matchPrefix(haystack, needle) || matchFuzzy(haystack, needle);
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu', layout: { columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' } });
  applyTheme('chenwu');
  mount(document.getElementById('app'));
  await wait(2200);

  /* 用长章书：短样本（95 字）测不出真实成功率，必须有足够长的正文 */
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '匹配实验.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe44-match', title: '匹配实验书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  const view = state.view;
  const c = view?.renderer?.getContents?.()[0];
  const doc = c?.doc;
  if (!doc) { log('ERR=no-doc'); throw new Error('没有文档'); }

  const bodyText = doc.body?.textContent || '';
  log('章=' + c.index + ' 正文=' + bodyText.length + '字');
  log('getCFI可用=' + (typeof view.getCFI === 'function'));
  log('fromRange可用=' + (typeof view.getCFI === 'function'));

  /* 造一批「模型可能返回的摘录」：从正文取真实句子，再模拟各种改写 */
  const sentences = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const t = (n.textContent || '').trim();
    if (t.length >= 12) sentences.push(t);
    if (sentences.length >= 8) break;
  }
  log('可测句子=' + sentences.length);
  if (!sentences.length) throw new Error('没有足够长的句子');

  const cases = [];
  for (const s of sentences.slice(0, 8)) {
    cases.push({ name: '原样', text: s });
    cases.push({ name: '加省略号', text: s.slice(0, Math.min(20, s.length)) + '…' });
    cases.push({ name: '去尾标点', text: s.replace(/[。！？；，]$/, '') });
    cases.push({ name: '换引号', text: s.replace(/「/g, '"').replace(/」/g, '"') });
    cases.push({ name: '半句前缀', text: s.slice(0, Math.max(10, Math.floor(s.length * 0.6))) });
    cases.push({ name: '掺入改写', text: s.slice(0, Math.floor(s.length * 0.5)) + '（大意如此）' + s.slice(Math.floor(s.length * 0.5)) });
    /* 模型真会犯的错：把两句合并、或摘录跨段落被截断 */
    cases.push({ name: '截断尾部', text: s.slice(0, Math.max(8, s.length - 6)) });
    cases.push({ name: '改同义词', text: s.replace(/的/g, '之').replace(/是/g, '为') });
    /* 恶劣用例：这些是模型常见的「幻觉式摘录」，用来探下限 */
    cases.push({ name: '完全编造', text: '这段话在原文里根本不存在，是模型自己编出来的一句。' });
    cases.push({ name: '只改开头', text: '作者认为' + s.slice(4) });
    cases.push({ name: '跨句拼接', text: sentences[0].slice(-12) + sentences[1]?.slice(0, 12) });
    cases.push({ name: '倒序', text: s.split('').reverse().join('') });
  }
  log('用例数=' + cases.length);

  /* 统计各级匹配成功率 */
  const stat = { exact: 0, prefix: 0, fuzzy: 0, fail: 0 };
  const byName = {};
  for (const cs of cases) {
    const r = locate(bodyText, cs.text);
    let kind = 'fail';
    if (r) kind = r.method.startsWith('fuzzy') ? 'fuzzy' : r.method;
    stat[kind]++;
    byName[cs.name] = byName[cs.name] || { ok: 0, total: 0 };
    byName[cs.name].total++;
    if (r) byName[cs.name].ok++;
  }
  log(`匹配: exact=${stat.exact} prefix=${stat.prefix} fuzzy=${stat.fuzzy} fail=${stat.fail}`);
  const okRate = ((cases.length - stat.fail) / cases.length * 100).toFixed(0);
  log('总成功率=' + okRate + '%');
  const detail = Object.entries(byName).map(([k, v]) => `${k}:${v.ok}/${v.total}`).join(' ');
  log('分项=' + detail);

  /* 验证「归一化后的字符偏移」能否换回真实 DOM 位置并生成 CFI */
  const probe = sentences[0];
  const loc = locate(bodyText, probe);
  log('单例定位=' + JSON.stringify(loc));
  if (loc) {
    /* 用 TreeWalker 累计字符偏移找到对应文本节点与 offset */
    const target = norm(probe).slice(0, 10);
    let acc = 0, found = null;
    const w2 = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let tn;
    while ((tn = w2.nextNode())) {
      const raw = tn.textContent || '';
      const nn = norm(raw);
      if (!nn) continue;
      if (nn.includes(target)) { found = { node: tn, offsetInNorm: nn.indexOf(target), raw }; break; }
      acc += nn.length;
    }
    log('找到文本节点=' + !!found);
    if (found) {
      /* 把归一化偏移映射回原始 offset：逐字符走一遍 */
      let cnt = -1, rawOffset = 0;
      for (let i = 0; i < found.raw.length; i++) {
        const ch = found.raw[i];
        const isDropped = /[\s「」『』""''《》〈〉，。！？；：、…—－\-·]/.test(ch);
        if (!isDropped) cnt++;
        if (cnt >= found.offsetInNorm) { rawOffset = i; break; }
      }
      const range = doc.createRange();
      range.setStart(found.node, Math.max(0, rawOffset));
      range.setEnd(found.node, Math.min(found.raw.length, rawOffset + probe.length));
      try {
        const cfi = view.getCFI(c.index, range);
        log('CFI=' + String(cfi).slice(0, 60));
        const resolved = view.resolveCFI(cfi);
        log('可回解=' + !!resolved);
      } catch (e) {
        log('CFI失败=' + e.message);
      }
    }
  }

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
