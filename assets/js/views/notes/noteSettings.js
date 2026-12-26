/* 随手记 · 设置弹窗（存储位置 / 导出 JSON·Markdown / 导入 JSON）（阶段 5.2b 从 notes/index.js 抽出）
   ────────────────────────────────────────────────────────────────
   用户第四轮明确：设置入口放在标签筛选行右侧，里面「暂时只有存储位置的设置」。
   只做存储位置（含条数与占用这类同源信息）与导出/导入这类存储工具，不再堆别的偏好项。
   导出/导入走阶段 2 的 notesBackup 统一信封（含设置；旧格式也认）。 */
import { esc, toast, modal, closeModal, download } from '../../lib/ui.js';
import { noteStore } from '../../lib/noteStore.js';
import notesManifest from './manifest.js';
import { backupFileName } from '../../lib/moduleBackup.js';
import { notesBackup } from './backup.js';
import { loadNotes } from './noteActions.js';

export async function openSettings() {
  let info;
  try { info = await noteStore.info(); }
  catch (e) { toast('读取存储信息失败：' + (e && e.message ? e.message : e), 'warn'); return; }

  const kb = info.bytes < 1024 ? `${info.bytes} B` : info.bytes < 1048576 ? `${(info.bytes / 1024).toFixed(1)} KB` : `${(info.bytes / 1048576).toFixed(2)} MB`;
  const body = modal('随手记设置', `
    <div class="notes-set">
      <div class="notes-set-h">存储位置</div>
      <div class="kv"><span class="k">当前位置</span><span>${esc(info.location)}</span></div>
      <div class="kv"><span class="k">存储方式</span><span>${esc(info.label)}</span></div>
      <div class="kv"><span class="k">便签条数</span><span>${info.count} 条${info.recycledCount ? `（回收站 ${info.recycledCount} 条）` : ''}</span></div>
      <div class="kv"><span class="k">占用空间</span><span>${kb}</span></div>
    </div>
    <div class="hint mt12">
      ${info.locationEditable
        ? '可以更换存储位置，数据会全量迁移。'
        : '当前使用浏览器本地库，<b>位置不可更改</b>。数据只存在这台电脑的当前浏览器里，清理浏览器数据会一并删除——请定期用下面的按钮导出备份。'}
    </div>
    <div class="hint">随手记的数据与图书馆<b>完全独立</b>：不参与图书馆的备份与全局搜索，也不会出现在书内页面。</div>`,
    `<button class="btn sm" data-act="notes-export-json">导出 JSON</button>
     <button class="btn sm" data-act="notes-export-md">导出 Markdown</button>
     <button class="btn sm" data-act="notes-import">导入 JSON</button>
     <button class="btn sm primary" data-act="close-modal">关闭</button>`);

  const mask = body.closest('.modal-mask');
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    if (act === 'notes-export-json' || act === 'notes-export-md') {
      const fmt = act === 'notes-export-json' ? 'json' : 'md';
      try {
        if (fmt === 'json') {
          /* 阶段 2：统一信封 + 带 mw.module.notes 设置（文件名 随手记-v版本-时间.json） */
          const r = await notesBackup.export();
          toast(`已导出 ${r.notes} 条便签（含设置）`, 'ok');
        } else {
          const r = await noteStore.exportAll('md');
          /* 文件名统一规则：模块名-v模块版本-YYYYMMDD-HHmm（P0-3） */
          download(backupFileName(notesManifest, 'md'), r.content, r.mime);
          toast(`已导出 ${info.count} 条便签`, 'ok');
        }
      } catch (err) { toast('导出失败：' + (err && err.message ? err.message : err), 'warn'); }
    } else if (act === 'notes-import') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        try {
          /* 新格式（含设置）与旧格式（__app=my-workbench-notes）都认 */
          const r = await notesBackup.import(inp.files[0]);
          closeModal();
          if (r.settings) {
            /* 设置已恢复（列数/视图）→ 刷新页面让随手记按新设置重新渲染 */
            toast(`已导入 ${r.notes} 条便签，设置已恢复`, 'ok');
            setTimeout(() => location.reload(), 600);
          } else {
            await loadNotes();
            toast(`已导入 ${r.notes} 条便签`, 'ok');
          }
        } catch (err) { toast('导入失败：' + (err && err.message ? err.message : err), 'warn'); }
      };
      inp.click();
    }
  });
}
