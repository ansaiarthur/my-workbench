/* 备份脱敏（浏览器 ESM 版）
   ────────────────────────────────────────────────────────────────
   工程优化阶段 2 · 任务 2.4：模块备份（图书馆 zip / 随手记 JSON）默认不写 API Key。
   图书馆设置里有两处密钥：chat.apiKey（对话模型）与 webSearch.tavilyKey（联网搜索）。
   导出时默认清空为 ''；用户显式勾选「包含 API Key」才保留。

   ⚠ 与根目录 dataSecrets.js（服务端 CJS）是同一套规则的镜像；改规则时两处一起改
   （tools/backupRedaction.test.mjs 会比对两边对同一输入的输出）。 */

export function isSensitiveKey(key) {
  const k = String(key);
  if (/^(api[-_]?key|tavily[-_]?key|client[-_]?secret|secret|access[-_]?token|refresh[-_]?token|password|passwd|authorization)$/i.test(k)) return true;
  return /(?:ApiKey|APIKey|TavilyKey|SecretKey)$/.test(k);
}

export function redactSecretsWithReport(input, prefix = '', redacted = []) {
  if (Array.isArray(input)) return { value: input.map((v, i) => redactSecretsWithReport(v, `${prefix}[${i}]`, redacted).value), redacted };
  if (input && typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (isSensitiveKey(k)) {
        const hasValue = typeof v === 'string' ? v.length > 0 : v != null;
        if (hasValue) redacted.push(p);
        out[k] = typeof v === 'string' ? '' : (v == null ? v : '');
      } else {
        out[k] = redactSecretsWithReport(v, p, redacted).value;
      }
    }
    return { value: out, redacted };
  }
  return { value: input, redacted };
}

export function redactSecrets(input) {
  return redactSecretsWithReport(input).value;
}
