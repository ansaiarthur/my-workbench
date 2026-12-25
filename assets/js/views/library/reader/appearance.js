/* 阅读器「排版与外观」弹窗（阶段 5.2a 从 reader.js 抽出）
   appearancePop：字号/行距/段距/首行缩进/页宽模式/字体选择与上传/强制排版；
   滑块拖动实时改 state.layout 并 applyLayout + restoreCfi（按 CFI 精确回位）。 */
import { state } from '../state.js';
import { $, esc, toast, modal, confirmBox } from '../../../lib/ui.js';
import { fontProvider } from '../../../lib/fontProvider.js';
import { textAvailWidth, effectiveInlineSize, applyLayout } from './layout.js';
import { restoreCfi } from './pagination.js';

export function appearancePop() {
  const L = state.layout;
  /* 滑块旁的数值必须随拖动实时更新，所以每个 label 里放一个独立的 <b> 承接。
     原来把数值写死在 label 文本里（「字号（17px）」），而 modal 只渲染一次，
     拖动时自然纹丝不动 —— 这是用户反馈的第 3 个问题。
     id 用 layXxxVal 统一命名，下面 syncLayVals() 一处刷新。 */
  const avail = textAvailWidth();
  /* 字体选择改成自定义列表而不是原生 <select>：原生 select 的选项里塞不了按钮，
     而需求是「鼠标移到字体右侧出现 X」。列表自己渲染，删除按钮才有地方放。 */
  const fonts = fontProvider.list();
  const curFont = fonts.find(f => f.id === L.font) || fonts[0] || { name: '—', id: '' };
  modal('排版与外观', `
    <div class="row2">
      <label class="field"><span>字号（<b id="layFsVal">${L.fs}</b> px）</span><input type="range" id="layFs" min="13" max="26" value="${L.fs}"></label>
      <label class="field"><span>行距（<b id="layLhVal">${L.lh}</b>）</span><input type="range" id="layLh" min="1.4" max="2.4" step="0.1" value="${L.lh}"></label>
    </div>
    <div class="row2">
      <label class="field"><span>段间距（<b id="layParaVal">${L.para}</b> px）</span><input type="range" id="layPara" min="0" max="28" value="${L.para}"></label>
      <label class="field"><span>首行缩进（<b id="layIndentVal">${L.indent}</b> 字）</span><input type="range" id="layIndent" min="0" max="4" step="0.5" value="${L.indent}"></label>
    </div>
    <div class="field">
      <span>页宽（<b id="layWVal"></b>）</span>
      <div class="seg" style="margin:4px 0 8px">
        <button data-act="lay-wmode" data-v="pct" class="${L.widthMode === 'pct' ? 'on' : ''}">按比例</button>
        <button data-act="lay-wmode" data-v="px" class="${L.widthMode === 'px' ? 'on' : ''}">固定像素</button>
        <button data-act="lay-wmode" data-v="full" class="${L.widthMode === 'full' ? 'on' : ''}">占满</button>
      </div>
      <input type="range" id="layW" min="40" max="100" step="1" value="${L.widthPct}" style="display:${L.widthMode === 'pct' ? 'block' : 'none'}">
      <input type="range" id="layWPx" min="480" max="1800" step="20" value="${L.width}" style="display:${L.widthMode === 'px' ? 'block' : 'none'}">
      <div class="hint" style="margin-top:4px">「按比例」按正文可用宽度算（拖动左右栏时自动跟着变）；「占满」不留白；「固定像素」不随侧栏变化。</div>
    </div>
    <div class="row2">
      <div class="field"><span>字体</span>
        <div class="font-pick" id="layFontPick">
          <button type="button" class="font-pick-btn" data-act="font-pick-toggle">
            <span class="font-pick-cur">${esc(curFont.name)}</span><span class="font-pick-chev">▾</span>
          </button>
          <div class="font-pick-list" id="layFontList" hidden>
            ${fonts.map(f => `<div class="font-pick-row ${f.id === L.font ? 'on' : ''}" data-act="font-pick-row" data-font-id="${esc(f.id)}">
              <span class="font-pick-name">${esc(f.name)}</span>
              <button type="button" class="font-del" data-act="font-del" data-font-id="${esc(f.id)}" data-font-name="${esc(f.name)}" title="删除字体">×</button>
            </div>`).join('')}
          </div>
        </div>
        ${fontProvider.hasHidden() ? '<button type="button" class="font-reset" data-act="font-reset">恢复默认字体</button>' : ''}
      </div>
      <div class="field"><span>&nbsp;</span>
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12.5px;color:var(--text-2);min-height:30px">
          <input type="checkbox" id="layOverride" ${L.overrideLayout ? 'checked' : ''} style="width:auto;margin:0">
          <span style="margin:0">强制使用上面的排版</span>
        </label>
      </div>
    </div>
    <label class="field"><span>上传字体文件（.ttf / .otf / .woff2）</span><input type="file" id="layFontFile" accept=".ttf,.otf,.woff2"></label>
    <div class="hint">默认<b>尊重原书排版</b>：字号、行距、缩进、段距只在书没声明时才用上面的值，书自己怎么写就怎么显示（多数中文书自带 2 字缩进与标题居中）。勾选「强制使用上面的排版」才会覆盖。颜色一律跟随全局主题；参数按书记忆，同时作为全局默认值。</div>`);

  /* 把当前值刷进各个 <b>。拖动与切换单位都调它，保证显示与滑块同步。 */
  const syncLayVals = () => {
    const set = (id, v) => { const el = $('#' + id); if (el) el.textContent = v; };
    set('layFsVal', state.layout.fs);
    set('layLhVal', state.layout.lh);
    set('layParaVal', state.layout.para);
    set('layIndentVal', state.layout.indent);
    const a = textAvailWidth();
    const px = effectiveInlineSize();
    set('layWVal', state.layout.widthMode === 'full'
      ? `占满 · 约 ${px}px`
      : state.layout.widthMode === 'pct'
        ? `${state.layout.widthPct}% · 约 ${px}px（可用 ${a}px）`
        : `${state.layout.width}px`);
  };
  syncLayVals();

  const mask = document.querySelector('.modal-mask');
  mask.addEventListener('input', e => {
    const id = e.target.id;
    if (id === 'layFs') state.layout.fs = +e.target.value;
    if (id === 'layLh') state.layout.lh = +e.target.value;
    if (id === 'layW') state.layout.widthPct = +e.target.value;
    if (id === 'layWPx') state.layout.width = +e.target.value;
    if (id === 'layPara') state.layout.para = +e.target.value;
    if (id === 'layIndent') state.layout.indent = +e.target.value;
    if (['layFs', 'layLh', 'layW', 'layWPx', 'layPara', 'layIndent'].includes(id)) {
      syncLayVals();
      const keep = state.lastCfi;   // 先记位置：重排会改写 relocate，晚拿就不是原位置了
      applyLayout();
      restoreCfi(keep);
    }
  });
  /* 面板里的按钮都用 data-act 分派（原生 select 已换成自定义列表，见字体区块） */
  mask.addEventListener('click', async e => {
    const t = e.target.closest('[data-act]');
    const act = t?.dataset.act;
    if (!act) return;

    if (act === 'font-pick-toggle') {
      const list = $('#layFontList');
      if (list) list.hidden = !list.hidden;
      return;
    }
    if (act === 'font-pick-row') {
      const id = t.dataset.fontId;
      if (!id || id === state.layout.font) { const l = $('#layFontList'); if (l) l.hidden = true; return; }
      const keep = state.lastCfi;
      state.layout.font = id;
      applyLayout();
      restoreCfi(keep);
      appearancePop();   // 重开面板：按钮上的字体名与选中态要跟着变
      return;
    }
    if (act === 'font-del') {
      /* 点 X 不能顺带触发整行的「选中」：行和删除按钮是父子关系，必须阻止冒泡 */
      e.stopPropagation();
      const id = t.dataset.fontId;
      const name = t.dataset.fontName || '';
      const yes = await confirmBox('删除字体', `确定删除字体「${name}」吗？删除后需要重新上传才能使用。`);
      if (!yes) { appearancePop(); return; }   // confirmBox 会把面板顶掉，取消后要还原
      try {
        const wasCurrent = state.layout.font === id;
        await fontProvider.remove(id);
        /* 删的正是当前字体：切到剩下的第一个。不能让 layout.font 指向已删除的 id，
           否则 css() 只能拿兜底值，界面看起来像「字体没生效」。 */
        if (wasCurrent) state.layout.font = fontProvider.list()[0]?.id || 'serif';
        const keep = state.lastCfi;
        applyLayout();
        restoreCfi(keep);
        toast(`字体「${name}」已删除`, 'ok');
      } catch (err) {
        toast(err.message || '删除失败', 'warn');
      }
      appearancePop();
      return;
    }
    if (act === 'font-reset') {
      await fontProvider.restoreDefaults();
      toast('已恢复默认字体', 'ok');
      appearancePop();
      return;
    }
    if (act === 'lay-wmode') {
      state.layout.widthMode = t.dataset.v;
      const keep = state.lastCfi;
      applyLayout();
      restoreCfi(keep);
      appearancePop();   // 重开面板：切换单位要换滑块本身，不只是改数值
      return;
    }
  });
  mask.addEventListener('change', async e => {
    if (e.target.id === 'layOverride') {
      const keep = state.lastCfi;
      state.layout.overrideLayout = !!e.target.checked;
      applyLayout();
      restoreCfi(keep);
      toast(state.layout.overrideLayout ? '已改为强制我的排版' : '已改回尊重原书排版', 'ok');
    }
    if (e.target.id === 'layFontFile' && e.target.files[0]) {
      try { const name = await fontProvider.add(e.target.files[0]); toast(`字体「${name}」已加载`, 'ok'); appearancePop(); }
      catch (err) { toast('字体加载失败：' + err.message, 'warn'); }
    }
  });
}
