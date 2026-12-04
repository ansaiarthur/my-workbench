/* 探针 25：AI 改为「直接提问」后 —— 请求内容 / 设置页无向量化入口 / 站内搜索不受影响 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { search } from '../../assets/js/views/library/search.js';
import { storage } from '../../assets/js/lib/storage.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitStream(max = 20000) {
  const t0 = Date.now();
  while (!state.streaming && Date.now() - t0 < 3000) await wait(100);
  while (state.streaming && Date.now() - t0 < max) await wait(150);
  await wait(400);
}
const lastLog = async () => { const lg = await (await fetch('http://127.0.0.1:8762/__log')).json(); return lg[lg.length - 1]; };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 }
  });
  mount(document.getElementById('app'));
  await wait(3500);

  /* 1. 设置页不应再有向量模型 / 向量化入口 */
  document.querySelector('#libTabs [data-tab="settings"]').click();
  await wait(1200);
  const pageTxt = document.getElementById('libBody')?.textContent || '';
  log('settings vectorUI=' + (pageTxt.includes('向量') || pageTxt.includes('embeddings')));
  const chatBtn = document.querySelector('[data-act="test-chat"]');
  chatBtn?.click();
  for (let i = 0; i < 10; i++) { await wait(500); if ((document.getElementById('chatTestMsg')?.textContent || '').includes('✓')) break; }
  log('chatTest=' + (document.getElementById('chatTestMsg')?.textContent || '').slice(0, 8));

  /* 2. 打开书，直接提问 → 请求里不应有书籍片段 */
  const blob = await (await fetch('/assets/_long-book.epub')).blob();
  const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: true
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);
  const chunks = Array.from({ length: 6 }, (_, i) => {
    const text = `阅读长文本时第 ${i + 1} 块：注意力会随时间衰减，重读变难。`;
    const tk = (() => { const s = text.replace(/[\s\p{P}\p{S}]+/gu, ''); const set = new Set(); for (let i = 0; i < s.length; i++) { set.add(s[i]); if (i + 1 < s.length) set.add(s.slice(i, i + 2)); } return Array.from(set).slice(0, 160); })();
    return { index: i, bookId: rec.id, chapter: '第一章 长章', chapterIndex: 0, href: state.view?.book?.sections?.[0]?.id || 'OEBPS/ch1.xhtml', cfi: '', text, tokens: tk, vector: null };
  });
  await storage.putChunks(rec.id, chunks);

  document.getElementById('chatText').value = '这本书的作者想表达什么？';
  document.querySelector('[data-act="chat-send"]').click();
  await waitStream();
  const q = await lastLog();
  const sysAll = q.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  log('ask msgs=' + q.messages.length + ':' + q.messages.map(m => m.role).join(',') +
    ' hasSnippet=' + sysAll.includes('书籍片段') + ' hasMeta=' + (sysAll.includes('书名：《长章测试书》') && sysAll.includes('当前章节')) +
    ' userOK=' + ((q.messages[q.messages.length - 1]?.content || '').includes('作者想表达什么')));

  /* 3. 思维导图技能：只有它带当前章节正文 */
  document.getElementById('chatText').value = '';
  document.querySelector('#skillQuick .chip[data-id="mindmap"]')?.click();
  await waitStream();
  const m = await lastLog();
  const mu = m.messages[m.messages.length - 1]?.content || '';
  log('mindmap sys0=' + (m.messages[0]?.content || '').slice(0, 10) + ' ctx=' + (mu.includes('第 1 段') || mu.includes('第 1 段。')));

  /* 4. 站内搜索不受影响 */
  log('search=' + (await search('阅读', 'book', rec.id)).length + ' chunks=' + (await storage.listChunks(rec.id)).length);
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
