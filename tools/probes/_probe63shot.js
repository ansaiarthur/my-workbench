/* 探针 63 截图版：把便签墙摆好，并暴露 window.__shot(name) 供截图脚本驱动。
   为什么单独一支而不是复用 _probe63：断言探针会把数据搅乱（拖来拖去），
   截图需要稳定的画面。这是项目既有做法（_probe59shot 同理）。 */
import { noteStore } from '../../assets/js/lib/noteStore.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { mount } from '../../assets/js/views/notes/index.js';

const log = s => { document.getElementById('out').textContent = s; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

const THEME = new URLSearchParams(location.search).get('theme') || 'chenwu';

const SAMPLES = [
  ['本周要做的三件事', '把阅读器的目录折叠状态记下来；\n顺手把随手记的列数调到 5 列试试。', 'moss', ['计划']],
  ['想法', '便签墙如果能在拖动时把周围便签推开，会比松手后整面墙重排自然得多。', 'sand', ['交互']],
  ['读到一半', '《人类简史》第三章讲认知革命，提到「虚构故事」是智人协作的关键。', 'slate', ['阅读']],
  ['购物', '咖啡豆、滤纸、牛奶', 'teal', []],
  ['', '随手记最重要的不是分类，而是「打开就能写」。', 'plum', ['原则']],
  ['会议记录', '确认三件事：\n1. 备份端到端回归\n2. 补学习埋点\n3. 复习统计面板', 'moss', ['工作']],
  ['摘抄', '真正的阅读不是记住所有细节，而是让书里的某句话在某个时刻突然变得有用。', 'sand', []],
  ['待验证', '拖拽落点按上下半区判断，长列表里会不会比固定插后面更容易误操作？', 'slate', ['交互']],
  ['周末', '去图书馆还书，顺便看看有没有新的散文集。', 'teal', []],
  ['灵感', '便签的颜色不该写死，应该跟着主题走——深色主题下浅色便签会刺眼。', 'plum', ['设计']],
  ['清单', '导出 JSON\n导出 Markdown\n导入 JSON', 'moss', []],
  ['一句话', '写下即完成一半。', 'sand', ['原则']]
];

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: THEME });
  applyTheme(THEME);
  /* 4 列在 1600px 宽下能看清每张便签，也留出推开的观察空间 */
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 4, viewMode: 'wall' } });

  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  for (let i = 0; i < SAMPLES.length; i++) {
    const [title, content, color, tags] = SAMPLES[i];
    await noteStore.saveNote({
      id: 'shot-' + i, title, content, color, tags,
      pinned: i === 1, order: i,
      createdAt: new Date(now - i * 3600000).toISOString(),
      updatedAt: new Date(now - i * 3600000).toISOString(), fileName: ''
    });
  }

  const root = $('#app');
  mount(root);
  await wait(900);
  log('READY');

  /* 截图驱动：name = wall | dragging */
  window.__shot = async name => {
    /* 先复位：把可能残留的拖拽状态清掉 */
    if (document.querySelector('.note-placeholder')) {
      const ev = new Event('dragend', { bubbles: true });
      document.querySelector('.note-card.dragging')?.dispatchEvent(ev);
      await wait(300);
    }
    if (name === 'wall') {
      log('SHOT wall');
      return true;
    }
    if (name === 'dragging') {
      const cards = $$('.note-card');
      if (cards.length < 8) return false;
      const src = cards[0];
      /* 拖起第一张，然后把占位块推到另一列中间那张卡上 ——
         画面里能同时看到「原位的空档」与「目标处的占位块把下面推开」。 */
      const ev = new Event('dragstart', { bubbles: true, cancelable: true });
      const store = new Map();
      ev.dataTransfer = {
        setData: (k, v) => store.set(k, v), getData: k => store.get(k) || '',
        effectAllowed: 'move', dropEffect: 'move', files: [], items: [], types: ['text/plain']
      };
      src.dispatchEvent(ev);
      await wait(260);

      const cols = $$('.notes-wall-col');
      const tgtCol = cols[1] || cols[0];
      const tcards = Array.from(tgtCol.querySelectorAll('.note-card'));
      const target = tcards[1] || tcards[0];
      if (target) {
        const r = target.getBoundingClientRect();
        const ov = new Event('dragover', { bubbles: true, cancelable: true });
        ov.dataTransfer = ev.dataTransfer;
        ov.clientY = r.top + r.height * 0.75;
        target.dispatchEvent(ov);
        target.classList.add('drop-target');
      }
      await wait(420);
      log('SHOT dragging');
      return true;
    }
    return false;
  };
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
}
