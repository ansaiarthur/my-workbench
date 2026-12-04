/* 探针 4：持久化专项 —— 同一 profile 重新加载后，磁盘上是否有书
   多次重试 books()（受限环境读事务可能超时返回空），并直接读 IndexedDB 原始数据对照 */
import { mount } from '../../assets/js/views/library/index.js';
import { data } from '../../assets/js/views/library/state.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
  mount(document.getElementById('app'));
  /* 等久一点让 ensureDemoBook / 首次磁盘读完成 */
  await wait(9000);
  for (let i = 1; i <= 5; i++) {
    const bs = await data.books();
    log(`try${i}=${bs.length}`);
    if (bs.length) {
      log('titles=' + bs.map(b => b.title + (b.indexed ? '/idx' : '/noidx')).join(','));
      break;
    }
    await wait(2000);
  }
  /* 绕过业务封装直接读 IDB，区分「盘上没有」和「读超时」 */
  const raw = await new Promise(ok => {
    const rq = indexedDB.open('my-workbench');
    rq.onsuccess = () => {
      try {
        const t = rq.result.transaction('books', 'readonly');
        const g = t.objectStore('books').getAll();
        g.onsuccess = () => ok(g.result.length + '条:' + g.result.map(r => r.title).join(','));
        g.onerror = () => ok('getAll失败');
      } catch (e) { ok('事务失败:' + e.message); }
    };
    rq.onerror = () => ok('open失败');
    setTimeout(() => ok('IDB直接读超时'), 5000);
  });
  log('rawDisk=' + raw);
} catch (e) { log('ERR=' + (e && e.message)); }
