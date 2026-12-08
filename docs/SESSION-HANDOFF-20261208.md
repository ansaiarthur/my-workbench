# 会话交接 · 2026-12-08（回退到 P3 基线）

> **当前状态：项目已硬重置回 `5d63b62`（P3 复习统计面板），TXT/PDF 与 Electron 预览已从 main 移除。**
> 本文写给下一个新会话；上一阶段的详细技术交接见 `docs/SESSION-HANDOFF-20261207.md`。

---

## 1. 当前项目状态

| 项 | 值 |
|---|---|
| 分支 | `main` |
| HEAD | `5d63b62`（P3：复习统计面板，2026-12-07 23:19） |
| 工作区 | 只有 `开发过程中的问题.xlsx` 有改动；不要提交 |
| 服务 | `node server.js`，端口 `8761` |
| 测试基线 | **25 个回归探针 607 条断言 + 单测 208 条**（P0–P3 全部完成时的基线） |
| 根目录整理 | `preview-*.png` 已移入 `screenshots/`；Electron 残留 `node_modules` 已删除 |
| 未提交 | `开发过程中的问题.xlsx` 是用户个人文件，保持原样 |

> 11:17 之后新增的 TXT/PDF、Electron 和 cdp-run 提速工作已经回退；如果要恢复那版实现，见下方备份分支。

## 2. 当前已完成的功能（P0–P3）

- P0：图书馆 / 随手记 / 任务管理备份端到端回归（`_probe75`）
- P1：阅读计时与 AI 陪读写 `studySessions`，`reviewLogs` 读取聚合并显示统计页（`_probe76` + `reviewStats.test.mjs`）
- P2：章节结束判定使用章内进度 `sectionFraction`，补 `progressDone` / `dwellTime`（`chapterEnd.test.mjs`）
- P3：统计页复习统计面板（复习次数 / 正确率 / 耗时 / 卡片状态 / 趋势 / 按书复习，`_probe77`）
- 其他：任务管理模块 `_probe73` / `_probe74`、备份 `_probe75` 均已验收

**不在当前版本中**：TXT/PDF 导入、Electron 桌面壳、`_probe78`。

## 3. 回退与恢复点

- 硬重置目标：`5d63b62`
- 备份分支：`backup/pre-rollback-20261208-1438`
  - 该分支保留回退前的完整实现：`81869e3`（cdp-run 提速）、`3831e49`（TXT/PDF + Electron）、`3d3f095`（Electron 镜像说明）
  - 如果以后要恢复，可查看该分支的提交，不要直接覆盖当前 main。
- 当前 `main` 的 `git log` 应该停在 `5d63b62`；如果不是，先确认是否有人重新提交过。

## 4. 根目录整理说明

- **测试截图**：项目根目录原有的 64 张 `preview-*.png` 已移动到 `screenshots/`。
  - `preview-*.png` 本来就在 `.gitignore` 中，图片不会入库；
  - `screenshots/README.md` 说明该目录用途。
  - 以后新增截图建议也放到 `screenshots/`。
- **历史交接文档**：`HANDOFF-20261206.md`、`HANDOFF-1204-V1.md` 已从根目录移到 `docs/`，与其它交接文档集中。
  - 根目录现在只保留 `README.md`、`SELF-TEST.md`、`变更说明.md` 三份主要文档。
- **已清理**：之前为 Electron 安装的 `node_modules/` 已删除；当前项目恢复为零依赖浏览器版。
- **不要删除**：`~$开发过程中的问题.xlsx` 和 `~$陪读与复习功能技术方案.docx` 是 Office 临时锁文件；如果对应文件已关闭，可自行清理。

## 5. 新会话开场清单

1. 读本文件和 `docs/SESSION-HANDOFF-20261207.md`（P0–P3 的完整细节）。
2. `git log --oneline -6` 确认 HEAD 是 `5d63b62`。
3. `git status --short` 应只有 `开发过程中的问题.xlsx`。
4. 启动 `node server.js`，按需跑关键探针：
   - `_probe68`（模块壳）
   - `_probe71`（首页汇总）
   - `_probe72`（外观）
   - `_probe77`（复习统计）
5. 不要先假设 TXT/PDF/Electron 存在；那是已回退的备份分支。

## 6. 当前决策

- 独立背景设置：不做
- 账号密码模块：不做
- 模块设置迁移 DB `meta`：暂缓
- `tools/new-module.mjs` 脚手架：暂缓（等连续新增 2 个以上模块再评估）
- `scrollBottom`：不做
- `dwellTime` 精度：暂不提高
- 备份恢复：保持「清空后恢复」语义，不做完整替换
- 随手记 JSON 备份：保持不含模块设置

## 7. 新会话建议

当前没有必须继续的开发任务；等用户给新方向。若要继续代码工作，优先从当前 P3 基线和上述决策出发，不要默默恢复已回退的 TXT/PDF/Electron 版本。

---

**一句话**：main 已回到 P3 的干净基线，截图归档在 `screenshots/`，下一会话先读这里再等用户的新需求。
