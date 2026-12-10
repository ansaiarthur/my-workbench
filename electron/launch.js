/* 开发期启动器：确保 ELECTRON_RUN_AS_NODE 不会污染 Electron 主进程。
   某些终端/代理环境会全局设置 ELECTRON_RUN_AS_NODE=1，导致 `electron .`
   被当成 Node 执行（app 为 undefined），窗口自然起不来。 */
const { spawn } = require('child_process');
const path = require('path');

const electronPath = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
console.log(`[desktop] 启动 Electron：${electronPath}`);

const child = spawn(electronPath, ['.', '--no-sandbox'], {
  cwd: path.join(__dirname, '..'),
  env,
  stdio: 'inherit',
  windowsHide: false
});
child.on('error', err => {
  console.error('[desktop] 启动 Electron 失败：', err.message || err);
  process.exitCode = 1;
});
child.on('exit', code => {
  if (code) console.error(`[desktop] Electron 退出，code=${code}。若窗口未出现，请查看 %APPDATA%\\我的工作台\\desktop.log`);
  process.exitCode = code == null ? 1 : code;
});
