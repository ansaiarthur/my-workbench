/* 探针 13：二次打开诊断 —— 第一次开成功后，back 再开，捕获 open() 的错误/超时 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));

try {
  mount(document.getElementById('app'));
  await wait(4000);
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  const ok1 = await enterReader(document.getElementById('app'), rec.id);
  await wait(1500);
  log('first=' + ok1 + ' secs=' + (state.view?.book?.sections?.length || 0));

  /* 不经过 back，直接再开一次（enterReader 内部会 close 旧的） */
  log('reenter-direct');

  /* 手动重开，捕获错误 */
  const t0 = Date.now();
  const p = enterReader(document.getElementById('app'), rec.id);
  const r = await Promise.race([p.then(v => 'resolved:' + v), wait(6000).then(() => 'timeout')]);
  log('second=' + r + ' in ' + Math.round((Date.now() - t0) / 100) / 10 + 's secs=' + (state.view?.book?.sections?.length || 0));

  /* 如果超时，再试一次（新实例） */
  if (r === 'timeout') {
    try { state.view?.close?.(); state.view?.remove?.(); } catch {}
    state.view = null;
    const p2 = enterReader(document.getElementById('app'), rec.id);
    const r2 = await Promise.race([p2.then(v => 'resolved:' + v), wait(6000).then(() => 'timeout')]);
    log('third=' + r2 + ' secs=' + (state.view?.book?.sections?.length || 0));
  }
} catch (e) {
  log('ERR=' + (e && e.name) + ':' + e.message);
}
