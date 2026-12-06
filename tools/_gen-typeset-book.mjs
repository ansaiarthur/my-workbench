/* 一次性工具：造一本「排版测试书」，用于验证 TOC 嵌套与首行缩进。
   仿真实中文 EPUB：正文段用 class 选择器带 text-indent:2em，NCX 三级嵌套。 */
import fs from 'node:fs';

const files = [];
const add = (name, content) => files.push({ name, data: Buffer.from(content, 'utf8') });

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

function build() {
  const locals = [], centrals = [];
  let off = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data), len = f.data.length;
    const lh = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(len), u32(len), u16(name.length), u16(0), name, f.data]);
    locals.push(lh);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(crc), u32(len), u32(len), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), name]));
    off += lh.length;
  }
  const cd = Buffer.concat(centrals), lo = Buffer.concat(locals);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
    u32(cd.length), u32(lo.length), u16(0)]);
  return Buffer.concat([lo, cd, end]);
}

const HEAD = '<!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>'
  + '<link href="../style.css" rel="stylesheet"/></head><body class="calibre">';

add('mimetype', 'application/epub+zip');
add('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" '
  + 'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile '
  + 'full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
/* 与《定投十年财务自由》同款写法：正文缩进写在 class 里，不是 p 标签 */
add('style.css', '.calibre{display:block;font-size:0.875em;line-height:1.2;margin:0 5pt}'
  + '.calibre1{display:block;font-size:1.42857em;font-weight:800;text-align:center;text-indent:0;margin:2em 0 1.3em}'
  + '.calibre2{display:block;font-size:1.14286em;line-height:1.2;text-align:justify;text-indent:2em;margin:1em 0 0}');

const items = [], spine = [];
for (let i = 1; i <= 6; i++) {
  add(`text/part00${i}.html`, HEAD
    + `<h2 class="calibre1">第 ${i} 节标题</h2>`
    + `<p class="calibre2">这是第 ${i} 节的正文第一段，用来检验首行缩进是否生效。中文排版惯例是首行缩进两个字，后面继续填充一些文字让它足够长，以便观察换行后的第二行是否顶格。</p>`
    + `<p class="calibre2">这是第 ${i} 节的第二段文字，同样应当有首行缩进，而不是与上一段齐平。</p></body></html>`);
  items.push(`<item href="text/part00${i}.html" id="id${i}" media-type="application/xhtml+xml"/>`);
  spine.push(`<itemref idref="id${i}"/>`);
}

/* 关键：三级嵌套，且子项挂在父项内部 —— 真实书的 NCX 就是这种形状。
   如果渲染时把「先列所有父项、再列所有子项」，顺序就会错成
   前言 → 第一部分 → 第二部分 → 第1章 → 1.1 → 1.2
   1.2 故意用超长标题：《漫步华尔街》里「技术分析与基本面分析的本质区别」这类
   子标题在 240px 左栏里必然被截断，用它验证悬停能否看到全文。 */
const LONG_LABEL = '1.2 技术分析与基本面分析的本质区别以及图表能告诉我们什么';
add('toc.ncx', '<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
  + '<head><meta name="dtb:depth" content="3"/></head><docTitle><text>排版测试书</text></docTitle><navMap>'
  + '<navPoint id="n1" playOrder="1"><navLabel><text>前言</text></navLabel><content src="text/part001.html"/></navPoint>'
  + '<navPoint id="n2" playOrder="2"><navLabel><text>第一部分 基础</text></navLabel><content src="text/part002.html"/>'
  + '<navPoint id="n3" playOrder="3"><navLabel><text>第1章 入门</text></navLabel><content src="text/part003.html"/>'
  + '<navPoint id="n4" playOrder="4"><navLabel><text>1.1 小节甲</text></navLabel><content src="text/part004.html"/></navPoint>'
  + `<navPoint id="n5" playOrder="5"><navLabel><text>${LONG_LABEL}</text></navLabel><content src="text/part005.html"/></navPoint>`
  + '</navPoint></navPoint>'
  + '<navPoint id="n6" playOrder="6"><navLabel><text>第二部分 进阶</text></navLabel><content src="text/part006.html"/></navPoint>'
  + '</navMap></ncx>');

add('content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" '
  + 'unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
  + '<dc:title>排版测试书</dc:title><dc:creator>测试</dc:creator><dc:language>zh</dc:language>'
  + '<dc:identifier id="id">typeset-test</dc:identifier></metadata><manifest>' + items.join('')
  /* CSS 必须进 manifest：foliate 的 loadHref 只在 manifest 里找得到时才把
     href 重写成 blob URL，否则 <link> 会保留相对路径而在 blob 文档里加载失败 */
  + '<item href="style.css" id="css" media-type="text/css"/>'
  + '<item href="toc.ncx" id="ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx">'
  + spine.join('') + '</spine></package>');

fs.writeFileSync('assets/_typeset-book.epub', build());
console.log('written assets/_typeset-book.epub', fs.statSync('assets/_typeset-book.epub').size, 'bytes');
