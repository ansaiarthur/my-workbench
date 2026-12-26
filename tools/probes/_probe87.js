/* 探针 87：阶段 7 —— AI 上下文徽标 / 隐私提示 / 三种模式
   ────────────────────────────────────────────────────────────────
   真实 Edge + 临时 server + mock-llm(8762)，从 mock 的 /__log 读真实 payload 做对照：
     A. AI 面板初始：模型服务商 + 模型名、隐私提示、仅书名/元信息徽标、联网关闭、三模式说明（整本书检索未实现）
     B. 普通对话：请求 system 带【本轮上下文】且不含章节正文；tools 只有 read_chapter；
        用户消息上的上下文徽标 = 仅书名/元信息 + 联网搜索：关 + 普通对话
     C. 选中段落：请求 user 消息带选段原文；徽标 = 选中段落 · N 字 + 当前内容辅助；发送后面板恢复
     D. 带 context 变量的技能：请求带当前章节正文；徽标 = 当前章节
     E. 联网开：请求 tools 含 web_search / web_fetch；面板徽标 = 联网搜索：开
     F. 划词浮条「问 AI」：带「选中段落」徽标 + 模型名 + 隐私提示 title
   依赖：node tools/mock-llm.js 8762 + 临时 MW_DATA_DIR server + cdp-run。 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { uid } from '../../assets/js/lib/ui.js';
import { ensureSkills, refreshAiContextPanel } from '../../assets/js/views/library/ai.js';
import { askAI } from '../../assets/js/views/library/reader/aiPane.js';
import { onDocMouseup, hideSel } from '../../assets/js/views/library/reader/annotations.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };
const j = v => JSON.stringify(v);

const panelText = () => document.getElementById('aiCtxPanel')?.textContent || '';
const lastUser = () => [...(state.chat || [])].reverse().find(m => m.role === 'user');
const lastAi = () => [...(state.chat || [])].reverse().find(m => m.role === 'ai');
const ctxOf = m => (m && m.context) || null;
const badgeText = ctx => ((ctx && ctx.badges) || []).map(b => b.text).join(' | ');
const logs = async () => await (await fetch('http://127.0.0.1:8762/__log')).json();
const sysOf = req => (req.messages || []).find(m => m.role === 'system')?.content || '';
const sysAllOf = req => (req.messages || []).filter(m => m.role === 'system').map(m => m.content || '').join('\n');
const userOf = req => [...(req.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
/* 只取「本轮上下文」徽标那一行，不要连 <details> 的三种模式说明一起算（说明里也有「选中段落」字样） */
const curBadges = () => document.querySelector('#aiCtxPanel .ai-ctx-current')?.textContent || '';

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

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    linkMode: 'proxy',
    chat: { baseUrl: 'http://127.0.0.1:8762/v1', model: 'mock-chat', apiKey: 'good-key', temperature: 0.3, maxTokens: 2048 },
    webSearch: { enabled: false, tavilyKey: '' }
  });
  mount(document.getElementById('app'));
  await wait(3500);

  const blob = await (await fetch('/demo-book.epub')).blob();
  const file = new File([blob], '阶段七测试书.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe87-demo', title: '阶段七测试书', author: '工作台示例', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2500);

  /* 取一段当前章节正文当「正文不应在普通对话里」的样本 */
  let chapterSample = '';
  for (const c of (state.view?.renderer?.getContents?.() || [])) {
    const t = String(c.doc?.body?.textContent || '').replace(/\s+/g, ' ').trim();
    if (t.length > 200) { chapterSample = t.slice(30, 90); break; }
  }
  check('chapter-sample-available', chapterSample.length >= 30, chapterSample.length);

  /* ══════════ A. 初始面板 ══════════ */
  check('A1-panel-exists', !!document.getElementById('aiCtxPanel'));
  check('A2-model-provider', panelText().includes('本地模型') && panelText().includes('mock-chat'), panelText().slice(0, 90));
  check('A3-privacy-note', panelText().includes('本地数据不会自动上传') && panelText().includes('数据处理政策'));
  check('A4-mode-default', curBadges().includes('普通对话'), curBadges());
  check('A5-badges-default', curBadges().includes('仅书名/元信息') && curBadges().includes('联网搜索：关'), curBadges());
  check('A6-book-search-not-implemented', panelText().includes('整本书检索') && panelText().includes('尚未实现'));
  const legend = document.querySelector('.ai-ctx-modes')?.textContent || '';
  check('A7-modes-legend', legend.includes('普通对话') && legend.includes('当前内容辅助') && legend.includes('整本书检索'), legend.slice(0, 80));
  check('A8-legend-honest', legend.includes('不会把整本书发送给模型') || legend.includes('尚未实现'), legend.slice(0, 120));

  /* ══════════ B. 普通对话 ══════════ */
  let n0 = (await logs()).length;
  await send('什么是注意力？');
  let lg = (await logs()).slice(n0);
  check('B0-request-logged', lg.length >= 1, lg.length);
  const reqB = lg[0] || {};
  const sysB = sysOf(reqB), userB = userOf(reqB);
  check('B1-sys-context-section', sysB.includes('【本轮上下文'));
  check('B2-no-chapter-body', !sysB.includes(chapterSample) && !userB.includes(chapterSample));
  check('B3-no-body-line', sysB.includes('本轮没有附带正文片段'));
  check('B4-tools-only-read-chapter', reqB.toolNames === 'read_chapter', reqB.toolNames);
  check('B5-ctx-chat', ctxOf(lastUser())?.mode === 'chat' && ctxOf(lastUser())?.modeLabel === '普通对话', j(ctxOf(lastUser())));
  check('B6-ctx-badges', badgeText(ctxOf(lastUser())).includes('仅书名/元信息') && badgeText(ctxOf(lastUser())).includes('联网搜索：关'), badgeText(ctxOf(lastUser())));
  const domCtx = document.querySelector('#chatList .ai-msg-ctx');
  check('B7-dom-badge', !!domCtx && domCtx.textContent.includes('仅书名/元信息') && domCtx.textContent.includes('普通对话'), domCtx?.textContent);
  check('B8-ai-mode-kept', (lastAi()?.mode || '').includes('内部知识') || (document.querySelector('#chatList .ai-note')?.textContent || '').includes('来源：'), lastAi()?.mode);

  /* ══════════ C. 选中段落 ══════════ */
  const sel = '注意力是一种有限的资源，需要被有意识地分配。';
  state.__pendingSelection = sel;
  refreshAiContextPanel();
  check('C1-panel-pending-selection', curBadges().includes('选中段落 · ') && curBadges().includes('当前内容辅助'), curBadges());
  n0 = (await logs()).length;
  await send('请解释一下这段话');
  lg = (await logs()).slice(n0);
  const reqC = lg[0] || {};
  check('C2-selection-in-user', userOf(reqC).includes(sel));
  check('C3-sys-selection-line', sysOf(reqC).includes(`用户本轮选中的段落（${sel.length} 字）`));
  check('C4-ctx-content', ctxOf(lastUser())?.mode === 'content' && ctxOf(lastUser())?.selectionChars === sel.length, j(ctxOf(lastUser())?.selectionChars));
  check('C5-badge-selection', badgeText(ctxOf(lastUser())).includes(`选中段落 · ${sel.length} 字`), badgeText(ctxOf(lastUser())));
  check('C6-dom-content-mode', [...document.querySelectorAll('#chatList .ai-msg-ctx')].some(x => x.textContent.includes('选中段落') && x.textContent.includes('当前内容辅助')));
  check('C7-panel-reset-after-send', !curBadges().includes('选中段落') && curBadges().includes('仅书名/元信息'), curBadges());

  /* ══════════ D. 带 context 变量的技能 → 当前章节 ══════════ */
  const skills = await ensureSkills();
  const mm = skills.find(s => s.id === 'mindmap');
  check('D0-mindmap-skill', !!mm);
  n0 = (await logs()).length;
  await askAI('请整理这一章', '', mm);
  await wait(300);
  lg = (await logs()).slice(n0);
  const reqD = lg[0] || {};
  check('D1-chapter-in-user', userOf(reqD).includes(chapterSample));
  check('D2-sys-chapter-line', sysAllOf(reqD).includes('当前章节正文（') && sysAllOf(reqD).includes('已附在用户消息里'));
  check('D3-ctx-chapter', (ctxOf(lastUser())?.chapterChars || 0) > 0 && ctxOf(lastUser())?.mode === 'content', j(ctxOf(lastUser())?.chapterChars));
  check('D4-badge-chapter', badgeText(ctxOf(lastUser())).includes('当前章节'), badgeText(ctxOf(lastUser())));
  check('D5-dom-chapter', [...document.querySelectorAll('#chatList .ai-msg-ctx')].some(x => x.textContent.includes('当前章节')));

  /* ══════════ E. 联网开关 ══════════ */
  settings.save({ webSearch: { enabled: true, tavilyKey: '' } });
  refreshAiContextPanel();
  check('E1-panel-web-on', curBadges().includes('联网搜索：开'), curBadges());
  n0 = (await logs()).length;
  await send('西游记作者是谁？');
  lg = (await logs()).slice(n0);
  const reqE = lg[0] || {};
  check('E2-tools-web', String(reqE.toolNames || '').includes('web_search') && String(reqE.toolNames || '').includes('web_fetch'), reqE.toolNames);
  check('E3-badge-web-on', badgeText(ctxOf(lastUser())).includes('联网搜索：开'), badgeText(ctxOf(lastUser())));
  settings.save({ webSearch: { enabled: false, tavilyKey: '' } });
  refreshAiContextPanel();
  check('E4-panel-web-off', curBadges().includes('联网搜索：关'), curBadges());

  /* ══════════ F. 划词浮条「问 AI」的上下文徽标 + 隐私提示 ══════════ */
  const fakeSel = '这段文字会被当作选中段落发送';
  const fakeDoc = {
    defaultView: {
      frameElement: null,
      getSelection: () => ({
        isCollapsed: false, rangeCount: 1, toString: () => fakeSel,
        getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 10, top: 10, width: 30, height: 12 }) })
      })
    }
  };
  onDocMouseup(fakeDoc, {});
  const selBar = document.getElementById('selBar');
  const sbText = selBar.textContent || '';
  check('F1-selbar-visible', selBar.hidden === false);
  check('F2-selbar-ctx', sbText.includes('选中段落') && sbText.includes('将发送') && sbText.includes('mock-chat'), sbText.slice(0, 120));
  const askBtn = selBar.querySelector('[data-act="ask-sel"]');
  check('F3-selbar-title-privacy', (askBtn?.title || '').includes('本地数据不会自动上传'), askBtn?.title);
  hideSel();
  check('F4-selbar-hidden', selBar.hidden === true);

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
