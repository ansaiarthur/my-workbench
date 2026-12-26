/* 数据目录单写者锁（工程优化阶段 1 · 跨进程写入保护）
   ────────────────────────────────────────────────────────────────
   为什么需要：dataWriteQueue.js 只是**进程内** Promise 队列。两个 Node 进程
   （例如 `node server.js` 开发服务 + Electron 桌面壳开发模式，或两个不同端口的
   server 实例）可以同时指向同一个 dataDir；两个进程各有各的队列，彼此看不见，
   照样会互相覆盖。任务书要求：「不得把进程内 Promise 队列误称为跨进程锁」。

   本模块的选择：**同一 dataDir 只允许一个写入实例**（单写者）。
     · 启动时在 dataDir 根下创建 `.server.lock`（JSON：pid / hostname / startedAt）。
     · 创建方式：先写临时文件再 `fs.link` 到锁路径——link 在目标已存在时原子失败（EEXIST），
       且锁文件内容一定是完整的（不会出现「建了空锁」的窗口）；文件系统不支持硬链接时
       退化为 `flag: 'wx'` 直接创建。
     · 锁已存在时读取持有者 PID：
         - 同主机且进程还活着（process.kill(pid, 0) 成功 / EPERM）→ 拒绝启动并给出明确中文错误；
         - 同主机且进程已不存在 → 判为陈旧锁（上次崩溃残留），删除后重试一次；
         - 跨主机 / 锁文件损坏无法判断 → 保守视为占用（提示用户确认后手工删除锁文件）。
     · 正常关闭（server 'close'）与进程退出（process 'exit'）时释放（只删自己的锁：
       释放前核对文件里的 pid 等于本进程，避免误删别人刚抢到的锁）。
     · 锁文件位于 dataDir 根，不属于用户数据：zipStore.zipDirectory 跳过它、
       copyDataForSnapshot 跳过它、handleRestore 跳过它（见各文件注释）。
     · 覆盖范围：同一主机、同一 dataDir 路径（含符号链接解析后的同一目录，因为锁在目录里）。
       不覆盖：网络共享盘上多台机器同时挂载同一目录（此时 hostname 不同会被保守拒绝）；
       `inDataRoot` 的 TOCTOU 边界不变。

   导出：acquireDataDirLock(dataDir) → { lockPath, release() }；常量 SERVER_LOCK_NAME。
*/

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVER_LOCK_NAME = '.server.lock';
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EINVAL', 'ENOSYS']);

function lockPathFor(dataDir) {
  return path.join(path.resolve(dataDir), SERVER_LOCK_NAME);
}

function readLockInfo(lockPath) {
  try {
    const obj = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

/* 进程是否还活着：kill(pid, 0) 不发信号，只做存在性探测。EPERM 表示进程存在但属于别的用户。 */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function describeOwner(info) {
  if (!info || !info.pid) return '未知进程';
  return `PID ${info.pid}${info.startedAt ? '，启动于 ' + info.startedAt : ''}`;
}

/**
 * 获取 dataDir 的单写者锁。失败时抛 Error（中文说明 + 锁文件路径）。
 * @param {string} dataDir
 * @returns {{ lockPath: string, release: () => void }}
 */
function acquireDataDirLock(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new Error('数据目录必须是非空字符串');
  const root = path.resolve(dataDir);
  fs.mkdirSync(root, { recursive: true });
  const lockPath = path.join(root, SERVER_LOCK_NAME);
  const payload = JSON.stringify({
    app: 'my-workbench',
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: new Date().toISOString()
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    const tmp = path.join(root, `${SERVER_LOCK_NAME}.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
      fs.writeFileSync(tmp, payload, { flag: 'wx' });
      try {
        fs.linkSync(tmp, lockPath);              // 目标已存在 → EEXIST（原子）
      } catch (linkErr) {
        if (linkErr.code === 'EEXIST') throw linkErr;
        if (LINK_UNSUPPORTED.has(linkErr.code)) {
          /* 不支持硬链接的文件系统（如某些 FAT/exFAT 卷）：退化为 O_EXCL 直接创建 */
          fs.writeFileSync(lockPath, payload, { flag: 'wx' });
        } else {
          throw linkErr;
        }
      }
      try { fs.rmSync(tmp, { force: true }); } catch { /* 临时名残留无害：*.tmp 不进备份 */ }
      return { lockPath, release: () => releaseDataDirLock(lockPath, process.pid) };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 同上 */ }
      if (err.code !== 'EEXIST') {
        throw new Error(`无法创建数据目录锁文件：${lockPath}（${err.code || err.message}）`, { cause: err });
      }
      const info = readLockInfo(lockPath);
      const sameHost = !!info && info.hostname === os.hostname();
      const ownerAlive = sameHost ? pidAlive(info.pid) : true; // 跨主机/损坏：保守视为占用
      if (ownerAlive) {
        throw new Error(
          `数据目录已被另一个「我的工作台」服务实例占用（${describeOwner(info)}）：${root}\n` +
          `同一数据目录只允许一个写入实例，请先关闭已打开的窗口或终端里的 node server.js。\n` +
          `若确认没有实例在运行（例如上次异常退出留下了锁），可删除锁文件后重试：${lockPath}`
        );
      }
      /* 陈旧锁：持有进程已不在 → 清掉再试一次（只重试一次，避免活锁） */
      try { fs.rmSync(lockPath, { force: true }); } catch { /* 删不掉就让下一次重试报占用 */ }
    }
  }
  throw new Error(`无法获取数据目录锁（重试后仍被占用）：${lockPath}`);
}

function releaseDataDirLock(lockPath, pid) {
  try {
    const info = readLockInfo(lockPath);
    if (info && info.pid === pid) fs.rmSync(lockPath, { force: true });
  } catch { /* 释放失败不抛：进程退出路径不能因此中断 */ }
}

module.exports = { acquireDataDirLock, releaseDataDirLock, lockPathFor, SERVER_LOCK_NAME };
