/* 探针 30：Agent loop —— 模型自主调用 web_search / 步骤提示 / 不支持工具时降级 / 关闭联网 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitStream(max = 40000) {
  const t0 = Date.now();
  while (!state.streaming && Date.now() - t0 < 4000) await wait(100);
  while (state.streaming && Date.now() - t0 < max) await wait(150);
  await wait(500);
}
const notices = () => [...document.querySelectorAll('#chatList .msg')].map(m => m.textContent.trim());
const lastNotice = () => [...notices()].reverse().find(t => /已搜到|正在联网|Agent 模式|直接发送|不支持工具调用|正在思考/.test(t)) || '';
const logs = async () => (await (await fetch('http://127.0.0.1:8762/__log')).json());
async function ask(q) {
  document.getElementById('chatText').value = q;
  document.getElementById('chatText').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitStream();
}

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'agent-mock', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    webSearch: { enabled: true, tavilyKey: '', count: 5 }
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

  /* 1. Agent：模型先要工具，服务端执行搜索，再流式回答 */
  await ask('西游记的作者是谁？');
  const lg = await logs();
  const withTools = lg.filter(x => x.hasTools);
  const last = lg[lg.length - 1];
  log('req=' + lg.length + ' toolReq=' + withTools.length + ' lastTools=' + last.hasTools + ' lastRoles=' + last.roles);
  log('notice=' + lastNotice().slice(0, 34));
  const lastAi = [...state.chat].reverse().find(m => m.role === 'ai');
  log('answer=' + (lastAi?.content || '').length + ' btns=' + document.querySelectorAll('#chatList [data-act="answer-note"]').length);

  /* 2. 模型不支持工具：自动降级，仍能回答 */
  settings.save({ chat: { model: 'no-tools' } });
  const beforeFb = (await logs()).length;
  await ask('降级也要能聊');
  const lgFb = (await logs()).slice(beforeFb);
  log('fallbackNotice=' + lastNotice().slice(0, 30) + ' reqs=' + lgFb.map(x => (x.hasTools ? 'T' : '-')).join(',') + ' len=' + ([...state.chat].reverse().find(m => m.role === 'ai')?.content || '').length);

  /* 3. 关闭联网：直接一次对话，不声明工具 */
  settings.save({ chat: { model: 'agent-mock' }, webSearch: { enabled: false } });
  const before = (await logs()).length;
  await ask('不联网时也要回答');
  const lg2 = await logs();
  log('offTools=' + lg2.slice(before).every(x => !x.hasTools) + ' notice=' + lastNotice().slice(0, 24));
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
