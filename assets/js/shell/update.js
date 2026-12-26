/* 左下角「检查更新」按钮 + 软件版本号小字。
   只在 Electron 桌面版（preload 暴露的 window.wbDesktop）启用；
   浏览器版没有这个桥，按钮保持 hidden、不显示假版本号。 */
import { $, toast } from '../lib/ui.js';

let bound = false;

export async function initUpdateUI() {
  const api = window.wbDesktop;
  const btn = $('#updateBtn');
  const verEl = $('#appVersion');
  if (!api) {
    if (btn) btn.hidden = true;
    return;
  }
  if (btn) btn.hidden = false;
  try {
    const v = await api.getAppVersion();
    if (verEl) verEl.textContent = 'v' + v;
  } catch { /* 版本号取不到时留空，不阻塞界面 */ }

  if (btn && !bound) {
    bound = true;
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '检查中…';
      try {
        const s = await api.checkForUpdates();
        if (s?.status === 'not-available') toast(`已是最新版本 v${s.currentVersion || ''}`, 'ok');
        else if (s?.status === 'error') toast('检查更新失败：' + (s.message || '未知错误'), 'warn');
        else if (s?.status === 'dev') toast(s.message || '开发模式不检查更新', 'warn');
        /* available / downloading / downloaded：主进程会弹自己的提醒框，这里不重复提示 */
      } catch (e) {
        toast('检查更新失败：' + (e && e.message ? e.message : e), 'warn');
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    });
  }

  if (api.onUpdateState) {
    api.onUpdateState(s => {
      if (!btn) return;
      if (s?.status === 'downloading') btn.textContent = `下载中 ${s.percent || 0}%`;
      else if (s?.status === 'downloaded') btn.textContent = '待重启安装';
      else if (s?.status === 'checking') btn.textContent = '检查中…';
      else if (!btn.disabled) btn.textContent = '检查更新';
    });
  }
}
