/* 探针 72：左下角外观设置（P1-2）
   ────────────────────────────────────────────────────────────────
   ① 顶栏不再有主题下拉（#themePick 不存在）
   ② 左下角有「外观设置」按钮
   ③ 点开面板：15 个主题圆点、三组（恬淡/清朗/夜间）
   ④ 点一个主题：html[data-theme] 变化、mw.shell 持久化、wb:theme 事件派发
   ⑤ 点面板外关闭；重开时当前主题高亮
   ⑥ 当前主题名称显示正确 */
import { THEMES } from '../../assets/js/lib/theme.js';
import { shellSettings } from '../../assets/js/lib/settings.js';

const out = [];
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + x : '')); } };

try {
  await wait(1500);

  /* ① 顶栏主题下拉已移除 */
  check('no-topbar-theme-select', !document.getElementById('themePick'));
  /* ② 左下角入口存在 */
  check('appearance-button', !!document.getElementById('appearanceBtn'));

  /* 先确保从一个已知主题开始 */
  shellSettings.save({ theme: 'chenwu' });
  document.documentElement.setAttribute('data-theme', 'chenwu');

  /* ③ 打开面板 */
  $('#appearanceBtn').click();
  await wait(200);
  const panel = $('#appearancePanel');
  check('panel-opens', !!panel);
  const dots = $$('#appearancePanel .ap-dot');
  log('DOTS=' + dots.length + ' GROUPS=' + $$('#appearancePanel .ap-group-name').map(n => n.textContent).join(','));
  check('dot-count', dots.length === THEMES.length, dots.length + ' vs ' + THEMES.length);
  const groupNames = $$('#appearancePanel .ap-group-name').map(n => n.textContent);
  check('groups', ['恬淡', '清朗', '夜间'].every(g => groupNames.includes(g)), groupNames.join(','));
  check('current-name', ($('#apCurrent')?.textContent || '') === '晨雾', $('#apCurrent')?.textContent);

  /* ④ 切换到夜航 */
  let themeEvents = 0;
  window.addEventListener('wb:theme', () => themeEvents++);
  const yehang = dots.find(d => d.dataset.themeId === 'yehang');
  check('dot-has-yeheng', !!yehang);
  yehang?.click();
  await wait(250);
  check('theme-applied', document.documentElement.getAttribute('data-theme') === 'yehang', document.documentElement.getAttribute('data-theme'));
  check('theme-persisted', shellSettings.get().theme === 'yehang', shellSettings.get().theme);
  check('theme-event', themeEvents >= 1, themeEvents);
  check('current-name-updates', ($('#apCurrent')?.textContent || '') === '夜航', $('#apCurrent')?.textContent);
  check('active-dot', yehang?.classList.contains('on'), yehang?.className);

  /* ⑤ 点面板外关闭 */
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await wait(200);
  check('panel-closes-outside', !$('#appearancePanel'), !!$('#appearancePanel'));

  /* 重开：当前主题仍高亮 */
  $('#appearanceBtn').click();
  await wait(200);
  check('panel-reopens', !!$('#appearancePanel'));
  const active = $('#appearancePanel .ap-dot.on');
  check('reopen-active-theme', active?.dataset.themeId === 'yehang', active?.dataset.themeId);
  $('#appearancePanel')?.remove();

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
}
