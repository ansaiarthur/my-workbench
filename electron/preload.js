/* 渲染层与主进程之间唯一的桌面能力桥。
   挂在 window.wbDesktop 上；浏览器版（node server.js）没有这个对象，
   界面据此区分「桌面版」与「浏览器版」。只暴露白名单方法，不暴露裸 ipcRenderer。 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wbDesktop', {
  isDesktop: true,
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  getUpdateState: () => ipcRenderer.invoke('update:get-state'),
  onUpdateState: callback => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('update:state', handler);
    return () => ipcRenderer.removeListener('update:state', handler);
  }
});
