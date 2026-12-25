/* 图书馆模块 · 共享状态 / 数据门面 / 主题排版 的聚合入口（阶段 5.2c 拆分后保留的兼容门面）
   ────────────────────────────────────────────────────────────────
   为什么保留这个文件：`views/library/*` 与 `tools/probes/*` 共 70+ 处
   `import { state, bus, data, hlColor, readerCSS, applyAppearance, currentBookTitle, chapterCount } from './state.js'`。
   拆成三个职责模块后保留同名聚合入口，公开导出名与语义完全不变，调用方零改动。

   模块地图（assets/js/views/library/）：
     stateCore.js    state（共享界面/数据状态）+ bus（lib:xxx 事件，on 返回解绑函数）
                     + currentBookTitle / chapterCount 只读派生（无其他本地依赖，除 settings 默认 layout）
     dataAccess.js   data 数据访问门面 + annCache（标注 LRU 20）/ booksCache（书架列表）
                     + 两个 CacheRegistry 登记（library.annotations / library.books）
     appearance.js   hlColor（主题语义色派生高亮）/ readerCSS（书页 iframe 排版 CSS）/
                     applyAppearance（应用样式 + 重放标注）+ wb:theme 自动刷新监听
     data.js         （既有，未改）模块契约对外数据门面 summary()（首页汇总用）
   依赖方向：stateCore ← appearance / dataAccess ← state（聚合）；无循环依赖。 */
export { state, bus, currentBookTitle, chapterCount } from './stateCore.js';
export { hlColor, readerCSS, applyAppearance } from './appearance.js';
export { data } from './dataAccess.js';
