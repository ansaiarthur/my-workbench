/* 探针 20：AI 设置页（步 7）—— 预填 / 链路切换 / 测试连接三类错误 / 未配置引导 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { settings } from '../../assets/js/lib/settings.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const set = (id, v) => {
  const el = document.getElementById(id); if (!el) return false;
  el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); return true;
};
const msgOf = () => document.getElementById('chatTestMsg')?.textContent?.trim() || '';
async function testChat(url, model, key) {
  set('chatUrl', url); set('chatModel', model); set('chatKey', key);
  document.querySelector('[data-act="test-chat"]').click();
  for (let i = 0; i < 8; i++) { await wait(500); if (msgOf() && !msgOf().includes('正在测试')) break; }
  return msgOf();
}

try {
  /* 服务端只给 index.html 注入本机令牌；探针页从首页抓一份，否则 /api/* 一律 401 */
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t;
    document.head.append(m);
    log('token=' + (t ? 'ok' : 'missing'));
  }
  mount(document.getElementById('app'));
  await wait(4000);
  /* 切设置 Tab */
  document.querySelector('#libTabs [data-tab="settings"]').click();
  await wait(800);
  log('settingsOpen=' + !!document.getElementById('chatUrl'));

  /* 1. 预填：写入设置后重新渲染应回填 */
  settings.save({ chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'qwen2.5:7b', apiKey: 'k', temperature: 0.3, maxTokens: 2048 } });
  document.querySelector('#libTabs [data-tab="settings"]').click();
  await wait(600);
  log('prefill=' + (document.getElementById('chatUrl').value === 'http://127.0.0.1:8762/v1'));

  /* 2. 网络不可达 */
  log('net=' + (await testChat('http://127.0.0.1:9/v1', 'x', '')).slice(0, 46));

  /* 3. 错 Key（401） */
  log('auth=' + (await testChat('http://127.0.0.1:8762/v1', 'qwen2.5:7b', 'bad-key')).slice(0, 46));

  /* 4. 模型不存在（404） */
  log('model=' + (await testChat('http://127.0.0.1:8762/v1', 'missing-model', 'good-key')).slice(0, 46));

  /* 5. 成功 */
  log('ok=' + (await testChat('http://127.0.0.1:8762/v1', 'qwen2.5:7b', 'good-key')).slice(0, 30));

  /* 6. 未配置引导 */
  log('empty=' + (await testChat('', '', '')).slice(0, 40));

  /* 7. 链路切换 */
  document.querySelector('[data-act="link"][data-v="direct"]').click();
  await wait(600);
  const pill = document.querySelector('.card .pill.on')?.textContent || '';
  log('direct=' + settings.get().linkMode + '/' + pill.includes('直连'));
  document.querySelector('[data-act="link"][data-v="proxy"]').click();
  await wait(500);
  log('proxy=' + settings.get().linkMode);

  /* 8. 一键预填 Ollama */
  document.querySelector('[data-act="preset"][data-k="ollama"]').click();
  await wait(800);
  log('preset=' + settings.get().chat.baseUrl.includes('11434') + '/' + document.getElementById('chatUrl').value.slice(0, 30));
} catch (e) {
  log('ERR=' + (e && e.message));
}
