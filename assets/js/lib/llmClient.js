/* 抽象层 ③：llmClient
   业务只调 llmClient.chat() / test()；不出现 fetch 目标地址、不碰 AbortController 之外的传输细节。
   默认走同源 /api/ai/* 转发（无 CORS / 混合内容问题）；linkMode=direct 时前端直连用户配置的端点。 */
/* 目前只有图书馆使用 LLM；等别的模块也要用时改成注入配置 */
import { librarySettings as settings } from '../views/library/settings.js';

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

/* ---------- 结构化输出（chatJSON） ---------- */
/* 所有「请给我一份 JSON」的场景共用一个提交工具，避免每个业务各定义一个工具名 */
const JSON_TOOL = 'submit_json';
/* 回退模式的补充指令。用 user 而不是 system：严格服务商（MiniMax 等）要求 system 只能出现在开头，
   末尾再插一条 system 会被 400 拒绝 */
const JSON_ONLY = '只输出 JSON，不要任何解释、不要 Markdown 代码块、不要前后缀文字。';

function parseWhole(s) {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  if (!t) return undefined;
  try {
    const v = JSON.parse(t);
    /* 只认对象/数组：字符串、数字、null 当结构化结果没有意义，同样算解析失败 */
    return v && typeof v === 'object' ? v : undefined;
  } catch { return undefined; }
}

/* 三级提取：① 整段就是 JSON ② ```json 代码块 ③ 第一个 { 到最后一个 }。
   返回解析后的对象，失败返回 undefined。导出是为了能用 node 直接跑单测，不必起服务。 */
export function extractJSON(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return undefined;
  const whole = parseWhole(s);
  if (whole !== undefined) return whole;
  /* ② 代码块：语言标记可有可无（```json / ```JSON / ```） */
  const fence = s.match(/```[a-zA-Z]*\s*\n?([\s\S]*?)```/);
  if (fence) {
    const v = parseWhole(fence[1]);
    if (v !== undefined) return v;
  }
  /* ③ 首个 { 到最后一个 }：容忍模型在 JSON 前后写解释文字。
     同时兼顾顶层是数组的情况（部分小模型直接输出 [{...}]）：按「哪个括号先出现」决定，
     否则 [{...}] 会被当成内层对象截出来，数组外壳丢掉。 */
  const candidates = [];
  const bo = s.indexOf('{'), bc = s.lastIndexOf('}');
  if (bo >= 0 && bc > bo) candidates.push([bo, bc]);
  const ao = s.indexOf('['), ac = s.lastIndexOf(']');
  if (ao >= 0 && ac > ao) candidates.push([ao, ac]);
  candidates.sort((x, y) => x[0] - y[0]);
  for (const [open, close] of candidates) {
    const v = parseWhole(s.slice(open, close + 1));
    if (v !== undefined) return v;
  }
  return undefined;
}

/* schemaHint 是「期望长什么样」的普通描述对象，不一定是严格 JSON Schema。
   严格服务商会校验 parameters 合法性，把 { cards: [{question: '...'}] } 原样塞进去会被 400 拒绝，
   所以这里按值类型转成合法 Schema；已经像 Schema 的（带 type/properties/required）原样透传。 */
function hintToSchema(v, depth = 0) {
  if (Array.isArray(v)) {
    return { type: 'array', items: v.length && depth < 4 ? hintToSchema(v[0], depth + 1) : { type: 'object' } };
  }
  if (v && typeof v === 'object') {
    const properties = {}, required = [];
    for (const k of Object.keys(v)) { properties[k] = hintToSchema(v[k], depth + 1); required.push(k); }
    return { type: 'object', properties, required };
  }
  if (typeof v === 'number') return { type: 'number' };
  if (typeof v === 'boolean') return { type: 'boolean' };
  return v ? { type: 'string', description: String(v) } : { type: 'string' };
}
function looksLikeSchema(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v.type === 'object' || !!v.properties || !!v.required);
}
function jsonTool(schemaHint) {
  const hint = schemaHint && typeof schemaHint === 'object' && !Array.isArray(schemaHint)
    ? schemaHint : { result: '结构化结果' };
  return {
    type: 'function',
    function: {
      name: JSON_TOOL,
      description: '提交结构化结果。只调用一次，把所有字段完整放进 arguments，不要在正文里重复输出。',
      parameters: looksLikeSchema(hint) ? hint : hintToSchema(hint)
    }
  };
}
/* 取工具调用里的 JSON 文本：优先 submit_json，模型换名字时退而取第一个 */
function toolArguments(r) {
  const calls = Array.isArray(r?.toolCalls) ? r.toolCalls : [];
  if (!calls.length) return null;
  const hit = calls.find(c => c.function?.name === JSON_TOOL) || calls[0];
  return hit?.function?.arguments || '';
}
/* 回退模式的 messages：末尾追加一条「只输出 JSON」，并附上期望结构帮助小模型对齐 */
function withJSONOnly(messages, schemaHint) {
  const shape = schemaHint && typeof schemaHint === 'object'
    ? '\n期望的结构（字段含义照抄，值自己生成）：\n' + JSON.stringify(schemaHint, null, 2).slice(0, 1200)
    : '';
  return [...messages, { role: 'user', content: JSON_ONLY + shape }];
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

  /* 结构化输出：优先让模型通过 submit_json 工具提交（字段完整、无需猜格式），
     模型不支持工具时自动退回「纯提示词 + 文本提取」。
     失败重试一次：小模型偶尔会把 JSON 写坏，再试一次通常就好了；两次都失败才抛错。
     返回 { data, raw }：raw 保留原始文本，出问题时给用户看，方便判断是模型不会还是格式跑偏。 */
  async chatJSON({ messages, schemaHint, signal, temperature } = {}) {
    const msgs = Array.isArray(messages) ? messages : [];
    if (!msgs.length) throw new LLMError('缺少对话消息', 'json');
    const tools = [jsonTool(schemaHint)];
    /* 第一次先试工具路径；一旦确认模型不支持工具，后续重试直接用回退模式，不必再撞一次 400 */
    let useTools = true;
    let lastRaw = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      let text = '', args = null;
      if (useTools) {
        try {
          const r = await streamOnce({ messages: msgs, tools, signal, temperature });
          text = r.text || '';
          args = toolArguments(r);
        } catch (e) {
          /* 只有「明确不支持工具」才回退；网络/鉴权/模型名错误原样上抛，否则用户会看到莫名其妙的 JSON 报错 */
          if (e instanceof LLMError && e.kind === 'tools_unsupported') useTools = false;
          else throw e;
        }
      }
      if (!useTools) {
        const r = await streamOnce({ messages: withJSONOnly(msgs, schemaHint), signal, temperature });
        text = r.text || '';
      }
      lastRaw = args || text;
      /* 工具路径优先解析 arguments；模型只把 JSON 写在正文里（没调用工具）时，正文提取同样能救回来 */
      const fromArgs = args ? parseWhole(args) : undefined;
      if (fromArgs !== undefined) return { data: fromArgs, raw: args };
      const fromText = extractJSON(text);
      if (fromText !== undefined) return { data: fromText, raw: text };
    }
    throw new LLMError('模型返回的内容不是有效 JSON', 'json', String(lastRaw || '').slice(0, 500));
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
