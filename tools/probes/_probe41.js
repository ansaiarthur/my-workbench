/* 探针 41：卡片生成链路（第二阶段任务 B）
   验收点：① chatJSON 工具路径 ② 回退路径（模型不支持工具）③ JSON 提取三级策略
           ④ 解析失败重试后报错 ⑤ generateCardsForChapter 字段归一化 ⑥ 不写库
   需要 mock-llm 在 8762 运行，且设置里的 chat 指向它 */
import { settings } from '../../assets/js/lib/settings.js';
import { llmClient, LLMError } from '../../assets/js/lib/llmClient.js';
import { generateCardsForChapter } from '../../assets/js/views/library/study/cardGen.js';
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

const MOCK = 'http://127.0.0.1:8762';
/* mock 用 'Bearer good-key' 校验，随便填会被 401 挡住 */
const useModel = m => settings.save({ linkMode: 'direct', chat: { ...settings.get().chat, baseUrl: MOCK, model: m, apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 } });

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  await storage.listBooks();
  await wait(400);

  const msgs = [{ role: 'user', content: '生成卡片' }];
  const hint = { cards: [{ question: 'q', answer: 'a', keyPoints: ['k'], excerpt: 'e' }] };

  /* ① 工具路径 */
  useModel('card-gen-mock');
  try {
    const r = await llmClient.chatJSON({ messages: msgs, schemaHint: hint });
    check('工具路径返回 data', !!r && !!r.data);
    check('工具路径 data.cards 是数组', Array.isArray(r?.data?.cards), typeof r?.data?.cards);
    check('工具路径 3 张卡', (r?.data?.cards || []).length === 3, (r?.data?.cards || []).length);
    check('工具路径卡片有 question', !!(r?.data?.cards?.[0]?.question));
    check('工具路径 raw 有值', typeof r?.raw === 'string' && r.raw.length > 0);
  } catch (e) { check('工具路径不抛错', false, e.message); }

  /* ② 回退路径 */
  useModel('card-gen-fallback');
  try {
    const r = await llmClient.chatJSON({ messages: msgs, schemaHint: hint });
    check('回退路径返回 data', !!r && !!r.data);
    check('回退路径拿到 cards', Array.isArray(r?.data?.cards) && r.data.cards.length > 0, JSON.stringify(r?.data)?.slice(0, 80));
  } catch (e) { check('回退路径不抛错', false, e.message); }

  /* ④ 解析失败：重试后抛 json 错误 */
  useModel('card-gen-bad');
  try {
    await llmClient.chatJSON({ messages: msgs, schemaHint: hint });
    check('坏响应应抛错', false, '没有抛');
  } catch (e) {
    check('坏响应抛 LLMError', e instanceof LLMError, e?.name);
    check('坏响应 kind=json', e?.kind === 'json', e?.kind);
  }

  /* ⑤ generateCardsForChapter 归一化（需要书打开，这里只验证无书时的错误分支） */
  try {
    await generateCardsForChapter({ bookId: 'x', chapterIndex: 0, bookTitle: 'T', chapterTitle: 'C' });
    check('无书时应抛错', false, '没有抛');
  } catch (e) {
    check('无书时抛 config 错误', e?.kind === 'config' || /书籍尚未打开/.test(e?.message || ''), e?.message?.slice(0, 40));
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
