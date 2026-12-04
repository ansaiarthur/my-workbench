/* 探针：阶段①基线 —— 挂载图书馆 → 自动打开第一本书 → 输出阅读器状态
   用法：headless Edge 打开 /assets/_probe.html，读 <div id="out">（见 HANDOFF 第 6 节）。
   注意：--user-data-dir 必须写绝对路径且跑前后各删一次，避免旧数据干扰（books 假性变多）。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
try {
  mount(document.getElementById('app'));
  await new Promise(r => setTimeout(r, 4000));
  const books = await data.books();
  log('books=' + books.length);
  log('detail=' + books.map(b => `${b.id}/${b.title}/${b.indexed ? 'idx' : 'noidx'}`).join(','));
  if (books.length) {
    const ok = await enterReader(document.getElementById('app'), books[0].id);
    log('enterOk=' + ok + ' view=' + !!state.view);
    log('sections=' + (state.view?.book?.sections?.length || 0));
    log('chapter=' + state.chapter + ' frac=' + (state.fraction ?? 'null'));
    log('tocItems=' + document.querySelectorAll('.toc-item').length);
  } else {
    log('no-books');
  }
} catch (e) {
  log('ERR=' + (e && e.message));
}
