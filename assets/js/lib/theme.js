/* 全局主题：单一入口，切换时派发事件，iframe 同步器靠事件实时更新而不是轮询 */
import { shellSettings as settings } from './settings.js';

/* color 是左下角「外观设置」色板用的代表色，取自各主题的 --accent。
   放这里而不是让配置面板去读 CSS 变量：没切换过去的主题变量读不到。 */
export const THEMES = [
  { id: 'chenwu', group: '恬淡', name: '晨雾', color: '#4A6F8A' },
  { id: 'ouhe', group: '恬淡', name: '藕荷', color: '#8B7A8E' },
  { id: 'taimi', group: '恬淡', name: '苔米', color: '#7E8A5A' },
  { id: 'wusong', group: '恬淡', name: '雾松', color: '#5C7E7B' },
  { id: 'xuanzhi', group: '恬淡', name: '宣纸', color: '#4A4A48' },
  { id: 'qinglan', group: '清朗', name: '湖蓝', color: '#2E6E9E' },
  { id: 'songbai', group: '清朗', name: '松柏', color: '#3E6B4C' },
  { id: 'daizi', group: '清朗', name: '黛紫', color: '#6A5A93' },
  { id: 'zheshi', group: '清朗', name: '赭石', color: '#A5703C' },
  { id: 'shanhu', group: '清朗', name: '珊瑚', color: '#BE6058' },
  { id: 'zhuyue', group: '清朗', name: '竹月', color: '#2F7A6E' },
  { id: 'qingshan', group: '清朗', name: '晴山', color: '#3E7C74' },
  { id: 'yehang', group: '夜间', name: '夜航', color: '#6FA3C4' },
  { id: 'moye', group: '夜间', name: '墨夜', color: '#93A7BE' },
  { id: 'shentan', group: '夜间', name: '深潭', color: '#6FB3A5' }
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
