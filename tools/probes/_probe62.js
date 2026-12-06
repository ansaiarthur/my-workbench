/* 探针 62：列优先 + DP 最优断点

   探针 61 用「最短列贪心」，参差 220px 且打乱阅读顺序（列优先变行优先）。
   本探针换成与 column-count 同模型的「列优先 + 最优断点」：
   卡 0..k1-1 进第 1 列，k1..k2-1 进第 2 列……断点由 DP 选，最小化最高列高。

   要回答：
   ① DP 的参差能否接近 column-count（探针 61 里 column-count 在 n=24 是 0）
   ② 阅读顺序是否仍为列优先（与现状一致）
   ③ 冻结断点后插入占位，是否真的没有任何卡跨列
   ④ DP 的耗时在 n=200/400 下能否接受 */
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
  const hasTitle = i % 3 !== 0;
  card.innerHTML =
    (hasTitle ? '<div class="note-card-head"><div class="note-title">便签 ' + i + '</div></div>' : '') +
    '<div class="note-content">' + '内容行。'.repeat(lines * 10) + '</div>' +
    '<div class="note-card-foot"><span class="note-time">刚刚</span><span class="note-tags"></span></div>';
  return card;
}

/* 列优先 DP：f[c][i] = 用 c 列装下前 i 张的最小「最高列高」 */
function dpBreaks(heights, C, gap) {
  const n = heights.length;
  const pre = new Array(n + 1).fill(0);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + heights[i];
  const colH = (j, i) => (pre[i] - pre[j]) + gap * Math.max(0, i - j - 1);

  let f = new Array(n + 1).fill(Infinity);
  f[0] = 0;
  const backs = [];
  for (let c = 1; c <= C; c++) {
    const nf = new Array(n + 1).fill(Infinity);
    const bk = new Array(n + 1).fill(-1);
    for (let i = 1; i <= n; i++) {
      for (let j = i - 1; j >= 0; j--) {
        if (f[j] === Infinity) continue;
        const v = Math.max(f[j], colH(j, i));
        if (v < nf[i]) { nf[i] = v; bk[i] = j; }
      }
    }
    f = nf;
    backs.push(bk);
  }
  const breaks = [];
  let i = n;
  for (let c = C; c >= 1; c--) {
    const j = backs[c - 1][i];
    if (j < 0) { breaks.length = 0; break; }
    breaks.push([j, i]);
    i = j;
  }
  breaks.reverse();
  return breaks;
}

function buildWall(cols, n, useDp) {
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

  /* 测量：全塞进第 0 列，列宽一致所以高度可信 */
  for (const c of cards) colEls[0].appendChild(c);
  const heights = cards.map(c => c.getBoundingClientRect().height);

  const t0 = performance.now();
  const breaks = useDp ? dpBreaks(heights, cols, GAP) : null;
  const tDp = performance.now() - t0;

  if (useDp) {
    for (const [j, i] of breaks) {
      const target = colEls[breaks.findIndex(b => b[0] === j && b[1] === i)];
      for (let k = j; k < i; k++) target.appendChild(cards[k]);
    }
  }
  return { wall, colEls, heights, tDp, breaks };
}

const colIndexOf = (wall, id) => {
  const el = wall.querySelector(`[data-id="${id}"]`);
  if (!el) return -1;
  return +el.parentElement.dataset.col;
};

/* 参差：各列底部最大值之差 */
function spreadOf(colEls) {
  const bs = colEls.map(c => c.getBoundingClientRect().bottom);
  return Math.round(Math.max(...bs) - Math.min(...bs));
}

async function testDp(cols, n) {
  const { wall, colEls, tDp, breaks } = buildWall(cols, n, true);
  await raf2();
  const spread = spreadOf(colEls);
  /* 阅读顺序检查：列 0 的卡 id 应连续且小于列 1 的卡 */
  const order = [];
  for (const c of colEls) for (const card of c.querySelectorAll('.note-card')) order.push(+card.dataset.id.slice(1));
  let columnMajor = true;
  for (let i = 1; i < order.length; i++) if (order[i] !== order[i - 1] + 1) columnMajor = false;

  /* 对照：column-count */
  HOST.innerHTML = '';
  const cc = document.createElement('div');
  cc.className = 'notes-wall';
  cc.style.setProperty('--note-cols', String(cols));
  HOST.appendChild(cc);
  for (let i = 0; i < n; i++) cc.appendChild(cardEl(i));
  await raf2();
  const bottoms = new Map();
  for (const c of cc.querySelectorAll('.note-card')) {
    const r = c.getBoundingClientRect();
    const k = Math.round(r.left);
    bottoms.set(k, Math.max(bottoms.get(k) || 0, r.bottom));
  }
  const vals = [...bottoms.values()];
  const ccSpread = Math.round(Math.max(...vals) - Math.min(...vals));

  log(`DP cols=${cols} n=${n} spread=${spread} ccSpread=${ccSpread} ` +
      `dpMs=${tDp.toFixed(1)} colMajor=${columnMajor} breaks=${breaks.length}`);
}

/* 冻结断点下的推开：隐藏源卡 + 目标处插等高占位，验证无卡跨列 */
async function testPush(cols, n, k) {
  const { wall, colEls } = buildWall(cols, n, true);
  await raf2();
  const cards = [...wall.querySelectorAll('.note-card')];
  const src = cards[0], tgt = cards[k];
  const srcCol = +src.parentElement.dataset.col;
  const tgtCol = +tgt.parentElement.dataset.col;
  const h = Math.round(src.getBoundingClientRect().height);

  const beforeCol = new Map();
  for (const c of cards) beforeCol.set(c.dataset.id, +c.parentElement.dataset.col);
  const beforeTop = new Map();
  for (const c of cards) beforeTop.set(c.dataset.id, Math.round(c.getBoundingClientRect().top));

  src.style.display = 'none';
  const ph = document.createElement('div');
  ph.className = 'wall-ph';
  ph.style.height = '0px';
  ph.style.transition = 'height 180ms ease';
  tgt.parentElement.insertBefore(ph, tgt);
  await raf2();

  /* 探针：目标同列里目标之后的那张；没有就量列底 */
  const sibs = [...tgt.parentElement.querySelectorAll('.note-card')];
  const ti = sibs.indexOf(tgt);
  const probe = sibs[ti + 1] || null;
  const read = () => probe
    ? Math.round(probe.getBoundingClientRect().top)
    : Math.round(tgt.parentElement.getBoundingClientRect().bottom);

  const seen = [read()];
  ph.style.height = h + 'px';
  for (let i = 0; i < 12; i++) { await wait(16); seen.push(read()); }
  await wait(220);
  seen.push(read());
  const distinct = [...new Set(seen.filter(v => v !== null))];

  /* 跨列检查 */
  let crossed = 0;
  for (const c of cards) {
    if (c === src) continue;
    if (+c.parentElement.dataset.col !== beforeCol.get(c.dataset.id)) crossed++;
  }
  /* 位移检查：源列应有卡上移，目标列应有卡下移 */
  let up = 0, down = 0;
  for (const c of cards) {
    if (c === src) continue;
    const d = Math.round(c.getBoundingClientRect().top) - beforeTop.get(c.dataset.id);
    if (d < -1) up++;
    if (d > 1) down++;
  }
  log(`PUSH cols=${cols} n=${n} k=${k} srcCol=${srcCol} tgtCol=${tgtCol} ` +
      `crossed=${crossed} up=${up} down=${down} distinct=${distinct.length} ` +
      `probe=${probe ? probe.dataset.id : '(colbottom)'} seq=${seen.join(',')}`);
}

try {
  await raf2();
  await testDp(4, 24);
  await testDp(4, 60);
  await testDp(7, 60);
  await testDp(7, 200);
  await testDp(6, 400);
  await testPush(4, 24, 3);
  await testPush(4, 24, 15);
  await testPush(7, 24, 3);
  await testPush(7, 60, 40);
  log('DONE');
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
}
