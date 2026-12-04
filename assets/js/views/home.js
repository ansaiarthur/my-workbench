/* 首页：按约定暂不规划内容与排版，先给一个明确的入口说明，不留空页 */
export const meta = { key: 'home', title: '首页', sub: '暂未规划' };
export function mount(root) {
  root.innerHTML = `
  <div class="card" style="max-width:640px">
    <div class="card-head"><div class="card-title">我的工作台</div></div>
    <div style="font-size:13.5px;line-height:1.9;color:var(--text-2)">
      这个工作台目前只启用了「图书馆」一个模块。首页的内容与排版按约定暂不规划，
      等图书馆定型后再来设计，避免现在定死布局后面又要返工。
    </div>
    <div class="mt16" style="display:flex;gap:8px">
      <a class="btn primary sm" href="#/library">进入图书馆</a>
    </div>
    <div class="hint mt16">书籍、标注、会话和设置都存在本机；只有你在 AI 面板主动提问时，书摘与问题才会发给你配置的模型端点。</div>
  </div>`;
}
