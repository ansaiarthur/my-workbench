/* 备份脱敏（服务端 CJS 版）
   ────────────────────────────────────────────────────────────────
   工程优化阶段 2 · 任务 2.4：导出备份默认剔除 apiKey 等敏感密钥字段。
   为什么在服务端再做一遍：整库备份（POST /api/data/backup）直接把 data/ 目录打成 zip，
   其中 settings/library.json 里的 chat.apiKey、webSearch.tavilyKey 是明文。
   默认导出必须把它们清空；只有调用方显式传 { includeSecrets: true } 才保留。

   ⚠ 与浏览器端 assets/js/lib/secrets.js 是同一套规则的镜像（CJS / ESM 各一份）。
   改规则时两处一起改；tools/backupRedaction.test.mjs 会校验两边一致。 */

'use strict';

/* 敏感键名（只用于「设置对象」这类键值结构，不用于业务数据）：
     apiKey / APIKey / tavilyKey / clientSecret / accessToken / refreshToken / password / passwd / authorization */
function isSensitiveKey(key) {
  const k = String(key);
  if (/^(api[-_]?key|tavily[-_]?key|client[-_]?secret|secret|access[-_]?token|refresh[-_]?token|password|passwd|authorization)$/i.test(k)) return true;
  return /(?:ApiKey|APIKey|TavilyKey|SecretKey)$/.test(k);
}

/**
 * 递归脱敏：敏感键的字符串值清空为 ''（保留字段形状，导入端 replace 时回落默认值）。
 * @returns {{ value: any, redacted: string[] }} redacted 是实际清空过的字段路径（如 chat.apiKey）
 */
function redactSecretsWithReport(input, prefix = '', redacted = []) {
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

function redactSecrets(input) {
  return redactSecretsWithReport(input).value;
}

module.exports = { isSensitiveKey, redactSecrets, redactSecretsWithReport };
