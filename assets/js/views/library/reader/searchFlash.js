/* 阶段 8：阅读器搜索结果跳转后的目标段落闪烁高亮（约 1.2s）
   ────────────────────────────────────────────────────────────────
   搜索结果来自 chunks 索引（href = 章节 id，没有精确 CFI）。goTo(href) 只跳到章首，
   用户还要自己找命中句。这里在当前渲染出的文档里找到搜索词的第一处文本，
   用 view.getCFI(range) 得到 CFI，再临时 addAnnotation 一个 highlight，1.2s 后删除
   —— 不写 annotations store，不污染用户标注。
   找不到就安静放弃（不报错、不跳错位置）。 */
import { state } from '../state.js';

let flashTimer = null;
let flashCfi = null;

export function clearSearchFlash() {
  if (flashTimer) { clearTimeout(flashTimer); flashTimer = null; }
  if (flashCfi) {
    try { state.view?.deleteAnnotation?.({ value: flashCfi }); } catch {}
    flashCfi = null;
  }
}

function findRange(doc, q) {
  try {
    const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
    const lower = q.toLowerCase();
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue || '';
      if (!text) continue;
      const i = text.toLowerCase().indexOf(lower);
      if (i >= 0) {
        const r = doc.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + q.length);
        return r;
      }
    }
  } catch { /* 文档没渲染好 → 放弃 */ }
  return null;
}

/** 立刻尝试给当前文档的搜索词命中处闪一个高亮；成功返回 true */
export function flashSearchHit(query) {
  const q = String(query || '').trim();
  if (!q || !state.view) return false;
  clearSearchFlash();
  const contents = state.view.renderer?.getContents?.() || [];
  const idx = state.sectionIndex ?? 0;
  const c = contents.find(x => x.index === idx) || contents[0];
  const doc = c?.doc;
  if (!doc?.body) return false;
  const range = findRange(doc, q);
  if (!range) return false;
  try {
    const cfi = state.view.getCFI(c.index, range);
    if (!cfi) return false;
    state.view.addAnnotation({ value: cfi, key: 'y', kind: 'highlight' });
    flashCfi = cfi;
    flashTimer = setTimeout(() => { clearSearchFlash(); }, 1200);
    return true;
  } catch { return false; }
}

/** goTo 之后等一帧/等章节渲染：最多试 tries 次，每次间隔 220ms */
export function flashSearchHitSoon(query, tries = 4) {
  let n = 0;
  const attempt = () => {
    if (flashSearchHit(query)) return;
    if (++n < tries) setTimeout(attempt, 220);
  };
  setTimeout(attempt, 260);
}
