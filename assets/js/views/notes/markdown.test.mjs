/* 便签正文 Markdown 渲染纯函数单测（Node 直接跑，不需要浏览器）
   node assets/js/views/notes/markdown.test.mjs */
import { renderNoteMarkdown, stripMarkdown } from './markdown.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log('FAIL[' + name + ']\n  got =' + g + '\n  want=' + w); }
};
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('FAIL[' + name + ']' + (extra !== undefined ? ' =' + extra : '')); }
};

/* ── 标题：六级各走各的标签，多一级/少空格都不算标题 ── */
for (let n = 1; n <= 6; n++) {
  eq(`h${n}`, renderNoteMarkdown('#'.repeat(n) + ' 标题'), `<h${n}>标题</h${n}>`);
}
eq('heading-too-many', renderNoteMarkdown('####### 七级'), '<p>####### 七级</p>');
eq('heading-needs-space', renderNoteMarkdown('#标题'), '<p>#标题</p>');

/* ── 行内：粗体 / 斜体 / 代码 ── */
eq('bold', renderNoteMarkdown('**粗体**'), '<p><strong>粗体</strong></p>');
eq('italic', renderNoteMarkdown('*斜体*'), '<p><em>斜体</em></p>');
eq('code', renderNoteMarkdown('`行内代码`'), '<p><code>行内代码</code></p>');
eq('inline-mixed',
  renderNoteMarkdown('这是 **粗体** 与 *斜体* 和 `代码`。'),
  '<p>这是 <strong>粗体</strong> 与 <em>斜体</em> 和 <code>代码</code>。</p>');
eq('bold-with-italic',
  renderNoteMarkdown('**粗体中的 *斜体* 部分**'),
  '<p><strong>粗体中的 <em>斜体</em> 部分</strong></p>');
/* 代码里的星号和箭头都不能再走行内语法/箭头替换 */
eq('code-keeps-markers',
  renderNoteMarkdown('`**不是粗体** ->`'),
  '<p><code>**不是粗体** -&gt;</code></p>');

/* ── 列表：多项、可缩进、两种类型相邻时不能并成一个列表 ── */
eq('ul-multi',
  renderNoteMarkdown('- 苹果\n- 香蕉\n* 橘子'),
  '<ul><li>苹果</li><li>香蕉</li><li>橘子</li></ul>');
eq('ol-multi',
  renderNoteMarkdown('1. 第一\n2. 第二\n3. 第三'),
  '<ol><li>第一</li><li>第二</li><li>第三</li></ol>');
eq('ul-indented', renderNoteMarkdown('  - 缩进项'), '<ul><li>缩进项</li></ul>');
eq('list-inline',
  renderNoteMarkdown('- **粗** 和 `code`'),
  '<ul><li><strong>粗</strong> 和 <code>code</code></li></ul>');
eq('list-switch',
  renderNoteMarkdown('- 无序\n1. 有序'),
  '<ul><li>无序</li></ul><ol><li>有序</li></ol>');

/* ── 引用 ── */
eq('quote', renderNoteMarkdown('> 引用内容'), '<blockquote>引用内容</blockquote>');
eq('quote-multi',
  renderNoteMarkdown('> 第一行\n> 第二行'),
  '<blockquote>第一行<br>第二行</blockquote>');
eq('quote-inline',
  renderNoteMarkdown('> **重点**'),
  '<blockquote><strong>重点</strong></blockquote>');

/* ── 段落：空行分段，单换行保留为 <br> ── */
eq('para-lines', renderNoteMarkdown('第一行\n第二行'), '<p>第一行<br>第二行</p>');
eq('para-blank', renderNoteMarkdown('第一段\n\n第二段'), '<p>第一段</p><p>第二段</p>');
eq('para-before-list', renderNoteMarkdown('说明\n- 项'), '<p>说明</p><ul><li>项</li></ul>');
eq('empty', renderNoteMarkdown(''), '');
eq('blank-only', renderNoteMarkdown('  \n\n\t'), '');
eq('null', renderNoteMarkdown(null), '');

/* ── 箭头规范化 ── */
eq('arrow-plain', renderNoteMarkdown('A -> B => C'), '<p>A → B → C</p>');
eq('arrow-existing', renderNoteMarkdown('已经 → 了'), '<p>已经 → 了</p>');
eq('arrow-code',
  renderNoteMarkdown('`a -> b => c`'),
  '<p><code>a -&gt; b =&gt; c</code></p>');
eq('arrow-mixed',
  renderNoteMarkdown('文本 -> 箭头，代码 `x -> y` 不动'),
  '<p>文本 → 箭头，代码 <code>x -&gt; y</code> 不动</p>');
eq('arrow-bold', renderNoteMarkdown('**->**'), '<p><strong>→</strong></p>');

/* ── XSS：用户输入只能成为文本，不能生成任何标签 ── */
eq('xss-script',
  renderNoteMarkdown('<script>alert(1)</script>'),
  '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
eq('xss-img',
  renderNoteMarkdown('<img src=x onerror=alert(1)>'),
  '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
eq('xss-heading',
  renderNoteMarkdown('# <script>x</script>'),
  '<h1>&lt;script&gt;x&lt;/script&gt;</h1>');
eq('escape-all', renderNoteMarkdown('& < > " \''), '<p>&amp; &lt; &gt; &quot; &#39;</p>');
ok('xss-no-raw-tags', !/<script|<img/i.test(renderNoteMarkdown('<script>x</script><img src=x>')));
/* 本版本明确不支持链接，不能输出带 href 的 a 标签 */
eq('no-link', renderNoteMarkdown('[链接](javascript:alert(1))'), '<p>[链接](javascript:alert(1))</p>');

/* ── 搜索高亮 ── */
eq('hl-single',
  renderNoteMarkdown('重要的事情', { highlight: '重要' }),
  '<p><mark class="note-hl">重要</mark>的事情</p>');
eq('hl-multi',
  renderNoteMarkdown('重要，很重要，最重要', { highlight: '重要' }),
  '<p><mark class="note-hl">重要</mark>，很<mark class="note-hl">重要</mark>，最<mark class="note-hl">重要</mark></p>');
eq('hl-case',
  renderNoteMarkdown('Hello HELLO hello', { highlight: 'hello' }),
  '<p><mark class="note-hl">Hello</mark> <mark class="note-hl">HELLO</mark> <mark class="note-hl">hello</mark></p>');
eq('hl-dot',
  renderNoteMarkdown('a.b axb a.b', { highlight: 'a.b' }),
  '<p><mark class="note-hl">a.b</mark> axb <mark class="note-hl">a.b</mark></p>');
eq('hl-paren',
  renderNoteMarkdown('(x) [x] x', { highlight: '(x)' }),
  '<p><mark class="note-hl">(x)</mark> [x] x</p>');
eq('hl-brackets',
  renderNoteMarkdown('a[b] a[b', { highlight: 'a[b]' }),
  '<p><mark class="note-hl">a[b]</mark> a[b</p>');
eq('hl-backslash',
  renderNoteMarkdown('a\\b aab', { highlight: 'a\\b' }),
  '<p><mark class="note-hl">a\\b</mark> aab</p>');
eq('hl-star',
  renderNoteMarkdown('a * b', { highlight: '*' }),
  '<p>a <mark class="note-hl">*</mark> b</p>');
eq('hl-empty', renderNoteMarkdown('没有任何高亮', { highlight: '' }), '<p>没有任何高亮</p>');
ok('hl-empty-no-mark', !renderNoteMarkdown('abc', { highlight: '' }).includes('<mark'));
ok('hl-undefined-no-mark', !renderNoteMarkdown('abc').includes('<mark'));

/* 高亮不能破坏 Markdown 结构：只包文字，不碰 ** 标记本身 */
eq('hl-bold',
  renderNoteMarkdown('**重要**', { highlight: '重要' }),
  '<p><strong><mark class="note-hl">重要</mark></strong></p>');
{
  const html = renderNoteMarkdown('**重要**', { highlight: '重要' });
  ok('hl-bold-both', html.includes('<strong>') && html.includes('<mark class="note-hl">'), html);
}
eq('hl-syntax-safe',
  renderNoteMarkdown('**重要**', { highlight: '**' }),
  '<p><strong>重要</strong></p>');
/* 关键词命中标签名时也不能改标签：证明高亮发生在拼标签之前 */
eq('hl-tag-safe',
  renderNoteMarkdown('**strong**', { highlight: 'strong' }),
  '<p><strong><mark class="note-hl">strong</mark></strong></p>');
eq('hl-heading',
  renderNoteMarkdown('# 重要', { highlight: '重要' }),
  '<h1><mark class="note-hl">重要</mark></h1>');
eq('hl-amp',
  renderNoteMarkdown('A & B', { highlight: '&' }),
  '<p>A <mark class="note-hl">&amp;</mark> B</p>');
eq('hl-lt',
  renderNoteMarkdown('a < b', { highlight: '<' }),
  '<p>a <mark class="note-hl">&lt;</mark> b</p>');
/* 关键词只命中 -> 的一半时，高亮边界不能把箭头拆开导致漏转 */
eq('hl-arrow-boundary',
  renderNoteMarkdown('a -> b', { highlight: '>' }),
  '<p>a <mark class="note-hl">→</mark> b</p>');

/* ── 输出只允许白名单标签，且只有 mark 可以带固定 class ── */
{
  const html = renderNoteMarkdown(
    '# 标题\n\n**粗体** *斜体* `code`\n\n- 一\n- 二\n\n1. 甲\n\n> 引\n\n<img src=x onerror=alert(1)>',
    { highlight: '粗' }
  );
  const tags = [...html.matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)];
  const allowed = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'code', 'ul', 'ol', 'li', 'blockquote', 'p', 'br', 'mark']);
  ok('tags-only-allowed', tags.length > 0 && tags.every(t => allowed.has(t[1].toLowerCase())),
    tags.map(t => t[1]).join(','));
  ok('tags-attrs-only-mark-class',
    tags.every(t => !t[2] || (t[1].toLowerCase() === 'mark' && t[2] === ' class="note-hl"')),
    tags.map(t => t[0]).join(' '));
}

/* ── stripMarkdown：去标记、转箭头、压成一行 ── */
eq('strip-all',
  stripMarkdown('# 标题\n\n- **粗体** 和 *斜体*\n> 引用 `代码`\n1. 项 -> 箭头'),
  '标题 粗体 和 斜体 引用 代码 项 → 箭头');
eq('strip-flat', stripMarkdown('第一行\n\n第二行   第三行'), '第一行 第二行 第三行');
eq('strip-arrows', stripMarkdown('a -> b => c → d'), 'a → b → c → d');
eq('strip-indent-list', stripMarkdown('  - 缩进项'), '缩进项');
eq('strip-star-list', stripMarkdown('* 星号项'), '星号项');
/* 纯文本预览不做 HTML 转义，调用方自己负责 */
eq('strip-no-escape', stripMarkdown('<b>粗</b> & "x"'), '<b>粗</b> & "x"');
eq('strip-empty', stripMarkdown(''), '');
eq('strip-null', stripMarkdown(null), '');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
