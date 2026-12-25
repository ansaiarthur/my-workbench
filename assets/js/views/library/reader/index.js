/* 阅读器公开入口（阶段 5.2a 拆分后的聚合导出）
   外部只依赖这 6 个导出（library/index.js 与 tools/probes/* 继续 import '../reader.js' 或 './reader.js'）：
     enterReader / leaveReader  —— controller.js（进入/离开主流程）
     renderPanes                —— panes.js（左右栏渲染）
     renderShell                —— shell.js（外壳；探针用）
     reflowWidth                —— layout.js（拖动/缩放重排；探针用）
     askAI                      —— aiPane.js（提问；历史导出）
   各模块职责见同目录文件头；跨模块共享的可变状态统一在 readerState.js 的 rs。 */
export { enterReader, leaveReader } from './controller.js';
export { renderPanes } from './panes.js';
export { renderShell } from './shell.js';
export { reflowWidth } from './layout.js';
export { askAI } from './aiPane.js';
