/* 探针 34：AI 回答的 Markdown 渲染 —— 标题/粗体/表格/列表/引用/代码/链接，以及转义安全 */
import { renderChat } from '../../assets/js/views/library/ai.js';
import { state } from '../../assets/js/views/library/state.js';

const out = [];
window.addEventListener('unhandledrejection', e => { out.push('REJ=' + (e.reason && e.reason.message)); document.getElementById('out').textContent = out.join(' | '); });
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };

const SAMPLE = [
  '## 一句话定义',
  '',
  '利率走廊是央行给**短期市场利率**设的"上下沿"。',
  '',
  '| 位置 | 工具 | 作用逻辑 |',
  '|---|---|---|',
  '| 天花板 | **常备回购便利** | 银行缺钱时拿它 |',
  '| 地板 | **隔夜逆回购** | 货币基金存钱 |',
  '',
  '- 第一点',
  '- 第二点',
  '',
  '1. 步骤一',
  '2. 步骤二',
  '',
  '> 引用一句话',
  '',
  '`inline code` 与 [正常链接](https://example.com)',
  '',
  '```js',
  'const a = 1 < 2;',
  '```',
  '',
  '[坏链接](javascript:alert(1)) <script>alert(1)</script>'
].join('\n');

try {
  const list = document.createElement('div');
  list.id = 'chatList';
  document.getElementById('app')?.append(list) || document.body.append(list);

  state.chat = [
    { role: 'user', content: '**用户不该被加粗**' },
    { role: 'ai', content: SAMPLE }
  ];
  renderChat();

  const q = sel => list.querySelectorAll(sel).length;
  const ai = list.querySelectorAll('.msg.ai')[0];
  const user = list.querySelectorAll('.msg.user')[0];
  const text = ai.textContent || '';

  log('h4=' + q('h4') + ' strong=' + q('strong') + ' table=' + q('table') +
    ' tr=' + q('tbody tr') + ' li=' + q('li') + ' quote=' + q('blockquote') +
    ' pre=' + q('pre.md-code') + ' code=' + q('code'));
  log('raw=' + (text.includes('**') || text.includes('##')) +
    ' link=' + (q('a[href="https://example.com"]') === 1) +
    ' jsHref=' + q('a[href^="javascript"]') +
    ' scriptTag=' + q('script'));
  log('preText=' + (ai.querySelector('pre code')?.textContent || '').trim());
  const csH = getComputedStyle(ai.querySelector('h4'));
  const csS = getComputedStyle(ai.querySelector('strong'));
  log('style h4=' + csH.fontSize + '/' + csH.fontWeight + ' strong=' + csS.fontWeight);
  log('userPlain=' + (!user.querySelector('strong') && (user.textContent || '').includes('**')));

  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
} catch (e) {
  log('ERR=' + (e && e.message));
  const d = document.createElement('div'); d.id = '__probeDone'; document.body.append(d);
}
