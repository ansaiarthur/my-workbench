/* AI 请求上下文描述 / 隐私提示（阶段 7）
   ────────────────────────────────────────────────────────────────
   为什么单独一个纯函数模块：
     · UI 的上下文徽标必须与真实 payload 同源——同一份 buildChatContext() 既生成界面徽标，
       也生成 system prompt 里的「本轮上下文」段；
     · 纯函数，可以在 node 里直接单测（不依赖 DOM / state）。
   三种模式（任务书 7.1）：
     · chat    普通对话 —— 书名/作者/当前章节名/目录等元信息 + 用户问题 + 最近历史；
     · content 当前内容辅助 —— 额外带「选中段落」或「当前章节」正文（带 context 变量的技能）；
     · book    整本书检索 —— 未实现（没有跨章节检索 / 原文定位 / 来源展示）。
   所有文案必须与真实 payload 一致：`sendQuestion` 用同一个 ctx 生成 system 提示与 UI 徽标。 */

export const AI_PRIVACY_NOTE = '本地数据不会自动上传。发送 AI 请求时，本轮输入及主动选择的上下文将发送到你配置的模型服务。请根据实际使用的模型服务了解其数据处理政策。';

export const AI_MODE_LABELS = Object.freeze({
  chat: '普通对话',
  content: '当前内容辅助',
  book: '整本书检索'
});

/* 三种模式的说明（界面 details 里展示，也是单测的断言来源） */
export const AI_MODE_NOTES = Object.freeze({
  chat: '普通对话：只附带书名、作者、当前章节名与目录等元信息 + 你的问题；不含正文。模型可按需调用 read_chapter 读取某一章（每次最多 6000 字）。',
  content: '当前内容辅助：选中段落，或带 context 变量的技能所取的当前章节正文，会随本轮消息一起发送。',
  book: '整本书检索：尚未实现——没有跨章节检索、原文定位和来源展示，也不会把整本书发送给模型。'
});

/* 单次 read_chapter / context 变量取的正文上限（ai.js CHAPTER_LIMIT 同值） */
export const AI_CHAPTER_LIMIT = 6000;

/* 已知模型服务商（按 baseUrl 主机名识别；认不出就显示主机名，不猜） */
const PROVIDER_RULES = [
  [/(^|\.)deepseek\.com$/i, 'DeepSeek'],
  [/(^|\.)openai\.com$/i, 'OpenAI'],
  [/(^|\.)openrouter\.ai$/i, 'OpenRouter'],
  [/(^|\.)anthropic\.com$/i, 'Anthropic'],
  [/(^|\.)googleapis\.com$/i, 'Google'],
  [/(^|\.)moonshot\.cn$/i, 'Moonshot'],
  [/(^|\.)dashscope\.aliyuncs\.com$/i, '通义千问'],
  [/(^|\.)bigmodel\.cn$/i, '智谱'],
  [/(^|\.)siliconflow\.(cn|com)$/i, 'SiliconFlow'],
  [/(^|\.)minimaxi\.com$/i, 'MiniMax'],
  [/(^|\.)baichuan-inc\.com$/i, '百川']
];

/** 从 baseUrl 得到「模型服务商」的显示名。本地地址标为「本地模型」。 */
export function providerLabel(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '未配置模型服务';
  let host = '';
  try { host = new URL(raw).hostname.toLowerCase(); } catch { return '自定义端点'; }
  if (!host) return '自定义端点';
  if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]') return '本地模型';
  for (const [re, label] of PROVIDER_RULES) if (re.test(host)) return label;
  return host;
}

/** 模型信息：服务商 + 模型名 + 一行显示文案。 */
export function modelInfo(chat = {}) {
  const provider = providerLabel(chat && chat.baseUrl);
  const model = String((chat && chat.model) || '').trim() || '未填写';
  return { provider, model, label: `${provider} · ${model}` };
}

/**
 * 根据「本轮真正会发送的上下文」生成模式 + 徽标。
 * @param {{selection?: string, chapterChars?: number, webEnabled?: boolean}} input
 *   selection   —— 本轮实际附在用户消息里的选中段落（原文，不截断）
 *   chapterChars —— 本轮实际附带的当前章节正文长度（带 context 变量的技能；没有就 0）
 *   webEnabled  —— 本轮是否给模型提供了联网工具（web_search / web_fetch）
 * @returns {{mode:'chat'|'content', modeLabel:string, badges:Array<{key:string,text:string,detail:string}>,
 *            hasSelection:boolean, selectionChars:number, chapterChars:number, webEnabled:boolean}}
 */
export function buildChatContext({ selection = '', chapterChars = 0, webEnabled = false } = {}) {
  const sel = String(selection || '');
  const chap = Math.max(0, Math.floor(Number(chapterChars) || 0));
  const hasSelection = sel.length > 0;
  const hasChapter = chap > 0;
  const badges = [];

  if (hasSelection) {
    badges.push({
      key: 'selection', text: `选中段落 · ${sel.length} 字`,
      detail: '你选中的文字会原样随本轮用户消息发送给模型'
    });
  }
  if (hasChapter) {
    badges.push({
      key: 'chapter', text: `当前章节 · ${chap} 字`,
      detail: `当前章节正文（单次最多 ${AI_CHAPTER_LIMIT} 字）会随本轮用户消息发送给模型`
    });
  }
  /* 「仅书名/元信息」是任务书里的固定徽标名；有选段/章节时元信息仍会发送，改称「书名/元信息」 */
  badges.push(hasSelection || hasChapter
    ? { key: 'meta', text: '书名/元信息', detail: '书名、作者、当前章节名与序号、目录（最多 80 条）' }
    : { key: 'meta', text: '仅书名/元信息', detail: '书名、作者、当前章节名与序号、目录（最多 80 条）；不含正文' });
  badges.push({
    key: 'web',
    text: webEnabled ? '联网搜索：开' : '联网搜索：关',
    detail: webEnabled
      ? '已给模型提供 web_search / web_fetch 工具，模型可自行决定是否联网检索或抓取网页正文'
      : '本轮未给模型提供联网工具（不会联网搜索或抓取网页）'
  });

  const mode = hasSelection || hasChapter ? 'content' : 'chat';
  return {
    mode, modeLabel: AI_MODE_LABELS[mode], badges,
    hasSelection, selectionChars: sel.length, chapterChars: chap, webEnabled: !!webEnabled
  };
}

/**
 * 给 system prompt 用的「本轮上下文」段（与 UI 徽标来自同一份 ctx）。
 * 目的：让模型自己知道本轮实际收到了什么，不默认宣称已读整本书 / 做过整本书检索。
 */
export function contextPromptSection(ctx) {
  const c = ctx || buildChatContext();
  const out = ['【本轮上下文（程序按实际发送内容生成）】'];
  out.push('- 始终附带：书名、作者、当前章节名与序号、目录摘要（最多 80 条）等元信息。');
  if (c.hasSelection) out.push(`- 用户本轮选中的段落（${c.selectionChars} 字）已附在用户消息里。`);
  if (c.chapterChars > 0) out.push(`- 当前章节正文（${c.chapterChars} 字）已附在用户消息里。`);
  if (!c.hasSelection && !(c.chapterChars > 0)) out.push('- 本轮没有附带正文片段（仅元信息 + 你的问题 + 最近的历史消息）。');
  out.push(`- 联网搜索：${c.webEnabled ? '已开启（可用 web_search / web_fetch）' : '已关闭'}。`);
  out.push('- 你不具备「整本书检索」能力（没有跨章节检索、原文定位和来源展示）。不要声称已经阅读或检索了整本书；需要某章原文时用 read_chapter 按章读取（每次最多 6000 字）。');
  return out.join('\n');
}
