/* 阅读器公开门面（阶段 5.2a：实现已按职责拆到 ./reader/*.js，本文件只做兼容 re-export）
   ────────────────────────────────────────────────────────────────
   为什么保留这个文件：`views/library/index.js` 与 `tools/probes/*` 共约 50 处
   `import ... from './reader.js'`。拆分为 `reader/` 目录后保留同名门面，公开接口
   （enterReader / leaveReader / renderPanes / renderShell / reflowWidth / askAI）不变，
   调用方零改动；新代码可以直接 import `./reader/index.js` 或具体模块。

   模块地图（assets/js/views/library/reader/）：
     readerState.js     共享可变状态 rs（定时器/目录折叠/节流时间/缓存）+ 布局常量
     controller.js      enterReader / leaveReader（主流程）
     shell.js           renderShell / toolbarHTML / paneHead（外壳与工具栏）
     layout.js          三栏布局 / 页宽 / reflowWidth / applyLayout / applyUI / saveUI
     modes.js           阅读模式切换 applyReadingMode
     toc.js             目录树纯逻辑（key / DFS 展平 / 祖先 / 自动展开 / chapterTitleOf）
     panes.js           renderPanes / renderLeftBody / renderRightBody / 列表 HTML
     aiPane.js          bindAIPane / askAI
     annotations.js     标注绘制/恢复/弹窗/划词/新增/摘录导出
     docEvents.js       每章文档加载后的 iframe 事件绑定
     pagination.js      翻页 / 滚轮翻页 / restoreCfi / restoreFraction
     navigation.js      onRelocate（位置变化 → 状态/进度/目录高亮/章节结束触发）
     companionBridge.js 陪读高亮定位 / 章节结束触发陪读
     appearance.js      排版与外观弹窗
     cards.js           手动生成复习卡片
     keyboard.js        readerKeys / shortcuts
     events.js          bindEvents（data-act 委托 / 拖拽 / 全局监听）
     index.js           聚合导出（本文件 re-export 它） */
export { enterReader, leaveReader, renderPanes, renderShell, reflowWidth, askAI } from './reader/index.js';
