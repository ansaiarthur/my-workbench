/* 探针 21：AI 对话（步 8）—— SSE 流式 / 多轮历史 / 中断保留半截 / 断网降级 / 引用跳转
   用 tools/cdp-run.js 在真实时间下运行（AI 流式来自真实 Node 服务，虚拟时间测不了） */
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
const lastAi = () => [...(state.chat || [])].reverse().find(m => m.role === 'ai');
const tok = t => { const s = t.replace(/[\s\p{P}\p{S}]+/gu, ''); const set = new Set(); for (let i = 0; i < s.length; i++) { set.add(s[i]); if (i + 1 < s.length) set.add(s.slice(i, i + 2)); } return Array.from(set).slice(0, 160); };
async function send(q) {
  document.getElementById('chatText').value = q;
  document.querySelector('[data-act="chat-send"]').click();
}
async function waitStream(max = 15000) {
  const t0 = Date.now();
  while (state.streaming && Date.now() - t0 < max) await wait(200);
  await wait(400);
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
  await wait(4000);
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
  const chunks = Array.from({ length: 15 }, (_, i) => {
    const text = `阅读长文本时第 ${i + 1} 块：注意力会随时间衰减，重读变难。这是一段用于检索验证的文字。`;
    return { index: i, bookId: rec.id, chapter: '第一章 长章', chapterIndex: 0, href: state.view?.book?.sections?.[0]?.id || 'OEBPS/ch1.xhtml', cfi: '', text, tokens: tok(text), vector: null };
  });
  await storage.putChunks(rec.id, chunks);
  log('aiPane=' + !!document.getElementById('chatText'));

  /* 1. 流式一问：采样长度应递增 */
  await send('重读为什么变难了？');
  const lens = [];
  for (let i = 0; i < 5; i++) { await wait(400); lens.push((lastAi()?.content || '').length); }
  await waitStream();
  const a1 = lastAi();
  log('stream=' + lens.join('/') + ' final=' + (a1?.content || '').length + ' cite=' + (a1?.citations?.length || 0));

  /* 2. 多轮：第二次请求应带历史 */
  await send('那注意力呢？');
  await waitStream();
  const lg = await (await fetch('http://127.0.0.1:8762/__log')).json();
  const last = lg[lg.length - 1];
  log('history=' + last.messages.length + ':' + last.messages.map(m => m.role).join(',') + ' sessions=' + (await data.sessions(rec.id)).length);

  /* 3. 中断（慢速模型）：半截保留 */
  settings.save({ chat: { model: 'slow-model' } });
  await send('慢慢说，我要中途打断');
  await wait(1500);
  document.querySelector('[data-act="chat-stop"]')?.click();
  await wait(800);
  const a3 = lastAi();
  log('abort streaming=' + state.streaming + ' len=' + (a3?.content || '').length + ' tail=' + (a3?.content || '').slice(-6));

  /* 4. 断网：其余功能仍可用 */
  settings.save({ chat: { model: 'mock-chat', baseUrl: 'http://127.0.0.1:9/v1' } });
  await send('断网时还能读吗');
  await waitStream(8000);
  const a4 = lastAi();
  log('offline=' + (a4?.content || '').slice(0, 20) + ' searchStill=' + (await search('阅读', 'book', rec.id)).length);

  /* 5. 引用点击跳转 */
  await state.view.goToFraction(0.6);
  await wait(1000);
  const before = state.fraction;
  document.querySelector('.cite-link')?.click();
  await wait(1200);
  log('citeJump=' + Number(before).toFixed(3) + '->' + Number(state.fraction).toFixed(3));
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
