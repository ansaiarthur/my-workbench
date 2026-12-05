/* 探针 40c：为「按书文件夹」截图造数据 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  const theme = new URLSearchParams(location.search).get('_theme') || 'chenwu';
  settings.save({ theme });
  applyTheme(theme);
  mount(document.getElementById('app'));
  await wait(1800);

  const now = Date.now();
  const DAY = 86400000;

  /* 两本假书，用来展示文件夹列表 */
  const books = [
    { id: 'demoA', hash: 'hA', title: '好好赚钱：理财第一课', author: '示例作者', publisher: '', published: '', language: 'zh-CN', isbn: '',
      cover: null, file: null, size: 1000, addedAt: now, lastOpen: now, progress: 0.35, lastLoc: null, status: 'reading',
      fav: false, tags: [], group: '', chapters: 8, words: 20000, indexed: false },
    { id: 'demoB', hash: 'hB', title: '夜航手记', author: '测试作者', publisher: '', published: '', language: 'zh-CN', isbn: '',
      cover: null, file: null, size: 1000, addedAt: now, lastOpen: now, progress: 0.6, lastLoc: null, status: 'reading',
      fav: false, tags: [], group: '', chapters: 5, words: 12000, indexed: false }
  ];
  for (const b of books) await storage.putBook(b);

  const mk = (id, bookId, q, a, pts, ex, ch, dueOff, statev) => ({
    id, bookId, chapterId: '0', chapterTitle: ch, cfi: '',
    question: q, answer: a, keyPoints: pts, excerpt: ex,
    createdAt: now, due: now + dueOff, interval: 1, ease: 2.5,
    reps: 0, lapses: 0, state: statev || 'new', lastGrade: null, generatedBy: 'ai', updatedAt: now
  });

  const cards = [
    mk('a1', 'demoA', '为什么说「人性是不耐的」？作者用什么实验说明？',
      '人倾向立刻满足，难以为了更大的延迟回报而等待。作者用「小朋友吃糖」实验说明：能忍住不吃糖的孩子最终获得额外奖励，多数孩子忍不住立刻吃掉。',
      ['人倾向即时满足', '吃糖实验', '延迟满足者获得更多回报'],
      '把糖放在桌子上，告诉一群小朋友，如果能不吃桌子上的糖，下午会再给一块。',
      '好习惯一：把每月开支分成4份', -DAY, 'review'),
    mk('a2', 'demoA', '作者建议怎样避免「月光」？分几份、按什么节奏？',
      '把每月开支分成 4 份，每周分配一份，避免把钱早早花完。',
      ['分成 4 份', '每周一份', '避免月初花光'],
      '立即把这个月用来支付日常开支的钱分成4份，每周分配一份。',
      '好习惯一：把每月开支分成4份', -DAY, 'review'),
    mk('a3', 'demoA', '「好记性不如烂笔头」在理财上对应哪个习惯？',
      '对应记账习惯。把开销记录下来，才知道钱花在哪里，也便于后续优化。',
      ['记账', '知道钱花在哪', '便于优化'],
      '不过，好记性不如烂笔头。把以前的开销记录下来。',
      '好习惯二：养成记账的习惯', -DAY, 'learning'),
    mk('a4', 'demoA', '为什么说大学里的理财习惯比专业课更重要？',
      '专业课毕业后可能用不上，而花钱与理财的习惯是一辈子的事。',
      ['专业课未必用得上', '习惯是一辈子的'],
      '大学学的东西可能毕业后没有用上，但是花钱和理财的习惯，是一辈子的事情。',
      '引言', 3 * DAY, 'review'),
    mk('b1', 'demoB', '夜航时作者用什么方式记录时间？',
      '靠船上钟声与自己的笔记对照记录。',
      ['钟声', '手记对照'],
      '钟声一遍遍敲过，我在本子上记下时刻。',
      '第一章', -DAY, 'review')
  ];
  for (const c of cards) await storage.putCard(c);
  /* 让 demoA 显示「上次复习」 */
  await storage.putReviewLog({ id: 'lg1', cardId: 'a1', ts: now - 2 * DAY, grade: 4, mode: 'self', latencyMs: 3000 });
  await wait(500);

  state.screen = 'review';
  const mod = await import('../../assets/js/views/library/index.js');
  mod.mount(document.getElementById('app'));
  await wait(1400);

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  const o = document.getElementById('out');
  if (o) o.textContent = 'ERR=' + (e && e.message);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
