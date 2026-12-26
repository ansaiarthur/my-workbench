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
      cfiHint: 'epubcfi(/6/8!/4/2/2)',
      type: 'mechanism',
      concepts: ['支出节奏', '收入节奏'],
      example: '把一个月的时间预算也分成四份',
      counterfactual: '如果一次性把整月的钱都留在手里，会怎样？'
    },
    {
      question: '为什么说「人性是不耐的」？作者用什么实验来说明？',
      answer: '因为人倾向立刻满足，难以为了更大的延迟回报而等待。作者用给小朋友分糖的实验说明：能忍住不吃糖的孩子最终多得一块，而多数孩子忍不住。',
      keyPoints: ['倾向即时满足', '延迟满足更划算', '分糖实验'],
      excerpt: '把糖放在桌子上，告诉一群小朋友，如果能不吃桌子上的糖，下午会再给一块。',
      cfiHint: '',
      type: 'concept',
      concepts: ['延迟满足', '即时满足'],
      example: '熬夜刷手机 vs 早睡',
      counterfactual: '如果分糖实验改成当场就能吃，会怎样？'
    },
    {
      question: '「好记性不如烂笔头」在理财上对应哪个习惯？',
      answer: '对应记账：把每一笔支出记下来，靠记录而不是记忆掌握钱的去向，才能发现可以省掉的部分。',
      keyPoints: ['记账', '不依赖记忆', '发现可省项'],
      excerpt: '好记性不如烂笔头，把花掉的每一笔钱记下来，月底才知道钱去哪了。',
      cfiHint: '',
      type: 'application',
      concepts: ['记账', '消费追踪'],
      example: '用记账 App 记录一周开销',
      counterfactual: '如果只靠记忆不记账，会漏掉什么？'
    }
  ]
};
/* 阶段 3 的探针专用：三种类型各一张、问题不含数字词（不会被 splitNumericCards 过滤）。
   card-gen-mock 的 CARD_DATA 保持原样（probe 41 依赖它的 3 张原始返回）。 */
const CARD_TYPES_DATA = {
  cards: [
    {
      type: 'concept',
      question: '为什么说「人性是不耐的」？作者用什么实验来说明？',
      answer: '因为人倾向立刻满足，难以为了更大的延迟回报而等待。作者用给小朋友分糖的实验说明。',
      keyPoints: ['倾向即时满足', '延迟满足更划算', '分糖实验'],
      excerpt: '把糖放在桌子上，告诉一群小朋友，如果能不吃桌子上的糖，下午会再给一块。',
      concepts: ['延迟满足', '即时满足'], example: '熬夜刷手机 vs 早睡', counterfactual: '如果分糖实验改成当场就能吃，会怎样？'
    },
    {
      type: 'mechanism',
      question: '为什么把每月开支按周分批管理能避免月初就把钱花光？',
      answer: '因为按周分配强迫支出节奏跟收入节奏对齐，不会一开始就把整月的钱用完。',
      keyPoints: ['分批管理', '支出节奏对齐收入节奏'],
      excerpt: '每周分配一份，强迫自己的支出节奏跟收入节奏对齐。',
      concepts: ['支出节奏', '收入节奏'], example: '把一个月的时间预算也分批安排', counterfactual: '如果一次性把整月的钱都留在手里，会怎样？'
    },
    {
      type: 'application',
      question: '「好记性不如烂笔头」在理财上对应哪个习惯？',
      answer: '对应记账：把每一笔支出记下来，靠记录而不是记忆掌握钱的去向。',
      keyPoints: ['记账', '不依赖记忆', '发现可省项'],
      excerpt: '好记性不如烂笔头，把花掉的每一笔钱记下来，月底才知道钱去哪了。',
      concepts: ['记账', '消费追踪'], example: '用记账 App 记录一周开销', counterfactual: '如果只靠记忆不记账，会漏掉什么？'
    }
  ]
};
/* 回退路径用：模型不会调用工具时，正文里带一段 ```json 代码块，验证「代码块提取」这一级 */
const CARD_TEXT = '好的，以下是这一章的复习卡片：\n\n```json\n' + JSON.stringify(CARD_DATA, null, 2) + '\n```\n\n以上共 3 张。';
/* 无法解析的纯文本：验证重试两次后抛 LLMError('...不是有效 JSON', 'json') */
const BAD_TEXT = '抱歉，我无法按 JSON 格式输出。这一章主要讲了几个关于理财的好习惯，' +
  '比如把开支分成四份、坚持记账、以及不要为了面子花钱等等。如果你需要，我可以再详细讲讲其中的任意一个。';

/* 陪读提问 mock（契约 2.3 / 方案 A.1）：2-3 个问题，字段 question/focus/excerpt。
   刻意写成「不复述原文」的问法：因果、可迁移的例子各一道，方便人工核对 Prompt 有没有被忽略。
   excerpt 不写死：第三阶段B 要拿它去正文里逐字定位，写死的句子在任何测试书上都会匹配失败。
   改为从请求的【章节正文】里现摘真实句子，模拟真模型的正常行为（见下方 buildCompanionQuestions）。 */
const COMPANION_QUESTIONS = {
  questions: [
    {
      question: '作者为什么主张把每月开支均分成四份，而不是一次性留足整月的钱？',
      focus: '因果逻辑：支出节奏与收入节奏对齐',
      excerpt: '我们可以当工资发到手之后，立即把这个月用来支付日常开支的钱分成4份，每周分配一份。'
    },
    {
      question: '如果用这套方法管理时间，你会把「四份」对应成什么？为什么这么对应？',
      focus: '可迁移的例子：从预算节奏迁移到时间节奏',
      excerpt: '每周分配一份，强迫自己的支出节奏跟收入节奏对齐。'
    },
    {
      question: '「人性是不耐的」这个判断，能解释文中哪一个具体做法？',
      focus: '核心概念与现象的对应关系',
      excerpt: '把糖放在桌子上，告诉一群小朋友，如果能不吃桌子上的糖，下午会再给一块。'
    }
  ]
};
/* 从请求正文里现摘真实句子填进 excerpt。
   为什么必须这样：第三阶段B 要用 excerpt 去正文里逐字定位生成 CFI，
   写死的句子在任何测试书上都会匹配失败，端到端就验不出真实成功率。 */
function pickExcerpts(userText, n = 3) {
  /* 正文后面还跟着「请严格按下面的结构输出 JSON」和示例 JSON，必须切到那里为止。
     另外只取 user 消息：system prompt 里也有「【章节正文】」这几个字
     （「excerpt 必须从【章节正文】里逐字复制」），拼在一起会切到 prompt 说明文字上
     ——实测踩过，excerpt 变成了「】里逐字复制一句完整的话，用来定位原文：」。 */
  const after = String(userText || '').split('【章节正文')[1] || '';
  const body = after.split('请严格按下面的结构输出')[0] || after;
  /* 按句号/问号/换行切句，取长度 15-60 的完整句：太短定位不准，太长容易跨段 */
  const parts = body.split(/[。！？\n]/).map(s => s.trim()).filter(s => s.length >= 15 && s.length <= 60);
  const out = [];
  for (const p of parts) {
    if (out.length >= n) break;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
function buildCompanionQuestions(userText) {
  const base = COMPANION_QUESTIONS.questions;
  const ex = pickExcerpts(userText, base.length);
  return {
    questions: base.map((q, i) => ({
      ...q,
      /* 正文里摘不到就留空串——契约 4 节要求「宁可没有摘录也不要假摘录」 */
      excerpt: ex[i] || ''
    }))
  };
}
/* 只拼 user 消息：system prompt 里也有「【章节正文】」这几个字，
   把 system 一起拼进来会让 pickExcerpts 切到 prompt 说明文字上。 */
function userTextOf(messages) {
  return (messages || [])
    .filter(m => m?.role === 'user')
    .map(m => String(m?.content || ''))
    .join('\n');
}
/* 陪读评估 mock（契约 2.3 / 方案 A.2）：不替用户补写答案，feedback 控制在 120 字内 */
const COMPANION_ASSESS = {
  hitPoints: ['支出节奏与收入节奏对齐', '分成 4 份、每周用一份'],
  missedPoints: ['人性不耐导致月初花光', '延迟满足的代价与收益'],
  feedback: '你抓住了「按周分配」这个动作，但没说出它解决的问题：人倾向即时满足，一次拿到整月的钱就容易提前花完。补上这条因果，答案才完整。',
  gradeSuggestion: 3
};
/* 不可解析文本：验证陪读在 chatJSON 抛 json 错时能退回 idle / awaiting，不卡在 asking / assessing */
const COMPANION_BAD_TEXT = '这一章讲的是怎么管钱。我觉得作者的意思大概是别乱花，具体怎么分四份我也说不太清，' +
  '总之先记账、再控制节奏，剩下的看个人情况吧。';
/* 陪读请求的区分方式：评估请求里一定有「【用户的解释】」这段标记（companion.js 的 A.2 Prompt），
   提问请求里是「【章节正文】」。为什么不靠 model 名：设置里只有一个对话模型，
   真实使用中提问和评估打的是同一个模型，只有按内容判断才能让两种请求在同一个 mock 模型下各自返回对的结构。
   companion-assess-mock 只是给探针「单独钉死评估分支」用的快捷方式。 */
const isAssessRequest = msgs => (Array.isArray(msgs) ? msgs : [])
  .some(m => typeof m?.content === 'string' && m.content.includes('【用户的解释】'));
/* 阶段 1：章节理解引导的 mock 返回（一个动态问题 / 没有值得问的点时只给 summary）。
   用专用模型名 guide-mock / guide-summary-mock 钉死分支（不靠猜 Prompt 措辞）。 */
const GUIDE_DATA = {
  question: '这一章说「先尝试回忆，再看答案」，为什么这样比直接重读更有效？',
  focus: '主动回忆的作用',
  goal: '用自己的话说清：为什么先回忆再看答案更有效。',
  excerpt: '',
  keyPoints: ['先尝试回忆', '再对照答案', '回忆越费力记得越牢'],
  summary: ''
};
const GUIDE_SUMMARY = { question: '', focus: '', goal: '', excerpt: '', keyPoints: [], summary: '这一章主要讲了主动回忆与间隔复习为什么能减少遗忘。' };
/* 阶段 2：费曼式理解验证的诊断返回（第一轮 partial + followUp；重新解释后 basic + goalMet） */
const isFeynmanRequest = msgs => (Array.isArray(msgs) ? msgs : [])
  .some(m => typeof m?.content === 'string' && (m.content.includes('【读者解释】') || m.content.includes('【读者的重新解释】')));
const isFeynmanRound2 = msgs => (Array.isArray(msgs) ? msgs : [])
  .some(m => typeof m?.content === 'string' && m.content.includes('【读者的重新解释】'));
const FEYNMAN_DIAGNOSIS = {
  correct: ['先尝试回忆再看答案', '回忆越费力记得越牢'],
  gap: '没有说清「为什么回忆能增强记忆」',
  nextStep: '想想提取练习和重复阅读的区别是什么？',
  followUp: '为什么「努力回想」比「再看一遍」更能记住？',
  understanding: 'partial',
  understandingReason: '方向正确，但机制还差一步',
  goalMet: false
};
const FEYNMAN_DIAGNOSIS_2 = {
  correct: ['先尝试回忆再看答案', '回忆越费力记得越牢', '能说出提取练习与重复阅读的区别'],
  gap: '',
  nextStep: '可以再想一个生活中的例子。',
  followUp: '',
  understanding: 'basic',
  understandingReason: '能正确解释核心机制',
  goalMet: true
};
/* 阶段 4：主动回忆的 AI 回答质量评估（Prompt 里有【用户的回忆】标记）。
   专用模型名 recall-*-mock 钉死分支，供 _probe93 验「不同评估 → 不同调度」；
   普通模型名只要带标记也返回默认 partial（和真实使用同一个模型名的场景一致）。 */
const isRecallAssessRequest = msgs => (Array.isArray(msgs) ? msgs : [])
  .some(m => typeof m?.content === 'string' && m.content.includes('【用户的回忆】'));
const RECALL_ASSESS = {
  'recall-partial-mock': {
    quality: 'partial', covered: ['先尝试回忆再看答案'], missed: ['回忆越费力记得越牢'],
    note: '方向对，但还差「为什么更牢」这一层。', uncertain: false, confidence: 'medium'
  },
  'recall-good-mock': {
    quality: 'good', covered: ['先尝试回忆再看答案', '回忆越费力记得越牢'], missed: [],
    note: '核心意思说对了。', uncertain: false, confidence: 'high'
  },
  'recall-strong-mock': {
    quality: 'strong', covered: ['先尝试回忆再看答案', '回忆越费力记得越牢'], missed: [],
    note: '准确流畅，能用自己的话解释。', uncertain: false, confidence: 'high'
  },
  'recall-transfer-mock': {
    quality: 'transfer', covered: ['先尝试回忆再看答案', '回忆越费力记得越牢'], missed: [],
    note: '还能举出新的例子，迁移得很好。', uncertain: false, confidence: 'high'
  },
  'recall-uncertain-mock': {
    quality: 'partial', covered: ['先尝试回忆再看答案'], missed: [],
    note: '信息不足，不太确定。', uncertain: true, confidence: 'low'
  }
};
/* 回退路径用：模型不调工具时，正文里带一段 ```json 代码块 */
const companionBlock = data => '好的，结果如下：\n\n```json\n' + JSON.stringify(data, null, 2) + '\n```\n';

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
        /* 陪读请求的类型判定也记进日志，探针能直接断言「这次打的是提问还是评估」，
           不必去正则翻 messages 全文 */
        kind: isRecallAssessRequest(payload.messages) ? 'recall-assess'
          : (isAssessRequest(payload.messages) ? 'companion-assess' : 'companion-ask'),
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
      if (payload.model === 'card-gen-types-mock' && payload.tools) {
        return sendToolCall('submit_json', CARD_TYPES_DATA);
      }
      /* 陪读回退路径：带 tools 直接 400，去掉 tools 后正文给 JSON 代码块（同 card-gen-fallback 的思路） */
      if (payload.model === 'companion-fallback' && payload.tools) {
        return json(400, { error: { message: 'This model does not support tools' } });
      }
      /* 陪读（契约 2.2 / 2.3）：提问与评估共用一个 mock 模型，靠请求内容区分——
         评估请求的 Prompt 里有「【用户的解释】」，提问请求里是「【章节正文】」。
         为什么不靠 model 名：真实设置里只有一个对话模型，两种请求打的是同一个模型；
         只有按内容判断，探针才不用为了换阶段去改设置。
         companion-assess-mock 是给「只想钉死评估分支」的探针用的快捷方式。 */
      const isCompanionModel = payload.model === 'companion-mock' || payload.model === 'companion-assess-mock'
        || payload.model === 'companion-fallback' || payload.model === 'companion-bad';
      if (isCompanionModel && payload.tools && payload.model !== 'companion-bad') {
        const assess = payload.model === 'companion-assess-mock' || isAssessRequest(payload.messages);
        return sendToolCall('submit_json', assess ? COMPANION_ASSESS : buildCompanionQuestions(userTextOf(payload.messages)));
      }
      if ((payload.model === 'guide-mock' || payload.model === 'guide-summary-mock') && payload.tools) {
        /* 同一个模型名既出题又评估：费曼诊断看【读者解释】/【读者的重新解释】；旧的陪读评估看【用户的解释】 */
        if (isFeynmanRequest(payload.messages)) {
          return sendToolCall('submit_json', isFeynmanRound2(payload.messages) ? FEYNMAN_DIAGNOSIS_2 : FEYNMAN_DIAGNOSIS);
        }
        return sendToolCall('submit_json', isAssessRequest(payload.messages) ? COMPANION_ASSESS
          : (payload.model === 'guide-summary-mock' ? GUIDE_SUMMARY : GUIDE_DATA));
      }
      /* 阶段 4：主动回忆评估（按模型名钉死 quality；普通模型带【用户的回忆】标记也走评估） */
      if (RECALL_ASSESS[payload.model] && payload.tools) {
        return sendToolCall('submit_json', RECALL_ASSESS[payload.model]);
      }
      /* recall-bad-mock：故意既不调工具也不给 JSON（验 AI 失败时回答不丢、仍可自评） */
      if (isRecallAssessRequest(payload.messages) && payload.tools && payload.model !== 'recall-bad-mock') {
        return sendToolCall('submit_json', RECALL_ASSESS['recall-partial-mock']);
      }
      /* card-gen-bad / companion-bad 故意无视 tools：既不调工具，正文也不是 JSON。
         这样工具路径与回退路径都会走到「提取失败 → 重试 → 抛错」，正是要验的场景。 */
      const answer = payload.model === 'slow-model' ? SLOW_ANSWER
        : payload.model === 'card-gen-mock' ? CARD_TEXT
        : payload.model === 'card-gen-fallback' ? CARD_TEXT
        : payload.model === 'card-gen-bad' ? BAD_TEXT
        : payload.model === 'companion-bad' ? COMPANION_BAD_TEXT
        : isCompanionModel
          ? companionBlock(payload.model === 'companion-assess-mock' || isAssessRequest(payload.messages)
            ? COMPANION_ASSESS : buildCompanionQuestions(userTextOf(payload.messages)))
        : payload.model === 'guide-mock' || payload.model === 'guide-summary-mock'
          ? companionBlock(isFeynmanRequest(payload.messages)
            ? (isFeynmanRound2(payload.messages) ? FEYNMAN_DIAGNOSIS_2 : FEYNMAN_DIAGNOSIS)
            : (isAssessRequest(payload.messages) ? COMPANION_ASSESS
              : (payload.model === 'guide-summary-mock' ? GUIDE_SUMMARY : GUIDE_DATA)))
        : isRecallAssessRequest(payload.messages) && payload.model !== 'recall-bad-mock'
          ? companionBlock(RECALL_ASSESS[payload.model] || RECALL_ASSESS['recall-partial-mock'])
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
