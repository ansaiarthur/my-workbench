/* 便签正文轻量 Markdown 渲染 · 纯函数层
   ────────────────────────────────────────────────────────────────
   为什么单独一层：渲染规则需要能在 Node 里直接跑单测，不依赖 DOM，
   视图层只负责把返回的 HTML 字符串塞进 innerHTML。

   为什么不用「整段转义后做全局字符串替换」：
   搜索高亮一旦在已经拼好的 HTML 上做替换，就会命中标签名和属性
   （关键词 strong 会把 <strong> 拆坏）。这里先把每行拆成
   「纯文本片段 + 语法标记」的 token，只在文本片段上完成转义、
   高亮和箭头规范化，最后再拼装标签，标签不会被用户输入或关键词碰到。 */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ESC[c]);
}

/* 关键词按字面匹配：用户搜 a.b 时不能把 . 当成通配符，
   搜 (x) 时也不能把括号当成分组。 */
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* 转义之后 > 已经变成 &gt;，所以箭头要按实体形态匹配。
   用户如果本来就输入了 "-&gt;" 字面文本，其中的 & 会先变成 &amp;，
   不会命中这个模式，因此不会被误转。 */
function normalizeArrows(escaped) {
  return escaped.replace(/-&gt;|=&gt;/g, '→');
}

/* 只切一层行内结构，代码片段整体吞掉、不再参与粗斜体解析：
   否则 `**` 会被当成两个普通星号，反引号里的原文就会走样。 */
function parseInline(src) {
  const tokens = [];
  let text = '';
  let i = 0;
  const flush = () => {
    if (text) { tokens.push({ type: 'text', value: text }); text = ''; }
  };

  while (i < src.length) {
    const ch = src[i];

    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        tokens.push({ type: 'code', value: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        tokens.push({ type: 'strong', children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    if (ch === '*') {
      /* 闭合星号两侧不能再贴着星号，避免把 **粗体** 的第二个星号
         当作斜体起点；首尾是空白也不算斜体，避免「2 * 3 * 4」误判。 */
      let end = i + 1;
      while (end < src.length) {
        if (src[end] === '*' && src[end - 1] !== '*' && src[end + 1] !== '*') break;
        end++;
      }
      if (end < src.length && end > i + 1
          && !/\s/.test(src[i + 1]) && !/\s/.test(src[end - 1])) {
        flush();
        tokens.push({ type: 'em', children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }

    text += ch;
    i++;
  }
  flush();
  return tokens;
}

/* 箭头由 "-" + ">" 两个字符组成：如果高亮边界正好切在两者之间，
   分开转义后就再也拼不成 -&gt;，箭头会漏转。把命中范围扩到整个箭头，
   既保证规范化照常发生，也不会把实体切成两半。 */
function expandThroughArrows(raw, ranges) {
  const out = [];
  for (const r of ranges) {
    let start = r.start, end = r.end;
    if (start > 0 && (raw[start - 1] === '-' || raw[start - 1] === '=') && raw[start] === '>') start--;
    if (end < raw.length && (raw[end - 1] === '-' || raw[end - 1] === '=') && raw[end] === '>') end++;
    if (out.length && start <= out[out.length - 1].end) {
      out[out.length - 1].end = Math.max(out[out.length - 1].end, end);
    } else {
      out.push({ start, end });
    }
  }
  return out;
}

/* 在纯文本片段上高亮：匹配范围先在原文上确定，再逐段转义后包 mark。
   这样关键词里的 & < > 不会和转义实体互相干扰，标签名也不会被命中。 */
function renderText(raw, highlightRe, arrows) {
  const fmt = s => {
    const out = escapeHtml(s);
    return arrows ? normalizeArrows(out) : out;
  };
  if (!highlightRe) return fmt(raw);

  highlightRe.lastIndex = 0;
  const hits = [];
  let m;
  while ((m = highlightRe.exec(raw))) {
    if (!m[0]) { highlightRe.lastIndex++; continue; }
    hits.push({ start: m.index, end: m.index + m[0].length });
  }
  const ranges = arrows ? expandThroughArrows(raw, hits) : hits;

  let out = '';
  let last = 0;
  for (const r of ranges) {
    out += fmt(raw.slice(last, r.start));
    out += `<mark class="note-hl">${fmt(raw.slice(r.start, r.end))}</mark>`;
    last = r.end;
  }
  return out + fmt(raw.slice(last));
}

function renderInline(tokens, highlightRe) {
  let html = '';
  for (const t of tokens) {
    if (t.type === 'text') html += renderText(t.value, highlightRe, true);
    else if (t.type === 'code') html += `<code>${renderText(t.value, highlightRe, false)}</code>`;
    else if (t.type === 'strong') html += `<strong>${renderInline(t.children, highlightRe)}</strong>`;
    else if (t.type === 'em') html += `<em>${renderInline(t.children, highlightRe)}</em>`;
  }
  return html;
}

const H_RE = /^(#{1,6})[ \t]+(.*)$/;
const QUOTE_RE = /^[ \t]{0,3}>[ \t]?/;
const UL_RE = /^[ \t]*[-*][ \t]+(.*)$/;
const OL_RE = /^[ \t]*\d+\.[ \t]+(.*)$/;

function isBlockStart(line) {
  return H_RE.test(line) || QUOTE_RE.test(line) || UL_RE.test(line) || OL_RE.test(line);
}

export function renderNoteMarkdown(text, opts = {}) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const keyword = opts && typeof opts.highlight === 'string' ? opts.highlight : '';
  const highlightRe = keyword ? new RegExp(escapeRegExp(keyword), 'giu') : null;

  const lines = src.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const hm = line.match(H_RE);
    if (hm) {
      const level = hm[1].length;
      out.push(`<h${level}>${renderInline(parseInline(hm[2]), highlightRe)}</h${level}>`);
      i++;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const buf = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        buf.push(lines[i].replace(QUOTE_RE, ''));
        i++;
      }
      out.push(`<blockquote>${buf.map(s => renderInline(parseInline(s), highlightRe)).join('<br>')}</blockquote>`);
      continue;
    }

    let m = line.match(UL_RE);
    if (m) {
      const items = [];
      while (i < lines.length && (m = lines[i].match(UL_RE))) {
        items.push(`<li>${renderInline(parseInline(m[1]), highlightRe)}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    m = line.match(OL_RE);
    if (m) {
      const items = [];
      while (i < lines.length && (m = lines[i].match(OL_RE))) {
        items.push(`<li>${renderInline(parseInline(m[1]), highlightRe)}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    /* 连续普通行合并成一个段落：空行才是段落边界，单个换行用 <br> 保留。
       便签用户习惯一行一个短句，拆成多个 <p> 会凭空多出段距。 */
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      buf.push(lines[i]);
      i++;
    }
    out.push(`<p>${buf.map(s => renderInline(parseInline(s), highlightRe)).join('<br>')}</p>`);
  }

  return out.join('');
}

export function stripMarkdown(text) {
  let s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');

  /* 反引号只去壳保留内容，列表预览需要看到代码里的字 */
  s = s.replace(/`([^`]*)`/g, '$1');

  /* 引用里套列表、列表里套标题都常见，前缀要按层剥；
     单次固定顺序总会漏掉一种组合，所以重复两轮。 */
  for (let pass = 0; pass < 2; pass++) {
    s = s
      .replace(/^[ \t]*>[ \t]?/gm, '')
      .replace(/^[ \t]*[-*][ \t]+/gm, '')
      .replace(/^[ \t]*\d+\.[ \t]+/gm, '')
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  }

  /* 先粗体后斜体：反过来的话 **粗体** 会先被斜体规则啃掉一层星号 */
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/\*([^*\n]+)\*/g, '$1');

  s = s.replace(/->|=>/g, '→');

  /* 预览固定一行：所有空白（含换行、连续空格）压成单个空格 */
  return s.replace(/\s+/g, ' ').trim();
}
