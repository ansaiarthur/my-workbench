/* 探针 29：Agent 风向改造 —— 联网搜索 / 技能只剩思维导图 / 回车发送 / 失败降级 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { storage } from '../../assets/js/lib/storage.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitStream(max = 30000) {
  const t0 = Date.now();
  while (!state.streaming && Date.now() - t0 < 3000) await wait(100);
  while (state.streaming && Date.now() - t0 < max) await wait(150);
  await wait(500);
}
const lastLog = async () => { const lg = await (await fetch('http://127.0.0.1:8762/__log')).json(); return lg[lg.length - 1]; };
const logCount = async () => (await (await fetch('http://127.0.0.1:8762/__log')).json()).length;
const lastNotice = () => [...document.querySelectorAll('#chatList .msg')].reverse().find(m => m.textContent.includes('联网') || m.textContent.includes('直接发送'))?.textContent.trim() || '';
const sysOf = m => (m.messages || []).filter(x => x.role === 'system').map(x => x.content).join('\n');

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    webSearch: { enabled: true, tavilyKey: '', count: 5 }
  });
  mount(document.getElementById('app'));
  await wait(3000);

  /* 1. 技能：只剩思维导图（阅读向导已删） */
  document.querySelector('#libTabs [data-tab="skills"]').click();
  await wait(1200);
  const names = [...document.querySelectorAll('.skill-card .sn')].map(n => n.textContent.trim().split(/\s+/)[0]);
  log('skills=' + names.length + ':' + names.join(','));

  /* 2. 打开书 */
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

  /* 3. 回车上屏：键盘 Enter 应触发发送 */
  const ta = document.getElementById('chatText');
  ta.value = '西游记的作者是谁？';
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitStream();
  const q1 = await lastLog();
  log('enterSent=' + ((q1.messages || []).slice(-1)[0]?.content || '').includes('西游记的作者是谁'));
  const sys1 = sysOf(q1);
  log('webSys=' + sys1.includes('【联网检索结果') + ' notice=' + lastNotice().slice(0, 26));
  log('answerBtns=' + [...document.querySelectorAll('#chatList [data-act="answer-note"], #chatList [data-act="answer-excerpt"]')].length);

  /* 4. Shift+Enter 不发送（换行） */
  const before = await logCount();
  ta.value = '第一行';
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
  await wait(600);
  log('shiftKeeps=' + ((await logCount()) === before) + ' text=' + (ta.value === '第一行'));

  /* 5. 关闭联网：不再注入结果 */
  settings.save({ webSearch: { enabled: false } });
  ta.value = '关掉联网再问一次';
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitStream();
  const q2 = await lastLog();
  log('webOff=' + !sysOf(q2).includes('【联网检索结果') + ' notice=' + lastNotice().slice(0, 22));

  /* 6. 坏 Key：搜索失败但回答照常 */
  settings.save({ webSearch: { enabled: true, tavilyKey: 'tvly-bad-key' } });
  ta.value = '坏Key也要能回答';
  ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitStream();
  const q3 = await lastLog();
  log('fallback=' + ((q3.messages || []).length >= 2) + ' notice=' + lastNotice().slice(0, 30));
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
