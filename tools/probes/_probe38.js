/* 探针 38：滚动模式自绘滚动条
   验收点：① 原生滚动条已消失 ② 滑块细（5px）无轨道 ③ 滚动后 awake ④ 静置 1.2s 后淡出
           ⑤ 指针靠近右缘重新唤醒 ⑥ 滑块高度与内容比例相符 ⑦ 分页模式不出现
   用 tools/cdp-run.js 真实时间运行 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  /* 主题可由 URL 参数覆盖，便于同一探针验深浅两套：?_theme=chenwu */
  const theme = new URLSearchParams(location.search).get('_theme') || 'yehang';
  settings.save({ theme, layout: { columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' } });
  applyTheme(theme);
  mount(document.getElementById('app'));
  await wait(2500);

  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '滚动条测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe38-scrollbar', title: '滚动条测试', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(3000);

  const view = $('foliate-view');
  const r = view?.renderer;
  log('flow=' + (r?.getAttribute('flow') || '-') + ' scrolled=' + (r?.scrolled === true));

  /* ① 滚动条状态镜像：宿主 dataset.sb = "awake|idle:滑块长:偏移"
     影子根 closed，这是唯一能从外部断言滑块几何与显隐的入口 */
  log('sb0=' + (r?.dataset?.sb || 'none'));

  const c = r?.getContents?.()[0];
  log('doc=' + (c?.doc ? 'ok' : 'none') + ' bodyH=' + Math.round(c?.doc?.body?.scrollHeight || 0));

  /* ② 滚动应唤醒滑块。用 goToFraction 走应用自己的滚动路径（scrollToAnchor → scrollTop），
     不用 renderer.scrollBy：它依赖 #scrollBounds，章节首尾时上下限被压成 0，滚不动 */
  const before = Math.round(r?.start ?? 0);
  await view?.goToFraction?.(0.35);
  await wait(500);
  const after = Math.round(r?.start ?? 0);
  log('scroll ' + before + '->' + after + ' moved=' + (after > before) + ' sb=' + (r?.dataset?.sb || '-'));

  /* ③ 静置 1.6s 后应淡出（idle） */
  await wait(1600);
  log('afterIdle sb=' + (r?.dataset?.sb || '-'));

  /* ④ 指针靠近右缘应重新唤醒：往 iframe 文档里派发 pointermove，
     模拟真实鼠标移到正文最右侧（iframe 内事件不冒泡，靠内部监听接住） */
  const cdoc = r?.getContents?.()[0]?.doc;
  let woke = '-';
  if (cdoc) {
    const inner = cdoc.defaultView;
    const fw = inner.innerWidth, fh = inner.innerHeight;
    const ev = new inner.PointerEvent('pointermove', {
      clientX: fw - 4, clientY: Math.round(fh / 2), bubbles: true
    });
    cdoc.dispatchEvent(ev);
    await wait(400);
    woke = r?.dataset?.sb || '-';
  }
  log('afterEdgeHover sb=' + woke);

  /* ⑤ 关键回归：滚动条整条穿透，不能吃掉正文最右侧的点击 */
  const box = view?.getBoundingClientRect();
  const hit = box ? document.elementFromPoint(box.right - 8, box.top + box.height / 2) : null;
  log('rightEdgeHit=' + (hit ? hit.tagName.toLowerCase() : 'null'));

  /* ⑥ 分页模式下不应出现滑块 */
  r?.setAttribute('flow', 'paginated');
  await wait(1200);
  log('paginated scrolled=' + (r?.scrolled === true) + ' sb=' + (r?.dataset?.sb || '-'));
  r?.setAttribute('flow', 'scrolled');
  await wait(1200);
  log('backToScrolled=' + (r?.scrolled === true));

  /* ⑤ 竖排不适用本示例书，跳过；记录字号改变后是否仍正常 */
  state.layout.fs = 19;
  await wait(600);
  log('afterFsChange scrolled=' + (r?.scrolled === true));

  await wait(500);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
