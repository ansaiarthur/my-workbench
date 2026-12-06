/* 探针 61：验证「JS 分列 flex」能否稳定做出推开感

   探针 60 的结论：column-count 的列高平衡会在插入占位时把卡片搬到别的列
   （maxDx 达 269px），7 列下更是整块跳位。所以推开感与 column-count 不兼容。

   本探针验证替代布局：
   ① 每列一个独立 flex column，插入占位只影响本列 → 其余列绝对不动
   ② 占位高度 0 → 卡片高 的过渡能产生逐帧连续的推开
   ③ 分列用「最短列贪心」，列高均衡度要接近 column-count 的观感
   ④ 分列的量高度成本（一次渲染内完成，不能卡主线程） */
const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join('\n'); };
const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const wait = ms => new Promise(r => setTimeout(r, ms));

const HOST = document.getElementById('host');
HOST.style.width = '1100px';
const GAP = 14;

function cardEl(i) {
  const card = document.createElement('article');
  card.className = 'note-card';
  card.dataset.id = 'n' + i;
  card.dataset.color = 'moss';
  const lines = 1 + ((i * 3) % 6);
  card.innerHTML =
    '<div class="note-card-head"><div class="note-title">便签 ' + i + '</div></div>' +
    '<div class="note-content">' + '内容行。'.repeat(lines * 10) + '</div>' +
    '<div class="note-card-foot"><span class="note-time">刚刚</span><span class="note-tags"></span></div>';
  return card;
}

/* 分列：最短列贪心。为了让高度测量只发生一次，
   先全部塞进一个与列等宽的测量列，量完再分配。 */
function buildFlexWall(cols, n) {
  HOST.innerHTML = '';
  const wall = document.createElement('div');
  wall.className = 'wall-flex';
  HOST.appendChild(wall);
  const colEls = [];
  for (let i = 0; i < cols; i++) {
    const c = document.createElement('div');
    c.className = 'wall-col';
    c.dataset.col = String(i);
    wall.appendChild(c);
    colEls.push(c);
  }

  const cards = [];
  for (let i = 0; i < n; i++) cards.push(cardEl(i));

  /* 测量：全部放进第 0 列量高（列宽一致，高度与在哪列无关） */
  const t0 = performance.now();
  for (const c of cards) colEls[0].appendChild(c);
  const heights = cards.map(c => c.getBoundingClientRect().height);
  const tMeasure = performance.now() - t0;

  /* 分配：最短列贪心 */
  const colH = new Array(cols).fill(0);
  const assign = [];
  cards.forEach((c, i) => {
    let best = 0;
    for (let k = 1; k < cols; k++) if (colH[k] < colH[best]) best = k;
    colEls[best].appendChild(c);
    colH[best] += heights[i] + GAP;
    assign.push(best);
  });
  return { wall, colEls, heights, colH, tMeasure, assign };
}

const snapAll = wall => {
  const m = new Map();
  for (const c of wall.querySelectorAll('.note-card')) {
    const r = c.getBoundingClientRect();
    m.set(c.dataset.id, { x: Math.round(r.left), y: Math.round(r.top) });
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

/* 推开测试：隐藏源卡 → 在目标卡前插入 height:0 占位 → 过渡到源卡高度。
   采样「目标卡之后那一张」的 top，看是否逐帧连续。 */
async function pushTest(cols, n, k) {
  const { wall, colEls, heights, colH, tMeasure } = buildFlexWall(cols, n);
  await raf2();
  const before = snapAll(wall);
  const cards = [...wall.querySelectorAll('.note-card')];
  const src = cards[0];
  const tgt = cards[k];
  const h = Math.round(src.getBoundingClientRect().height);

  /* 源卡隐藏：用占位替代，保持布局不塌 */
  src.style.display = 'none';
  const ph = document.createElement('div');
  ph.className = 'wall-ph';
  ph.style.height = '0px';
  ph.style.transition = 'height 180ms ease';
  tgt.parentElement.insertBefore(ph, tgt);
  await raf2();

  /* 探针卡：目标卡同列的下一张 */
  const sameCol = [...tgt.parentElement.querySelectorAll('.note-card')];
  const ti = sameCol.indexOf(tgt);
  const probe = sameCol[ti + 1];
  const read = () => probe ? Math.round(probe.getBoundingClientRect().top) : null;

  const seen = [read()];
  ph.style.height = h + 'px';
  for (let i = 0; i < 12; i++) { await wait(16); seen.push(read()); }
  await wait(200);
  seen.push(read());
  const distinct = [...new Set(seen.filter(v => v !== null))];

  /* 全墙位移检查：只有目标列应该动 */
  const after = snapAll(wall);
  const d = diff(before, after);

  const colHeights = colEls.map(c => Math.round(c.getBoundingClientRect().height));
  const spread = Math.max(...colHeights) - Math.min(...colHeights);
  log(`PUSH cols=${cols} n=${n} k=${k} moved=${d.moved} colJump=${d.colJump} ` +
      `maxDx=${Math.round(d.maxDx)} maxDy=${Math.round(d.maxDy)} ` +
      `distinct=${distinct.length} seq=${seen.join(',')} ` +
      `colH=[${colHeights.join(',')}] spread=${spread} measureMs=${tMeasure.toFixed(1)}`);
}

/* 静态观感对比：分列后的列高分布是否接近 column-count */
async function compare(cols, n) {
  const { colH, tMeasure } = buildFlexWall(cols, n);
  await raf2();
  const flexSpread = Math.round(Math.max(...colH) - Math.min(...colH));

  HOST.innerHTML = '';
  const wall = document.createElement('div');
  wall.className = 'notes-wall';
  wall.style.setProperty('--note-cols', String(cols));
  HOST.appendChild(wall);
  for (let i = 0; i < n; i++) wall.appendChild(cardEl(i));
  await raf2();
  const cols2 = new Map();
  for (const c of wall.querySelectorAll('.note-card')) {
    const r = c.getBoundingClientRect();
    const key = Math.round(r.left);
    cols2.set(key, Math.max(cols2.get(key) || 0, r.bottom));
  }
  const bottoms = [...cols2.values()];
  const ccSpread = Math.round(Math.max(...bottoms) - Math.min(...bottoms));
  log(`COMPARE cols=${cols} n=${n} flexSpread=${flexSpread} columnCountSpread=${ccSpread} measureMs=${tMeasure.toFixed(1)}`);
}

try {
  await raf2();
  await pushTest(4, 24, 3);
  await pushTest(4, 24, 15);
  await pushTest(7, 24, 3);
  await pushTest(7, 24, 15);
  await compare(4, 24);
  await compare(7, 24);
  await compare(4, 60);
  log('DONE');
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
}
