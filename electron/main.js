/* Electron 薄壳：只负责窗口 / 托盘 / 单实例 / 数据目录，不复制任何业务逻辑。
   ────────────────────────────────────────────────────────────────
   - 复用 server.js 的 startServer({ port, dataDir })（同进程启动，不再 spawn 子进程）
   - 页面走 http://127.0.0.1:<实际端口>/，前端仍是原浏览器版
   - 开发时 dataDir = 项目内 data/；打包后 dataDir = app.getPath('userData')/data
   - 浏览器版与桌面版共用同一套代码；只要 dataDir 指向同一目录，数据就共用
   用法：npm install && npm run desktop */
const { app, BrowserWindow, Tray, Menu, dialog, shell, nativeImage, screen, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const updater = require('./updater.js');

const APP_ID = 'com.myworkbench.desktop';
const APP_NAME = '我的工作台';
/* 注意：不要在 Electron 37 上调用 app.setName()——本机实测会在启动阶段崩溃；
   窗口标题/产品名由 BrowserWindow title 和 electron-builder productName 控制。
   开发期把 Electron 的 userData（单实例锁/缓存）放到项目内，避免某些沙箱终端
   无法写 %APPDATA% 时 requestSingleInstanceLock 失败、进程静默退出。 */
if (!app.isPackaged) {
  try { app.setPath('userData', path.join(__dirname, '..', '.desktop-userdata')); } catch {}
}
const preferredPort = Number(process.env.WB_DESKTOP_PORT || 0) || 0;
const windowStateFile = () => path.join(app.getPath('userData'), 'window-state.json');

let mainWindow = null;
let tray = null;
let server = null;
let quitting = false;

/* 桌面版排查日志：窗口没弹出来时先看 %APPDATA%\我的工作台\desktop.log。 */
function desktopLog(message) {
  try {
    const file = path.join(app.getPath('userData'), 'desktop.log');
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch { /* 日志失败不能影响主流程 */ }
}
process.on('uncaughtException', err => {
  desktopLog('UNCAUGHT ' + (err && err.stack ? err.stack : err));
  try { dialog.showErrorBox('桌面版内部错误', err && err.message ? err.message : String(err)); } catch {}
});
process.on('unhandledRejection', err => {
  desktopLog('UNHANDLED ' + (err && err.stack ? err.stack : err));
});

/* ---------- 窗口状态：记住位置/大小，重新打开不跳屏 ---------- */
function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    if (s && Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {}
  return null;
}
function isVisibleOnSomeDisplay(bounds) {
  if (!bounds) return false;
  return screen.getAllDisplays().some(d => {
    const w = d.workArea;
    return bounds.x < w.x + w.width && bounds.x + bounds.width > w.x
      && bounds.y < w.y + w.height && bounds.y + bounds.height > w.y;
  });
}
function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  try {
    const b = mainWindow.getBounds();
    fs.writeFileSync(windowStateFile(), JSON.stringify(b), 'utf8');
  } catch (e) { console.warn('[desktop] 保存窗口状态失败', e); }
}

/* ---------- 本地服务：同进程启动，等 listening 后拿真实端口 ---------- */
function waitListening(httpServer, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`本地服务在 ${timeoutMs / 1000} 秒内没有启动`)), timeoutMs);
    httpServer.once('listening', () => {
      clearTimeout(timer);
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('无法读取本地服务端口'));
    });
    httpServer.once('error', err => { clearTimeout(timer); reject(err); });
  });
}

function dataDirForThisRun() {
  if (process.env.MW_DATA_DIR) return path.resolve(process.env.MW_DATA_DIR);
  if (app.isPackaged) return path.join(app.getPath('userData'), 'data');
  /* 开发期直接用项目内 data/，与 node server.js 看到的是同一份数据 */
  return path.join(__dirname, '..', 'data');
}

/* ---------- 托盘 ---------- */
function showMainWindow() {
  if (!mainWindow) return createWindow(server?.address()?.port);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
function buildTray(port) {
  let icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
  if (icon.isEmpty()) icon = nativeImage.createEmpty();
  try {
    tray = new Tray(icon);
    const menu = Menu.buildFromTemplate([
      { label: '打开我的工作台', click: showMainWindow },
      { type: 'separator' },
      {
        label: '开机自启',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: item => {
          try { app.setLoginItemSettings({ openAtLogin: item.checked }); }
          catch (e) { dialog.showErrorBox('设置开机自启失败', e.message || String(e)); }
        }
      },
      { type: 'separator' },
      { label: '退出（同时停止本地服务）', click: () => { quitting = true; app.quit(); } }
    ]);
    tray.setToolTip(`${APP_NAME} · 127.0.0.1:${port}`);
    tray.setContextMenu(menu);
    tray.on('double-click', showMainWindow);
  } catch (e) {
    /* 无托盘的环境（某些 Linux 桌面）不阻塞主窗口 */
    console.warn('[desktop] 创建托盘失败', e);
    tray = null;
  }
}

/* ---------- 主窗口 ---------- */
function createWindow(port) {
  if (!port) return;
  desktopLog('createWindow port=' + port);
  const saved = readWindowState();
  const bounds = saved && isVisibleOnSomeDisplay(saved)
    ? saved
    : { width: 1440, height: 900 };
  mainWindow = new BrowserWindow({
    ...bounds,
    /* 阶段 8：最小宽度按实际 UI 测试定为 900（tools/cdp-ui-matrix8.js：900/1024/1280/1440/1920 × 浅/深 × 全模块
       无横向溢出、关键操作可用；≤1023 时侧栏收成图标栏、阅读器左右栏转浮层）。原值 1100 与 CSS 断点 1023 不一致。 */
    minWidth: 900,
    minHeight: 700,
    title: APP_NAME,
    backgroundColor: '#FAF9F7',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });
  desktopLog('BrowserWindow created');

  const url = `http://127.0.0.1:${port}/`;
  mainWindow.loadURL(url).catch(err => {
    desktopLog('loadURL failed: ' + (err.message || err));
    dialog.showErrorBox('页面加载失败', `${url}\n${err.message || err}`);
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, failedUrl) => {
    desktopLog(`did-fail-load ${code} ${desc} ${failedUrl}`);
  });

  /* 外链交给系统浏览器；同源页面内导航保持原样 */
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (target.startsWith(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
  });

  mainWindow.once('ready-to-show', () => {
    desktopLog('ready-to-show');
    mainWindow.show();
  });
  /* 极少数环境 ready-to-show 不触发：3 秒后兜底显示，避免「进程在、窗口不出现」。 */
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      desktopLog('fallback show');
      mainWindow.show();
    }
  }, 3000);
  mainWindow.on('resize', saveWindowState);
  mainWindow.on('move', saveWindowState);
  mainWindow.on('close', e => {
    if (!quitting && tray) {
      e.preventDefault();
      mainWindow.hide();
    } else {
      saveWindowState();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

/* ---------- 单实例 ---------- */
/* IPC：渲染层只通过 preload 的 wbDesktop 白名单方法调用这几个通道 */
ipcMain.handle('app:get-version', () => app.getVersion());
ipcMain.handle('update:check', () => updater.manualCheck());
ipcMain.handle('update:get-state', () => updater.getState());

const gotLock = app.requestSingleInstanceLock();
desktopLog('single-instance-lock=' + gotLock);
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  app.whenReady().then(async () => {
    desktopLog('app ready');
    app.setAppUserModelId(APP_ID);
    try {
      const dataDir = dataDirForThisRun();
      desktopLog('startServer dataDir=' + dataDir + ' preferredPort=' + preferredPort);
      server = require('../server.js').startServer({ port: preferredPort, dataDir });
      const port = await waitListening(server);
      desktopLog('server listening port=' + port);
      buildTray(port);
      desktopLog('tray ready=' + !!tray);
      createWindow(port);
      updater.init({ getWindow: () => mainWindow, log: desktopLog });
      updater.scheduleInitialCheck();
    } catch (e) {
      desktopLog('STARTUP FAILED ' + (e && e.stack ? e.stack : e));
      dialog.showErrorBox('桌面版启动失败', e && e.message ? e.message : String(e));
      app.quit();
    }
  });
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) showMainWindow();
});
app.on('window-all-closed', () => {
  /* 有托盘时保持后台；没有托盘（Linux 某些环境）才退出 */
  if (!tray && process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  desktopLog('before-quit');
  quitting = true;
  if (server) {
    try { server.close(); } catch {}
    server = null;
  }
});
