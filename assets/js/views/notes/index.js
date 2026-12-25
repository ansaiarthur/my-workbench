/* 随手记 · 模块入口（阶段 5.2b 拆分后：公开契约 + 模块地图）
   ────────────────────────────────────────────────────────────────
   定位：本地灵感便签本。打开就写，不强制结构化分类。
   与图书馆的关系：只共用视觉风格，数据/搜索/备份完全独立（规格 1.2）。

   为什么单独一个 view 目录而不是塞进 library：
   图书馆是「书 → 章节 → 卡片」的三层结构，随手记是扁平的便签列表，
   两者没有共享状态。混在一起会让 state.js 变成杂物间。

   路由：只在 #/notes 一个页面，内部视图（墙/列表）与筛选都不走 hash
   —— 沿用项目既有约定「模块内切换不用 hash」。

   模块地图（assets/js/views/notes/）：
     noteState.js      view / ns（定时器·草稿·拖拽引用·root）+ NOTE_PAGE_SIZE / COLOR_LABEL + visibleNotes / allTags
     noteList.js       列表/便签墙 HTML、时间与高亮、JS 分列 layoutWall、FLIP 动画、加载更多
     noteDrag.js       拖拽排序（占位块/FLIP/坐标命中）+ 回收弧；落点提交/回收动作由 controller 注入
     noteActions.js    loadNotes / refreshLists / commitDrop / recycleNote·restore·purge / togglePin / delNote / showUndo
     noteFilter.js     搜索输入防抖 onInput + 标签筛选 applyTagFilter
     columnPanel.js    列数设置面板 toggleColumnPanel / closeColumnPanel / clampColumns / setColumns
     noteEditor.js     新建/编辑表单 openForm / persistDraft / cancelForm / refreshAfterForm（自动保存、取消语义）
     noteSettings.js   设置弹窗 openSettings（存储位置 / 导出 JSON·Markdown / 导入 JSON）
     noteEvents.js     render 外壳 + onClick 事件委托 + bindGlobalHandlers（Ctrl+J / resize）
     controller.js     mount / unmount 生命周期 + 注入拖拽动作
     columns.js / markdown.js / backup.js / data.js / manifest.js / settings.js  既有纯函数与模块配套（未改）
   公开导出仍为 meta / mount / unmount（壳与探针的 import 路径不变）。 */
export const meta = { key: 'notes', title: '随手记', sub: '本地灵感便签 · 离线保存' };

export { mount, unmount } from './controller.js';
