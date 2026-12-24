/* 截图场景：随手记四项增强（列数面板 / 拖拽 / 回收站）
   用法：node tools/shots/cdp-notes2-shot.js [outPrefix] [theme] */
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { mount } from '../../assets/js/views/notes/index.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const THEME = new URLSearchParams(location.search).get('theme') || 'chenwu';

(async () => {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: THEME, notes: { wallColumns: 4, viewMode: 'wall' } });
  applyTheme(THEME);

  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  const iso = m => new Date(now - m * 60000).toISOString();
  const seed = [
    { t: '定投的三个前提', c: '1. 有一笔长期不用的钱\n2. 能接受短期波动\n3. 相信指数长期向上\n\n这三条缺一条，定投就会变成折磨。', col: 'moss', tags: ['理财'], pin: true, ago: 8 },
    { t: '', c: '想做一个「每天只记一件事」的小工具，不要分类、不要标签，打开就写，写完就关。', col: 'sand', tags: [], pin: false, ago: 45 },
    { t: '读完《漫步华尔街》第9章', c: '多样化能消除非系统风险，但系统风险无法通过分散消除。这就是为什么资产配置比选股更重要。', col: 'slate', tags: ['读书', '理财'], pin: false, ago: 180 },
    { t: '待办：整理书架', c: '把去年买的书按「读完 / 在读 / 没动」分三堆，没动的考虑送人。', col: 'plum', tags: ['待办'], pin: false, ago: 60 * 26 },
    { t: '', c: '灵感：把复习卡片的「四档自评」改成三档试试？四档可能反而增加决策负担。', col: 'teal', tags: ['想法'], pin: false, ago: 60 * 50 },
    { t: '一句话记录', c: '今天想明白一件事：工具的价值不在功能多，而在不打断思路。', col: 'moss', tags: [], pin: false, ago: 60 * 72 },
    { t: '指数基金挑选三条', c: '规模小于1亿不选；费用越低越好；追踪误差越小越好。', col: 'sand', tags: ['理财'], pin: false, ago: 60 * 96 },
    { t: '', c: '看了一段关于「深度工作」的讨论，想起自己最容易进入心流的时刻是清晨写代码的那一小时。', col: 'slate', tags: ['想法', '读书'], pin: false, ago: 60 * 120 },
    { t: '五副透镜的具体用法', c: '这五副透镜不是并列清单，**是有依赖顺序的**。顺序错了，结论会反向。\n\n正确的链条是：\n\n**动机 → 约束 → 分配 → 演化**', col: 'moss', tags: ['想法'], pin: false, ago: 60 * 140 }
  ];
  let i = 0;
  for (const s of seed) {
    await noteStore.saveNote({
      id: 'shot2-' + (i++), title: s.t, content: s.c, color: s.col, tags: s.tags, pinned: s.pin,
      order: i, createdAt: iso(s.ago), updatedAt: iso(s.ago), fileName: ''
    });
  }
  /* 预置一条回收站数据，让截图能看到回收站胶囊与投放区计数 */
  const first = (await noteStore.listNotes())[0];
  await noteStore.recycle(first.id);

  mount($('#app'));
  await wait(800);

  const closePanel = () => { document.querySelector('#colPanel')?.remove(); };
  const clearDragMarks = () => document.querySelectorAll('.note-card,.note-row')
    .forEach(c => c.classList.remove('dragging', 'drop-target'));

  window.__setScene = async (name) => {
    if (name === '1-wall') {
      /* 默认就是墙视图，不要点墙按钮 —— 点了会弹出列数面板（二次点击语义） */
      closePanel(); clearDragMarks();
      await wait(500);
    } else if (name === '2-colpanel') {
      /* 已在墙视图，点一次墙按钮即弹面板（这就是「二次点击」的实际路径：
         当前是墙 → 再点墙 = 调列数）。点完立刻选 6 列展示选中态。 */
      closePanel(); clearDragMarks();
      const btn = document.querySelector('[data-act="notes-mode"][data-v="wall"]');
      btn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
      document.querySelector('#colPanel .col-opt[data-v="6"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(600);
    } else if (name === '3-drag') {
      /* 展示拖拽落点提示：手动加状态类（真实拖拽需要鼠标按住，截图脚本做不到） */
      closePanel();
      const cards = document.querySelectorAll('.note-card');
      if (cards[0]) cards[0].classList.add('dragging');
      if (cards[3]) cards[3].classList.add('drop-target');
      const zone = document.querySelector('#trashZone');
      if (zone) zone.classList.add('hot');
      await wait(300);
    } else if (name === '4-trash') {
      closePanel(); clearDragMarks();
      document.querySelector('#trashZone')?.classList.remove('hot');
      const chip = Array.from(document.querySelectorAll('[data-act="notes-tag"]')).find(c => c.dataset.v === '已回收');
      chip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(600);
    }
  };
  window.__shotReady = true;
})();
