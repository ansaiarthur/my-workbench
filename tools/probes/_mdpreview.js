import { renderChat } from './js/views/library/ai.js';
import { state } from './js/views/library/state.js';

const SAMPLE = [
  '## 一句话定义',
  '',
  '利率走廊是央行给**短期市场利率**设的“上下沿”。',
  '',
  '| 位置 | 工具 | 作用逻辑 |',
  '|---|---|---|',
  '| 天花板 | **常备回购便利** | 银行缺钱时拿它 |',
  '| 地板 | **隔夜逆回购** | 货币基金存钱 |',
  '',
  '- 第一点',
  '- 第二点',
  '',
  '> 引用一句话',
  '',
  '`inline code` 与 [正常链接](https://example.com)'
].join('\n');

state.chat = [{ role: 'ai', content: SAMPLE, mode: '内部知识' }];
renderChat();
window.__probeDone = true;
