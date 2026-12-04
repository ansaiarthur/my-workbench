/* 抽象层 ②：fileSource
   业务只拿 ArrayBuffer / Blob 句柄，不依赖 file:// 或绝对路径，将来换桌面磁盘路径只需替换本文件。 */
export const fileSource = {
  async arrayBuffer(file) { return file.arrayBuffer(); },
  async blob(file) { return file instanceof Blob ? file : new Blob([await this.arrayBuffer(file)]); },
  async hash(file) {
    const buf = await this.arrayBuffer(file);
    try {
      /* 部分受限环境里 WebCrypto 的 Promise 不随虚拟时间推进，超时后走采样哈希 */
      const digest = await Promise.race([
        crypto.subtle.digest('SHA-256', buf),
        new Promise((_, no) => setTimeout(() => no(new Error('digest timeout')), 1500))
      ]);
      return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
      const u = new Uint8Array(buf);
      let h = 2166136261 >>> 0;
      h = Math.imul(h ^ u.length, 16777619) >>> 0;
      const step = Math.max(1, Math.floor(u.length / 4096));
      for (let i = 0; i < u.length; i += step) h = Math.imul(h ^ u[i], 16777619) >>> 0;
      return 'fnv-' + u.length + '-' + h.toString(16);
    }
  },
  objectURL(file) { return URL.createObjectURL(file); },
  revoke(url) { if (url) URL.revokeObjectURL(url); }
};
