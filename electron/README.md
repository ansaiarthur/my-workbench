# Electron 薄壳

只负责「窗口 + 托盘 + 单实例 + 数据目录」，不复制任何业务代码。

## 结构

```
electron/
├─ main.js      # 主进程：startServer({port,dataDir}) + BrowserWindow + Tray
├─ preload.js   # contextBridge：window.wbDesktop（版本号/检查更新/isDesktop）
├─ updater.js   # electron-updater：启动检查 / 提醒 / 忽略此版本 / 下载 / quitAndInstall
├─ icon.png     # 托盘/窗口图标
└─ README.md
```

`main.js` 直接 `require('../server.js').startServer({ port, dataDir })`，在同一个 Electron 主进程里启动本地服务；页面加载 `http://127.0.0.1:<实际端口>/`，仍然是原来的 `index.html + assets/`。

## 数据目录

| 场景 | dataDir |
|---|---|
| 开发期 `npm run desktop` | 项目内 `data/`（和 `node server.js` 同一份） |
| 打包后 | `app.getPath('userData')/data` |
| 显式指定 | 环境变量 `MW_DATA_DIR` |

所以开发时桌面壳和浏览器版共用数据；打包后的桌面版是独立的用户数据目录，可通过备份/恢复或直接拷贝 `data/` 迁移。

## 安装与运行

```powershell
npm install
npm run desktop
```

打包 Windows 安装包：

```powershell
npm run desktop:dist
```

输出在 `dist-desktop/`。

## 发布到 GitHub Releases

1. 修改 `package.json` 的 `version`（例如 `0.1.0` → `0.1.1`）。
2. 设置 GitHub Token（fine-grained PAT，至少 `Contents: Read and write`）：
   ```powershell
   $env:GH_TOKEN = "github_pat_xxx"
   ```
3. 执行：
   ```powershell
   npm run release
   ```

`electron-builder` 会按 `build.publish` 配置自动创建 GitHub Release（`releaseType: "release"`，直接发布），并上传安装包、`latest.yml` 和 blockmap。
如果只想本地打包、不发布，继续用 `npm run desktop:dist`。

> 发布前确保 `GH_TOKEN` 有仓库 Contents 写权限；没有 Token 时 `--publish always` 会失败。

## 能力

- 单实例锁：重复启动会聚焦已运行窗口
- 托盘：打开窗口 / 开机自启开关 / 退出
- 窗口位置与大小记忆
- 外链只交给系统浏览器，页面不获得 Node 权限（`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`）
- 关闭窗口默认收进托盘；托盘菜单「退出」才真正停止本地服务
- 左下角「检查更新」按钮 + 版本号小字（`window.wbDesktop`）；每次启动 2s 后自动检查一次（electron-updater 6.8.11，GitHub Releases feed）；发现新版弹「立即更新 / 稍后 / 忽略此版本」
- `userData/update-state.json` 的 `ignoredVersions` 记录「忽略此版本」

## 说明

- 打包配置里 `asar: false`，因为 `server.js` 需要直接读取 `assets/`；如果要开 asar，需要把静态资源改为从 asar 外读取。
- 端口默认交给系统分配（传 0），避免和浏览器版 8761 或另一个桌面实例冲突；可用 `WB_DESKTOP_PORT` 固定端口。
