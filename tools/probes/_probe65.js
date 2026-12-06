/* 探针 65：抖动真因复现器（**当前预期失败，见 docs/BUG-20261206-drag-jitter.md**）

   ⚠️ 这支探针是「未修复 bug 的复现器」，不是回归断言。
   在 bug 修好之前，它会报 2 个 FAIL，这是**预期的**：
     - ph-not-moved-when-hovering-itself
     - no-col-end-drift
   修好之后应当全绿，那时把它并入正常回归清单。

   它复现的是用户报告的现象：
   「拖着便签到另一张便签上方时，该便签一直不断抖动，
     不断重复一个向下快速移动的动画」。

   真因（已用本探针证实，不是猜的）：
   占位块插进列里之后，**光标底下就是占位块自己**（它与被拖卡片等高）。
   此时 event.target 是 .note-placeholder 而不是 .note-card，于是
     · 卡片的 dragover 根本不触发（光标不在卡上）
     · 只有墙的 dragover 在跑，它的 `e.target.closest('.note-card')` 不成立
       → 执行 movePlaceholderToColumnEnd()，把占位块搬到列末
     · 占位块搬走后光标又落回目标卡 → 卡片处理器把它搬回来
     · 两者无限交替 → A,END,A,END… = 抖动

   上一轮加的 stopPropagation 修的是另一条路径（事件冒泡），
   对用户实际遇到的这条**无效**。 */
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { mount } from '../../assets/js/views/notes/index.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const qsa = (sel, el) => Array.from(el.querySelectorAll(sel));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

function dragEvent(type, opts = {}) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const store = new Map();
  ev.dataTransfer = {
    setData: (k, v) => store.set(k, v), getData: k => store.get(k) || '',
    effectAllowed: 'move', dropEffect: 'move',
    files: [], items: [], types: ['text/plain']
  };
  Object.assign(ev, opts);
  return ev;
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 4, viewMode: 'wall' } });

  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  for (let i = 0; i < 12; i++) {
    await noteStore.saveNote({
      id: 'p65-' + i, title: '便签' + i,
      content: '内容。'.repeat(6 + (i * 7) % 30),
      color: 'moss', tags: [], pinned: false, order: i,
      createdAt: new Date(now - i * 60000).toISOString(),
      updatedAt: new Date(now - i * 60000).toISOString(), fileName: ''
    });
  }

  const root = $('#app');
  mount(root);
  await wait(700);

  const ph = () => $('.note-placeholder');
  const cards = $$('.note-card');
  const src = cards[0];

  src.dispatchEvent(dragEvent('dragstart'));
  await raf2();
  await wait(140);
  check('placeholder-exists', !!ph());

  /* 选另一列的目标卡 */
  const srcCol = ph()?.parentElement;
  let tgt = null;
  for (const c of $$('#notesWall .notes-wall-col')) {
    if (c === srcCol) continue;
    const cs = qsa('.note-card', c);
    if (cs.length >= 2) { tgt = cs[1]; break; }
  }
  check('found-target', !!tgt, tgt?.dataset?.id);

  if (tgt) {
    /* 先正常把占位块放到目标卡后面 */
    let r = tgt.getBoundingClientRect();
    tgt.dispatchEvent(dragEvent('dragover', {
      clientY: r.top + r.height * 0.75, clientX: r.left + r.width / 2
    }));
    await raf2();
    await wait(80);
    const phEl = ph();
    check('ph-after-target', phEl?.previousElementSibling === tgt,
      phEl?.previousElementSibling?.dataset?.id + ' vs tgt ' + tgt.dataset.id);

    /* ── 关键实验：光标现在落在**占位块自己**身上 ──
       真实拖拽时，占位块插进列里之后光标就在它上面。
       此时 event.target 是 .note-placeholder，不是 .note-card。 */
    const pr = phEl.getBoundingClientRect();
    const cyInPh = pr.top + pr.height / 2;
    const cxInPh = pr.left + pr.width / 2;

    /* 用 elementFromPoint 确认光标底下到底是谁 */
    const hitEl = document.elementFromPoint(cxInPh, cyInPh);
    log('HIT-ELEMENT=' + (hitEl ? (hitEl.className || hitEl.tagName) : 'null'));

    /* 向**占位块**派发 dragover（模拟光标停在占位块上） */
    const phBefore = phEl.previousElementSibling?.dataset?.id || '(none)';
    phEl.dispatchEvent(dragEvent('dragover', { clientY: cyInPh, clientX: cxInPh }));
    await raf2();
    await wait(120);
    const phAfter = ph();
    const nowPrev = phAfter?.previousElementSibling?.dataset?.id || '(none)';
    const nowNext = phAfter?.nextElementSibling?.dataset?.id || '(none)';
    const atColEnd = phAfter?.nextElementSibling === null;
    log('AFTER-PH-DRAGOVER prev=' + nowPrev + ' next=' + nowNext + ' atColEnd=' + atColEnd);

    /* 占位块不该因为「光标在它自己身上」而被搬走 */
    check('ph-not-moved-when-hovering-itself', nowPrev === phBefore,
      'before=' + phBefore + ' after=' + nowPrev);

    /* ── 再模拟一次「光标停在目标卡与占位块交界处」的连续事件流 ──
       真实拖拽时元素会因动画而移动，光标会在两者之间来回命中最上层元素。 */
    const seq = [];
    for (let i = 0; i < 10; i++) {
      const target = i % 2 === 0 ? tgt : ph();
      if (!target) break;
      const rr = target.getBoundingClientRect();
      const cy = i % 2 === 0 ? rr.top + rr.height * 0.75 : rr.top + rr.height * 0.5;
      target.dispatchEvent(dragEvent('dragover', { clientY: cy, clientX: rr.left + rr.width / 2 }));
      await wait(30);
      const p = ph();
      seq.push(p?.previousElementSibling === tgt ? 'A' : p?.nextElementSibling === tgt ? 'B' :
               p?.nextElementSibling === null ? 'END' : 'X');
    }
    log('INTERLEAVE-SEQ=' + seq.join(','));
    check('no-col-end-drift', !seq.includes('END'), seq.join(','));
  }

  src.dispatchEvent(dragEvent('dragend'));
  await wait(200);
  check('cleanup', !ph());

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
