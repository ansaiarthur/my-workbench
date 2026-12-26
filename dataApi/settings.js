/* 数据接口 · 设置读写 + 版本冲突检测（阶段 5.2e 从 dataApi.js 抽出）
   ────────────────────────────────────────────────────────────────
   GET /api/data/settings/<scope> → 原样设置对象 + 响应头 x-wb-settings-rev（内容 sha1 前 16 位）
   PUT 同路径：body 必须是 JSON 对象；可带 x-wb-settings-rev 基线版本：
     · 不带 → 旧语义：无条件覆盖（兼容旧调用方 / 探针）；
     · 带且与当前一致 → 写入，返回新 rev；
     · 带但不一致 → 409 { error, code:'SETTINGS_CONFLICT', server, rev }，不写盘。
   读-比对-写在同一 writeQueue key（file:settings/<scope>）内串行：两个并发 PUT 带同一个旧 rev 时
   只有一个成功，另一个看到新 rev → 409。
   不往 settings/*.json 里加任何字段（GET 响应体仍是原样设置对象，旧客户端/探针/备份格式兼容）。 */
'use strict';

const fsp = require('fs').promises;
const crypto = require('crypto');
const dataStore = require('../dataStore.js');
const { HttpError } = require('./http.js');
const { SETTINGS_SCOPES, writeQueue } = require('./shared.js');

function settingsPath(scope) {
  return `settings/${scope}.json`;
}

/* ---------- 设置版本号（阶段 4.5 · 多标签页脏写检测） ----------
   rev = sha1(设置文件原始文本) 的前 16 位十六进制。
   文件不存在时 rev = sha1('') 的前 16 位（客户端第一次 PUT 带它 → 与「不存在」状态匹配）。 */
const SETTINGS_REV_HEADER = 'x-wb-settings-rev';
const SETTINGS_EMPTY_REV = crypto.createHash('sha1').update('').digest('hex').slice(0, 16);
function settingsRevOf(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 16);
}

/* 读设置文件 + 当前 rev（内容哈希）。与旧 dataStore.readJson 同样的语义：
   不存在 → {}；JSON 损坏 / 不是对象 → 抛 500（不能把损坏当空，否则下一次写会覆盖原内容）。 */
async function readSettingsState(dataDir, scope) {
  const rel = settingsPath(scope);
  const abs = dataStore.inDataRoot(dataDir, rel);
  let text;
  try {
    text = await fsp.readFile(abs, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { value: {}, rev: SETTINGS_EMPTY_REV, exists: false };
    throw e;
  }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  let value;
  try { value = JSON.parse(text); }
  catch (e) { throw new HttpError(500, `设置文件损坏，无法解析（${rel}）：${e.message}`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(500, `设置文件不是 JSON 对象，拒绝读写：${rel}`);
  }
  return { value, rev: settingsRevOf(text), exists: true };
}

async function handleSettings(req, res, parts, ctx) {
  if (parts.length !== 2) throw new HttpError(404, '设置接口路径应为 /api/data/settings/<scope>');
  const scope = parts[1];
  if (!SETTINGS_SCOPES.has(scope)) throw new HttpError(404, `未知的设置范围：${scope}`);
  if (req.method === 'GET') {
    const state = await readSettingsState(ctx.dataDir, scope);
    res.setHeader(SETTINGS_REV_HEADER, state.rev);
    return ctx.send(res, 200, state.value);
  }
  if (req.method === 'PUT') {
    const body = await ctx.readBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '设置必须是 JSON 对象');
    const rawRev = req.headers[SETTINGS_REV_HEADER];
    const baseRev = typeof rawRev === 'string' && rawRev ? rawRev : null;
    /* 读-比对-写在同一队列 key 内串行：两个并发 PUT 带同一个旧 rev 时，只有一个能成功，
       另一个看到新 rev → 409（不会两边都以为成功、后写覆盖先写）。 */
    return await writeQueue.enqueue(`file:settings/${scope}`, async () => {
      const current = await readSettingsState(ctx.dataDir, scope);
      if (baseRev && baseRev !== current.rev) {
        return ctx.send(res, 409, {
          error: '设置已在其它窗口被修改（版本冲突），请选择保留本机设置或使用其它窗口的设置',
          code: 'SETTINGS_CONFLICT',
          server: current.value,
          rev: current.rev
        });
      }
      const text = JSON.stringify(body);
      await dataStore.atomicWrite(ctx.dataDir, settingsPath(scope), body);
      const rev = settingsRevOf(text);
      res.setHeader(SETTINGS_REV_HEADER, rev);
      return ctx.send(res, 200, { ok: true, rev });
    });
  }
  throw new HttpError(405, '设置接口只支持 GET / PUT');
}

module.exports = {
  settingsPath, SETTINGS_REV_HEADER, SETTINGS_EMPTY_REV, settingsRevOf, readSettingsState, handleSettings
};
