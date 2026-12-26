/* 全局主题：单一入口，切换时派发事件，iframe 同步器靠事件实时更新而不是轮询 */
import { shellSettings as settings } from './settings.js';

/* color 是左下角「外观设置」色板用的代表色，取自各主题的 --accent。
   放这里而不是让配置面板去读 CSS 变量：没切换过去的主题变量读不到。 */
export const THEMES = [
  /* bg / ink 是主题的页面底色与正文色（来自 main.css 的 --bg / --text，供外观面板的迷你阅读预览用） */
  { id: 'chenwu', group: '恬淡', name: '晨雾', color: '#4A6F8A', bg: '#FAF9F7', ink: '#33312E' },
  { id: 'ouhe', group: '恬淡', name: '藕荷', color: '#8B7A8E', bg: '#FAF8F9', ink: '#332F34' },
  { id: 'taimi', group: '恬淡', name: '苔米', color: '#7E8A5A', bg: '#FAF8F2', ink: '#33302A' },
  { id: 'wusong', group: '恬淡', name: '雾松', color: '#5C7E7B', bg: '#F7F9F9', ink: '#2E3433' },
  { id: 'xuanzhi', group: '恬淡', name: '宣纸', color: '#4A4A48', bg: '#FCFCFB', ink: '#2E2E2C' },
  { id: 'qinglan', group: '清朗', name: '湖蓝', color: '#2E6E9E', bg: '#EDF4F9', ink: '#22303B' },
  { id: 'songbai', group: '清朗', name: '松柏', color: '#3E6B4C', bg: '#EFF5ED', ink: '#26302A' },
  { id: 'daizi', group: '清朗', name: '黛紫', color: '#6A5A93', bg: '#F4F1F9', ink: '#2D2A37' },
  { id: 'zheshi', group: '清朗', name: '赭石', color: '#A5703C', bg: '#F7F1E9', ink: '#312B22' },
  { id: 'shanhu', group: '清朗', name: '珊瑚', color: '#BE6058', bg: '#F8F1EF', ink: '#312A28' },
  { id: 'zhuyue', group: '清朗', name: '竹月', color: '#2F7A6E', bg: '#EDF6F4', ink: '#22312F' },
  { id: 'qingshan', group: '清朗', name: '晴山', color: '#3E7C74', bg: '#F4F8F6', ink: '#23302C' },
  { id: 'yehang', group: '夜间', name: '夜航', color: '#6FA3C4', bg: '#1B2025', ink: '#DFE4E8' },
  { id: 'moye', group: '夜间', name: '墨夜', color: '#93A7BE', bg: '#1E1E20', ink: '#E2E2E0' },
  { id: 'shentan', group: '夜间', name: '深潭', color: '#6FB3A5', bg: '#161F20', ink: '#DEE7E4' }
];
/* 阶段 8：外观色板的分组标签（对比度 / 护眼取向），与主题名一起显示 */
export const THEME_GROUP_TAGS = { 恬淡: '低饱和 · 护眼', 清朗: '明亮 · 高对比', 夜间: '深色 · 夜间' };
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
