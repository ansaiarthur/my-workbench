/* 阅读模式切换（阶段 5.2a 从 reader.js 抽出）：对照学习 / 专注阅读 / 集中问答（规格第 5 节） */
import { state } from '../state.js';
import { $, toast } from '../../../lib/ui.js';
import { applyUI, saveUI } from './layout.js';
import { renderPanes } from './panes.js';
import { toolbarHTML } from './shell.js';

export async function applyReadingMode(mode) {
  state.ui.reading = mode;
  if (mode === 'focus') {
    state.leftMode = 'hidden'; state.rightOpen = false; state.focus = true;
    document.body.classList.add('focus-mode');
  } else {
    state.focus = false; document.body.classList.remove('focus-mode');
    if (mode === 'qa') {
      state.__prevRightWidth = state.ui.rightWidth;
      state.leftMode = 'icon'; state.rightOpen = true;
      state.ui.rightWidth = Math.max(480, state.ui.rightWidth || 380);
    } else {
      state.leftMode = 'open'; state.rightOpen = true;
      if (state.__prevRightWidth) { state.ui.rightWidth = state.__prevRightWidth; state.__prevRightWidth = null; }
    }
  }
  applyUI();
  await renderPanes();
  $('#readerToolbar').innerHTML = toolbarHTML();
  saveUI();
  toast(mode === 'focus' ? '专注阅读：按 Esc 退出' : mode === 'qa' ? '集中问答：左栏收起，AI 栏加宽' : '对照学习：目录与 AI 并排');
}
