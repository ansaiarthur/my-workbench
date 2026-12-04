/* 探针 22：AI 会话管理（步 8 收尾）—— 新建/切换/改名/删除、回答存笔记与摘录 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const lastAi = () => [...(state.chat || [])].reverse().find(m => m.role === 'ai');
async function send(q) {
  document.getElementById('chatText').value = q;
  document.querySelector('[data-act="chat-send"]').click();
  const t0 = Date.now();
  while (state.streaming && Date.now() - t0 < 15000) await wait(200);
  await wait(500);
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    embed: { enabled: false }
  });
  mount(document.getElementById('app'));
  await wait(3000);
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

  /* 1. 第一问 → 自动存会话 */
  await send('第一个问题：重读');
  const s1 = await data.sessions(rec.id);
  log('q1 sessions=' + s1.length + ' id=' + (state.sessionId ? 'set' : 'null'));

  /* 2. 新建会话（＋）：应先保存旧会话、清空当前 */
  document.querySelector('[data-act="session-new"]').click();
  await wait(900);
  log('new chatLen=' + state.chat.length + ' sid=' + (state.sessionId ? 'set' : 'null') + ' sessions=' + (await data.sessions(rec.id)).length);

  /* 3. 第二问 → 产生第二个会话 */
  await send('第二个问题：注意力');
  log('q2 sessions=' + (await data.sessions(rec.id)).length);

  /* 4. 切回第一个会话：重渲染面板后从下拉选择 */
  document.querySelector('#rightPane [data-act="tab"][data-tab="ai"]').click();
  await wait(900);
  const pick = document.getElementById('sessionPick');
  const opts = Array.from(pick?.options || []).filter(o => o.value);
  log('pick=' + opts.length);
  const first = opts[opts.length - 1];
  pick.value = first.value;
  pick.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(900);
  log('loadMsgs=' + state.chat.length + ' first=' + (state.chat.find(m => m.role === 'user')?.content || '').slice(0, 8));

  /* 5. 改名（native prompt 换成 stub） */
  window.prompt = () => '改名测试会话';
  document.querySelector('[data-act="session-rename"]').click();
  await wait(900);
  log('renamed=' + (await data.sessions(rec.id)).some(s => s.name === '改名测试会话'));

  /* 6. 删除当前会话 */
  const beforeDel = (await data.sessions(rec.id)).length;
  document.querySelector('[data-act="session-del"]').click();
  await wait(900);
  log('del=' + beforeDel + '->' + (await data.sessions(rec.id)).length + ' chatLen=' + state.chat.length);

  /* 7. 回答存笔记 / 摘录（需要先有一问） */
  await send('把这段存下来');
  document.querySelector('[data-act="answer-note"]')?.click();
  await wait(500);
  document.querySelector('[data-act="answer-excerpt"]')?.click();
  await wait(500);
  const annos = await data.annotations(rec.id);
  log('saved=' + annos.length + ':' + annos.map(a => a.kind).join(','));
  log('aiLen=' + (lastAi()?.content || '').length);
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
