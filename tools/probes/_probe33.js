/* 探针 33：多轮角色必须是 assistant（不能把本地 'ai' 透传给上游）+ 工具不支持判定不被错误文本误导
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

async function waitStream(max = 25000) {
  const t0 = Date.now();
  while (!state.streaming && Date.now() - t0 < 4000) await wait(100);
  while (state.streaming && Date.now() - t0 < max) await wait(150);
  await wait(400);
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
    id: uid(), hash: 'probe33-demo', title: '深读练习册', author: '工作台示例', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2200);

  /* A. 多轮：第二轮请求的角色序列必须是 system,user,assistant,user（不能出现 ai） */
  await send('第一个问题');
  await send('第二个问题');
  const lgA = await logs();
  const lastA = lgA[lgA.length - 1];
  log('A roles=' + lastA.roles + ' hasAi=' + lastA.roles.split(',').includes('ai'));

  /* B. 严格校验角色的服务商：修好后不应再报 unknown variant 'ai' */
  settings.save({ chat: { model: 'strict-roles' } });
  await send('第三个问题');
  log('B ok=' + ((lastAi()?.content || '').length > 0) + ' notice=' + lastNotice().slice(0, 14) +
    ' err=' + (lastAi()?.content || '').includes('unknown variant'));

  /* C. 400 文本里含 tool 枚举：不能被误判成「不支持工具调用」，也不应触发降级重发 */
  settings.save({ chat: { model: 'toolword-error' } });
  const before = (await logs()).length;
  await send('第四个问题');
  const lgC = (await logs()).slice(before);
  log('C reqs=' + lgC.length + ' notice=' + lastNotice().slice(0, 14) +
    ' hasErr=' + (lastAi()?.content || '').includes('unknown variant'));

  /* D. 真正不支持工具的模型：仍应识别并降级（T,- 两次请求） */
  settings.save({ chat: { model: 'no-tools' } });
  const beforeD = (await logs()).length;
  await send('第五个问题');
  const lgD = (await logs()).slice(beforeD);
  log('D reqs=' + lgD.map(x => (x.hasTools ? 'T' : '-')).join(',') +
    ' notice=' + lastNotice().slice(0, 16) + ' ans=' + (lastAi()?.content || '').length);

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
