/* electron-updater 封装：启动检查 / 手动检查 / 提醒 / 下载 / 重启安装。
   ────────────────────────────────────────────────────────────────
   - 只在打包版（app.isPackaged）生效：dev 下 checkForUpdates 会走 dev-app-update.yml，
     没有配置就不查（不是错误）。
   - autoDownload 默认 true，必须关掉：先弹提醒，用户点「立即更新」才下载。
   - 「忽略此版本」写 userData/update-state.json（精确版本号）；同版本以后不再弹，
     更高版本还会弹。手动「检查更新」永远绕过忽略。
   - 注意：0.1.0 安装包里没有本模块，不会自动知道自己有新版；第一个带本模块的
     版本（建议 0.1.1）需要手动安装一次，此后才能自动更新。*/
const { app, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { autoUpdater } = require('electron-updater');

let getWindow = () => null;
let log = () => {};
let initialized = false;
let initialTimer = null;
let activeTrigger = 'auto';          // auto | manual，供 update-available 判断是否绕过忽略
let prompting = false;
let state = { status: 'idle', currentVersion: '', version: '', percent: 0, message: '' };

function updateState(patch) {
  state = { ...state, ...patch };
  const w = getWindow();
  try { if (w && !w.isDestroyed()) w.webContents.send('update:state', { ...state }); } catch {}
  return { ...state };
}

function stateFile() { return path.join(app.getPath('userData'), 'update-state.json'); }
function readStateFile() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch { return {}; }
}
function ignoredVersions() {
  const v = readStateFile().ignoredVersions;
  return Array.isArray(v) ? v.map(String) : [];
}
function ignoreVersion(version) {
  if (!version) return;
  const obj = readStateFile();
  const list = Array.isArray(obj.ignoredVersions) ? obj.ignoredVersions.map(String) : [];
  if (!list.includes(String(version))) list.push(String(version));
  try { fs.writeFileSync(stateFile(), JSON.stringify({ ...obj, ignoredVersions: list }, null, 2), 'utf8'); }
  catch (e) { log('updater ignored-version write failed: ' + (e && e.message || e)); }
}

function makeLogger() {
  const fmt = args => args.map(a => a instanceof Error ? (a.stack || a.message) : String(a)).join(' ');
  return {
    info: (...a) => log('updater INFO ' + fmt(a)),
    warn: (...a) => log('updater WARN ' + fmt(a)),
    error: (...a) => log('updater ERROR ' + fmt(a)),
    debug: () => {}
  };
}

function showBox(options) {
  const w = getWindow();
  if (w && !w.isDestroyed()) return dialog.showMessageBox(w, options);
  return dialog.showMessageBox(options);
}

async function promptAvailable(info) {
  if (prompting) return;
  prompting = true;
  try {
    const version = String(info?.version || state.version || '');
    const res = await showBox({
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 v${version}（当前 v${app.getVersion()}）`,
      detail: '要现在下载并安装吗？选择「忽略此版本」后，这个版本不再提醒。',
      buttons: ['立即更新', '稍后', '忽略此版本'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (res.response === 0) {
      await startDownload();
    } else if (res.response === 2) {
      ignoreVersion(version);
      updateState({ status: 'ignored', version, message: '' });
    } else {
      updateState({ status: 'available', version, message: '' });
    }
  } catch (e) {
    log('updater prompt failed: ' + (e && e.stack || e));
    updateState({ status: 'error', message: e && e.message ? e.message : String(e) });
  } finally {
    prompting = false;
  }
}

async function promptInstall(info) {
  const version = String(info?.version || state.version || '');
  try {
    const res = await showBox({
      type: 'info',
      title: '更新已下载',
      message: `新版本 v${version} 已下载完成`,
      detail: '立即重启并安装？选择「稍后」本次不安装，下次启动会重新检查。',
      buttons: ['立即重启安装', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    /* isSilent=true → NsisUpdater 给安装包传 /S，不再弹 NSIS 向导；
       isForceRunAfter=true → 安装完自动拉起新版。缺这两个参数就是「下载完又走一遍安装程序」。 */
    if (res.response === 0) autoUpdater.quitAndInstall(true, true);
    else updateState({ status: 'downloaded', version, percent: 100 });
  } catch (e) {
    log('updater install prompt failed: ' + (e && e.stack || e));
  }
}

async function startDownload() {
  try {
    updateState({ status: 'downloading', percent: 0, message: '' });
    await autoUpdater.downloadUpdate();
  } catch (e) {
    log('updater download failed: ' + (e && e.stack || e));
    updateState({ status: 'error', message: e && e.message ? e.message : String(e) });
  }
}

function init(options = {}) {
  if (initialized) return;
  initialized = true;
  getWindow = options.getWindow || (() => null);
  log = options.log || (() => {});
  state.currentVersion = app.getVersion();

  autoUpdater.autoDownload = false;      // 默认 true：必须显式关，改为先提醒
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = makeLogger();

  autoUpdater.on('checking-for-update', () => updateState({ status: 'checking' }));
  autoUpdater.on('update-available', info => {
    const version = String(info?.version || '');
    updateState({ status: 'available', version });
    if (activeTrigger !== 'manual' && ignoredVersions().includes(version)) {
      updateState({ status: 'ignored', version });
      return;
    }
    void promptAvailable(info);
  });
  autoUpdater.on('update-not-available', () => updateState({ status: 'not-available', message: '' }));
  autoUpdater.on('download-progress', p => updateState({ status: 'downloading', percent: Math.round(Number(p?.percent) || 0) }));
  autoUpdater.on('update-downloaded', info => {
    updateState({ status: 'downloaded', version: String(info?.version || state.version || ''), percent: 100 });
    void promptInstall(info);
  });
  autoUpdater.on('error', e => {
    log('updater ERROR ' + (e && e.stack || e));
    updateState({ status: 'error', message: e && e.message ? e.message : String(e) });
  });
}

async function checkForUpdates(trigger = 'auto') {
  if (!app.isPackaged) {
    return updateState({ status: 'dev', message: '开发模式不检查更新（仅安装版可用）' });
  }
  activeTrigger = trigger;
  try {
    updateState({ status: 'checking', message: '' });
    await autoUpdater.checkForUpdates();
  } catch (e) {
    log('updater check failed: ' + (e && e.stack || e));
    updateState({ status: 'error', message: e && e.message ? e.message : String(e) });
  }
  return { ...state };
}

/* 每次进程启动只排一次：窗口可见后 2 秒再查，不挡启动。 */
function scheduleInitialCheck() {
  if (initialTimer) return;
  initialTimer = setTimeout(() => { void checkForUpdates('auto'); }, 2000);
}

function getState() { return { ...state }; }
function manualCheck() { return checkForUpdates('manual'); }

module.exports = { init, scheduleInitialCheck, manualCheck, getState, checkForUpdates };
