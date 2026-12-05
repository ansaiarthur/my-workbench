/* 探针 47c：打开设置页供截图 */
import { mount } from '../../assets/js/views/library/index.js';
import { state } from '../../assets/js/views/library/state.js';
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

  state.screen = 'settings';
  const mod = await import('../../assets/js/views/library/index.js');
  mod.mount(document.getElementById('app'));
  await wait(1000);

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  const o = document.getElementById('out');
  if (o) o.textContent = 'ERR=' + (e && e.message);
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
