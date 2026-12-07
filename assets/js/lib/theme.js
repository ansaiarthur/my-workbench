/* 全局主题：单一入口，切换时派发事件，iframe 同步器靠事件实时更新而不是轮询 */
import { shellSettings as settings } from './settings.js';

export const THEMES = [
  { id: 'chenwu', group: '恬淡', name: '晨雾' }, { id: 'ouhe', group: '恬淡', name: '藕荷' },
  { id: 'taimi', group: '恬淡', name: '苔米' }, { id: 'wusong', group: '恬淡', name: '雾松' },
  { id: 'xuanzhi', group: '恬淡', name: '宣纸' }, { id: 'qinglan', group: '清朗', name: '湖蓝' },
  { id: 'songbai', group: '清朗', name: '松柏' }, { id: 'daizi', group: '清朗', name: '黛紫' },
  { id: 'zheshi', group: '清朗', name: '赭石' }, { id: 'shanhu', group: '清朗', name: '珊瑚' },
  { id: 'zhuyue', group: '清朗', name: '竹月' }, { id: 'qingshan', group: '清朗', name: '晴山' },
  { id: 'yehang', group: '夜间', name: '夜航' }, { id: 'moye', group: '夜间', name: '墨夜' },
  { id: 'shentan', group: '夜间', name: '深潭' }
];
export const DARK = ['yehang', 'moye', 'shentan'];
export const isDark = id => DARK.includes(id);
export const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function applyTheme(id, persist = true) {
  if (!THEMES.some(t => t.id === id)) id = 'chenwu';
  document.documentElement.setAttribute('data-theme', id);
  const sel = document.querySelector('#themePick');
  if (sel) sel.value = id;
  if (persist) settings.save({ theme: id });
  window.dispatchEvent(new CustomEvent('wb:theme', { detail: { id, dark: isDark(id) } }));
}
export function currentTheme() { return document.documentElement.getAttribute('data-theme') || 'chenwu'; }
