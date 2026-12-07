/* 首页：工作台总览入口。
   本轮（P0-1）只做模块化壳，首页内容仍是占位；汇总卡片在 P1 实现。 */
export function mount(root) {
  root.innerHTML = `
  <div class="card" style="max-width:640px">
    <div class="card-head"><div class="card-title">我的工作台</div></div>
    <div style="font-size:13.5px;line-height:1.9;color:var(--text-2)">
      工作台现在支持多个独立模块。每个模块的数据互相隔离，各自有独立的备份与设置。
      首页的汇总视图还在规划中，先把模块化底座搭好，避免以后返工。
    </div>
    <div class="mt16" style="display:flex;gap:8px">
      <a class="btn primary sm" href="#/library">进入图书馆</a>
      <a class="btn sm" href="#/notes">进入随手记</a>
    </div>
    <div class="hint mt16">所有模块的数据都存在本机；只有图书馆的 AI 提问会按需联网。</div>
  </div>`;
}

/* 首页不注册全局监听，卸载无事可做；保留空实现是为了满足模块契约的对称性 */
export function unmount() {}
