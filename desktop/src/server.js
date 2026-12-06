'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PRICES = {
  '@cf/meta/llama-3.2-3b-instruct': { input: 4625, output: 30475 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 24545, output: 77273 },
  '@cf/qwen/qwen2.5-coder-32b-instruct': { input: 60000, output: 90909 },
  '@cf/google/gemma-4-26b-a4b-it': { input: 10000, output: 20000 },
  '@cf/openai/gpt-oss-20b': { input: 18182, output: 27273 },
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': { input: 26667, output: 204545 },
  '@cf/openai/gpt-oss-120b': { input: 31818, output: 68182 },
  '@cf/qwen/qwen3.8-27b': { input: 33333, output: 200000 }
};
const KNOWN = {
  nvidia: { name: 'NVIDIA', baseUrl: 'https://integrate.api.nvidia.com/v1', models: ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'mistralai/mistral-large-4-1t-a52b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'stepfun-ai/step-5-preview', 'minimaxai/minimax-m3.1-flash'] },
  cohere: { name: 'Cohere', baseUrl: 'https://api.cohere.ai/compatibility/v1', models: ['command-a-03-2025'] },
  cloudflare: { name: 'Cloudflare', baseUrl: '', models: ['@cf/openai/gpt-oss-20b', '@cf/meta/llama-4-scout-17b-16e-instruct'] },
  groq: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', models: [] },
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['openrouter/free'] },
  gemini: { name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', models: ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-3.5-flash-lite'] },
  vertex: { name: 'Vertex AI', baseUrl: 'https://aiplatform.googleapis.com/v1', models: ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview'] }
};
const MODEL_CATALOG = [
  { key: 'nvidia', label: 'NVIDIA', match: id => id === 'nvidia', models: ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'mistralai/mistral-large-4-1t-a52b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'stepfun-ai/step-5-preview', 'minimaxai/minimax-m3.1-flash'] },
  { key: 'cohere', label: 'Cohere', match: id => id === 'cohere', models: ['command-a-03-2025'] },
  { key: 'cloudflare', label: 'Cloudflare', match: id => id.startsWith('cloudflare'), models: ['@cf/openai/gpt-oss-20b', '@cf/meta/llama-4-scout-17b-16e-instruct'] },
  { key: 'vertex', label: 'Vertex AI', match: id => id === 'vertex', models: ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview'] },
  { key: 'gemini', label: 'Gemini', match: id => id === 'gemini', models: ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-3.5-flash-lite'] }
];
function familyOfProviderId(pid) { const f = MODEL_CATALOG.find(x => x.match(String(pid || ''))); return f ? f.key : String(pid || ''); }
function catalogFor(pid) { return MODEL_CATALOG.find(x => x.match(String(pid || ''))) || null; }

let cfg = null;
let dataDir = '';
let configPath = '';
let usagePath = '';
let server = null;
let tunnel = { proc: null, url: '', status: 'stopped', startedAt: null, error: '' };
let appVersion = '0.0.0'; let exePath = '';
const UPDATE_URL = 'https://www.yixiulab.com/downloads/yixiugateway/version.json';
function cmpVersion(a, b) { const pa = String(a).replace(/^v/, '').split('.').map(Number); const pb = String(b).replace(/^v/, '').split('.').map(Number); for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); } return 0; }
async function checkUpdate() {
  const rel = await fetchJson(UPDATE_URL, { headers: { 'User-Agent': 'YixiuGatewayDesktop' } });
  if (!rel.json || !rel.json.version) throw new Error('更新服务器无响应');
  return { current: appVersion, latest: rel.json.version, hasUpdate: cmpVersion(rel.json.version, appVersion) > 0, url: rel.json.url || '', sha256: rel.json.sha256 || '', notes: rel.json.notes || '' };
}
async function applyUpdate() {
  const info = await checkUpdate();
  if (!info.hasUpdate) return { ok: true, updated: false, current: appVersion };
  if (!exePath) throw new Error('找不到当前软件路径');
  const got = await fetchBinary(info.url);
  if (got.status !== 200 || got.buffer.length < 1000000) throw new Error('更新下载失败');
  const hash = crypto.createHash('sha256').update(got.buffer).digest('hex');
  if (info.sha256 && hash !== info.sha256.toLowerCase()) throw new Error('更新文件校验失败');
  const dir = path.join(dataDir, 'update'); fs.mkdirSync(dir, { recursive: true });
  const newExe = path.join(dir, 'Gateway-Portable.exe'); fs.writeFileSync(newExe, got.buffer);
  fs.writeFileSync(path.join(dataDir, 'update-ready.json'), JSON.stringify({ exePath, newExe, version: info.latest }));
  return { ok: true, updated: true, version: info.latest };
}
let rr = 0;

function id(prefix) { return prefix + '_' + crypto.randomBytes(5).toString('hex'); }
function nowIso() { return new Date().toISOString(); }
function todayKey(d = new Date()) { const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }
function monthKey(d = new Date()) { return todayKey(d).slice(0, 7); }
function localDayOf(ts) { const d = new Date(ts); return isNaN(d) ? '' : todayKey(d); }
function maskKey(v) { if (!v) return ''; return v.length <= 8 ? '••••' : v.slice(0, 4) + '••••' + v.slice(-4); }
function defaultConfig() {
  return {
    version: 4, host: '127.0.0.1', port: 3427,
    gatewayToken: '', requireToken: false, externalAccess: false, allowRemoteSettings: false,
    routingMode: 'sequential', sheetUrl: '', sheetAutoSync: false, fixedUrl: '',
    providers: [
      { id: 'nvidia', name: 'NVIDIA', baseUrl: KNOWN.nvidia.baseUrl, enabled: true, models: KNOWN.nvidia.models.slice(), keys: [] },
      { id: 'cohere', name: 'Cohere', baseUrl: KNOWN.cohere.baseUrl, enabled: true, models: KNOWN.cohere.models.slice(), keys: [] },
      { id: 'cloudflare', name: 'Cloudflare', baseUrl: '', enabled: true, models: ['@cf/openai/gpt-oss-20b'], keys: [] },
      { id: 'vertex', name: 'Vertex AI', baseUrl: KNOWN.vertex.baseUrl, enabled: true, models: KNOWN.vertex.models.slice(), keys: [] },
      { id: 'gemini', name: 'Gemini', baseUrl: KNOWN.gemini.baseUrl, enabled: true, models: KNOWN.gemini.models.slice(), keys: [] }
    ],
    routes: [
      { provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', enabled: true },
      { provider: 'cohere', model: 'command-a-03-2025', enabled: true },
      { provider: 'cloudflare', model: '@cf/openai/gpt-oss-20b', enabled: true },
      { provider: 'vertex', model: 'gemini-3.1-flash-lite', enabled: true },
      { provider: 'gemini', model: 'gemini-3.1-flash-lite', enabled: true }
    ]
  };
}
function normalizeConfig(raw) {
  const base = defaultConfig();
  const c = Object.assign(base, raw || {});
  c.providers = Array.isArray(c.providers) ? c.providers : base.providers;
  for (const p of c.providers) {
    p.models = Array.isArray(p.models) ? p.models : [];
    if (!Array.isArray(p.keys)) p.keys = [];
    if (p.apiKey) { p.keys.push({ id: id('key'), label: p.name + ' Key', value: p.apiKey, enabled: true, priority: p.keys.length + 1, source: 'migrated' }); delete p.apiKey; }
    for (const k of p.keys) { k.id = k.id || id('key'); k.enabled = k.enabled !== false; k.priority = Number(k.priority || 1); k.state = k.state || {}; }
    if (p.enabled === undefined) p.enabled = true;
  }
  if (!Array.isArray(c.routes) || !c.routes.length) {
    const routes = [];
    const group = c.groups && (c.groups['free-eco'] || c.groups.freeEco);
    if (Array.isArray(group)) for (const r of group) { const s = String(r); const i = s.indexOf('/'); if (i > 0) routes.push({ provider: s.slice(0, i), model: s.slice(i + 1), enabled: true }); }
    c.routes = routes.length ? routes : base.routes;
  }
  delete c.groups;
  return c;
}
function saveConfig() { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2)); }
function loadConfig() {
  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(configPath)) {
    const legacy = process.platform === 'win32' ? 'C:\\MuseTest\\yixiu-gateway\\config.json' : '';
    if (legacy && fs.existsSync(legacy)) { try { cfg = normalizeConfig(JSON.parse(fs.readFileSync(legacy, 'utf8'))); } catch { cfg = defaultConfig(); } }
    else cfg = defaultConfig();
    saveConfig();
  } else {
    try { cfg = normalizeConfig(JSON.parse(fs.readFileSync(configPath, 'utf8'))); } catch { cfg = defaultConfig(); }
    saveConfig();
  }
}
let usageCache = { size: -1, mtime: 0, data: [] };
function readUsage() {
  if (!fs.existsSync(usagePath)) return [];
  const st = fs.statSync(usagePath);
  if (st.size === usageCache.size && st.mtimeMs === usageCache.mtime) return usageCache.data;
  const lines = fs.readFileSync(usagePath, 'utf8').split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const line of lines) { try { out.push(JSON.parse(line)); } catch {} }
  usageCache = { size: st.size, mtime: st.mtimeMs, data: out };
  return out;
}
function logUsage(e) { fs.mkdirSync(dataDir, { recursive: true }); fs.appendFileSync(usagePath, JSON.stringify(e) + '\n'); }
function providerById(pid) { return cfg.providers.find(p => p.id === pid); }
function keyById(pid, kid) { const p = providerById(pid); return p && p.keys.find(k => k.id === kid); }
function isExternal(req) {
  const h = req.headers || {};
  if (h['cf-connecting-ip'] || h['cf-ray'] || h['x-forwarded-for']) return true;
  const host = String(h.host || '').split(':')[0].toLowerCase();
  return host && host !== 'localhost' && host !== '127.0.0.1' && !/^192\.168\./.test(host) && !/^10\./.test(host) && !/^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
}
function tokenMatches(req) {
  const token = cfg.gatewayToken || '';
  if (!token) return false;
  const auth = String(req.headers.authorization || '');
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const x = String(req.headers['x-api-key'] || '');
  return bearer === token || x === token;
}
function authorized(req) {
  if (isExternal(req) || cfg.requireToken === true) return tokenMatches(req);
  if (cfg.requireToken === false) return true;
  return !cfg.gatewayToken || tokenMatches(req);
}
function sendJson(res, status, obj) { const body = JSON.stringify(obj); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS' }); res.end(body); }
function readBody(req) { return new Promise(resolve => { let d = ''; req.on('data', c => { d += c; if (d.length > 8 * 1024 * 1024) req.destroy(); }); req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } }); }); }
function upstreamUrl(baseUrl, suffix) { return String(baseUrl || '').replace(/\/+$/, '') + suffix; }
function fetchJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const body = options.body ? JSON.stringify(options.body) : null;
    const req = lib.request(u, { method: options.method || 'GET', headers: Object.assign(body ? { 'Content-Type': 'application/json' } : {}, options.headers || {}, body ? { 'Content-Length': Buffer.byteLength(body) } : {}), timeout: options.timeout || 120000 }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { let parsed = null; try { parsed = JSON.parse(d); } catch {} resolve({ status: res.statusCode, headers: res.headers, text: d, json: parsed }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
function fetchText(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(u, { headers: { 'User-Agent': 'YixiuGatewayDesktop' }, timeout: 30000 }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) { res.resume(); resolve(fetchText(new URL(res.headers.location, u).toString(), redirects + 1)); return; }
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, text: d, headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], next = text[i + 1];
    if (quoted) { if (ch === '"' && next === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim()));
}
function sheetCsvUrl(input) {
  const url = String(input || '').trim();
  const m = url.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (m) { const gid = (url.match(/[?#&]gid=([0-9]+)/) || [])[1]; return `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv${gid ? `&gid=${gid}` : ''}`; }
  return url;
}
function pick(row, names) { for (const n of names) { const k = Object.keys(row).find(x => x.toLowerCase().replace(/[^a-z0-9]/g, '') === n); if (k && String(row[k]).trim()) return String(row[k]).trim(); } return ''; }
function ensureProvider(pidRaw, baseUrl, model) {
  const pid = String(pidRaw || 'custom').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'custom';
  let p = providerById(pid);
  if (!p) { const known = KNOWN[pid] || {}; p = { id: pid, name: known.name || pidRaw || pid, baseUrl: baseUrl || known.baseUrl || '', enabled: true, models: [], keys: [] }; cfg.providers.push(p); }
  if (baseUrl) p.baseUrl = baseUrl;
  if (model && !p.models.includes(model)) p.models.push(model);
  if (model && !cfg.routes.some(r => r.provider === pid && r.model === model)) cfg.routes.push({ provider: pid, model, enabled: true });
  return p;
}
function cleanKeyValue(v) { return String(v || '').trim().replace(/^["']|["']$/g, '').trim(); }
function cloudflareBase(accountId) { return 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai/v1'; }
function parseAccountId(text) { const m = String(text || '').match(/\b[0-9a-f]{32}\b/i); return m ? m[0].toLowerCase() : ''; }
function ensureCloudflareProvider(accountId, label) {
  const baseUrl = cloudflareBase(accountId);
  let p = cfg.providers.find(x => x.id.startsWith('cloudflare') && x.baseUrl === baseUrl);
  if (p) return p;
  const pid = 'cloudflare-' + accountId.slice(-4);
  p = ensureProvider(pid, baseUrl, '@cf/openai/gpt-oss-20b');
  p.name = label && /cloudflare/i.test(label) ? label : ('Cloudflare ' + accountId.slice(-4));
  if (!p.models.length) p.models = ['@cf/openai/gpt-oss-20b'];
  return p;
}
async function cloudflareAccountMatches(baseUrl, key) {
  try {
    const r = await fetchJson(upstreamUrl(baseUrl, '/chat/completions'), { method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: { model: '@cf/openai/gpt-oss-20b', messages: [{ role: 'user', content: 'OK' }], max_tokens: 1 }, timeout: 30000 });
    return r.status === 200 || r.status === 429;
  } catch { return false; }
}
async function detectKeyProvider(key, label) {
  const value = cleanKeyValue(key);
  const hint = String(label || '');
  if (!value) throw new Error('Key 为空');
  if (/^nvapi-/i.test(value)) return { provider: ensureProvider('nvidia', KNOWN.nvidia.baseUrl, KNOWN.nvidia.models[0]) };
  if (/^AQ\./.test(value)) {
    try {
      const g = await fetchJson('https://generativelanguage.googleapis.com/v1beta/models', { method: 'GET', headers: { 'x-goog-api-key': value }, timeout: 30000 });
      if (g.status >= 200 && g.status < 300) return { provider: ensureProvider('gemini', KNOWN.gemini.baseUrl, KNOWN.gemini.models[0]) };
    } catch {}
    return { provider: ensureProvider('vertex', KNOWN.vertex.baseUrl, KNOWN.vertex.models[0]) };
  }
  if (/^AIza/.test(value)) return { provider: ensureProvider('gemini', KNOWN.gemini.baseUrl, KNOWN.gemini.models[0]) };
  if (/^sk-or-/i.test(value)) return { provider: ensureProvider('openrouter', KNOWN.openrouter.baseUrl, KNOWN.openrouter.models[0]) };
  if (/^gsk_/i.test(value)) return { provider: ensureProvider('groq', KNOWN.groq.baseUrl, '') };
  const accountId = parseAccountId(hint);
  if (accountId) {
    try {
      const v = await fetchJson('https://api.cloudflare.com/client/v4/user/tokens/verify', { method: 'GET', headers: { Authorization: 'Bearer ' + value }, timeout: 30000 });
      if (v.status >= 200 && v.status < 300 && v.json && v.json.success) return { provider: ensureCloudflareProvider(accountId, hint) };
    } catch {}
    const ok = await cloudflareAccountMatches(cloudflareBase(accountId), value);
    if (ok) return { provider: ensureCloudflareProvider(accountId, hint) };
  }
  try {
    const c = await fetchJson(upstreamUrl(KNOWN.cohere.baseUrl, '/models'), { method: 'GET', headers: { Authorization: 'Bearer ' + value }, timeout: 30000 });
    if (c.status >= 200 && c.status < 300) return { provider: ensureProvider('cohere', KNOWN.cohere.baseUrl, KNOWN.cohere.models[0]) };
  } catch {}
  try {
    const v = await fetchJson('https://api.cloudflare.com/client/v4/user/tokens/verify', { method: 'GET', headers: { Authorization: 'Bearer ' + value }, timeout: 30000 });
    if (v.status >= 200 && v.status < 300 && v.json && v.json.success) {
      for (const p of cfg.providers.filter(x => x.id.startsWith('cloudflare') && x.baseUrl)) {
        if (await cloudflareAccountMatches(p.baseUrl, value)) return { provider: p };
      }
      throw new Error('这是 Cloudflare Key，但没匹配到账号：请在 A 列名字里带上 Cloudflare 账号 ID');
    }
  } catch (e) { if (/Cloudflare Key/.test(e.message)) throw e; }
  throw new Error('没识别出这把 Key 属于哪家公司');
}
async function addKeyAuto(key, label, source) {
  const value = cleanKeyValue(key);
  if (!value) throw new Error('请先粘贴 Key');
  for (const p of cfg.providers) {
    const existing = p.keys.find(k => k.value === value);
    if (existing) { if (label) existing.label = label; existing.source = source || existing.source || 'auto'; saveConfig(); return { updated: true, providerId: p.id, providerName: p.name, keyId: existing.id }; }
  }
  const found = await detectKeyProvider(value, label);
  const p = found.provider;
  const cat = catalogFor(p.id);
  if (cat && !p.models.length) { p.models = [cat.models[0]]; if (!cfg.routes.some(r => r.provider === p.id && r.model === cat.models[0])) cfg.routes.push({ provider: p.id, model: cat.models[0], enabled: true }); }
  const k = { id: id('key'), label: label || (p.name + ' Key ' + (p.keys.length + 1)), value, enabled: true, priority: p.keys.length + 1, source: source || 'auto', state: {} };
  p.keys.push(k); saveConfig();
  return { imported: true, providerId: p.id, providerName: p.name, keyId: k.id };
}
async function importSheet(url) {
  const csvUrl = sheetCsvUrl(url);
  if (!/^https:\/\//i.test(csvUrl)) throw new Error('只支持 https 表格链接');
  const got = await fetchText(csvUrl);
  if (got.status !== 200 || /<html/i.test(got.text.slice(0, 200))) throw new Error('表格读不到：请把表格设为“知道链接的人可查看”，或改用 CSV 链接');
  const rows = parseCsv(got.text);
  if (rows.length < 2) throw new Error('表格里没有数据行');
  const headers = rows[0].map(h => String(h).trim());
  const normHeaders = headers.map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const legacy = normHeaders.includes('provider') && (normHeaders.includes('key') || normHeaders.includes('apikey'));
  let imported = 0, updated = 0, skipped = 0; const details = [];
  let rowNo = 1;
  for (const cells of rows.slice(1)) {
    rowNo++;
    try {
      if (legacy) {
        const row = {}; headers.forEach((h, i) => row[h] = cells[i] || '');
        const key = cleanKeyValue(pick(row, ['key', 'apikey', 'api', 'token', 'secret']));
        const provider = pick(row, ['provider', 'platform', 'vendor', 'service']);
        const model = pick(row, ['model', 'modelid']);
        const baseUrl = pick(row, ['baseurl', 'base', 'url', 'endpoint']);
        const label = pick(row, ['label', 'name', 'note', 'remark']);
        if (!key || !provider) { skipped++; continue; }
        const p = ensureProvider(provider, baseUrl, model);
        const existing = p.keys.find(k => k.value === key);
        if (existing) { existing.label = label || existing.label; existing.source = 'sheet'; updated++; }
        else { p.keys.push({ id: id('key'), label: label || (p.name + ' Key ' + (p.keys.length + 1)), value: key, enabled: true, priority: p.keys.length + 1, source: 'sheet', state: {} }); imported++; }
      } else {
        const label = String(cells[0] || '').trim();
        const key = cleanKeyValue(cells[1] || '');
        if (!key) { skipped++; continue; }
        const r = await addKeyAuto(key, label, 'sheet');
        if (r.imported) imported++; else updated++;
      }
    } catch (e) { skipped++; if (details.length < 8) details.push('第 ' + rowNo + ' 行：' + e.message); }
  }
  cfg.sheetUrl = url; saveConfig();
  return { imported, updated, skipped, totalRows: rows.length - 1, details };
}
function candidates() {
  const list = [];
  cfg.routes.forEach((r, routeIndex) => {
    if (r.enabled === false) return;
    const p = providerById(r.provider); if (!p || p.enabled === false || !p.baseUrl) return;
    const keys = p.keys.filter(k => k.enabled !== false && k.value).sort((a, b) => (a.priority || 1) - (b.priority || 1));
    for (const k of keys) list.push({ provider: p, model: r.model, key: k, routeIndex });
  });
  return list;
}
function usageStats() {
  const usage = readUsage(); const today = todayKey(), month = monthKey();
  const byKey = {}, byProvider = {}, byModel = {};
  let totalToday = 0, okToday = 0, tokensToday = 0, latencySum = 0, latencyCount = 0;
  for (const e of usage) {
    const day = localDayOf(e.ts), mon = day.slice(0, 7);
    const add = (obj, k) => { obj[k] = obj[k] || { calls: 0, ok: 0, fail: 0, tokens: 0, latencySum: 0, latencyCount: 0, monthCalls: 0, neurons: 0, lastAt: '', lastStatus: null }; return obj[k]; };
    const ks = add(byKey, e.keyId || ''), ps = add(byProvider, e.provider || ''), ms = add(byModel, (e.provider || '') + '/' + (e.model || ''));
    for (const s of [ks, ps, ms]) { if (mon === month) s.monthCalls++; s.lastAt = e.ts || s.lastAt; s.lastStatus = e.status; }
    if (day === today) {
      totalToday++; if (e.ok) okToday++;
      const tokens = (e.promptTokens || 0) + (e.completionTokens || 0); tokensToday += tokens;
      if (e.ok && e.latencyMs) { latencySum += e.latencyMs; latencyCount++; }
      for (const s of [ks, ps, ms]) { s.calls++; if (e.ok) s.ok++; else s.fail++; s.tokens += tokens; if (e.ok && e.latencyMs) { s.latencySum += e.latencyMs; s.latencyCount++; } }
      const price = PRICES[e.model]; if (price) { const n = ((e.promptTokens || 0) * price.input + (e.completionTokens || 0) * price.output) / 1000000; ks.neurons += n; ps.neurons += n; ms.neurons += n; }
    }
  }
  return { usage, byKey, byProvider, byModel, totalToday, okToday, tokensToday, avgLatency: latencyCount ? Math.round(latencySum / latencyCount) : null };
}
function markLimited(k) {
  k.state = k.state || {}; const now = Date.now();
  if (!k.state.autoDisabled) { k.state.cooldownSince = new Date(now).toISOString(); k.state.cooldownUntil = new Date(now + 24 * 3600 * 1000).toISOString(); }
  else { k.state.cooldownUntil = new Date(now + 3600 * 1000).toISOString(); }
  k.state.nextRetestAt = k.state.cooldownUntil; k.state.autoDisabled = true; k.enabled = false;
}
function keyStatus(k, stats) {
  const st = k.state || {}; const now = Date.now();
  if (st.autoDisabled) return { code: 'limited', label: '限流冷却', color: 'yellow' };
  if (k.enabled === false) return { code: 'disabled', label: '已停用', color: 'gray' };
  if (!k.value) return { code: 'missing', label: '未填 Key', color: 'gray' };
  if (st.cooldownUntil && new Date(st.cooldownUntil).getTime() > now) return { code: 'limited', label: '限流冷却', color: 'yellow' };
  if (st.lastStatus === 401 || st.lastStatus === 403) return { code: 'invalid', label: 'Key 无效', color: 'red' };
  if (st.lastStatus === 429) return { code: 'limited', label: '已限流', color: 'yellow' };
  if (st.lastStatus >= 200 && st.lastStatus < 300) return { code: 'ok', label: '可用', color: 'green' };
  const s = stats.byKey[k.id]; if (s && s.ok > 0) return { code: 'ok', label: '可用', color: 'green' };
  if (st.lastStatus) return { code: 'error', label: '异常 ' + st.lastStatus, color: 'red' };
  return { code: 'unknown', label: '未测试', color: 'blue' };
}
function quotaFor(p, stats) {
  const s = stats.byProvider[p.id] || { calls: 0, monthCalls: 0, neurons: 0 };
  if (p.id.startsWith('cloudflare')) { const used = Math.round(s.neurons || 0); return { label: '今日 Neurons 估算', used, total: 10000, remaining: Math.max(0, 10000 - used), unit: 'Neurons', percent: Math.min(100, Math.round(used / 100)) }; }
  if (p.id === 'cohere') { const n = Math.max(1, p.keys.filter(k => k.value).length); const total = 1000 * n; return { label: '本月调用（' + n + ' 把 Key 合计）', used: s.monthCalls || 0, total, remaining: Math.max(0, total - (s.monthCalls || 0)), unit: '次', percent: Math.min(100, Math.round((s.monthCalls || 0) * 100 / total)) }; }
  if (p.id === 'nvidia') return { label: '速率上限约 40 次/分钟', used: s.calls || 0, total: null, unit: '今日调用', percent: null };
  if (p.id === 'vertex') return { label: 'Vertex 试用额度（以控制台为准）', used: s.calls || 0, total: null, unit: '今日调用', percent: null };
  return { label: '今日调用', used: s.calls || 0, total: null, unit: '次', percent: null };
}
function publicState() {
  const stats = usageStats();
  const providers = cfg.providers.map(p => ({
    id: p.id, name: p.name, baseUrl: p.baseUrl, enabled: p.enabled !== false, models: p.models,
    quota: quotaFor(p, stats), today: stats.byProvider[p.id] || { calls: 0, ok: 0, fail: 0, tokens: 0 },
    keys: p.keys.map(k => ({ id: k.id, label: k.label, masked: maskKey(k.value), hasKey: !!k.value, enabled: k.enabled !== false, priority: k.priority || 1, source: k.source || 'manual', status: keyStatus(k, stats), today: stats.byKey[k.id] || { calls: 0, ok: 0, fail: 0, tokens: 0 }, monthCalls: (stats.byKey[k.id] || {}).monthCalls || 0, cooldownUntil: (k.state || {}).cooldownUntil || '', lastCheckedAt: (k.state || {}).lastCheckedAt || '', lastError: (k.state || {}).lastError || '' }))
  }));
  const cfProviders = providers.filter(p => p.id.startsWith('cloudflare'));
  const cfUsed = cfProviders.reduce((a, p) => a + (p.quota.used || 0), 0);
  const quotaSummary = { cloudflare: { accounts: cfProviders.length, used: cfUsed, total: cfProviders.length * 10000, remaining: Math.max(0, cfProviders.length * 10000 - cfUsed) } };
  const recent = stats.usage.slice(-50).reverse().map(e => ({ ts: e.ts, provider: e.provider, model: e.model, keyId: e.keyId, status: e.status, ok: !!e.ok, latencyMs: e.latencyMs || null, promptTokens: e.promptTokens || 0, completionTokens: e.completionTokens || 0, tokens: (e.promptTokens || 0) + (e.completionTokens || 0), error: e.error || '' }));
  const byDay = {};
  for (const e of stats.usage) { const d = localDayOf(e.ts); if (!d) continue; byDay[d] = byDay[d] || { date: d, calls: 0, ok: 0, fail: 0, tokens: 0 }; byDay[d].calls++; if (e.ok) byDay[d].ok++; else byDay[d].fail++; byDay[d].tokens += (e.promptTokens || 0) + (e.completionTokens || 0); }
  const history = [];
  for (let i = 0; i < 30; i++) { const d = new Date(); d.setDate(d.getDate() - i); const key = todayKey(d); history.push(byDay[key] || { date: key, calls: 0, ok: 0, fail: 0, tokens: 0 }); }
  const modelCatalog = MODEL_CATALOG.map(f => {
    const members = cfg.providers.filter(p => f.match(p.id));
    const selected = [...new Set(members.flatMap(p => p.models || []))];
    const options = [...new Set([...f.models, ...selected])].map(mid => ({ id: mid, selected: selected.includes(mid) }));
    return { key: f.key, label: f.label, providerIds: members.map(p => p.id), models: selected, options };
  }).filter(f => f.providerIds.length);
  return {
    ok: true, version: 4, appVersion, startedAt: server && server.startedAt, port: cfg.port, routingMode: cfg.routingMode, modelCatalog,
    externalAccess: !!cfg.externalAccess, hasGatewayToken: !!cfg.gatewayToken, gatewayToken: cfg.gatewayToken || '', sheetUrl: cfg.sheetUrl || '', sheetAutoSync: !!cfg.sheetAutoSync, fixedUrl: cfg.fixedUrl || '',
    totals: { todayCalls: stats.totalToday, todayOk: stats.okToday, todayTokens: stats.tokensToday, avgLatency: stats.avgLatency, successRate: stats.totalToday ? Math.round(stats.okToday * 100 / stats.totalToday) : 100 },
    providers, routes: cfg.routes, recent, history, quotaSummary,
    tunnel: { status: tunnel.status, url: tunnel.url, startedAt: tunnel.startedAt, error: tunnel.error }
  };
}
function tierOf(model) {
  const m = String(model || '').toLowerCase();
  if (/coder|code/.test(m)) return { code: 'code', label: '代码' };
  if (/120b|405b|ultra|super-vl|command-a|gpt-oss-120|70b/.test(m)) return { code: 'high', label: '高思考' };
  if (/lightning|flash|mini|3b|8b|nano/.test(m)) return { code: 'fast', label: '快速/省额度' };
  if (/32b|27b|20b|26b|pro|large|scout/.test(m)) return { code: 'mid', label: '均衡' };
  return { code: 'mid', label: '均衡' };
}
async function fetchProviderModels(providerId) {
  const p = providerById(providerId); if (!p) throw new Error('供应商不存在');
  const k = (p.keys || []).find(x => x.value && x.enabled !== false) || (p.keys || []).find(x => x.value);
  let ids = [];
  if (p.baseUrl && k && !isVertex(p)) {
    try {
      const r = await fetchJson(upstreamUrl(p.baseUrl, '/models'), { method: 'GET', headers: { Authorization: 'Bearer ' + k.value }, timeout: 30000 });
      const arr = (r.json && (r.json.data || r.json.models)) || [];
      ids = arr.map(x => typeof x === 'string' ? x : (x.id || x.name || '')).filter(Boolean);
    } catch {}
  }
  const fetched = ids.length > 0;
  if (!ids.length) ids = ((KNOWN[p.id] || {}).models || p.models || []).slice();
  const RECOMMENDED = {
    nvidia: ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'google/gemma-3-4b-it'],
    cohere: ['command-a-03-2025'],
    cloudflare: ['@cf/openai/gpt-oss-20b', '@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.2-3b-instruct'],
    gemini: ['gemini-3.1-flash-lite'],
    vertex: ['gemini-3.1-flash-lite'],
    openrouter: ['openrouter/free']
  };
  const rec = RECOMMENDED[p.id] || (p.id.startsWith('cloudflare') ? RECOMMENDED.cloudflare : []);
  let uniq = rec.filter(id => !fetched || ids.includes(id));
  for (const id of (p.models || [])) if (!uniq.includes(id)) uniq.push(id);
  if (!uniq.length) uniq = ids.slice(0, 5);
  return uniq.slice(0, 6).map(id => ({ id, tier: tierOf(id), selected: (p.models || []).includes(id) }));
}
function applyModels(providerId, models) {
  const p = providerById(providerId); if (!p) throw new Error('供应商不存在');
  const list = [...new Set((models || []).map(x => String(x).trim()).filter(Boolean))];
  if (!list.length) throw new Error('至少选一个模型');
  p.models = list;
  const idx = cfg.routes.findIndex(r => r.provider === p.id);
  cfg.routes = cfg.routes.filter(r => r.provider !== p.id);
  const add = list.map(model => ({ provider: p.id, model, enabled: true }));
  if (idx >= 0) cfg.routes.splice(idx, 0, ...add); else cfg.routes.push(...add);
  saveConfig();
  return { models: list };
}
async function presetModels(providerId, preset) {
  const models = await fetchProviderModels(providerId);
  const by = code => models.filter(m => m.tier.code === code).map(m => m.id);
  let pick = [];
  if (preset === 'fast') pick = [...by('fast'), ...by('mid')].slice(0, 2);
  else if (preset === 'eco') pick = [...by('fast')].slice(0, 1);
  else if (preset === 'thinking') pick = [...by('high'), ...by('mid')].slice(0, 2);
  else pick = [...by('high'), ...by('mid'), ...by('fast')].slice(0, 2);
  if (!pick.length && models.length) pick = [models[0].id];
  return applyModels(providerId, pick);
}
function isVertex(p) { return !!p && (p.id === 'vertex' || /aiplatform\.googleapis\.com/.test(p.baseUrl || '')); }
function msgText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(x => typeof x === 'string' ? x : (x && (x.text || x.content)) || '').join('');
  return String(content || '');
}
function toVertexBody(body, model) {
  const system = (body.messages || []).filter(m => m.role === 'system').map(m => msgText(m.content)).filter(Boolean).join('\n\n');
  const contents = (body.messages || []).filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: msgText(m.content) }] }));
  const out = { contents, generationConfig: { maxOutputTokens: body.max_tokens || 8192 } };
  if (system) out.systemInstruction = { parts: [{ text: system }] };
  if (typeof body.temperature === 'number') out.generationConfig.temperature = body.temperature;
  return out;
}
function fromVertexResponse(json, model) {
  const cand = json && json.candidates && json.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const text = parts.map(x => x.text || '').join('');
  const usage = (json && json.usageMetadata) || {};
  return {
    id: 'chatcmpl-vertex', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: cand && cand.finishReason === 'MAX_TOKENS' ? 'length' : 'stop' }],
    usage: { prompt_tokens: usage.promptTokenCount || 0, completion_tokens: usage.candidatesTokenCount || 0, total_tokens: usage.totalTokenCount || 0 }
  };
}
async function callChatUpstream(provider, keyValue, upstreamBody, timeout) {
  if (isVertex(provider)) {
    const model = String(upstreamBody.model || '').replace(/^google\//, '');
    const url = upstreamUrl(provider.baseUrl || KNOWN.vertex.baseUrl, '/publishers/google/models/' + model + ':generateContent');
    const r = await fetchJson(url, { method: 'POST', headers: { 'x-goog-api-key': keyValue }, body: toVertexBody(upstreamBody, model), timeout });
    if (r.status >= 200 && r.status < 300 && r.json) { const conv = fromVertexResponse(r.json, model); return { status: r.status, text: JSON.stringify(conv), json: conv }; }
    return r;
  }
  return fetchJson(upstreamUrl(provider.baseUrl, '/chat/completions'), { method: 'POST', headers: { Authorization: 'Bearer ' + keyValue }, body: upstreamBody, timeout });
}
async function testKey(providerId, keyId) {
  const p = providerById(providerId); const k = keyById(providerId, keyId);
  if (!p || !k) throw new Error('找不到这个 Key');
  const model = (cfg.routes.find(r => r.provider === providerId) || {}).model || p.models[0];
  if (!model) throw new Error('这个供应商还没设置模型');
  const started = Date.now();
  const r = await callChatUpstream(p, k.value, { model, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 32 }, 60000);
  const latencyMs = Date.now() - started;
  k.state = k.state || {}; k.state.lastStatus = r.status; k.state.lastCheckedAt = nowIso(); k.state.lastError = r.status >= 200 && r.status < 300 ? '' : ('HTTP ' + r.status);
  if (r.status === 429) markLimited(k); else if (r.status >= 200 && r.status < 300 && k.state.autoDisabled) { k.state.autoDisabled = false; k.state.cooldownUntil = ''; k.state.nextRetestAt = ''; k.enabled = true; }
  saveConfig();
  logUsage({ ts: nowIso(), provider: p.id, model, keyId: k.id, status: r.status, ok: r.status >= 200 && r.status < 300, latencyMs, promptTokens: (r.json && r.json.usage && r.json.usage.prompt_tokens) || 0, completionTokens: (r.json && r.json.usage && r.json.usage.completion_tokens) || 0, test: true });
  return { status: r.status, ok: r.status >= 200 && r.status < 300, latencyMs };
}
const balanceState = new Map();
function candidateWeight(c, pool, stats) {
  const fam = familyOfProviderId(c.provider.id);
  const base = { nvidia: 50, vertex: 20, gemini: 20, cohere: 15, cloudflare: 15 }[fam] || 10;
  const famCount = Math.max(1, pool.filter(x => familyOfProviderId(x.provider.id) === fam).length);
  let quota = 1;
  if (fam === 'cloudflare') { const used = Math.round((stats.byProvider[c.provider.id] || {}).neurons || 0); quota = Math.max(0.05, Math.min(1, (10000 - used) / 10000)); }
  else if (fam === 'cohere') { const used = (stats.byKey[c.key.id] || {}).monthCalls || 0; quota = Math.max(0.1, Math.min(1, (1000 - used) / 1000)); }
  else if (fam === 'vertex') quota = 0.85;
  else if (fam === 'gemini') quota = 0.9;
  const st = c.key.state || {}; let health = 1;
  if (st.lastStatus === 401 || st.lastStatus === 403) health = 0.05;
  else if (st.lastStatus === 0 || st.lastStatus >= 500) health = 0.5;
  const ks = stats.byKey[c.key.id] || {}; const avg = ks.latencyCount ? ks.latencySum / ks.latencyCount : 0;
  if (avg > 60000) health *= 0.5; else if (avg > 30000) health *= 0.7;
  return Math.max(0.01, (base / famCount) * quota * health);
}
function orderedCandidates() {
  const list = candidates(); const stats = usageStats(); const now = Date.now();
  const healthy = list.filter(c => { const until = c.key.state && c.key.state.cooldownUntil; return !(until && new Date(until).getTime() > now); });
  const pool = healthy.length ? healthy : list;
  if (cfg.routingMode === 'balanced') {
    if (!pool.length) return pool;
    let total = 0; let picked = null; let pickedScore = -Infinity;
    for (const c of pool) {
      const key = c.provider.id + '|' + c.key.id + '|' + c.model;
      const w = candidateWeight(c, pool, stats); total += w;
      const cur = (balanceState.get(key) || 0) + w; balanceState.set(key, cur);
      if (cur > pickedScore) { pickedScore = cur; picked = c; }
    }
    const pickedKey = picked.provider.id + '|' + picked.key.id + '|' + picked.model;
    balanceState.set(pickedKey, (balanceState.get(pickedKey) || 0) - total);
    return [picked, ...pool.filter(c => c !== picked)];
  }
  return pool;
}
async function handleChat(req, res, body) {
  const requested = String(body.model || 'group/free-eco');
  let pool = orderedCandidates();
  if (requested !== 'group/free-eco') {
    const direct = pool.filter(c => (c.provider.id + '/' + c.model) === requested || c.model === requested);
    if (direct.length) pool = direct;
  }
  if (!pool.length) { sendJson(res, 503, { error: { message: 'no available provider key' } }); return; }
  let last = null;
  for (const c of pool) {
    const started = Date.now();
    try {
      const upstreamBody = Object.assign({}, body, { model: c.model });
      const isReasoning = /nemotron|reasoning|ultra|gpt-oss/i.test(c.model);
      if (isReasoning && (!upstreamBody.max_tokens || upstreamBody.max_tokens < 8192)) upstreamBody.max_tokens = 8192;
      if (upstreamBody.reasoning_effort) {
        const eff = String(upstreamBody.reasoning_effort).toLowerCase();
        if (['off', 'none', 'minimal'].includes(eff)) delete upstreamBody.reasoning_effort;
        else if (c.provider.id === 'nvidia') delete upstreamBody.reasoning_effort;
      }
      let r = await callChatUpstream(c.provider, c.key.value, upstreamBody, 180000);
      const emptyLength = resp => { try { const ch = resp.json && resp.json.choices && resp.json.choices[0]; const content = ch && ch.message && ch.message.content; return ch && ch.finish_reason === 'length' && !String(content || '').trim(); } catch { return false; } };
      if (r.status === 422 && /reasoning_effort/i.test(r.text || '')) {
        delete upstreamBody.reasoning_effort;
        r = await callChatUpstream(c.provider, c.key.value, upstreamBody, 180000);
      }
      if (r.status >= 200 && r.status < 300 && emptyLength(r)) {
        upstreamBody.max_tokens = Math.max((upstreamBody.max_tokens || 8192) * 2, 16384);
        r = await callChatUpstream(c.provider, c.key.value, upstreamBody, 180000);
      }
      const latencyMs = Date.now() - started;
      const ok = r.status >= 200 && r.status < 300;
      c.key.state = c.key.state || {}; c.key.state.lastStatus = r.status; c.key.state.lastCheckedAt = nowIso(); c.key.state.lastError = ok ? '' : ('HTTP ' + r.status);
      if (r.status === 429) markLimited(c.key);
      saveConfig();
      logUsage({ ts: nowIso(), provider: c.provider.id, model: c.model, keyId: c.key.id, status: r.status, ok, latencyMs, promptTokens: (r.json && r.json.usage && r.json.usage.prompt_tokens) || 0, completionTokens: (r.json && r.json.usage && r.json.usage.completion_tokens) || 0, error: ok ? '' : ('HTTP ' + r.status) });
      if (ok) { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }); res.end(r.text); return; }
      last = r;
      if (![401, 403, 404, 408, 409, 429, 500, 502, 503, 504].includes(r.status)) break;
    } catch (e) {
      const latencyMs = Date.now() - started;
      c.key.state = c.key.state || {}; c.key.state.lastStatus = 0; c.key.state.lastCheckedAt = nowIso(); c.key.state.lastError = e.message; saveConfig();
      logUsage({ ts: nowIso(), provider: c.provider.id, model: c.model, keyId: c.key.id, status: 0, ok: false, latencyMs, promptTokens: 0, completionTokens: 0, error: e.message });
      last = { status: 502, text: JSON.stringify({ error: { message: e.message } }) };
    }
  }
  res.writeHead((last && last.status) || 502, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end((last && last.text) || JSON.stringify({ error: { message: 'all providers failed' } }));
}
function cloudflaredPath() {
  const candidates = [path.join(dataDir, 'cloudflared.exe'), path.join(dataDir, 'cloudflared'), 'C:\\MuseTest\\yixiu-gateway\\cloudflared.exe'];
  return candidates.find(p => fs.existsSync(p)) || candidates[0];
}
function fetchBinary(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url); const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(u, { headers: { 'User-Agent': 'YixiuGatewayDesktop' }, timeout: 120000 }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 8) { res.resume(); resolve(fetchBinary(new URL(res.headers.location, u).toString(), redirects + 1)); return; }
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, buffer: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
async function ensureCloudflared() {
  const p = cloudflaredPath(); if (fs.existsSync(p)) return p;
  const rel = await fetchJson('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', { headers: { 'User-Agent': 'YixiuGatewayDesktop' } });
  const asset = rel.json && rel.json.assets && rel.json.assets.find(a => a.name === 'cloudflared-windows-amd64.exe');
  if (!asset) throw new Error('找不到 cloudflared 下载文件');
  const got = await fetchBinary(asset.browser_download_url);
  if (got.status !== 200 || got.buffer.length < 1000000) throw new Error('cloudflared 下载失败，请检查网络后重试');
  const tmp = p + '.tmp'; fs.writeFileSync(tmp, got.buffer); fs.renameSync(tmp, p);
  return p;
}
async function startTunnel() {
  if (tunnel.proc) return tunnel;
  tunnel = { proc: null, url: '', status: 'starting', startedAt: nowIso(), error: '' };
  let exe;
  try { exe = await ensureCloudflared(); } catch (e) { tunnel = { proc: null, url: '', status: 'error', startedAt: null, error: e.message }; return tunnel; }
  if (!cfg.gatewayToken) { cfg.gatewayToken = crypto.randomBytes(24).toString('hex'); }
  cfg.externalAccess = true; saveConfig();
  const logPath = path.join(dataDir, 'quick-tunnel.log');
  const out = fs.openSync(logPath, 'a');
  const named = cfg.tunnelMode === 'named' && cfg.tunnelToken && cfg.tunnelHostname;
  const args = named ? ['tunnel', 'run', '--token', cfg.tunnelToken, '--logfile', logPath, '--loglevel', 'info'] : ['tunnel', '--url', 'http://127.0.0.1:' + cfg.port, '--logfile', logPath, '--loglevel', 'info'];
  const proc = spawn(exe, args, { cwd: dataDir, windowsHide: true, stdio: ['ignore', out, out] });
  if (named) setTimeout(() => { if (tunnel.proc === proc) { tunnel.url = 'https://' + cfg.tunnelHostname; tunnel.status = 'running'; } }, 2500);
  tunnel = { proc, url: '', status: 'starting', startedAt: nowIso(), error: '' };
  proc.on('error', e => { if (tunnel.proc === proc) tunnel = { proc: null, url: '', status: 'error', startedAt: null, error: '隧道组件启动失败：' + e.message }; });
  proc.on('exit', () => { if (tunnel.proc === proc) { let err = ''; try { const tail = fs.readFileSync(logPath, 'utf8').slice(-3000); if (/429|provisioning failed/i.test(tail)) err = 'Cloudflare 临时隧道新建被限流（429），稍后再试'; else if (/failed|error/i.test(tail)) err = '隧道进程已退出，请稍后重试'; } catch {} tunnel = { proc: null, url: '', status: err ? 'error' : 'stopped', startedAt: null, error: err }; } });
  const timer = setInterval(() => {
    try { const text = fs.readFileSync(logPath, 'utf8'); const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/); if (m) { tunnel.url = m[0]; tunnel.status = 'running'; clearInterval(timer); } } catch {}
  }, 1000);
  setTimeout(() => clearInterval(timer), 60000);
  return tunnel;
}
function stopTunnel() { if (tunnel.proc) { try { tunnel.proc.kill(); } catch {} } tunnel = { proc: null, url: '', status: 'stopped', startedAt: null, error: '' }; return tunnel; }
async function resetTunnel() { stopTunnel(); return startTunnel(); }

function start(options = {}) {
  dataDir = options.dataDir || process.env.YIXIU_DATA_DIR || path.join(__dirname, '..', 'data');
  appVersion = options.appVersion || process.env.YIXIU_APP_VERSION || '0.0.0'; exePath = options.exePath || '';
  configPath = path.join(dataDir, 'config.json'); usagePath = path.join(dataDir, 'usage.jsonl');
  loadConfig(); if (options.port) cfg.port = options.port;
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'OPTIONS') { sendJson(res, 200, { ok: true }); return; }
    try {
      if (u.pathname === '/health') { sendJson(res, 200, { ok: true }); return; }
      const localOnly = ['/api/state', '/api/keys', '/api/keys/test', '/api/routing', '/api/sheet/import', '/api/token/reset', '/api/token/set', '/api/tunnel/start', '/api/tunnel/stop', '/api/tunnel/reset', '/api/settings', '/api/update/check', '/api/update/apply', '/api/keys/reorder', '/api/providers/reorder', '/api/logs/download'].includes(u.pathname);
      if (localOnly && isExternal(req) && !cfg.allowRemoteSettings) { sendJson(res, 403, { error: { message: 'settings are local only' } }); return; }
      if (u.pathname === '/api/state') { sendJson(res, 200, publicState()); return; }
      if (u.pathname === '/v1/models') { if (!authorized(req)) { sendJson(res, 401, { error: { message: 'unauthorized' } }); return; } const data = [{ id: 'group/free-eco', object: 'model', owned_by: 'yixiu-gateway' }]; for (const c of candidates()) data.push({ id: c.provider.id + '/' + c.model, object: 'model', owned_by: c.provider.id }); sendJson(res, 200, { object: 'list', data }); return; }
      if (u.pathname === '/v1/chat/completions' && req.method === 'POST') { if (!authorized(req)) { sendJson(res, 401, { error: { message: 'unauthorized' } }); return; } const body = await readBody(req); await handleChat(req, res, body); return; }
      if (u.pathname === '/api/keys' && req.method === 'POST') {
        const b = await readBody(req);
        if (b.action === 'delete') { const p = providerById(b.providerId); if (p) { p.keys = p.keys.filter(k => k.id !== b.keyId); p.keys.forEach((k, i) => k.priority = i + 1); if (!p.keys.length && (p.id === 'custom' || !['nvidia','cohere','cloudflare'].includes(p.id))) { cfg.providers = cfg.providers.filter(x => x.id !== p.id); cfg.routes = cfg.routes.filter(r => r.provider !== p.id); } } saveConfig(); sendJson(res, 200, { ok: true }); return; }
        if (b.action === 'addProvider') { ensureProvider(b.providerId || b.provider || 'custom', b.baseUrl || '', b.model || ''); saveConfig(); sendJson(res, 200, { ok: true }); return; }
        if (b.action === 'deleteProvider') { cfg.providers = cfg.providers.filter(x => x.id !== b.providerId); cfg.routes = cfg.routes.filter(r => r.provider !== b.providerId); saveConfig(); sendJson(res, 200, { ok: true }); return; }
        if (b.action === 'toggle') { const k = keyById(b.providerId, b.keyId); if (k) k.enabled = !!b.enabled; saveConfig(); sendJson(res, 200, { ok: true }); return; }
        if (b.action === 'auto' || (b.value && !b.providerId && !b.provider)) { try { const r = await addKeyAuto(b.value, b.label || '', 'auto'); sendJson(res, 200, Object.assign({ ok: true }, r)); } catch (e) { sendJson(res, 400, { error: { message: e.message } }); } return; }
        const p = ensureProvider(b.providerId || b.provider || 'custom', b.baseUrl || '', b.model || '');
        if (b.keyId) { const k = keyById(p.id, b.keyId); if (k) { if (b.value) k.value = b.value; k.label = b.label || k.label; k.enabled = b.enabled !== false; } }
        else p.keys.push({ id: id('key'), label: b.label || (p.name + ' Key ' + (p.keys.length + 1)), value: b.value || '', enabled: b.enabled !== false, priority: p.keys.length + 1, source: 'manual', state: {} });
        saveConfig(); sendJson(res, 200, { ok: true }); return;
      }
      if (u.pathname === '/api/keys/reorder' && req.method === 'POST') { const b = await readBody(req); const p = providerById(b.providerId); if (p && Array.isArray(b.keyIds)) { const map = new Map(p.keys.map(k => [k.id, k])); const ordered = b.keyIds.map(x => map.get(x)).filter(Boolean); for (const k of p.keys) if (!ordered.includes(k)) ordered.push(k); ordered.forEach((k, i) => k.priority = i + 1); p.keys = ordered; saveConfig(); } sendJson(res, 200, { ok: true }); return; }
      if (u.pathname === '/api/providers/reorder' && req.method === 'POST') { const b = await readBody(req); if (Array.isArray(b.providerIds)) { const map = new Map(cfg.providers.map(x => [x.id, x])); const ordered = b.providerIds.map(x => map.get(x)).filter(Boolean); for (const x of cfg.providers) if (!ordered.includes(x)) ordered.push(x); cfg.providers = ordered; const rank = new Map(ordered.map((x, i) => [x.id, i])); cfg.routes = cfg.routes.slice().sort((a, c) => ((rank.get(a.provider) ?? 999) - (rank.get(c.provider) ?? 999))); saveConfig(); } sendJson(res, 200, { ok: true }); return; }
      if (u.pathname === '/api/keys/test' && req.method === 'POST') { const b = await readBody(req); const r = await testKey(b.providerId, b.keyId); sendJson(res, 200, Object.assign({ ok: true }, r)); return; }
      if (u.pathname === '/api/models/fetch' && req.method === 'POST') { const b = await readBody(req); const models = await fetchProviderModels(b.providerId); sendJson(res, 200, { ok: true, models }); return; }
      if (u.pathname === '/api/models/apply' && req.method === 'POST') { const b = await readBody(req); const r = applyModels(b.providerId, b.models); sendJson(res, 200, Object.assign({ ok: true }, r)); return; }
      if (u.pathname === '/api/models/preset' && req.method === 'POST') { const b = await readBody(req); const r = await presetModels(b.providerId, b.preset || 'best'); sendJson(res, 200, Object.assign({ ok: true }, r)); return; }
      if (u.pathname === '/api/routing' && req.method === 'POST') { const b = await readBody(req); if (['sequential', 'balanced'].includes(b.mode)) cfg.routingMode = b.mode; if (Array.isArray(b.routes)) cfg.routes = b.routes; saveConfig(); sendJson(res, 200, { ok: true }); return; }
      if (u.pathname === '/api/sheet/import' && req.method === 'POST') { const b = await readBody(req); const r = await importSheet(b.url || cfg.sheetUrl); sendJson(res, 200, Object.assign({ ok: true }, r)); return; }
      if (u.pathname === '/api/token/reset' && req.method === 'POST') { cfg.gatewayToken = crypto.randomBytes(24).toString('hex'); cfg.externalAccess = true; saveConfig(); fs.writeFileSync(path.join(dataDir, 'token.txt'), cfg.gatewayToken); sendJson(res, 200, { ok: true, token: cfg.gatewayToken }); return; }
      if (u.pathname === '/api/token/set' && req.method === 'POST') { const b = await readBody(req); const t = String(b.token || '').trim(); cfg.gatewayToken = t || crypto.randomBytes(24).toString('hex'); cfg.externalAccess = true; saveConfig(); fs.writeFileSync(path.join(dataDir, 'token.txt'), cfg.gatewayToken); sendJson(res, 200, { ok: true, token: cfg.gatewayToken }); return; }
      if (u.pathname === '/api/update/check' && req.method === 'GET') { try { sendJson(res, 200, await checkUpdate()); } catch (e) { sendJson(res, 200, { current: appVersion, hasUpdate: false, error: e.message }); } return; }
      if (u.pathname === '/api/logs/download') { const data = fs.existsSync(usagePath) ? fs.readFileSync(usagePath) : Buffer.from(''); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="gateway-usage.jsonl"', 'Content-Length': data.length }); res.end(data); return; }
      if (u.pathname === '/api/update/apply' && req.method === 'POST') { try { sendJson(res, 200, await applyUpdate()); } catch (e) { sendJson(res, 500, { error: { message: e.message } }); } return; }
      if (u.pathname === '/api/settings' && req.method === 'POST') { const b = await readBody(req); if (b.gatewayToken) cfg.gatewayToken = b.gatewayToken; if (typeof b.externalAccess === 'boolean') cfg.externalAccess = b.externalAccess; if (typeof b.sheetAutoSync === 'boolean') cfg.sheetAutoSync = b.sheetAutoSync; if (typeof b.fixedUrl === 'string') cfg.fixedUrl = b.fixedUrl.trim(); saveConfig(); sendJson(res, 200, { ok: true }); return; }
      if (u.pathname === '/api/tunnel/start' && req.method === 'POST') { await startTunnel(); sendJson(res, 200, { ok: true, tunnel: { status: tunnel.status, url: tunnel.url, error: tunnel.error } }); return; }
      if (u.pathname === '/api/tunnel/named' && req.method === 'POST') { const b = await readBody(req); if (b.hostname) cfg.tunnelHostname = String(b.hostname).replace(/^https?:\/\//, '').replace(/\/$/, ''); if (b.token) cfg.tunnelToken = String(b.token).trim(); cfg.tunnelMode = 'named'; cfg.tunnelAutoStart = true; saveConfig(); stopTunnel(); await startTunnel(); sendJson(res, 200, { ok: true, tunnel: { status: tunnel.status, url: tunnel.url, error: tunnel.error } }); return; }
      if (u.pathname === '/api/tunnel/stop' && req.method === 'POST') { stopTunnel(); sendJson(res, 200, { ok: true }); return; }
      if (u.pathname === '/api/tunnel/reset' && req.method === 'POST') { await resetTunnel(); sendJson(res, 200, { ok: true, tunnel: { status: tunnel.status, url: tunnel.url, error: tunnel.error } }); return; }
      sendJson(res, 404, { error: { message: 'not found' } });
    } catch (e) { sendJson(res, 500, { error: { message: e.message } }); }
  });
  server.startedAt = nowIso();
  setInterval(async () => { const now = Date.now(); for (const p of cfg.providers) for (const k of p.keys) { const st = k.state || {}; if (st.autoDisabled && st.nextRetestAt && new Date(st.nextRetestAt).getTime() <= now) { try { await testKey(p.id, k.id); } catch (e) { k.state.nextRetestAt = new Date(now + 3600 * 1000).toISOString(); saveConfig(); } } } }, 60000);
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(cfg.port, cfg.host || '127.0.0.1', () => { if (cfg.tunnelMode === 'named' && cfg.tunnelAutoStart && cfg.tunnelToken) startTunnel().catch(() => {}); resolve(server); }); });
}
module.exports = { start, publicState };
