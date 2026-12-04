/* 探针 32：三层信息来源 —— 内部知识 / 书中原文 / 联网检索 / 网页正文 + 检索策略与安全拦截
   用 tools/cdp-run.js 真实时间运行 */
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
const lastNotice = () => [...(state.chat || [])].reverse().find(m => m.role === 'notice')?.content || '';
const badges = () => [...document.querySelectorAll('.ai-note')].map(x => x.textContent.trim()).slice(-2);

async function waitStream(max = 25000) {
  const t0 = Date.now();
  while (!state.streaming && Date.now() - t0 < 4000) await wait(100);
  while (state.streaming && Date.now() - t0 < max) await wait(150);
  await wait(500);
}
async function send(q) {
  document.getElementById('chatText').value = q;
  document.querySelector('[data-act="chat-send"]').click();
  await waitStream();
}
const logs = async () => await (await fetch('http://127.0.0.1:8762/__log')).json();

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    webSearch: { enabled: true, tavilyKey: '' }
  });
  mount(document.getElementById('app'));
  await wait(3500);

  const blob = await (await fetch('/demo-book.epub')).blob();
  const file = new File([blob], '深读练习册.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe32-demo', title: '深读练习册', author: '工作台示例', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);

  /* 0. 系统提示里要写清三层来源与检索条件 */
  const n0 = (await logs()).length;
  await send('什么是注意力？');
  const lg0 = (await logs()).slice(n0);
  const sys0 = lg0[0]?.messages?.find(m => m.role === 'system')?.content || '';
  log('P policy=' + ['三层来源', '可能过期', 'web_fetch', '不要为了显得严谨'].every(k => sys0.includes(k)) +
    ' tools=' + (lg0[0]?.toolNames || '-'));
  log('A mode=' + (lastAi()?.mode || '-') + ' badge=' + (badges()[0] || '-'));

  /* 1. 只读章节 → 内部知识 + 书中原文 */
  settings.save({ chat: { model: 'book-mock' } });
  await send('第一章讲了什么？');
  log('B mode=' + (lastAi()?.mode || '-') + ' notice=' + lastNotice().slice(0, 16));

  /* 2. 联网搜索 → 内部知识 + 联网检索 */
  settings.save({ chat: { model: 'agent-mock' } });
  await send('西游记作者是谁？');
  log('C mode=' + (lastAi()?.mode || '-') + ' notice=' + lastNotice().slice(0, 16));

  /* 3. 抓网页正文 → 内部知识 + 网页正文 */
  settings.save({ chat: { model: 'fetch-mock' } });
  const n1 = (await logs()).length;
  await send('读一下 example.com');
  const lg1 = (await logs()).slice(n1);
  const tool1 = JSON.parse(lg1.flatMap(x => x.messages || []).filter(m => m.role === 'tool').pop()?.content || '{}');
  log('D mode=' + (lastAi()?.mode || '-') + ' title=' + (tool1.title || '-') +
    ' chars=' + (tool1.chars || 0) + ' hasText=' + String(tool1.text || '').includes('Example Domain'));

  /* 4. 安全：抓本机地址必须被拒 */
  const tok = document.querySelector('meta[name="wb-token"]')?.content || '';
  const fr = await (await fetch('/api/web/fetch', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WB-Token': tok },
    body: JSON.stringify({ url: 'http://127.0.0.1:8761/api/ping' })
  })).json();
  log('E ssrf=' + (fr.ok === false) + ' err=' + String(fr.error || '').slice(0, 16));

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
