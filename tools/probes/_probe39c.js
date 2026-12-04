/* 探针 39c：为截图准备复习数据（造几张到期卡后停在复习 Tab） */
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
  const mk = (id, q, a, pts, ex, ch, dueOff) => ({
    id, bookId: 'demo', chapterId: '0', chapterTitle: ch,
    cfi: '', question: q, answer: a, keyPoints: pts, excerpt: ex,
    createdAt: now, due: now + dueOff, interval: 1, ease: 2.5,
    reps: 0, lapses: 0, state: 'new', lastGrade: null
  });
  const cards = [
    mk('s1', '为什么说「人性是不耐的」？作者用什么实验来说明？',
      '因为人倾向于立刻满足，难以为了更大的延迟回报而等待。作者用「小朋友吃糖」实验说明：能忍住不吃糖的孩子最终获得额外奖励，而多数孩子忍不住立刻吃掉。',
      ['人倾向即时满足', '棉花糖/吃糖实验', '延迟满足者获得更多回报'],
      '把糖放在桌子上，告诉一群小朋友，如果能不吃桌子上的糖，下午会再给一块。',
      '好习惯一：把每月开支分成4份', -3600000),
    mk('s2', '作者建议怎样避免「月光」？分几份、按什么节奏？',
      '把每月开支分成 4 份，每周分配一份，避免把钱早早花完。',
      ['分成 4 份', '每周一份', '避免月初花光'],
      '我们可以当工资发到手之后，立即把这个月用来支付日常开支的钱分成4份，每周分配一份。',
      '好习惯一：把每月开支分成4份', -7200000),
    mk('s3', '「好记性不如烂笔头」在理财上对应哪个习惯？',
      '对应记账习惯。把以前的开销记录下来，才知道钱花在哪里，也便于后续优化。',
      ['记账', '知道钱花在哪', '便于优化'],
      '不过，好记性不如烂笔头。把以前的开销记录下来，这样我们就知道钱花到了哪里。',
      '好习惯二：养成记账的习惯', -10800000)
  ];
  for (const c of cards) await storage.putCard(c);
  await wait(400);

  state.screen = 'review';
  const mod = await import('../../assets/js/views/library/index.js');
  mod.mount(document.getElementById('app'));
  await wait(1200);

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  const o = document.getElementById('out');
  if (o) o.textContent = 'ERR=' + (e && e.message);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
