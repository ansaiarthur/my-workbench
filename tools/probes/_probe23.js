/* 探针 23：技能（步 9）—— 默认两个技能/旧版迁移/启用开关/变量替换/自定义 CRUD
   用 tools/cdp-run.js 在真实时间下运行 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { ensureSkills } from '../../assets/js/views/library/ai.js';
import { settings } from '../../assets/js/lib/settings.js';
import { storage } from '../../assets/js/lib/storage.js';
import { uid } from '../../assets/js/lib/ui.js';

const out = [];
const toasts = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function waitStream(max = 20000) {
  const t0 = Date.now();
  /* 点击后 askAI 还要 await ensureSkills()，流不会立刻开始；先等它开跑再等结束 */
  while (!state.streaming && Date.now() - t0 < 3000) await wait(100);
  while (state.streaming && Date.now() - t0 < max) await wait(150);
  await wait(400);
}
async function findCard(text, tries = 12) {
  for (let i = 0; i < tries; i++) {
    const c = [...document.querySelectorAll('.skill-card')].find(x => x.textContent.includes(text));
    if (c) return c;
    await wait(300);
  }
  return null;
}
const lastLog = async () => { const lg = await (await fetch('http://127.0.0.1:8762/__log')).json(); return lg[lg.length - 1]; };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('toast')) toasts.push(n.textContent); })
    .observe(document.getElementById('toastWrap'), { childList: true });
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    embed: { enabled: false }
  });

  /* 0. 预置旧版技能 + 一个自定义技能，验证迁移 */
  await storage.putSkill({ id: 'sum', name: '总结本章', icon: '≡', desc: '旧版', system: 'x', user: '{{context}}', builtin: true });
  await storage.putSkill({ id: 'mine-old', name: '我的旧自定义', icon: '·', desc: '', system: 'x', user: '{{question}}', builtin: false });

  mount(document.getElementById('app'));
  await wait(3500);
  document.querySelector('#libTabs [data-tab="skills"]').click();
  await wait(1500);
  const cards = [...document.querySelectorAll('.skill-card')].map(c => c.textContent.replace(/\s+/g, ' ').trim());
  log('skills=' + cards.length + ':' + cards.map(c => c.split(' ')[0] + (c.includes('已关闭') ? '(off)' : '')).join(','));

  /* 1. 自定义技能：新建（含全部变量） */
  document.querySelector('[data-act="skill-add"]').click();
  await wait(700);
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('skName', '变量测试'); set('skIcon', '测'); set('skDesc', '验证变量替换');
  set('skSys', '你是测试助手'); set('skUser', '书名={{book_title}}|章={{chapter}}|问题={{question}}|选段={{selection}}|上下文={{context}}');
  document.querySelector('[data-act="skill-save"]').click();
  await wait(900);
  log('created=' + (await storage.listSkills()).some(s => s.name === '变量测试'));

  /* 2. 编辑（改名） */
  const card = await findCard('变量测试');
  card?.click();
  await wait(700);
  set('skName', '变量测试B');
  document.querySelector('[data-act="skill-save"]').click();
  await wait(800);
  log('edited=' + (await storage.listSkills()).some(s => s.name === '变量测试B'));

  /* 3. 删除自定义（删的是变量测试B），再建一个用于后续跑技能 */
  const card2 = await findCard('变量测试B');
  card2?.click();
  await wait(700);
  document.querySelector('[data-act="skill-delete"]')?.click();
  await wait(800);
  log('deleted=' + !(await storage.listSkills()).some(s => s.name.includes('变量测试')));

  /* 4. 思维导图开关 */
  (await findCard('生成思维导图'))?.querySelector('[data-act="skill-toggle"]')?.click();
  await wait(800);
  const mm = (await storage.listSkills()).find(s => s.id === 'mindmap');
  log('toggleOff=' + (mm?.enabled === false) + ' pill=' + (document.querySelector('[data-act="skill-toggle"][data-id="mindmap"]')?.textContent.includes('已关闭') || false));
  document.querySelector(`[data-act="skill-toggle"][data-id="mindmap"]`)?.click();
  await wait(800);
  log('toggleOn=' + ((await storage.listSkills()).find(s => s.id === 'mindmap')?.enabled !== false));

  /* 5. 打开阅读器：chips 数量与内容 */
  const all = await storage.listSkills();
  log('enabledSkills=' + all.filter(s => s.enabled !== false).length);
  const res1 = await (async () => {
    const blob = await (await fetch('/assets/_long-book.epub')).blob();
    const file = new File([blob], '长章测试书.epub', { type: 'application/epub+zip' });
    const rec = {
      id: uid(), hash: 'test-long', title: '长章测试书', author: '测试', publisher: '', published: '', language: 'zh-CN', isbn: '',
      cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
      progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: true
    };
    await data.saveBook(rec);
    await enterReader(document.getElementById('app'), rec.id);
    await wait(2800);
    const chunks = Array.from({ length: 8 }, (_, i) => {
      const text = `阅读长文本时第 ${i + 1} 块：注意力会随时间衰减，重读变难。`;
      const tk = (() => { const s = text.replace(/[\s\p{P}\p{S}]+/gu, ''); const set = new Set(); for (let i = 0; i < s.length; i++) { set.add(s[i]); if (i + 1 < s.length) set.add(s.slice(i, i + 2)); } return Array.from(set).slice(0, 160); })();
      return { index: i, bookId: rec.id, chapter: '第一章 长章', chapterIndex: 0, href: state.view?.book?.sections?.[0]?.id || 'OEBPS/ch1.xhtml', cfi: '', text, tokens: tk, vector: null };
    });
    await storage.putChunks(rec.id, chunks);
    return rec;
  })();
  log('chips=' + document.querySelectorAll('#skillQuick .chip').length);

  /* 6. 空输入点技能应提示
     （阶段 1 起 guide 预设技能已移除 → 用仍存在的旧自定义技能 mine-old：user 模板只有 {{question}}，无 {{context}}） */
  document.querySelector('#skillQuick .chip[data-id="mine-old"]')?.click();
  await wait(600);
  log('emptyWarn=' + toasts.some(t => t.includes('先在输入框')));

  /* 7. 跑一个技能（带问题） */
  document.getElementById('chatText').value = '这一章讲了什么？';
  document.querySelector('#skillQuick .chip[data-id="mine-old"]')?.click();
  await waitStream();
  const g = await lastLog();
  log('skill sys0=' + (g.messages[0]?.content || '').slice(0, 10) + ' sysCount=' + g.messages.filter(m => m.role === 'system').length +
    ' userHasQ=' + (g.messages[g.messages.length - 1]?.content || '').includes('这一章讲了什么'));

  /* 8. 跑思维导图 */
  document.getElementById('chatText').value = '';
  const lgBefore = (await (await fetch('http://127.0.0.1:8762/__log')).json()).length;
  const mmChip = document.querySelector('#skillQuick .chip[data-id="mindmap"]');
  log('mmChip=' + !!mmChip + ' toastStream=' + toasts.some(t => t.includes('还在输出')));
  const beforeLen = state.chat.length;
  mmChip?.click();
  await wait(1200);
  log('chatGrew=' + (state.chat.length - beforeLen) + ' streaming=' + state.streaming + ' dbg=' + JSON.stringify(window.__skillDbg));
  await waitStream();
  const lgAll = await (await fetch('http://127.0.0.1:8762/__log')).json();
  log('reqCount=' + lgBefore + '->' + lgAll.length + ' lastUser=' + ((lgAll[lgAll.length - 1]?.messages || []).slice(-1)[0]?.content || '').slice(0, 14));
  const m = lgAll[lgAll.length - 1];
  const mu = m.messages[m.messages.length - 1]?.content || '';
  log('mind sys0=' + (m.messages[0]?.content || '').slice(0, 12) + ' userOK=' + (mu.includes('思维导图结构整理') && mu.includes('第一章 长章') && mu.includes('书籍片段')));

  /* 9. 变量替换：重建一个带变量的技能并运行 */
  await storage.putSkill({ id: 'vtest', name: '变量测试', icon: '测', desc: '', system: '你是测试助手', user: '书名={{book_title}}|章={{chapter}}|问题={{question}}|选段={{selection}}|上下文={{context}}', enabled: true, builtin: false, defaultForSelection: false });
  document.querySelector('#rightPane [data-act="tab"][data-tab="ai"]').click();
  await wait(1500);
  document.getElementById('chatText').value = '变量替换检查';
  document.querySelector('#skillQuick .chip[data-id="vtest"]')?.click();
  await waitStream();
  const v = await lastLog();
  const vu = v.messages[v.messages.length - 1]?.content || '';
  log('vars title=' + vu.includes('书名=长章测试书') + ' chapter=' + vu.includes('章=第一章 长章') +
    ' q=' + vu.includes('问题=变量替换检查') + ' ctx=' + vu.includes('上下文=[1]'));
} catch (e) {
  log('ERR=' + (e && e.message));
} finally {
  window.__probeDone = true;
}
