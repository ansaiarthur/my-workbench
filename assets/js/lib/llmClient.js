/* 抽象层 ③：llmClient
   业务只调 llmClient.chat() / test()；不出现 fetch 目标地址、不碰 AbortController 之外的传输细节。
   默认走同源 /api/ai/* 转发（无 CORS / 混合内容问题）；linkMode=direct 时前端直连用户配置的端点。 */
import { settings } from './settings.js';

const token = () => document.querySelector('meta[name="wb-token"]')?.content || '';

export class LLMError extends Error {
  constructor(message, kind, detail) { super(message); this.kind = kind; this.detail = detail || ''; }
}
const ADVICE = {
  network: '请检查模型服务是否已启动、地址端口是否正确；本地 Ollama 需先运行 ollama serve，LM Studio 需在设置里开启 CORS 并启动本地服务器。',
  auth: '请检查 API Key 是否填写正确、是否过期或额度不足。',
  model: '请核对模型名；OpenAI 兼容端点的 Base URL 通常需要以 /v1 结尾。',
  tools_unsupported: '这个模型不支持工具调用，可在设置里关闭「联网搜索」，或换用支持 function calling 的模型。',
  other: '常见原因是余额不足、触发限流、模型名不被该账号支持或内容审核；可查看上游信息，稍后重试或换模型。'
};
export function friendlyError(err) {
  if (err instanceof LLMError) return `${err.message}\n${ADVICE[err.kind] || ''}`.trim();
  if (err?.name === 'AbortError') return '已中断本次回答。';
  return '网络请求失败，请稍后重试。';
}
function cfg() { const s = settings.get(); return { ...s, link: s.linkMode }; }
function join(base, suffix) { return String(base || '').replace(/\/+$/, '') + suffix; }

async function parseError(res) {
  let j = {};
  try { j = await res.json(); } catch { /* 上游返回了非 JSON */ }
  const detail = String(j.detail || j.error?.message || (typeof j.error === 'string' ? j.error : '') || j.message || '');
  let kind = j.kind || (res.status === 401 || res.status === 403 ? 'auth' : res.status === 404 ? 'model' : 'other');
  /* 直连模式没有服务端分类，这里自己识别「模型不支持 tools」 */
  /* 与 server.js 同一套判定：只认明确「不支持工具」的措辞，避免 400 的错误枚举里出现 tool 就误判 */
  if (kind === 'other' && res.status === 400 &&
      /(?:does not|doesn't|not)\s+support[^\n]{0,30}(?:tool|function)|(?:tool|function)[^\n]{0,30}(?:not supported|unsupported|not available|not enabled)|不支持(?:工具|函数|function)/i.test(detail)) {
    kind = 'tools_unsupported';
  }
  return new LLMError(detail || `HTTP ${res.status}`, kind, detail);
}
function headers(apiKey, extra = {}) {
  const h = { 'Content-Type': 'application/json', ...extra };
  if (apiKey) h.Authorization = 'Bearer ' + apiKey;
  return h;
}

/* SSE 逐块解析：正文边收边回调，同时累积流式 tool_calls。
   除正文外还识别两类自定义事件：wb_step（工具步骤）、wb_error（上游错误）。 */
async function readSSE(res, onDelta, onStep) {
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '';
  const calls = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split(/\r?\n\r?\n/);
    buf = parts.pop() || '';
    for (const part of parts) for (const line of part.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (!d || d === '[DONE]') continue;
      let j;
      try { j = JSON.parse(d); } catch { continue; }
      if (j.wb_step) { onStep?.(j.wb_step); continue; }
      if (j.wb_error) throw new LLMError(j.wb_error.message || '上游拒绝了请求', j.wb_error.kind || 'other', j.wb_error.message || '');
      const choice = j.choices?.[0] || {};
      const delta = choice.delta || {};
      const c = delta.content ?? choice.message?.content ?? '';
      if (c) { text += c; onDelta?.(c, text); }
      /* 流式工具调用：id/name 一般一次给全，arguments 是分片拼起来的 */
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const i = Number.isInteger(tc.index) ? tc.index : calls.length;
          const cur = calls[i] || (calls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } });
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.function.name = tc.function.name;
          if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
        }
      }
    }
  }
  return { text, toolCalls: calls.filter(x => x.function?.name) };
}

async function proxyPost(path, payload, signal) {
  const res = await fetch(path, {
    method: 'POST',
    headers: headers('', { 'X-WB-Token': token() }),
    body: JSON.stringify(payload), signal
  });
  if (!res.ok) throw await parseError(res);
  return res;
}

async function streamOnce({ messages, tools, onDelta, onStep, signal, temperature, maxTokens }) {
  const s = cfg(), c = s.chat;
  if (!c.baseUrl || !c.model) throw new LLMError('尚未配置对话模型', 'config');
  const usingTools = Array.isArray(tools) && tools.length > 0;
  let res;
  if (s.link === 'direct') {
    const payload = { model: c.model, messages, temperature: temperature ?? c.temperature, max_tokens: maxTokens ?? c.maxTokens, stream: true };
    if (usingTools) { payload.tools = tools; payload.tool_choice = 'auto'; }
    res = await fetch(join(c.baseUrl, '/chat/completions'), {
      method: 'POST', headers: headers(c.apiKey), body: JSON.stringify(payload), signal
    });
    if (!res.ok) throw await parseError(res);
  } else {
    const payload = {
      baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model, messages,
      temperature: temperature ?? c.temperature,
      maxTokens: maxTokens ?? c.maxTokens,
      stream: true
    };
    if (usingTools) { payload.tools = tools; payload.toolChoice = 'auto'; }
    res = await proxyPost('/api/ai/chat', payload, signal);
  }
  return readSSE(res, onDelta, onStep);
}

export const llmClient = {
  /* 流式对话：返回完整文本，onDelta 每收到一段回调一次 */
  async chat({ messages, onDelta, signal, temperature, maxTokens } = {}) {
    const r = await streamOnce({ messages, onDelta, signal, temperature, maxTokens });
    return r.text;
  },

  /* 流式对话 + 工具：返回 { text, toolCalls }，供业务层驱动 Agent 循环。
     tools 原样透传给上游；工具由页面执行（书页在 IndexedDB 里，服务端读不到）。 */
  async stream({ messages, tools, onDelta, onStep, signal } = {}) {
    return streamOnce({ messages, tools, onDelta, onStep, signal });
  },

  async test(target = 'chat') {
    const s = cfg(), c = s.chat;
    const res = await fetch('/api/ai/test', {
      method: 'POST', headers: headers('', { 'X-WB-Token': token() }),
      body: JSON.stringify({
        baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model,
        target: 'chat', apiStyle: c.apiStyle || 'openai'
      })
    });
    if (!res.ok) throw await parseError(res);
    return res.json();
  },

  linkLabel() { return cfg().link === 'direct' ? '直连' : '通过本地代理'; },
  isConfigured(kind = 'chat') {
    const c = cfg()[kind]; return !!(c?.baseUrl && c?.model);
  }
};
