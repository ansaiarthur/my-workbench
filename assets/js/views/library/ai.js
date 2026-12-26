/* AI 对话、技能模板、RAG 上下文组装、模块内设置 */
import { storage } from '../../lib/storage.js';
import { librarySettings as settings } from './settings.js';
import { llmClient, LLMError, friendlyError } from '../../lib/llmClient.js';
import { $, esc, toast, modal, closeModal, setModalFoot, fmtTime, uid, confirmBox } from '../../lib/ui.js';
import { backupProvider } from '../../lib/backupProvider.js';
import { state, bus, data, currentBookTitle } from './state.js';
import {
  AI_PRIVACY_NOTE, AI_MODE_LABELS, AI_MODE_NOTES, AI_CHAPTER_LIMIT,
  buildChatContext, contextPromptSection, modelInfo
} from '../../lib/aiContext.js';
import { normalizeLadder, clampDailyGoal } from './study/recallSchedule.js';

/* 默认只有两个技能：阅读向导（系统提示词）+ 生成思维导图（可启用/关闭）。
   旧版内置的 6 个预设会在 ensureSkills 里清理，用户自建技能保留。 */
const MINDMAP_SYSTEM = `# 生成思维导图标准流程
将内容转换为可视化思维导图的完整指南。
## 执行步骤
1. **获取内容** - 获取相关内容（当前章节 / 选段 / 用户问题）
2. **整理结构** - 将内容整理成 Markdown 层级结构
3. **输出结构** - 按下方 Markdown 格式规范输出
## Markdown 格式规范
- 使用标题（#, ##, ###）和列表（-）表示层级关系
- 标题级别 # 表示层级深度，列表项 - 表示同级节点
- 示例：
# 中心主题
## 一级分支
### 二级分支
- 要点1
- 要点2
## 设计原则
- **简洁清晰**：避免过深嵌套（建议不超过4层）
- **重点突出**：每个节点内容简短有力，突出关键概念
- **层次分明**：合理使用标题和列表表示层级关系
## 约束条件
- 思维导图节点不超过 4 层
- 每个节点内容简短（建议不超过 15 字）
- 优先使用名词和动词，避免冗长描述
## 使用示例
**用户请求**：用思维导图总结这一章
**工作流程**：
1. 获取章节内容
2. 提取关键概念和层级关系
3. 构建 Markdown 结构
## 适用场景
- 章节结构梳理
- 知识点总结
- 概念关系图
- 对话内容归纳`;

export const PRESET_SKILLS = [
  {
    id: 'mindmap', name: '生成思维导图', icon: '图', desc: '把章节/选段整理成 Markdown 层级结构（可关闭）',
    system: MINDMAP_SYSTEM, user: '请用思维导图结构整理「{{chapter}}」的内容，遵循系统提示中的格式与约束。\n\n书籍片段：\n{{context}}\n\n用户补充：{{question}}',
    enabled: true, defaultForSelection: false
  }
];
const LEGACY_PRESETS = ['guide', 'sum', 'concept', 'relation', 'translate', 'cards', 'critical'];
/* 迁移：补齐两个默认技能；清掉旧版内置预设（用户自建技能保留）；enabled 缺省视为启用 */
export async function ensureSkills() {
  let list = await storage.listSkills();
  let changed = false;
  for (const s of list) {
    if (s.builtin && LEGACY_PRESETS.includes(s.id)) { await storage.deleteSkill(s.id); changed = true; }
  }
  if (changed) list = await storage.listSkills();
  for (const preset of PRESET_SKILLS) {
    if (!list.some(s => s.id === preset.id)) {
      await storage.putSkill({ ...preset, builtin: true });
      changed = true;
    }
  }
  if (changed) list = await storage.listSkills();
  return list;
}
export function renderTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] == null ? '' : String(vars[k]));
}

/* ---------- Agent 工具（页面侧执行） ---------- */
/* 工具必须在浏览器里执行：章节正文在 IndexedDB 的 EPUB 里，服务端读不到。 */

const CHAPTER_LIMIT = AI_CHAPTER_LIMIT;   // 单次读章上限，避免把整本大书塞进上下文（与 aiContext 同源）
const MAX_ROUNDS = 4;

/* 目录 href → 章节 index，用于 read_chapter 的编号和结果标题 */
function tocIndex() {
  const book = state.view?.book;
  const map = new Map();
  const walk = items => {
    for (const it of items || []) {
      const idx = it?.href ? book?.resolveHref?.(it.href)?.index : null;
      if (Number.isInteger(idx) && idx >= 0 && !map.has(idx)) map.set(idx, it.label || `第 ${idx + 1} 章`);
      walk(it?.subitems);
    }
  };
  walk(book?.toc);
  return map;
}

/* 给模型的目录：只列有 href 的条目，限 80 条，避免长目录吃掉上下文 */
function tocBrief(limit = 80) {
  const secs = state.view?.book?.sections || [];
  if (!secs.length) return '';
  const rows = [...tocIndex().entries()].sort((x, y) => x[0] - y[0]).slice(0, limit)
    .map(([i, label]) => `${i}. ${label}`);
  if (!rows.length) return `全书共 ${secs.length} 个章节文件，index 范围 0-${secs.length - 1}`;
  const tail = secs.length > rows.length ? `\n（以上为前 ${rows.length} 条，全书共 ${secs.length} 个章节文件）` : '';
  return rows.join('\n') + tail;
}

const TOOL_READ_CHAPTER = {
  type: 'function',
  function: {
    name: 'read_chapter',
    description: '读取本书某一章的正文。需要章节内容、总结、前后文、原文依据时使用；编号见系统提示里的目录（index 从 0 开始）。',
    parameters: {
      type: 'object',
      properties: { index: { type: 'integer', description: '章节序号，0 开始，与目录里的编号一致' } },
      required: ['index']
    }
  }
};

const TOOL_WEB_SEARCH = {
  type: 'function',
  function: {
    name: 'web_search',
    description: '搜索互联网。只在你的知识可能过期或不足时使用：新闻、价格、版本、政策、人物近况、具体数据，或需要核实的事。可用不同关键词多次搜索。',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: '搜索关键词，尽量具体' } },
      required: ['query']
    }
  }
};

const TOOL_WEB_FETCH = {
  type: 'function',
  function: {
    name: 'web_fetch',
    description: '抓取一个网页的正文。只在 web_search 返回的链接需要细读时使用；必须用搜索结果里出现的完整 URL，不要自己拼或猜地址。',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: '完整的 http/https 链接（来自搜索结果）' } },
      required: ['url']
    }
  }
};

/* 读章节：当前章优先复用已渲染的文档，其他章按需解析，读完不常驻 */
async function readChapterTool(args = {}) {
  const secs = state.view?.book?.sections || [];
  if (!secs.length) return { error: '书籍尚未打开' };
  let i = Number(args.index);
  if (!Number.isInteger(i)) i = state.sectionIndex || 0;
  i = Math.max(0, Math.min(secs.length - 1, i));
  let text = '';
  try {
    const live = (state.view?.renderer?.getContents?.() || []).find(c => c.index === i);
    if (live?.doc?.body) text = live.doc.body.textContent || '';
  } catch { /* 渲染器可能尚未就绪，走下面的解析 */ }
  if (!text) {
    try {
      const doc = await secs[i].createDocument();
      text = doc.body?.textContent || '';
    } catch (e) {
      return { error: '读取失败：' + (e?.message || e) };
    }
  }
  text = text.replace(/\s+/g, ' ').trim();
  return {
    index: i,
    title: tocIndex().get(i) || `第 ${i + 1} 章`,
    total: secs.length,
    chars: text.length,
    truncated: text.length > CHAPTER_LIMIT,
    text: text.slice(0, CHAPTER_LIMIT)
  };
}

/* 联网搜索：走本机 /api/web/search（Bing 免 Key / Tavily 可填 Key），只发搜索词 */
async function webSearchTool(args = {}) {
  const q = String(args.query || '').trim();
  if (!q) return { ok: false, error: '缺少搜索关键词' };
  try {
    const r = await fetch('/api/web/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WB-Token': document.querySelector('meta[name="wb-token"]')?.content || ''
      },
      body: JSON.stringify({ q, count: 5, tavilyKey: settings.get().webSearch?.tavilyKey || '' })
    });
    if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
    return await r.json();
  } catch (e) { return { ok: false, error: e.message }; }
}

/* 抓网页正文：走本机 /api/web/fetch（服务端会拒绝内网地址、限制 2MB / 12000 字） */
async function webFetchTool(args = {}) {
  const url = String(args.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: '需要完整的 http/https 链接' };
  try {
    const r = await fetch('/api/web/fetch', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WB-Token': document.querySelector('meta[name="wb-token"]')?.content || ''
      },
      body: JSON.stringify({ url, limit: 12000 })
    });
    if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
    return await r.json();
  } catch (e) { return { ok: false, error: e.message }; }
}

async function execTool(name, args) {
  if (name === 'read_chapter') return readChapterTool(args);
  if (name === 'web_search') return webSearchTool(args);
  if (name === 'web_fetch') return webFetchTool(args);
  return { error: '未知工具：' + name };
}

/* Agent 循环：带 tools 流式请求 → 模型边输出边决定调工具 → 执行并以 role:"tool" 回填 → 再问。
   最多 MAX_ROUNDS 轮；轮数用尽再去掉 tools 收尾，保证一定有答案。
   正文按轮累积到 acc，避免后一轮把前一轮的前言覆盖掉。 */
async function runAgent({ messages, tools, onDelta, onStep, signal, maxRounds = MAX_ROUNDS }) {
  const msgs = [...messages];
  const used = [];
  let acc = '';
  const emit = (chunk) => { if (!chunk) return; acc += chunk; onDelta?.(chunk, acc); };
  for (let round = 0; round < maxRounds; round++) {
    const { text, toolCalls } = await llmClient.stream({ messages: msgs, tools, onDelta: emit, onStep, signal });
    if (!toolCalls.length) return { text: acc, used };
    msgs.push({ role: 'assistant', content: text || '', tool_calls: toolCalls });
    for (const tc of toolCalls) {
      const name = tc.function?.name || '';
      let args = {};
      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { /* 坏 JSON 按空参处理，让工具回错误 */ }
      onStep?.({ type: 'tool-start', name, args });
      const result = await execTool(name, args);
      used.push(name);
      onStep?.({ type: 'tool-done', name, args, result });
      msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result).slice(0, 12000) });
    }
  }
  await llmClient.chat({ messages: msgs, onDelta: emit, signal });
  return { text: acc, used };
}

/* ---------- 组装并发送一次提问 ---------- */
/* 历史消息：askAI 已把当前问题推进 state.chat，这里排除最后一条 user（当前问题由 userText 重新拼装） */
function historyForChat() {
  const list = (state.chat || [])
    .filter(m => (m.role === 'user' || m.role === 'ai') && String(m.content || '').trim());
  if (list.length && list[list.length - 1].role === 'user') list.pop();
  /* 本地会话把回答存成 role:'ai'，但 OpenAI 兼容接口只认 assistant —— 直接透传会被上游 400 拒绝 */
  return list.slice(-8).map(m => ({ role: m.role === 'ai' ? 'assistant' : 'user', content: String(m.content).slice(0, 1200) }));
}

export async function sendQuestion({ question, selection, skill, onDelta, onStep, onMeta }) {
  const s = settings.get();
  if (!llmClient.isConfigured('chat')) {
    throw new LLMError('还没有配置对话模型。请在「设置」里填写 Base URL 与模型名后重试，其余阅读功能不受影响。', 'config');
  }
  /* 每次提问都允许模型自己读章节；联网（搜索 + 抓正文）由设置里的开关决定。
     模型不支持工具调用时（400 含 tool/function）退回一次普通对话。 */
  const webEnabled = !!s.webSearch?.enabled;
  const toc = tocBrief();
  const toolLines = ['- read_chapter(index)：读取本书任意章节的正文（编号见下方目录）']
    .concat(webEnabled ? [
      '- web_search(query)：搜索互联网',
      '- web_fetch(url)：抓取搜索结果里某个链接的正文'
    ] : []);
  /* 阶段 7：本轮上下文（与 UI 徽标、system 提示同一份 ctx）——先取章节正文再拼 sys */
  const needCtx = !!(skill && String(skill.user || '').includes('{{context}}'));
  const context = needCtx ? await chapterText() : '';
  const ctx = buildChatContext({ selection: selection || '', chapterChars: context.length, webEnabled });
  const sys = `【当前阅读图书元信息】
书名：《${currentBookTitle()}》
作者：${state.book?.author || '未知'}
当前章节：${state.chapter || '未知'}（index ${state.sectionIndex ?? 0}）
${toc ? `\n【目录】\n${toc}\n` : ''}
${contextPromptSection(ctx)}

你是用户的 AI 助手，正在陪读这本书。可用工具：
${toolLines.join('\n')}

【回答依据：三层来源，按这个顺序】
1. 你自己的知识（训练时学到的）：常识、概念、推理，能答就直接答，不要为了显得严谨每次都检索。
2. 本轮用户消息里实际附带的上下文（见上方【本轮上下文】）：问「这段/这章/这本书」时以它为准；需要更多原文用 read_chapter。与外部信息冲突时说明差异，不要用外部知识覆盖原文。
3. 工具检索：只在你的记忆可能过期或不足时才用——涉及时效性信息（新闻、价格、版本、政策、人物近况）、具体数据、或你确实拿不准的事实时，先 web_search；需要细读某条结果再 web_fetch 它的链接${webEnabled ? '' : '（联网已关闭，本轮只能靠你自己的知识和书中原文）'}。

检索后仍不确定、结果不相关或抓取失败，就明确说「没查到可靠信息」或「可能已过期」，不要编造。引用外部信息时附上来源链接。

回答用中文，条理清晰、直接有用。`;

  const vars = {
    selection: selection || '', chapter: state.chapter || '当前章节',
    book_title: currentBookTitle(), context, question: question || ''
  };
  const userText = skill
    ? renderTemplate(skill.user, vars)
    : (selection ? `请结合这段选文回答：\n「${selection}」\n\n问题：${question || '请解释这段内容'}` : question);
  const messages = [
    { role: 'system', content: skill ? renderTemplate(skill.system, vars) : sys },
    ...(skill ? [{ role: 'system', content: sys }] : []),
    ...historyForChat(),
    { role: 'user', content: userText }
  ];
  const tools = [TOOL_READ_CHAPTER, ...(webEnabled ? [TOOL_WEB_SEARCH, TOOL_WEB_FETCH] : [])];
  state.abort = new AbortController();
  onMeta?.({ citations: [], mode: webEnabled ? 'Agent（可读章节 + 联网）' : 'Agent（可读章节）', count: 0, agent: true, context: ctx });
  try {
    const r = await runAgent({ messages, tools, onDelta, onStep, signal: state.abort.signal });
    return { text: r.text, citations: [], mode: sourceLabel(r.used), context: ctx };
  } catch (e) {
    if (e?.kind !== 'tools_unsupported') throw e;
    onMeta?.({ citations: [], mode: '直接回答（模型不支持工具）', count: 0, agent: false, toolsUnsupported: true, context: ctx });
    const text = await llmClient.chat({
      messages, onDelta, signal: state.abort.signal,
      temperature: s.chat.temperature, maxTokens: s.chat.maxTokens
    });
    return { text, citations: [], mode: '内部知识', context: ctx };
  }
}

/* 回答实际用到的信息层：内部知识始终参与，工具按使用情况追加 */
function sourceLabel(used) {
  const names = new Set(used);
  const parts = ['内部知识'];
  if (names.has('read_chapter')) parts.push('书中原文');
  if (names.has('web_search')) parts.push('联网检索');
  if (names.has('web_fetch')) parts.push('网页正文');
  return parts.join(' + ');
}

/* 供带 {{context}} 的技能使用：取当前章节正文（限长），不是检索 */
async function chapterText() {
  const r = await readChapterTool({ index: state.sectionIndex ?? 0 });
  return r?.text || '';
}

/* ---------- 会话 ---------- */
export async function saveCurrentSession() {
  if (!state.sessionId) state.sessionId = uid();
  const book = await data.book(state.bookId);
  await data.saveSession({
    id: state.sessionId, bookId: state.bookId,
    name: (state.chat.find(m => m.role === 'user')?.content || '新对话').slice(0, 20),
    messages: state.chat, createdAt: Date.now(), updatedAt: Date.now()
  });
  return book;
}
export async function loadSession(id) {
  const list = await data.sessions(state.bookId);
  const s = list.find(x => x.id === id);
  if (s) { state.sessionId = s.id; state.chat = s.messages || []; }
}
export async function newSession() { await saveCurrentSession(); state.sessionId = null; state.chat = []; }

/* ---------- AI 面板渲染 ---------- */

/* 阶段 7：本轮上下文徽标 / 隐私提示。
   `pendingChatContext` 用与 sendQuestion 同一个 buildChatContext（选段 / 联网状态实时读），
   所以面板上的「本轮上下文」就是下一次请求真正会带上的内容。 */
function pendingChatContext() {
  const s = settings.get();
  return buildChatContext({
    selection: state.__pendingSelection || '',
    chapterChars: 0,
    webEnabled: !!s.webSearch?.enabled
  });
}

function contextBadgesHTML(ctx, extraClass = '') {
  if (!ctx || !Array.isArray(ctx.badges)) return '';
  return `<div class="ai-ctx-badges ${extraClass}">${ctx.badges.map(b =>
    `<span class="ai-ctx-badge${b.key === 'web' && ctx.webEnabled ? ' on' : ''}" title="${esc(b.detail || '')}">${esc(b.text || '')}</span>`
  ).join('')}<span class="ai-ctx-mode">${esc(ctx.modeLabel || '')}</span></div>`;
}

function aiContextInnerHTML() {
  const s = settings.get();
  const mi = modelInfo(s.chat);
  return `
    <div class="ai-ctx-top">
      <span class="ai-ctx-model" title="Base URL：${esc(s.chat.baseUrl || '未填写')}">模型：<b>${esc(mi.label)}</b></span>
    </div>
    ${contextBadgesHTML(pendingChatContext(), 'ai-ctx-current')}
    <div class="ai-ctx-privacy">${esc(AI_PRIVACY_NOTE)}</div>
    <details class="ai-ctx-modes">
      <summary>三种模式：${esc(AI_MODE_LABELS.chat)} · ${esc(AI_MODE_LABELS.content)} · ${esc(AI_MODE_LABELS.book)}（未实现）</summary>
      <p>${esc(AI_MODE_NOTES.chat)}</p>
      <p>${esc(AI_MODE_NOTES.content)}</p>
      <p>${esc(AI_MODE_NOTES.book)}</p>
      <p>另外：最近 8 条历史消息（每条截断至 1200 字）也会随请求发送。</p>
    </details>`;
}

export function aiContextPanelHTML() {
  return `<div class="ai-ctx-panel" id="aiCtxPanel">${aiContextInnerHTML()}</div>`;
}

export function refreshAiContextPanel() {
  const el = $('#aiCtxPanel');
  if (el) el.innerHTML = aiContextInnerHTML();
}

export function aiPaneHTML() {
  const ready = llmClient.isConfigured('chat');
  const link = llmClient.linkLabel();
  if (!ready) return `<div class="guide">
      <div class="empty-ill">AI</div>
      <div class="big">还没有配置对话模型</div>
      阅读、标注、搜索、统计都可以照常用。<br>要启用 AI，请到模块顶部的「设置」里填写 Base URL 与模型名。
      <div class="linkline">当前链路：<b>${esc(link)}</b></div>
    </div>`;
  const sessions = state.__sessions || [];
  return `
    <div style="display:flex;flex-direction:column;height:100%;min-height:0">
    <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px">
      <select id="sessionPick" class="inp" style="flex:1;font-size:12px;padding:5px 7px">
        <option value="">当前会话</option>
        ${sessions.map(s => `<option value="${esc(s.id)}" ${s.id === state.sessionId ? 'selected' : ''}>${esc(s.name || '新对话')}</option>`).join('')}
      </select>
      <button class="btn sm" data-act="session-new" title="新建会话">＋</button>
      <button class="btn sm" data-act="session-del" title="删除会话">删</button>
      <button class="btn sm" data-act="session-rename" title="重命名会话">名</button>
    </div>
    <div class="linkline" style="margin:0 0 8px">当前链路：<b>${esc(link)}</b></div>
    ${aiContextPanelHTML()}
    <div class="chat-list" id="chatList" style="flex:1;min-height:0;overflow-y:auto;padding-right:2px"></div>
    <div class="chat-quick" id="skillQuick"></div>
    <div class="chat-input" style="padding:8px 0 0;border-top:none">
      <textarea id="chatText" placeholder="问点什么… 选中正文可直接就选段提问"></textarea>
    </div>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button class="btn primary sm" data-act="chat-send" id="sendBtn" style="flex:0 0 62px;white-space:nowrap">发送</button>
      <button class="btn sm" data-act="chat-stop" id="stopBtn" hidden>中断</button>
      <button class="btn sm" data-act="chat-clear">清空</button>
    </div>
    </div>`;
}
export function renderChat() {
  const list = $('#chatList'); if (!list) return;
  list.innerHTML = state.chat.map(m => {
    if (m.role === 'notice') return `<div class="msg ai" style="background:transparent;color:var(--text-3);font-size:11.5px;border:1px dashed var(--border)">${esc(m.content)}</div>`;
    /* 用户消息按纯文本；AI 回答按 Markdown（模型天然输出 ## / ** / 表格） */
    const html = m.role === 'user'
      ? esc(m.content || '').replace(/\n/g, '<br>')
      : mdToHtml(m.content || '');
    return `<div class="msg ${m.role === 'user' ? 'user' : 'ai'}">${html}
      ${m.role === 'user' && m.context ? contextBadgesHTML(m.context, 'ai-msg-ctx') : ''}
      ${m.role === 'ai' && m.content ? `<div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn sm" data-act="answer-note" data-i="${m.__i ?? ''}">存为笔记</button>
        <button class="btn sm" data-act="answer-excerpt">存为摘录</button>
        <button class="btn sm" data-act="answer-practice">转为理解练习</button>
        <button class="btn sm" data-act="answer-material">保存为学习素材</button></div>` : ''}
      ${m.role === 'ai' && (m.mode || m.citations?.length) ? `<div class="ai-note">${m.citations?.length ? `依据 ${m.citations.length} 段 · ` : ''}来源：${esc(m.mode || '内部知识')}</div>` : ''}
    </div>`;
  }).join('');
  list.scrollTop = list.scrollHeight;
}
/* 零依赖 Markdown 渲染：标题 / 粗体斜体 / 列表 / 表格 / 引用 / 代码 / 链接 / 引用编号。
   先转义再套标签，链接只放行 http(s)，避免模型输出带 HTML/JS 时被注入。 */
function mdInline(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\[(\d+)\]/g, '<span class="cite-link" data-act="cite" data-n="$1">[$1]</span>');
}

function mdToHtml(src) {
  const codes = [];
  let text = String(src || '').replace(/```[\w-]*\n?([\s\S]*?)```/g, (m, code) => {
    codes.push(`<pre class="md-code"><code>${esc(code.replace(/\n$/, ''))}</code></pre>`);
    return `\n@@CODE${codes.length - 1}@@\n`;
  });
  const lines = esc(text).split(/\r?\n/);
  const out = [];
  let i = 0;
  const isBlockStart = l => /^\s*(#{1,6}\s|&gt;|[-*+]\s|\d+[.)]\s|\|)/.test(l) || /^\s*(-{3,}|\*{3,})\s*$/.test(l);
  const cellsOf = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(x => x.trim());

  while (i < lines.length) {
    const line = lines[i], t = line.trim();
    if (!t) { i++; continue; }
    const cm = t.match(/^@@CODE(\d+)@@$/);
    if (cm) { out.push(codes[+cm[1]]); i++; continue; }

    /* 表格：当前行以 | 开头，下一行是 |---| 分隔行 */
    if (t.startsWith('|') && i + 1 < lines.length &&
        /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cellsOf(line);
      const aligns = cellsOf(lines[i + 1]).map(a => a.startsWith(':') && a.endsWith(':') ? 'center' : a.endsWith(':') ? 'right' : '');
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(cellsOf(lines[i])); i++; }
      out.push(`<div class="md-table"><table><thead><tr>${
        head.map((h, k) => `<th${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${mdInline(h)}</th>`).join('')
      }</tr></thead><tbody>${
        rows.map(r => `<tr>${head.map((_, k) => `<td${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${mdInline(r[k] || '')}</td>`).join('')}</tr>`).join('')
      }</tbody></table></div>`);
      continue;
    }

    /* 标题：## 映射到 h4（气泡里 h1/h2 太大） */
    const hm = t.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      const lv = Math.min(6, hm[1].length + 2);
      out.push(`<h${lv}>${mdInline(hm[2])}</h${lv}>`);
      i++; continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { out.push('<hr>'); i++; continue; }

    /* 引用 */
    if (t.startsWith('&gt;')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('&gt;')) {
        buf.push(lines[i].trim().replace(/^&gt;\s?/, '')); i++;
      }
      out.push(`<blockquote>${buf.map(mdInline).join('<br>')}</blockquote>`);
      continue;
    }

    /* 列表 */
    if (/^[-*+]\s+/.test(t) || /^\d+[.)]\s+/.test(t)) {
      const ordered = /^\d+[.)]\s+/.test(t);
      const items = [];
      while (i < lines.length) {
        const l = lines[i].trim();
        const m = ordered ? l.match(/^\d+[.)]\s+(.*)$/) : l.match(/^[-*+]\s+(.*)$/);
        if (!m) break;
        items.push(`<li>${mdInline(m[1])}</li>`); i++;
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }

    /* 段落：吃到空行或下一个块 */
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !/^@@CODE\d+@@$/.test(lines[i].trim())) {
      buf.push(lines[i]); i++;
    }
    out.push(`<p>${buf.map(mdInline).join('<br>')}</p>`);
  }
  return out.join('');
}

export async function refreshSessions() {
  state.__sessions = (await data.sessions(state.bookId)).sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function renderSkillQuick() {
  const box = $('#skillQuick'); if (!box) return;
  const skills = await ensureSkills();
  const usable = skills.filter(s => s.enabled !== false);
  box.innerHTML = usable.map(s => `<span class="chip" data-act="skill-run" data-id="${esc(s.id)}" title="${esc(s.desc)}">${esc(s.icon || '·')} ${esc(s.name)}</span>`).join('');
}

/* 存为笔记 / 摘录 */
export async function saveAnswer(kind, text) {
  const all = await data.annotations(state.bookId);
  await data.saveAnnotation({
    id: uid(), bookId: state.bookId, kind, color: 'b',
    cfi: state.lastCfi || '', chapter: state.chapter || 'AI 回答',
    text: String(text || '').slice(0, 800), note: '', createdAt: Date.now()
  });
  toast(kind === 'excerpt' ? '已存入摘录' : '已存为笔记', 'ok');
  bus.emit('annotations-changed');
}

/* 阶段 1：把 AI 回答保存为「学习素材」——仅收藏，不创建待复习卡片。
   存 annotations（kind='material'，复用已有存储 / 备份 / 删除链路）；
   sourceKind 明确标「AI 延伸讨论」，不冒充书籍原文（需求 3.3）。 */
export async function saveLearningMaterial(msg) {
  const text = String(msg?.content || '').trim();
  if (!text) return null;
  const rec = {
    id: uid(), bookId: state.bookId, kind: 'material', color: 'b',
    cfi: state.lastCfi || '', chapter: state.chapter || 'AI 回答',
    text: text.slice(0, 2000), note: '', createdAt: Date.now(),
    sourceKind: 'ai', sourceLabel: 'AI 延伸讨论',
    source: { bookId: state.bookId, bookTitle: currentBookTitle(), chapter: state.chapter || '' }
  };
  await data.saveAnnotation(rec);
  toast('已保存为学习素材（AI 延伸讨论）', 'ok');
  bus.emit('annotations-changed');
  return rec;
}

/* ---------- 技能管理视图 ---------- */
/* 变量参考面板：技能数 ≥3 时作为右侧栏，<3 时作为列表下方说明区。
   五个变量与 renderTemplate / 阅读器注入的键一一对应，不要只改这里。 */
const SKILL_VARS = [
  ['selection', '当前选中的文本'],
  ['chapter', '当前章节标题'],
  ['book_title', '当前书名'],
  ['context', '当前章节正文（最多 6000 字，不是检索结果）'],
  ['question', '用户的补充提问']
];
function skillVarsHTML() {
  return `
    <div class="sk-vars-head">
      <span class="sk-vars-title">变量参考</span>
      <span class="sk-vars-tag">运行时自动替换</span>
    </div>
    <p class="sk-vars-desc">在 System Prompt / User Prompt 模板里直接写变量名，执行时会替换成当前阅读上下文。</p>
    <div class="sk-var-list">${SKILL_VARS.map(([k, d]) => `
      <div class="sk-var"><code>{{${k}}}</code><span>${d}</span></div>`).join('')}</div>`;
}
export async function mountSkills(root) {
  const skills = await ensureSkills();
  const hasAside = skills.length >= 3;
  const vars = skillVarsHTML();
  root.innerHTML = `
    <div class="sk-page">
      <div class="sk-head">
        <div class="sk-head-main">
          <h2 class="sk-title">AI 技能</h2>
          <p class="sk-sub">提示词模板：把常用问法保存为技能，阅读时一键调用；配置随图书馆备份导出。</p>
        </div>
        <button class="btn primary" data-act="skill-add">新建技能</button>
      </div>
      <div class="sk-layout${hasAside ? '' : ' sk-layout--single'}">
        <div class="sk-list">${skills.length ? skills.map(s => `
          <div class="skill-card" data-act="skill-edit" data-id="${esc(s.id)}">
            <span class="skill-icon" aria-hidden="true">${esc(s.icon || '·')}</span>
            <div class="skill-main">
              <div class="skill-title-row">
                <span class="sn">${esc(s.name)}</span>
                ${s.defaultForSelection ? '<span class="pill on sk-flag">选段默认</span>' : ''}
              </div>
              <div class="sd">${esc(s.desc || '未填写描述')}</div>
            </div>
            <span class="pill ${s.enabled === false ? 'sk-switch-off' : 'on'} sk-switch" data-act="skill-toggle" data-id="${esc(s.id)}" title="点击启用 / 关闭" role="switch" aria-checked="${s.enabled === false ? 'false' : 'true'}">${s.enabled === false ? '已关闭' : '启用'}</span>
          </div>`).join('') : '<div class="empty">还没有技能，点右上角「新建技能」创建第一个。</div>'}</div>
        ${hasAside ? `<aside class="sk-vars">${vars}</aside>` : `<section class="sk-vars sk-vars--below">${vars}</section>`}
      </div>
    </div>`;
  root.onclick = async e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act;
    if (act === 'skill-add' || act === 'skill-edit') {
      if (act === 'skill-edit' && e.target.closest('[data-act="skill-toggle"]')) return;   // 点开关不打开编辑
      skillDialog(act === 'skill-add' ? null : skills.find(s => s.id === el.dataset.id));
    }
    if (act === 'skill-toggle') {
      const s = skills.find(x => x.id === el.dataset.id); if (!s) return;
      s.enabled = s.enabled === false;
      await storage.putSkill(s);
      toast(`「${s.name}」已${s.enabled ? '启用' : '关闭'}`, 'ok');
      await mountSkills(root); bus.emit('skills-changed');
    }
  };
}
function skillDialog(skill) {
  const body = modal(skill ? '编辑技能' : '新建技能', `
    <div class="row2">
      <label class="field"><span>名称</span><input id="skName" value="${esc(skill?.name || '')}"></label>
      <label class="field"><span>图标（单个字符）</span><input id="skIcon" value="${esc(skill?.icon || '·')}"></label>
    </div>
    <label class="field"><span>描述</span><input id="skDesc" value="${esc(skill?.desc || '')}"></label>
    <label class="field"><span>System Prompt</span><textarea id="skSys" rows="3">${esc(skill?.system || '')}</textarea></label>
    <label class="field"><span>User Prompt 模板</span><textarea id="skUser" rows="5">${esc(skill?.user || '')}</textarea></label>
    <label class="field"><span><input type="checkbox" id="skEnabled" ${skill?.enabled === false ? '' : 'checked'} style="width:auto"> 启用这个技能（关闭后不出现在快捷栏）</span></label>
    <label class="field"><span><input type="checkbox" id="skDefault" ${skill?.defaultForSelection ? 'checked' : ''} style="width:auto"> 选中文本时默认显示</span></label>`,
    `${skill && !skill.builtin ? '<button class="btn sm danger" data-act="skill-delete">删除</button>' : ''}
     <button class="btn sm" data-act="close-modal">取消</button><button class="btn primary sm" data-act="skill-save">保存</button>`);
  body.closest('.modal-mask').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'skill-save') {
      const rec = {
        id: skill?.id || uid(), name: $('#skName').value.trim() || '未命名技能',
        icon: $('#skIcon').value.trim() || '·', desc: $('#skDesc').value.trim(),
        system: $('#skSys').value, user: $('#skUser').value,
        enabled: $('#skEnabled').checked,
        defaultForSelection: $('#skDefault').checked, builtin: !!skill?.builtin
      };
      await storage.putSkill(rec); closeModal(); toast('技能已保存', 'ok'); bus.emit('skills-changed');
    } else if (act === 'skill-delete' && skill) {
      await storage.deleteSkill(skill.id); closeModal(); toast('已删除'); bus.emit('skills-changed');
    }
  });
}

/* ---------- 设置视图 ---------- */
const PRESETS = {
  ollama: { chat: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' } },
  lmstudio: { chat: { baseUrl: 'http://localhost:1234/v1', model: 'local-model' } },
  vllm: { chat: { baseUrl: 'http://localhost:8000/v1', model: 'Qwen/Qwen2.5-7B-Instruct' } },
  deepseek: { chat: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' } },
  openrouter: { chat: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' } }
};
export function mountSettings(root) {
  const s = settings.get();
  /* 阶段 4：每日重点复习量 / 间隔阶梯（可配置的初始策略） */
  const memRaw = (s.study && s.study.memory) || {};
  const memLadder = normalizeLadder(memRaw.ladder);
  const memGoal = clampDailyGoal(memRaw.dailyGoal);
  /* 每组设置统一「左标题/说明 + 右控件」两列；组间只用细分隔线，避免层层卡片。 */
  root.innerHTML = `
    <div class="set-page">
      <div class="set-head">
        <div class="set-head-main">
          <h2 class="set-title">设置</h2>
          <p class="set-sub">AI 模型 · 联网与工具权限 · 本地数据与隐私 · 数据备份与恢复 · 索引与性能；修改后自动保存。</p>
        </div>
      </div>
      <div class="set-sheet card">
        <!-- 阶段 8：设置按用途组织（任务书 8.5）。高频项在前，不常用的高级项折叠；配置项的实际作用不变。 -->
        <section class="set-group" id="setGroupAi">
          <div class="set-group-info">
            <h3 class="set-group-title">AI 模型</h3>
            <p class="set-group-desc">最常用：填 Base URL 与模型名即可开始。OpenAI 格式 /chat/completions 接口，兼容 Ollama、LM Studio、vLLM 与在线服务。</p>
          </div>
          <div class="set-group-body">
            <div class="set-group-tools"><button class="btn sm" data-act="test-chat">测试连接</button></div>
            <div class="set-fields set-fields--model">
              <label class="field"><span>Base URL</span><input id="chatUrl" value="${esc(s.chat.baseUrl)}" placeholder="http://localhost:11434/v1"></label>
              <label class="field"><span>模型名</span><input id="chatModel" value="${esc(s.chat.model)}" placeholder="qwen2.5:7b"></label>
            </div>
            <div class="set-fields set-fields--key">
              <label class="field"><span>API Key（只存本机）</span><input id="chatKey" type="password" value="${esc(s.chat.apiKey)}" placeholder="本地模型可留空"></label>
            </div>
            <div id="chatTestMsg" class="hint set-test-msg"></div>
            <details class="set-adv">
              <summary>高级：连接链路 / 一键预填端点 / 采样参数</summary>
              <div class="set-adv-body">
                <div class="set-link-row">
                  <div class="seg set-seg">
                    <button data-act="link" data-v="proxy" class="${s.linkMode === 'proxy' ? 'on' : ''}">本地代理（推荐）</button>
                    <button data-act="link" data-v="direct" class="${s.linkMode === 'direct' ? 'on' : ''}">直连</button>
                  </div>
                  <span class="pill on">当前：${esc(llmClient.linkLabel())}</span>
                </div>
                <p class="hint">默认经本地服务转发，不受 CORS 与混合内容影响；直连需模型服务端放行来源。</p>
                <div class="set-presets">
                  <span class="set-presets-label">一键预填端点</span>
                  <div class="set-presets-list">${Object.keys(PRESETS).map(k => `<button class="btn sm" data-act="preset" data-k="${k}">${({ ollama: 'Ollama', lmstudio: 'LM Studio', vllm: 'vLLM', deepseek: 'DeepSeek', openrouter: 'OpenRouter' })[k]}</button>`).join('')}</div>
                </div>
                <div class="set-fields set-fields--key">
                  <label class="field"><span>温度</span><input id="chatTemp" type="number" step="0.1" min="0" max="2" value="${s.chat.temperature}"></label>
                  <label class="field"><span>最大输出 token</span><input id="chatMax" type="number" min="128" max="32768" value="${s.chat.maxTokens}"></label>
                </div>
              </div>
            </details>
            <details class="set-adv">
              <summary>高级：章节理解引导（章节结束时一个问题）</summary>
              <div class="set-adv-body">
                <p class="hint">读完一章后，右侧「引导」面板会出现<b>一个</b>与本章内容相关的理解问题（一次只问一个，可跳过，不强制作答）。每次生成会调用一次模型。</p>
                <label class="set-check"><input type="checkbox" id="compEnabled" ${s.study?.trigger?.chapterEnd?.enabled !== false ? 'checked' : ''}><span>章节结束时显示理解引导</span></label>
                <p class="hint set-under-hint">关掉后不会自动出现；随时可以在「陪读」面板点「现在问我」手动开始多题陪读（保留）。</p>
              </div>
            </details>
          </div>
        </section>

        <section class="set-group" id="setGroupMemory">
          <div class="set-group-info">
            <h3 class="set-group-title">复习与记忆</h3>
            <p class="set-group-desc">主动回忆的每日重点量与间隔阶梯。间隔会按每次回忆表现动态调整，不是写死的日期。</p>
          </div>
          <div class="set-group-body">
            <div class="set-fields set-fields--memory">
              <label class="field"><span>每日重点复习量（1–20）</span><input id="memDailyGoal" type="number" min="1" max="20" step="1" value="${esc(String(memGoal))}"></label>
              <label class="field"><span>间隔阶梯（天，逗号分隔）</span><input id="memLadder" value="${esc(memLadder.join(', '))}"></label>
            </div>
            <p class="hint">默认 1 → 3 → 7 → 16 → 35 天。想不起回到第 1 天；想起一部分退一档；基本想起进一档；清楚解释 / 能举例迁移进两档（封顶）。超出每日重点的到期卡片留在后续队列，不会丢。</p>
            <p class="hint">你的回忆回答与 AI 评估只保存在本机。点「提交我的回忆」时，问题、参考答案和你的回答会发送到当前配置的模型服务；不点就不会发送。</p>
            <div class="set-btn-row">
              <button class="btn sm" data-act="clear-review-logs">删除全部复习记录…</button>
            </div>
          </div>
        </section>

        <section class="set-group" id="setGroupNet">
          <div class="set-group-info">
            <h3 class="set-group-title">联网与工具权限</h3>
            <p class="set-group-desc">联网搜索 / 网页抓取是否可用。开启后模型可自行决定搜什么、搜几次（最多 4 轮）。</p>
          </div>
          <div class="set-group-body">
            <label class="set-check"><input type="checkbox" id="webEnabled" ${s.webSearch?.enabled ? 'checked' : ''}><span>允许模型在回答时联网搜索</span></label>
            <div class="set-fields set-fields--search">
              <label class="field"><span>Tavily API Key（可选，留空用 Bing）</span><input id="webTavily" type="password" value="${esc(s.webSearch?.tavilyKey || '')}" placeholder="tvly-..."></label>
            </div>
            <p class="hint set-under-hint">默认 Bing 无需 Key；填写 Tavily Key 检索质量更好。搜索由本机服务转发，只发送搜索词。</p>
            <p class="hint set-under-hint">「可读章节」工具（read_chapter）始终可用：模型可按需读取某一章正文（每次 ≤6000 字），不是整本书检索。关闭联网只移除 web_search / web_fetch。</p>
          </div>
        </section>

        <section class="set-group" id="setGroupPrivacy">
          <div class="set-group-info">
            <h3 class="set-group-title">本地数据与隐私</h3>
            <p class="set-group-desc">本地优先存储；只有你发送 AI 请求时，本轮上下文才离开本机。</p>
          </div>
          <div class="set-group-body">
            <div class="set-note">
              <p>本地数据不会自动上传。发送 AI 请求时，本轮输入及主动选择的上下文将发送到你配置的模型服务。请根据实际使用的模型服务了解其数据处理政策。</p>
              <p>每次提问的「本轮上下文」徽标会写明实际附带的内容：仅书名/元信息、选中段落、当前章节；是否联网也以徽标为准。API Key 只保存在本机设置里（浏览器本地存储与本地 data/settings），不写入服务端日志。</p>
            </div>
          </div>
        </section>

        <!-- P0-3：备份从全局侧栏下沉到图书馆自己的设置里。
             只备份图书馆的数据，不包含随手记等其它模块。 -->
        <section class="set-group" id="setGroupBackup">
          <div class="set-group-info">
            <h3 class="set-group-title">数据备份与恢复</h3>
            <p class="set-group-desc">只备份<b>图书馆模块</b>自己的数据：书籍文件、标注、书签、会话、技能模板、阅读统计与图书馆设置。不包含随手记等其它模块。</p>
          </div>
          <div class="set-group-body">
            <div class="set-btn-row">
              <button class="btn primary sm" data-act="bk-export">导出图书馆备份</button>
              <button class="btn sm" data-act="bk-import">从备份恢复</button>
            </div>
            <label class="hint mt12" style="display:flex;gap:6px;align-items:center;cursor:pointer">
              <input type="checkbox" id="bkIncludeSecrets"> 备份中包含 API Key（默认不包含）
            </label>
            <div class="hint mt12" id="bkMsg">备份文件名格式：图书馆-v版本-年月日-时分.zip。默认导出会清空对话模型 API Key 与 Tavily Key；勾选后才写入备份文件（请勿把含密钥的备份分享给他人）。用不含密钥的备份恢复后，需要重新填写 API Key。</div>
          </div>
        </section>

        <section class="set-group" id="setGroupIndex">
          <div class="set-group-info">
            <h3 class="set-group-title">索引与性能</h3>
            <p class="set-group-desc">全文索引只用于本书库内的搜索，不参与 AI 提问。</p>
          </div>
          <div class="set-group-body">
            <div class="set-note">
              <p>导入时建立关键词索引（按书存于 data/library/index/），仅用于本书库内的全文搜索，不参与 AI 提问。</p>
              <p>索引在导入时建立、可重建；搜索只加载最近用到的 3 本书，避免一次把整个书库的索引读进内存。</p>
            </div>
          </div>
        </section>
      </div>
    </div>`;
  root.onclick = async e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const act = el.dataset.act;
    if (act === 'link') { settings.save({ linkMode: el.dataset.v }); toast(`已切换为「${llmClient.linkLabel()}」`, 'ok'); mountSettings(root); }
    if (act === 'preset') {
      const p = PRESETS[el.dataset.k];
      settings.save({ chat: { ...settings.get().chat, ...p.chat } });
      toast('已预填，请按实际情况核对模型名', 'ok'); mountSettings(root);
    }
    if (act === 'test-chat') {
      collectSettings();
      const target = 'chat';
      const msg = $('#chatTestMsg');
      msg.innerHTML = '<span class="spin"></span> 正在测试…';
      try {
        const r = await llmClient.test(target);
        /* 网络类错误带「fetch failed」这类底层字样，对用户是噪声；其余类别的上游原文有诊断价值 */
        const extra = r.detail && r.kind !== 'network' ? '（' + String(r.detail).slice(0, 80) + '）' : '';
        msg.textContent = r.ok ? `✓ ${r.message}` : `✗ ${r.message}${extra}`;
      } catch (err) { msg.textContent = '✗ ' + friendlyError(err); }
    }
    if (act === 'bk-export') {
      const msg = $('#bkMsg');
      msg.innerHTML = '<span class="spin"></span> 正在打包…';
      try {
        const includeSecrets = !!document.getElementById('bkIncludeSecrets')?.checked;
        const r = await backupProvider.export({ includeSecrets });
        msg.textContent = `已导出 ${r.books} 本书 · ${r.fileName}${includeSecrets ? '（含 API Key）' : '（不含 API Key）'}`;
        toast('图书馆备份已下载', 'ok');
      } catch (err) { msg.textContent = '导出失败：' + (err && err.message ? err.message : err); }
    }
    if (act === 'bk-import') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.zip,.json';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        const msg = $('#bkMsg');
        /* 阶段 8：恢复是覆盖式替换（storage.importAll），重要操作先确认并说明影响 */
        const yes = await confirmBox('从备份恢复图书馆？',
          '将用备份里的数据替换当前图书馆数据（书籍、标注、书签、会话、技能、卡片、统计与设置）。此操作不可撤销，建议先导出当前备份。');
        if (!yes) { msg.textContent = '已取消恢复'; return; }
        msg.textContent = '正在恢复…';
        try {
          const r = await backupProvider.import(inp.files[0]);
          toast(`已恢复 ${r.books} 本书，刷新后生效`, 'ok');
          setTimeout(() => location.reload(), 800);
        } catch (err) { msg.textContent = '恢复失败：' + (err && err.message ? err.message : err); }
      };
      inp.click();
    }
    if (act === 'clear-review-logs') {
      try {
        const logs = await storage.listReviewLogs();
        if (!logs.length) { toast('还没有复习记录', 'warn'); return; }
        const yes = await confirmBox('删除全部复习记录？',
          `将删除 ${logs.length} 条复习记录（包括你写下的回忆回答、自评和 AI 评估）。卡片与间隔进度不受影响；此操作不可撤销。`);
        if (!yes) return;
        for (const l of logs) await storage.deleteReviewLog(l.id);
        toast(`已删除 ${logs.length} 条复习记录`, 'ok');
      } catch (e) { toast('删除失败：' + (e && e.message ? e.message : e), 'warn'); }
    }
  };
  root.onchange = () => {
    collectSettings();
    /* 把清洗后的配置回填到输入框（非法阶梯会回退默认值，用户能立刻看到） */
    const m = settings.get().study?.memory || {};
    const lg = document.getElementById('memLadder');
    if (lg) lg.value = normalizeLadder(m.ladder).join(', ');
    const dg = document.getElementById('memDailyGoal');
    if (dg) dg.value = String(clampDailyGoal(m.dailyGoal));
  };
}
function collectSettings() {
  const g = id => document.getElementById(id);
  if (!g('chatUrl')) return;
  const cur = settings.get();
  const hasMem = !!(g('memDailyGoal') || g('memLadder'));
  settings.save({
    chat: { baseUrl: g('chatUrl').value.trim(), model: g('chatModel').value.trim(), apiKey: g('chatKey').value, temperature: +g('chatTemp').value || 0.3, maxTokens: +g('chatMax').value || 2048 },
    webSearch: { enabled: g('webEnabled').checked, tavilyKey: g('webTavily').value.trim() },
    /* 陪读开关：只在控件存在时覆盖，避免没渲染这段的页面把已有配置冲成 undefined */
    ...((g('compEnabled') || hasMem) ? {
      study: {
        ...(cur.study || {}),
        ...(g('compEnabled') ? {
          trigger: {
            ...(cur.study?.trigger || {}),
            chapterEnd: {
              ...(cur.study?.trigger?.chapterEnd || {}),
              enabled: g('compEnabled').checked
            }
          }
        } : {}),
        ...(hasMem ? {
          memory: {
            ...(cur.study?.memory || {}),
            ...(g('memDailyGoal') ? { dailyGoal: clampDailyGoal(g('memDailyGoal').value) } : {}),
            ...(g('memLadder') ? { ladder: normalizeLadder(g('memLadder').value) } : {})
          }
        } : {})
      }
    } : {})
  });
}
