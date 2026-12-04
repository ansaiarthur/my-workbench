/* 探针 31：Agent 工具 —— 模型自己读章节（read_chapter）+ 联网搜索 + 关闭联网 + 不支持工具降级
   用 tools/cdp-run.js 以真实时间运行 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const lastNotice = () => [...(state.chat || [])].reverse().find(m => m.role === 'notice')?.content || '';
const lastAi = () => [...(state.chat || [])].reverse().find(m => m.role === 'ai');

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
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'book-mock', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    webSearch: { enabled: true, tavilyKey: '' }
  });
  mount(document.getElementById('app'));
  await wait(3500);

  /* 手工入库示例书（避免自动导入与开书抢 worker） */
  const blob = await (await fetch('/demo-book.epub')).blob();
  const file = new File([blob], '深读练习册.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe31-demo', title: '深读练习册', author: '工作台示例', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);
  log('opened=' + (state.view?.book?.sections?.length || 0) + ' ch=' + (state.chapter || '-').slice(0, 12));

  /* A. 模型自己读第 0 章 */
  const n0 = (await logs()).length;
  await send('第一章讲了什么？');
  const lg1 = (await logs()).slice(n0);
  const readReq = lg1.find(x => (x.toolNames || '').includes('read_chapter'));
  const toolMsg = lg1.flatMap(x => x.messages || []).filter(m => m.role === 'tool').pop();
  const toolText = typeof toolMsg?.content === 'string' ? toolMsg.content : '';
  log('A tools=' + (readReq?.toolNames || '-') + ' rounds=' + lg1.length +
    ' toolHasText=' + (toolText.includes('重读') || toolText.includes('注意力')) +
    ' chars=' + (JSON.parse(toolText || '{}').chars || 0));
  log('A notice=' + lastNotice().slice(0, 26) + ' ans=' + (lastAi()?.content || '').length);

  /* B. 联网工具仍可用（agent-mock 会调 web_search） */
  settings.save({ chat: { model: 'agent-mock' } });
  const n1 = (await logs()).length;
  await send('西游记作者是谁？');
  const lg2 = (await logs()).slice(n1);
  const searchReq = lg2.find(x => (x.toolNames || '').includes('web_search'));
  const searchTool = lg2.flatMap(x => x.messages || []).filter(m => m.role === 'tool').pop();
  log('B tools=' + (searchReq?.toolNames || '-') + ' result=' + String(searchTool?.content || '').slice(0, 22) +
    ' notice=' + lastNotice().slice(0, 22));

  /* C. 关闭联网：工具只剩 read_chapter */
  settings.save({ webSearch: { enabled: false } });
  settings.save({ chat: { model: 'book-mock' } });
  const n2 = (await logs()).length;
  await send('这一章讲什么？');
  const lg3 = (await logs()).slice(n2);
  log('C tools=' + (lg3.find(x => x.toolNames)?.toolNames || '-') + ' ans=' + (lastAi()?.content || '').length);

  /* E. 读非当前章（走 createDocument 解析路径） */
  settings.save({ chat: { model: 'book-mock-2' } });
  const n4 = (await logs()).length;
  await send('第三章讲了什么？');
  const lg5 = (await logs()).slice(n4);
  const t5 = JSON.parse(lg5.flatMap(x => x.messages || []).filter(m => m.role === 'tool').pop()?.content || '{}');
  log('E title=' + (t5.title || '-') + ' chars=' + (t5.chars || 0) + ' hasNote=' + String(t5.text || '').includes('笔记'));

  /* D. 模型不支持工具：降级仍能答 */
  settings.save({ chat: { model: 'no-tools' } });
  const n3 = (await logs()).length;
  await send('随便聊聊');
  const lg4 = (await logs()).slice(n3);
  log('D reqs=' + lg4.map(x => (x.hasTools ? 'T' : '-')).join(',') +
    ' notice=' + lastNotice().slice(0, 22) + ' ans=' + (lastAi()?.content || '').length);

  document.getElementById('__probeDone')?.remove();
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
