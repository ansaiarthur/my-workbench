/* 随手记截图场景
   用法：node tools/shots/cdp-notes-shot.js [outPrefix] [theme] */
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
  settings.save({ theme: THEME });
  applyTheme(THEME);

  /* 造一批有代表性的便签：长文/短文/置顶/多标签/各种颜色 */
  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  const iso = (minusMin) => new Date(now - minusMin * 60000).toISOString();
  const seed = [
    { title: '定投的三个前提', content: '1. 有一笔长期不用的钱\n2. 能接受短期波动\n3. 相信指数长期向上\n\n这三条缺一条，定投就会变成折磨。', color: 'moss', tags: ['理财', '想法'], pinned: true, updatedAt: iso(8) },
    { title: '', content: '想做一个「每天只记一件事」的小工具，不要分类、不要标签，打开就写，写完就关。', color: 'sand', tags: [], pinned: false, updatedAt: iso(45) },
    { title: '读完《漫步华尔街》第9章', content: '多样化能消除非系统风险，但系统风险无法通过分散消除。这就是为什么资产配置比选股更重要。', color: 'slate', tags: ['读书', '理财'], pinned: false, updatedAt: iso(180) },
    { title: '待办：整理书架', content: '把去年买的书按「读完 / 在读 / 没动」分三堆，没动的考虑送人。', color: 'plum', tags: ['待办'], pinned: false, updatedAt: iso(60 * 26) },
    { title: '', content: '灵感：把复习卡片的「四档自评」改成三档试试？四档可能反而增加决策负担。', color: 'teal', tags: ['想法'], pinned: false, updatedAt: iso(60 * 50) },
    { title: '一句话记录', content: '今天想明白一件事：工具的价值不在功能多，而在不打断思路。', color: 'moss', tags: [], pinned: false, updatedAt: iso(60 * 72) },
    { title: '指数基金挑选三条', content: '规模小于1亿不选；费用越低越好；追踪误差越小越好。', color: 'sand', tags: ['理财'], pinned: false, updatedAt: iso(60 * 96) },
    { title: '', content: '看了一段关于「深度工作」的讨论，想起自己最容易进入心流的时刻是清晨写代码的那一小时。', color: 'slate', tags: ['想法', '读书'], pinned: false, updatedAt: iso(60 * 120) }
  ];
  for (const s of seed) {
    await noteStore.saveNote({
      id: 'shot' + Math.random().toString(36).slice(2, 9),
      title: s.title, content: s.content, color: s.color, tags: s.tags, pinned: s.pinned,
      createdAt: s.updatedAt, updatedAt: s.updatedAt, fileName: ''
    });
  }

  mount($('#app'));
  await wait(700);

  window.__setScene = async (name) => {
    if (name === '1-wall') {
      /* 便签墙（默认） */
      document.querySelector('[data-act="notes-mode"][data-v="wall"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
    } else if (name === '2-list') {
      document.querySelector('[data-act="notes-mode"][data-v="list"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
    } else if (name === '3-form') {
      document.querySelector('[data-act="notes-new"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(500);
      const ta = document.querySelector('#nfContent');
      if (ta) { ta.value = '试试自动保存：边写边落盘，关掉窗口也不会丢。'; ta.dispatchEvent(new Event('input', { bubbles: true })); }
      const ti = document.querySelector('#nfTitle');
      if (ti) { ti.value = '一条新灵感'; ti.dispatchEvent(new Event('input', { bubbles: true })); }
      await wait(700);
    } else if (name === '4-settings') {
      document.querySelector('[data-act="notes-settings"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(600);
    }
  };
  window.__shotReady = true;
})();
