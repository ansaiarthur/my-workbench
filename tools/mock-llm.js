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

/* 卡片生成 mock：3 张字段齐全的卡，用于验证 cardGen 的解析与归一化 */
const CARD_DATA = {
  cards: [
    {
      question: '作者认为「把每月开支分成 4 份」是为了解决什么问题？',
      answer: '解决月初就把钱花光、后半月没钱用的问题：把当月日常开支均分成四份、每周只用一份，强迫支出节奏跟收入节奏对齐。',
      keyPoints: ['月初花光、后半月没钱', '分成 4 份', '每周用一份'],
      excerpt: '我们可以当工资发到手之后，立即把这个月用来支付日常开支的钱分成4份，每周分配一份。',
      cfiHint: 'epubcfi(/6/8!/4/2/2)'
    },
    {
      question: '为什么说「人性是不耐的」？作者用什么实验来说明？',
      answer: '因为人倾向立刻满足，难以为了更大的延迟回报而等待。作者用给小朋友分糖的实验说明：能忍住不吃糖的孩子最终多得一块，而多数孩子忍不住。',
      keyPoints: ['倾向即时满足', '延迟满足更划算', '分糖实验'],
      excerpt: '把糖放在桌子上，告诉一群小朋友，如果能不吃桌子上的糖，下午会再给一块。',
      cfiHint: ''
    },
    {
      question: '「好记性不如烂笔头」在理财上对应哪个习惯？',
      answer: '对应记账：把每一笔支出记下来，靠记录而不是记忆掌握钱的去向，才能发现可以省掉的部分。',
      keyPoints: ['记账', '不依赖记忆', '发现可省项'],
      excerpt: '好记性不如烂笔头，把花掉的每一笔钱记下来，月底才知道钱去哪了。',
      cfiHint: ''
    }
  ]
};
/* 回退路径用：模型不会调用工具时，正文里带一段 ```json 代码块，验证「代码块提取」这一级 */
const CARD_TEXT = '好的，以下是这一章的复习卡片：\n\n```json\n' + JSON.stringify(CARD_DATA, null, 2) + '\n```\n\n以上共 3 张。';
/* 无法解析的纯文本：验证重试两次后抛 LLMError('...不是有效 JSON', 'json') */
const BAD_TEXT = '抱歉，我无法按 JSON 格式输出。这一章主要讲了几个关于理财的好习惯，' +
  '比如把开支分成四份、坚持记账、以及不要为了面子花钱等等。如果你需要，我可以再详细讲讲其中的任意一个。';

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/__log')) {
    /* 探针页在 8761，读日志跨端口，必须给 CORS */
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(log));
  }
  /* 浏览器直连这个端口发 JSON POST 会先打 OPTIONS 预检；
     不处理预检，真正的 POST 根本发不出去（表现为 Failed to fetch） */
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400'
    });
    return res.end();
  }
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const json = (code, obj) => {
      /* 错误响应同样要带 CORS，否则浏览器只看到 Failed to fetch，
         看不到 400/401 的真实原因，排查会被误导 */
      res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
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
      /* 回退路径专用：带 tools 直接 400（模拟小模型不支持 function calling），
         去掉 tools 后正文里给 JSON 代码块 —— 这样 chatJSON 的「工具优先 → 回退」整条链路都能被验到 */
      if (payload.model === 'card-gen-fallback' && payload.tools) {
        return json(400, { error: { message: 'This model does not support tools' } });
      }
      /* 工具调用：stream:false 返回 JSON；stream:true 按 SSE 分片发（arguments 故意拆成两段，验证拼接） */
      const sendToolCall = (name, args) => {
        const call = { id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } };
        if (payload.stream === false) {
          return json(200, { id: 'mock', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call] } }] });
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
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
      /* 卡片生成：带 tools 时走 submit_json 工具路径（验证 chatJSON 的工具优先分支）；
         不带 tools 时正文里给一段 ```json 代码块（验证回退分支 + 代码块提取）。
         stream 两种模式都由下面的 sendToolCall / 文本分支分别覆盖。 */
      if (payload.model === 'card-gen-mock' && payload.tools) {
        return sendToolCall('submit_json', CARD_DATA);
      }
      /* card-gen-bad 故意无视 tools：既不调工具，正文也不是 JSON。
         这样工具路径与回退路径都会走到「提取失败 → 重试 → 抛错」，正是要验的场景。 */
      const answer = payload.model === 'slow-model' ? SLOW_ANSWER
        : payload.model === 'card-gen-mock' ? CARD_TEXT
        : payload.model === 'card-gen-fallback' ? CARD_TEXT
        : payload.model === 'card-gen-bad' ? BAD_TEXT
        : ANSWER;
      if (payload.stream === false) {
        return json(200, { id: 'mock', choices: [{ index: 0, message: { role: 'assistant', content: answer } }] });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        /* 流式响应也必须带 CORS：直连模式是浏览器直接打这个端口，
           少这个头会让 chatJSON 的流式请求整个被拦成 Failed to fetch */
        'Access-Control-Allow-Origin': '*'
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
