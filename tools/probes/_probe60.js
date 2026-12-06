/* 探针 60：拖拽「推开感」可行性实验（几何测量，不是功能断言）

   要回答的问题：
   ① 便签墙是 CSS 多列（column-count），插入一个占位元素后，周围卡片是
      「只在列内纵向位移」，还是会「跨列乱跳」？前者能做推开，后者是乱飞。
   ② 把被拖卡片隐藏 + 插入等高占位（总高度不变）能否避免列重平衡？
   ③ 给占位元素的 height 加 transition，能否让周围卡片的位移变成
      逐帧连续的（＝真推开），而不是一次性跳位？

   为什么必须实测：多列的列高平衡算法是浏览器内部实现，无法从 CSS 规范推断
   出「插一个元素会移动几张卡」。交接文档第 3 节记录了 6 次「看一眼觉得是 A
   就直接改」导致的误判，这里先量再说。 */
const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join('\n'); };
const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const wait = ms => new Promise(r => setTimeout(r, ms));

const HOST = document.getElementById('host');
HOST.style.width = '1100px';

/* 造一面高度参差的便签墙：真实便签内容长短不一，等高的墙测不出重平衡 */
function buildWall(cols, n) {
  HOST.innerHTML = '';
  const wall = document.createElement('div');
  wall.className = 'notes-wall';
  wall.style.setProperty('--note-cols', String(cols));
  for (let i = 0; i < n; i++) {
    const card = document.createElement('article');
    card.className = 'note-card';
    card.dataset.id = 'n' + i;
    card.dataset.color = 'moss';
    const lines = 1 + ((i * 3) % 6);
    card.innerHTML =
      '<div class="note-card-head"><div class="note-title">便签 ' + i + '</div></div>' +
      '<div class="note-content">' + '内容行。'.repeat(lines * 10) + '</div>' +
      '<div class="note-card-foot"><span class="note-time">刚刚</span><span class="note-tags"></span></div>';
    wall.appendChild(card);
  }
  HOST.appendChild(wall);
  return wall;
}

const snap = wall => {
  const m = new Map();
  for (const c of wall.querySelectorAll('.note-card')) {
    const r = c.getBoundingClientRect();
    m.set(c.dataset.id, { x: Math.round(r.left), y: Math.round(r.top), h: Math.round(r.height) });
  }
  return m;
};

function diff(before, after) {
  let moved = 0, colJump = 0, maxDx = 0, maxDy = 0;
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) continue;
    const dx = a.x - b.x, dy = a.y - b.y;
    if (dx || dy) moved++;
    if (dx) { colJump++; maxDx = Math.max(maxDx, Math.abs(dx)); }
    maxDy = Math.max(maxDy, Math.abs(dy));
  }
  return { moved, colJump, maxDx, maxDy };
}

function makePh(h) {
  const ph = document.createElement('div');
  ph.className = 'note-ph';
  ph.style.height = h + 'px';
  ph.style.marginBottom = '14px';
  ph.style.borderRadius = 'var(--r-md)';
  ph.style.background = 'var(--accent-soft)';
  ph.style.breakInside = 'avoid';
  return ph;
}

/* 场景 A：隐藏被拖卡片 + 插入等高占位，一次性生效（无过渡） */
async function instant(cols, n, k) {
  const wall = buildWall(cols, n);
  await raf2();
  const before = snap(wall);
  const cards = [...wall.querySelectorAll('.note-card')];
  const src = cards[0], tgt = cards[k];
  const h = Math.round(src.getBoundingClientRect().height);
  src.style.display = 'none';
  const ph = makePh(h);
  wall.insertBefore(ph, tgt);
  await raf2();
  const after = snap(wall);
  const d = diff(before, after);
  const pr = ph.getBoundingClientRect();
  const tw = before.get(tgt.dataset.id);
  log(`A cols=${cols} n=${n} k=${k} moved=${d.moved} colJump=${d.colJump} ` +
      `maxDx=${Math.round(d.maxDx)} maxDy=${Math.round(d.maxDy)} ` +
      `ph=(${Math.round(pr.left)},${Math.round(pr.top)}) tgtWas=(${tw.x},${tw.y})`);
  return d;
}

/* 场景 B：占位高度从 0 过渡到卡片高度，逐帧采样一张下方卡片的 top，
   看位移是否连续（distinct 值多 = 平滑推开，只有 1–2 个 = 一次跳位） */
async function transition(cols, n, k) {
  const wall = buildWall(cols, n);
  await raf2();
  const cards = [...wall.querySelectorAll('.note-card')];
  const src = cards[0], tgt = cards[k];
  const h = Math.round(src.getBoundingClientRect().height);
  src.style.display = 'none';
  const ph = makePh(0);
  ph.style.transition = 'height 180ms ease';
  wall.insertBefore(ph, tgt);
  await raf2();

  const probeId = cards[k + 1]?.dataset.id;
  const read = () => {
    const el = wall.querySelector(`[data-id="${probeId}"]`);
    return el ? Math.round(el.getBoundingClientRect().top) : null;
  };
  const seen = [read()];
  ph.style.height = h + 'px';
  for (let i = 0; i < 12; i++) { await wait(16); seen.push(read()); }
  await wait(200);
  seen.push(read());
  const distinct = [...new Set(seen.filter(v => v !== null))];
  log(`B cols=${cols} n=${n} k=${k} probe=${probeId} distinctTops=${distinct.length} ` +
      `first=${seen[0]} last=${seen[seen.length - 1]} seq=${seen.join(',')}`);
}

try {
  await raf2();
  /* 顶部插入是最坏情况：会推动最多卡片 */
  await instant(4, 20, 1);
  await instant(4, 20, 10);
  await instant(7, 20, 1);
  await instant(7, 20, 10);
  await transition(4, 20, 3);
  await transition(7, 20, 3);
  log('DONE');
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
}
