/* 索引孤儿清理：删除 data/library/index/ 中 bookId 已不存在于 books.json 的索引文件。
   索引是可重建的派生数据，删除后重新导入/打开书会重建；本脚本不会动 books 或书籍文件。

   用法：
     node tools/cleanup-orphan-index.js            # 只列出，不删除
     node tools/cleanup-orphan-index.js --apply    # 实际删除
     MW_DATA_DIR=D:\数据 node tools/cleanup-orphan-index.js --apply
*/
const fs = require('fs');
const path = require('path');

const apply = process.argv.includes('--apply');
const root = path.resolve(process.env.MW_DATA_DIR || path.join(__dirname, '..', 'data'));
const booksFile = path.join(root, 'library', 'collections', 'books.json');
const indexDir = path.join(root, 'library', 'index');

function readBooks() {
  const raw = fs.readFileSync(booksFile, 'utf8').replace(/^\uFEFF/, '');
  const list = JSON.parse(raw);
  if (!Array.isArray(list)) throw new Error(`${booksFile} 不是数组`);
  return list;
}

function main() {
  if (!fs.existsSync(booksFile)) {
    console.error(`找不到书籍清单：${booksFile}`);
    process.exitCode = 2;
    return;
  }
  const books = readBooks();
  const bookIds = new Set(books.map(b => String(b && b.id || '')).filter(Boolean));
  if (!fs.existsSync(indexDir)) {
    console.log(`索引目录不存在，无需清理：${indexDir}`);
    return;
  }

  const files = fs.readdirSync(indexDir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.json'))
    .map(e => e.name);
  const orphans = [];
  for (const name of files) {
    const bookId = name.slice(0, -'.json'.length);
    if (!bookIds.has(bookId)) {
      const file = path.join(indexDir, name);
      orphans.push({ name, bookId, size: fs.statSync(file).size, file });
    }
  }

  console.log(`数据目录：${root}`);
  console.log(`书籍 ${books.length} 本，索引 ${files.length} 个`);
  if (!orphans.length) {
    console.log('没有孤儿索引。');
    return;
  }

  let total = 0;
  for (const o of orphans) {
    total += o.size;
    console.log(`${apply ? '删除' : '将删除'} ${o.name}  (${(o.size / 1024).toFixed(1)} KB, bookId=${o.bookId})`);
    if (apply) fs.unlinkSync(o.file);
  }
  console.log(`\n${apply ? '已删除' : '共发现'} ${orphans.length} 个孤儿索引，合计 ${(total / 1024 / 1024).toFixed(2)} MB。`);
  if (!apply) console.log('这是 dry-run；确认后加 --apply 实际删除。');
}

try { main(); } catch (e) {
  console.error(`清理失败：${e.message || e}`);
  process.exitCode = 1;
}
