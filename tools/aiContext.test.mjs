/* AI 上下文徽标 / 隐私提示 纯函数单测（阶段 7）—— node tools/aiContext.test.mjs
   直接 import assets/js/lib/aiContext.js（无 DOM 依赖）。
   验证：模型服务商映射、三种模式文案、上下文徽标（仅书名/元信息 / 选中段落 / 当前章节 / 联网开关）
   与 system prompt 里的「本轮上下文」段来自同一份 ctx —— 也就是 UI 与 payload 同源。 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.code === 'MODULE_TYPELESS_PACKAGE_JSON') return; console.warn(w); });

const MOD = pathToFileURL(path.resolve('assets/js/lib/aiContext.js')).href;
const {
  AI_PRIVACY_NOTE, AI_MODE_LABELS, AI_MODE_NOTES, AI_CHAPTER_LIMIT,
  providerLabel, modelInfo, buildChatContext, contextPromptSection
} = await import(MOD);

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL[${name}]\n  got =${g}\n  want=${w}`); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log(`FAIL[${name}]` + (extra !== undefined ? ` =${extra}` : '')); }
};
const keysOf = ctx => ctx.badges.map(b => b.key);
const textOf = (ctx, key) => (ctx.badges.find(b => b.key === key) || {}).text || '';

/* ── 隐私提示与模式名（任务书建议文案 + 三种模式） ── */
ok('隐私提示包含「本地数据不会自动上传」', AI_PRIVACY_NOTE.includes('本地数据不会自动上传'));
ok('隐私提示包含「本轮输入及主动选择的上下文」', AI_PRIVACY_NOTE.includes('本轮输入及主动选择的上下文'));
ok('隐私提示包含「模型服务」与「数据处理政策」', AI_PRIVACY_NOTE.includes('模型服务') && AI_PRIVACY_NOTE.includes('数据处理政策'));
eq('模式名：普通对话', AI_MODE_LABELS.chat, '普通对话');
eq('模式名：当前内容辅助', AI_MODE_LABELS.content, '当前内容辅助');
eq('模式名：整本书检索', AI_MODE_LABELS.book, '整本书检索');
ok('整本书检索说明写明「尚未实现」', AI_MODE_NOTES.book.includes('尚未实现') && AI_MODE_NOTES.book.includes('不会把整本书'));
ok('普通对话说明写明「不含正文」', AI_MODE_NOTES.chat.includes('不含正文'));
ok('当前内容辅助说明写明「选中段落」与「当前章节」', AI_MODE_NOTES.content.includes('选中段落') && AI_MODE_NOTES.content.includes('当前章节'));
eq('章节上限 6000', AI_CHAPTER_LIMIT, 6000);

/* ── 模型服务商（按 baseUrl 主机名，不猜） ── */
eq('服务商：DeepSeek', providerLabel('https://api.deepseek.com/v1'), 'DeepSeek');
eq('服务商：OpenAI', providerLabel('https://api.openai.com/v1'), 'OpenAI');
eq('服务商：OpenRouter', providerLabel('https://openrouter.ai/api/v1'), 'OpenRouter');
eq('服务商：localhost → 本地模型', providerLabel('http://localhost:11434/v1'), '本地模型');
eq('服务商：127.0.0.1 → 本地模型', providerLabel('http://127.0.0.1:1234/v1'), '本地模型');
eq('服务商：未知主机原样显示主机名', providerLabel('https://llm.example.org/v1'), 'llm.example.org');
eq('服务商：空 baseUrl', providerLabel(''), '未配置模型服务');
eq('服务商：非法 URL 不抛错', providerLabel('not a url'), '自定义端点');
eq('modelInfo.label', modelInfo({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }).label, 'DeepSeek · deepseek-chat');
eq('modelInfo 未填模型名', modelInfo({ baseUrl: 'http://localhost:11434/v1', model: '' }).label, '本地模型 · 未填写');

/* ── 上下文徽标：普通对话（仅元信息） ── */
const c0 = buildChatContext();
eq('默认：mode', c0.mode, 'chat');
eq('默认：modeLabel', c0.modeLabel, '普通对话');
eq('默认：hasSelection', c0.hasSelection, false);
eq('默认：selectionChars', c0.selectionChars, 0);
eq('默认：chapterChars', c0.chapterChars, 0);
eq('默认：badges 只有 meta + web', keysOf(c0), ['meta', 'web']);
eq('默认：仅书名/元信息', textOf(c0, 'meta'), '仅书名/元信息');
eq('默认：联网搜索：关', textOf(c0, 'web'), '联网搜索：关');
ok('默认：不含选中段落/当前章节', !c0.badges.some(b => b.key === 'selection' || b.key === 'chapter'));
ok('每条徽标都有 detail 说明', c0.badges.every(b => b.detail && b.detail.length > 0));
ok('徽标不宣称整本书检索', !c0.badges.some(b => String(b.text).includes('整本书')));

/* ── 选中段落 ── */
const sel = '注意力是一种有限的资源';
const c1 = buildChatContext({ selection: sel, webEnabled: false });
eq('选中：mode=content', c1.mode, 'content');
eq('选中：modeLabel', c1.modeLabel, '当前内容辅助');
eq('选中：hasSelection', c1.hasSelection, true);
eq('选中：selectionChars', c1.selectionChars, sel.length);
eq('选中：徽标含选中段落 N 字', textOf(c1, 'selection'), `选中段落 · ${sel.length} 字`);
eq('选中：meta 改称书名/元信息（仍会发送）', textOf(c1, 'meta'), '书名/元信息');
eq('选中：keys', keysOf(c1), ['selection', 'meta', 'web']);

/* ── 当前章节 ── */
const c2 = buildChatContext({ chapterChars: 1234 });
eq('章节：mode=content', c2.mode, 'content');
eq('章节：徽标 当前章节 · 1234 字', textOf(c2, 'chapter'), '当前章节 · 1234 字');
eq('章节：keys', keysOf(c2), ['chapter', 'meta', 'web']);
eq('章节：chapterChars', c2.chapterChars, 1234);

/* ── 两者都有 + 联网开 ── */
const c3 = buildChatContext({ selection: sel, chapterChars: 88, webEnabled: true });
eq('两者：keys 顺序', keysOf(c3), ['selection', 'chapter', 'meta', 'web']);
eq('两者：联网搜索：开', textOf(c3, 'web'), '联网搜索：开');
eq('两者：webEnabled', c3.webEnabled, true);
eq('两者：modeLabel', c3.modeLabel, '当前内容辅助');

/* ── system prompt 的「本轮上下文」段与徽标同源 ── */
const s0 = contextPromptSection(c0);
ok('prompt：含「本轮上下文」标题', s0.includes('【本轮上下文'));
ok('prompt：默认写明「本轮没有附带正文片段」', s0.includes('本轮没有附带正文片段'));
ok('prompt：默认写「联网搜索：已关闭」', s0.includes('联网搜索：已关闭'));
ok('prompt：默认不含选中段落行', !s0.includes('用户本轮选中的段落'));
ok('prompt：写明不具备整本书检索', s0.includes('整本书检索') && s0.includes('不要声称'));
ok('prompt：保留 read_chapter 说明', s0.includes('read_chapter'));

const s1 = contextPromptSection(c1);
ok('prompt：选中段落行带字数', s1.includes(`用户本轮选中的段落（${sel.length} 字）已附在用户消息里`));
ok('prompt：有选段时不再说「没有附带正文片段」', !s1.includes('本轮没有附带正文片段'));

const s2 = contextPromptSection(c2);
ok('prompt：当前章节行带字数', s2.includes('当前章节正文（1234 字）已附在用户消息里'));

const s3 = contextPromptSection(c3);
ok('prompt：联网开启行', s3.includes('联网搜索：已开启（可用 web_search / web_fetch）'));
ok('prompt：同时有选段与章节', s3.includes('用户本轮选中的段落') && s3.includes('当前章节正文（88 字）'));

/* ── 边界：数字非法按 0 处理，不产生负数字段 ── */
const c4 = buildChatContext({ chapterChars: -5, selection: '', webEnabled: false });
eq('负数 chapterChars → 0', c4.chapterChars, 0);
eq('负数 → 仍为普通对话', c4.mode, 'chat');
const c5 = buildChatContext({ chapterChars: 'abc' });
eq('非数字 chapterChars → 0', c5.chapterChars, 0);

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
