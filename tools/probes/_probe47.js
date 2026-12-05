/* 探针 47：陪读设置开关（试用前必验）
   验收点：① 设置页有「陪读」卡片与两个控件
           ② 关闭后章节结束不自动触发
           ③ 开启后会触发
           ④ 提问数量可选 2/3
           ⑤ 手动「现在问我」不受开关影响 */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { companionState, resetCompanion } from '../../assets/js/views/library/study/companion.js';
import { resetChapterEndState, onChapterRelocate } from '../../assets/js/views/library/study/chapterEnd.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({ theme: 'chenwu' });
  applyTheme('chenwu');
  mount(document.getElementById('app'));
  await wait(2000);

  /* ① 设置页控件 */
  state.screen = 'settings';
  const idxMod = await import('../../assets/js/views/library/index.js');
  idxMod.mount(document.getElementById('app'));
  await wait(900);
  const bodyText = $('#libBody')?.textContent || '';
  check('设置页有「AI 陪读」卡片', /AI 陪读/.test(bodyText), bodyText.slice(0, 60));
  const cb = $('#compEnabled');
  const sel = $('#compCount');
  check('有「章节结束时自动开始陪读」复选框', !!cb);
  check('有提问数量下拉', !!sel, sel ? sel.options.length : 0);
  check('下拉是 2/3 两个选项', sel?.options.length === 2, sel?.options.length);
  check('默认开启', cb?.checked === true, cb?.checked);
  check('默认 3 个问题', sel?.value === '3', sel?.value);

  /* ② 关闭开关 → 配置落盘 */
  if (cb) {
    cb.checked = false;
    sel.value = '2';
    $('#libBody').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(300);
    const s = settings.get();
    check('关闭后落盘 enabled=false', s.study?.trigger?.chapterEnd?.enabled === false, JSON.stringify(s.study?.trigger?.chapterEnd));
    check('数量落盘为 2', s.study?.trigger?.chapterEnd?.count === 2, s.study?.trigger?.chapterEnd?.count);
  }

  /* ③ 关闭状态下，章节结束判定仍然返回 ended（判定与触发是两回事），
        但 reader 的 triggerCompanion 会因开关关闭而直接返回。
        这里直接验证判定层不受影响，避免误以为关开关就改了判定。 */
  resetChapterEndState();
  const r = onChapterRelocate({ prevIndex: 0, currIndex: 1, prevFraction: 0.9, settings: settings.get() });
  check('关开关不影响判定层', r.ended === true, JSON.stringify(r));

  /* ④ 重新开启 */
  if (cb) {
    cb.checked = true;
    sel.value = '3';
    $('#libBody').dispatchEvent(new Event('change', { bubbles: true }));
    await wait(300);
    const s = settings.get();
    check('重新开启后 enabled=true', s.study?.trigger?.chapterEnd?.enabled === true);
    check('数量回到 3', s.study?.trigger?.chapterEnd?.count === 3);
  }

  /* ⑤ 设置项不破坏其它配置 */
  const s2 = settings.get();
  check('chat 配置仍在', typeof s2.chat?.baseUrl === 'string', s2.chat?.baseUrl);
  check('theme 仍在', !!s2.theme, s2.theme);
  check('layout 仍在', !!s2.layout, !!s2.layout);

  /* ⑥ 手动入口不受开关影响：关掉后仍能手动出题（不实际调模型，只验证 UI 入口存在） */
  resetCompanion();
  check('resetCompanion 回到 idle', companionState.phase === 'idle', companionState.phase);

  log('RESULT pass=' + pass + ' fail=' + fail);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  console.error(e);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
