/* 本地 mock 模型服务：给步 7/8 验证用
   支持：401 / 404 / 成功 JSON（测试连接）、SSE 流式（对话，可中断）、请求日志 /__log
   用法：node tools/mock-llm.js [port]，默认 8762 */
const http = require('http');

const port = +process.argv[2] || 8762;
const okKey = 'Bearer good-key';
const log = [];

const ANSWER = '根据给出的片段 [1]，重读变难主要因为注意力分配方式变了。\n' +
  '第二点：读得越多预期越强，反而容易跳过细节 [2]。\n' +
  '第三：工具应当退到后面，让注意力留给文本 [3]。';
const SLOW_ANSWER = '这是一段用于验证「中断」的长回答。' + '慢速输出，逐字到达，方便在中途打断。'.repeat(6);

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/__log')) {
    /* 探针页在 8761，读日志跨端口，必须给 CORS */
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(log));
  }
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    let payload = {};
    try { payload = JSON.parse(body || '{}'); } catch {}

    if (req.url.includes('/chat/completions')) {
      if (req.headers.authorization !== okKey) return json(401, { error: { message: 'Incorrect API key provided' } });
      if (payload.model === 'missing-model') return json(404, { error: { message: 'The model does not exist' } });
      log.push({
        model: payload.model, stream: payload.stream !== false, hasTools: !!payload.tools,
        toolNames: (payload.tools || []).map(t => t.function?.name).join(','),
        roles: (payload.messages || []).map(m => m.role).join(','),
        messages: payload.messages || []
      });
      /* Agent 测试：第一次带 tools 且还没有 tool 结果时，返回一次 web_search 调用 */
      if (payload.model === 'no-tools' && payload.tools) {
        return json(400, { error: { message: 'This model does not support tools' } });
      }
      /* 工具调用：stream:false 返回 JSON；stream:true 按 SSE 分片发（arguments 故意拆成两段，验证拼接） */
      const sendToolCall = (name, args) => {
        const call = { id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } };
        if (payload.stream === false) {
          return json(200, { id: 'mock', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call] } }] });
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const argStr = call.function.arguments, cut = Math.ceil(argStr.length / 2);
        const frame = obj => res.write('data: ' + JSON.stringify(obj) + '\n\n');
        frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: argStr.slice(0, cut) } }] } }] });
        frame({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: argStr.slice(cut) } }] } }] });
        frame({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
        res.write('data: [DONE]\n\n');
        return res.end();
      };
      /* Agent 读章测试：第一次带 tools 时要求读指定章，拿到正文后再回答 */
      for (const [m, idx] of [['book-mock', 0], ['book-mock-2', 2]]) {
        if (payload.model === m && payload.tools) {
          const hasToolMsg = (payload.messages || []).some(x => x.role === 'tool');
          if (!hasToolMsg) return sendToolCall('read_chapter', { index: idx });
        }
      }
      if (payload.model === 'agent-mock' && payload.tools) {
        const hasToolMsg = (payload.messages || []).some(m => m.role === 'tool');
        if (!hasToolMsg) return sendToolCall('web_search', { query: '西游记 作者' });
      }
      /* 角色校验：模拟 MiniMax 这类严格服务商，role 不合法直接 400（错误文本里含 tool 枚举） */
      if (payload.model === 'strict-roles') {
        const allowed = new Set(['system', 'developer', 'user', 'assistant', 'tool']);
        const bad = (payload.messages || []).find(m => !allowed.has(m.role));
        if (bad) {
          return json(400, { error: {
            message: 'Failed to deserialize the JSON body into the target type: messages[2].role: unknown variant `' + bad.role + '`, expected one of `system`, `developer`, `user`, `assistant`, `tool`, `latest_reminder` at line 1 column 1652 (request_id: 60b8270f)',
            type: 'invalid_request_error'
          } });
        }
      }
      /* 固定复现「错误文本里含 tool 枚举」的 400，用来验证不会被误判成不支持工具 */
      if (payload.model === 'toolword-error') {
        return json(400, { error: {
          message: 'Failed to deserialize the JSON body into the target type: messages[2].role: unknown variant `ai`, expected one of `system`, `developer`, `user`, `assistant`, `tool`, `latest_reminder` at line 1 column 1652 (request_id: 60b8270f)',
          type: 'invalid_request_error'
        } });
      }
      /* 抓正文测试：先要求 web_fetch 一个真实网页 */
      if (payload.model === 'fetch-mock' && payload.tools) {
        const hasToolMsg = (payload.messages || []).some(m => m.role === 'tool');
        if (!hasToolMsg) return sendToolCall('web_fetch', { url: 'https://example.com' });
      }
      const answer = payload.model === 'slow-model' ? SLOW_ANSWER : ANSWER;
      if (payload.stream === false) {
        return json(200, { id: 'mock', choices: [{ index: 0, message: { role: 'assistant', content: answer } }] });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      const step = payload.model === 'slow-model' ? 400 : 110;
      let i = 0;
      console.log('sse start', payload.model, answer.length);
      const timer = setInterval(() => {
        if (i >= answer.length) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          return res.end();
        }
        const piece = answer.slice(i, i + 4);
        i += 4;
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
      }, step);
      res.on('close', () => clearInterval(timer));   // 注意：req 的 close 在请求体读完就触发，不能用来判断断开
      return;
    }
    if (req.url.includes('/embeddings')) {
      if (req.headers.authorization !== okKey) return json(401, { error: { message: 'Incorrect API key provided' } });
      if (req.url.includes('/api/embeddings')) return json(200, { embedding: Array.from({ length: 8 }, () => 0.1) });
      return json(200, { data: [{ embedding: Array.from({ length: 8 }, () => 0.1) }] });
    }
    json(404, { error: { message: 'not found' } });
  });
});
server.listen(port, '127.0.0.1', () => console.log('mock-llm on ' + port));
