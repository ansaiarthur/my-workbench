/* 探针 66 截图版：随手记第四轮改造后的视觉验收
   暴露 window.__shot(name)，name: wall | list | tag | dragging | arc | settings */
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
  ['本周待办', '## 本周三件事\n\n- **修复** 拖拽 -> 松手吸附\n- 补完 *标签筛选* 动画\n- 回收站改成弧形区域\n\n> 记下来就不容易忘', 'moss', ['计划', '工作'], true],
  ['交互想法', '便签墙拖动时，周围便签应该**提前让位**，而不是松手后整墙重排 → 这样才自然。', 'sand', ['交互', '设计'], true],
  ['读到一半', '《人类简史》第三章讲认知革命，提到「虚构故事」是智人协作的关键。', 'slate', ['阅读'], false],
  ['购物清单', '咖啡豆、滤纸、牛奶', 'teal', [], false],
  ['原则', '随手记最重要的不是分类，而是「打开就能写」。', 'plum', ['原则'], false],
  ['会议记录', '1. 备份端到端回归\n2. 补学习埋点\n3. 复习统计面板', 'moss', ['工作'], false],
  ['摘抄', '真正的阅读不是记住所有细节，而是让书里某句话在某个时刻突然变得有用。', 'sand', ['阅读'], false],
  ['待验证', '拖拽落点按上下半区判断，长列表里会不会更容易误操作？', 'slate', ['交互'], false],
  ['周末', '去图书馆还书，顺便看看有没有新的散文集。', 'teal', [], false],
  ['设计', '便签颜色不该写死，应该跟着主题走——深色主题下浅色便签会刺眼。', 'plum', ['设计'], false],
  ['导出格式', '- JSON：完整结构，可再导入\n- Markdown：给人读，方便丢进别的笔记软件', 'moss', ['工作'], false],
  ['一句话', '写下即完成一半。', 'sand', ['原则'], false]
];

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: THEME });
  applyTheme(THEME);
  settings.save({ notes: { ...(settings.get().notes || {}), wallColumns: 4, viewMode: 'wall' } });

  await noteStore.init();
  for (const n of await noteStore.listNotes()) await noteStore.deleteNote(n.id);
  const now = Date.now();
  for (let i = 0; i < SAMPLES.length; i++) {
    const [title, content, color, tags, pinned] = SAMPLES[i];
    await noteStore.saveNote({
      id: 'shot-' + i, title, content, color, tags, pinned,
      order: i,
      createdAt: new Date(now - i * 3600000).toISOString(),
      updatedAt: new Date(now - i * 3600000).toISOString(), fileName: ''
    });
  }

  mount($('#view'));
  await wait(900);
  log('READY');

  const mk = type => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    const st = new Map();
    e.dataTransfer = {
      setData: (k, v) => st.set(k, v), getData: k => st.get(k) || '',
      effectAllowed: 'move', dropEffect: 'move',
      files: [], items: [], types: ['text/plain']
    };
    return e;
  };

  window.__shot = async name => {
    /* 复位：清掉可能残留的拖拽状态 */
    if ($('.note-placeholder')) {
      $('.note-card.dragging')?.dispatchEvent(mk('dragend'));
      await wait(250);
    }
    if (name === 'wall') { log('SHOT wall'); return true; }

    if (name === 'list') {
      $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'list')?.click();
      await wait(500);
      log('SHOT list');
      return true;
    }

    if (name === 'tag') {
      /* 回到墙，点「#交互」筛选 */
      $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall')?.click();
      await wait(400);
      const chip = $$('[data-act="notes-tag"]').find(c => c.dataset.v === '交互');
      chip?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(700);
      log('SHOT tag filtered=' + chip?.textContent);
      return true;
    }

    if (name === 'dragging' || name === 'arc') {
      /* 确保在墙视图且无筛选 */
      $$('[data-act="notes-mode"]').find(b => b.dataset.v === 'wall')?.click();
      await wait(400);
      $$('[data-act="notes-tag"]').find(c => c.dataset.v === '')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await wait(600);

      const cards = $$('.note-card');
      if (cards.length < 6) return false;
      const src = cards[0];
      src.dispatchEvent(mk('dragstart'));
      await wait(260);

      if (name === 'dragging') {
        const cols = $$('.notes-wall-col');
        const tgtCol = cols[2] || cols[1] || cols[0];
        const tcards = Array.from(tgtCol.querySelectorAll('.note-card'));
        const target = tcards[1] || tcards[0];
        if (target) {
          const r = target.getBoundingClientRect();
          const e = mk('dragover');
          e.clientX = r.left + r.width / 2;
          e.clientY = r.top + r.height * 0.8;
          target.dispatchEvent(e);
        }
        await wait(420);
        log('SHOT dragging');
        return true;
      }

      /* arc：把指针移到回收弧区域 */
      const page = $('.notes-page');
      const arc = $('#trashArc');
      const ar = arc.getBoundingClientRect();
      const e = mk('dragover');
      e.clientX = ar.left + ar.width / 2;
      e.clientY = ar.top + ar.height / 2;
      page.dispatchEvent(e);
      await wait(500);
      log('SHOT arc visible=' + arc.classList.contains('show'));
      return true;
    }

    if (name === 'settings') {
      $('#notesSettings')?.click();
      await wait(600);
      log('SHOT settings');
      return true;
    }
    return false;
  };
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
}
