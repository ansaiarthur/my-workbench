/* 探针 51c：为卡片管理截图造数据 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
import { storage } from '../../assets/js/lib/storage.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const BOOK = 'bk-shot51';

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  const theme = new URLSearchParams(location.search).get('_theme') || 'chenwu';
  settings.save({ theme });
  applyTheme(theme);

  const now = Date.now();
  const DAY = 86400000;
  await storage.putBook({
    id: BOOK, hash: 'h51c', title: '定投十年财务自由', author: '银行螺丝钉', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file: null, size: 1000, addedAt: now, lastOpen: now, progress: 0.42, lastLoc: null,
    status: 'reading', fav: false, tags: [], group: '', chapters: 5, words: 60000, indexed: false
  });
  const mk = (id, over) => ({
    id, bookId: BOOK, chapterId: '0', chapterTitle: '第4章 投资必备的基础知识', cfi: '',
    question: '问题' + id, answer: '答案' + id, keyPoints: ['要点一', '要点二'], excerpt: '原文摘录示例',
    createdAt: now, due: now - DAY, interval: 5, ease: 2.4, reps: 2, lapses: 0,
    state: 'review', lastGrade: 4, generatedBy: 'ai', updatedAt: now, ...over
  });
  await storage.putCard(mk('s1', {
    chapterId: '0', chapterTitle: '第4章 投资必备的基础知识',
    question: '按照性质，普通投资者可以定投的金融资产通常分为哪三类？',
    answer: '可以分为股权类、债权类和实物类三类。股权类包括股票和股票基金，债权类包括债券和债券基金，实物类包括房地产和黄金。',
    keyPoints: ['股权类', '债权类', '实物类']
  }));
  await storage.putCard(mk('s2', {
    chapterId: '0', chapterTitle: '第4章 投资必备的基础知识', state: 'learning', lastGrade: 2,
    question: '为什么普通投资者通常不直接投资房产，而要借助间接投资工具？',
    answer: '因为直接投资房产需要的资金门槛高、流动性差、交易成本高，而且难以分散风险。间接工具如 REITs 门槛低、可随时买卖。',
    keyPoints: ['门槛高', '流动性差', '难分散']
  }));
  await storage.putCard(mk('s3', {
    chapterId: '1', chapterTitle: '第5章 常见的宽基指数有哪些', due: now + DAY, interval: 21,
    question: '什么是宽基指数？它和行业指数的主要区别是什么？',
    answer: '宽基指数覆盖多个行业、成分股数量多、分散度高；行业指数只覆盖单一行业，波动更集中。',
    keyPoints: ['覆盖多行业', '分散度高']
  }));
  await storage.putCard(mk('s4', {
    chapterId: '', chapterTitle: '通用', state: 'suspended', pausedFrom: 'review',
    question: '为什么说「人性是不耐的」？这对理财有什么影响？',
    answer: '人倾向于立刻满足，难以为了更大的延迟回报而等待。这导致容易冲动消费、难以坚持长期投资。',
    keyPoints: ['即时满足', '影响长期坚持']
  }));
  await wait(500);

  mount(document.getElementById('app'));
  await wait(1600);
  state.screen = 'review';
  const mod = await import('../../assets/js/views/library/index.js');
  mod.mount(document.getElementById('app'));
  await wait(1000);

  /* 进书内列表 */
  const listBtn = Array.from(document.querySelectorAll('#libBody button')).find(b => /看全部卡片/.test(b.textContent));
  listBtn?.click();
  await wait(1300);

  window.__phase = 'list';
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  window.__phase = 'error:' + (e && e.message);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
