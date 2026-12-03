'use strict';
// YixiuGateway — a small, auditable OpenAI-compatible routing gateway.
// Design rules: standard library only, no telemetry, no update checks,
// no outbound calls except to the providers in your own config file.
// Logs contain metadata only — never prompt content, never API keys.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_PATH = process.env.YIXIU_CONFIG || path.join(__dirname, 'config.json');
const DEFAULT_CONFIG = {
  host: '127.0.0.1', port: 3427, gatewayToken: '', requireToken: false,
  externalAccess: false, allowRemoteSettings: false,
  timeoutSec: 120, redact: true, logFile: 'usage.jsonl',
  providers: [
    { id: 'nvidia', baseUrl: 'https://integrate.api.nvidia.com/v1', apiKey: '', models: ['nvidia/nemotron-3.5-super-vl-120b-a12b'] },
    { id: 'cohere', baseUrl: 'https://api.cohere.ai/compatibility/v1', apiKey: '', models: ['command-a-03-2025'] },
    { id: 'cloudflare', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1', apiKey: '', models: ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.2-3b-instruct'] },
  ],
  groups: { 'free-eco': [
    'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b',
    'cohere/command-a-03-2025',
    'cloudflare/@cf/meta/llama-4-scout-17b-16e-instruct',
    'cloudflare/@cf/meta/llama-3.2-3b-instruct',
  ] },
};
let cfg;
try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }
catch (_) {
  cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2)); } catch (_) {}
  console.log('No config found: created a starter config.json. Open the dashboard and use Settings to paste your API keys.');
}

const HOST = cfg.host || '127.0.0.1';
const PORT = cfg.port || 3427;
let TOKEN = cfg.gatewayToken || '';
const TIMEOUT_MS = (cfg.timeoutSec || 120) * 1000;
const REDACT = cfg.redact !== false;
const LOG_FILE = cfg.logFile ? path.resolve(path.dirname(CONFIG_PATH), cfg.logFile) : null;

const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
if (!isLocal && !TOKEN) {
  console.error('Refusing to listen on a non-local address without gatewayToken set.');
  process.exit(1);
}
if (cfg.externalAccess === true && !TOKEN) {
  console.error('Refusing to enable externalAccess without gatewayToken set.');
  process.exit(1);
}

const providers = new Map();
let groups = {};
function reloadProviders() {
  providers.clear();
  for (const p of cfg.providers || []) {
    const key = p.apiKeyEnv ? (process.env[p.apiKeyEnv] || '') : (p.apiKey || '');
    providers.set(p.id, { id: p.id, baseUrl: String(p.baseUrl || '').replace(/\/+$/, ''), key });
  }
  groups = cfg.groups || {};
}
reloadProviders();

function logMeta(entry) {
  if (!LOG_FILE) return;
  try { fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n'); } catch (_) {}
}

function redactText(s) {
  if (!REDACT || typeof s !== 'string') return s;
  return s
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g, '[secret]');
}

function redactMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map(m => {
    if (!m || typeof m !== 'object') return m;
    const copy = { ...m };
    if (typeof copy.content === 'string') copy.content = redactText(copy.content);
    if (Array.isArray(copy.content)) {
      copy.content = copy.content.map(part =>
        part && typeof part.text === 'string' ? { ...part, text: redactText(part.text) } : part);
    }
    return copy;
  });
}

function resolveTargets(model) {
  if (typeof model !== 'string') return [];
  if (model.startsWith('group/')) {
    const list = groups[model.slice(6)] || [];
    return list.map(parseTarget).filter(Boolean);
  }
  const t = parseTarget(model);
  return t ? [t] : [];
}

function parseTarget(s) {
  const i = String(s).indexOf('/');
  if (i < 0) return null;
  const provider = providers.get(s.slice(0, i));
  if (!provider) return null;
  return { provider, model: s.slice(i + 1) };
}

function callProvider(target, payload, wantStream) {
  return new Promise((resolve, reject) => {
    const url = new URL(target.provider.baseUrl + '/chat/completions');
    const body = JSON.stringify({ ...payload, model: target.model });
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request({
      method: 'POST',
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(target.provider.key ? { Authorization: 'Bearer ' + target.provider.key } : {}),
      },
      timeout: TIMEOUT_MS,
    }, res => {
      if (wantStream && res.statusCode >= 200 && res.statusCode < 300) {
        resolve({ stream: res, status: res.statusCode });
        return;
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

function isRetryable(status) {
  return status === 429 || status === 408 || (status >= 500 && status < 600);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function requestHostName(req) {
  const raw = String(req.headers.host || '').trim().toLowerCase();
  if (raw.startsWith('[')) return raw.slice(1).split(']')[0];
  return raw.split(':')[0];
}
function isPrivateHostName(host) {
  return host === 'localhost' || host === '::1' || host.endsWith('.local')
    || /^127\./.test(host) || /^192\.168\./.test(host) || /^10\./.test(host)
    || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
}
function isExternalRequest(req) {
  const host = requestHostName(req);
  return !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || (host && !isPrivateHostName(host)));
}
function tokenMatches(req) {
  if (!TOKEN) return false;
  const h = req.headers.authorization || '';
  const given = h.startsWith('Bearer ') ? h.slice(7) : '';
  const a = Buffer.from(given), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function authorized(req) {
  if (cfg.externalAccess === true || isExternalRequest(req) || cfg.requireToken === true) return tokenMatches(req);
  if (cfg.requireToken === false) return true;
  return !TOKEN || tokenMatches(req);
}

async function handleChat(req, res) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 8 * 1024 * 1024) { sendJson(res, 413, { error: { message: 'request too large' } }); return; } chunks.push(c); }
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (_) { sendJson(res, 400, { error: { message: 'invalid JSON' } }); return; }

  const targets = resolveTargets(payload.model);
  if (!targets.length) { sendJson(res, 404, { error: { message: 'unknown model: ' + payload.model } }); return; }

  payload = { ...payload, messages: redactMessages(payload.messages) };
  const wantStream = payload.stream === true;
  const started = Date.now();
  let lastError = null;

  for (const target of targets) {
    try {
      const r = await callProvider(target, payload, wantStream);
      if (r.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        r.stream.pipe(res);
        logMeta({ t: new Date().toISOString(), req: payload.model, served: target.provider.id + '/' + target.model, status: 200, ms: Date.now() - started, stream: true });
        return;
      }
      if (r.status >= 200 && r.status < 300) {
        let usage = null;
        try { usage = JSON.parse(r.body).usage || null; } catch (_) {}
        res.writeHead(r.status, { 'Content-Type': 'application/json' });
        res.end(r.body);
        logMeta({ t: new Date().toISOString(), req: payload.model, served: target.provider.id + '/' + target.model, status: r.status, ms: Date.now() - started, usage });
        return;
      }
      lastError = { status: r.status, body: r.body };
      logMeta({ t: new Date().toISOString(), req: payload.model, served: target.provider.id + '/' + target.model, status: r.status, ms: Date.now() - started, retry: isRetryable(r.status) });
      if (!isRetryable(r.status)) break;
    } catch (e) {
      lastError = { status: 502, body: JSON.stringify({ error: { message: 'provider unreachable: ' + e.message } }) };
      logMeta({ t: new Date().toISOString(), req: payload.model, served: target.provider.id + '/' + target.model, status: 502, ms: Date.now() - started, retry: true });
    }
  }
  res.writeHead(lastError ? lastError.status : 502, { 'Content-Type': 'application/json' });
  res.end(lastError ? lastError.body : '{"error":{"message":"all providers failed"}}');
}

const QUOTA = cfg.quota || {
  cloudflare: { kind: 'neurons', daily: 10000, reset: '00:00 UTC', prices: {
    '@cf/meta/llama-4-scout-17b-16e-instruct': { in: 24545, out: 77273 },
    '@cf/meta/llama-3.2-3b-instruct': { in: 4625, out: 30475 } } },
  cohere: { kind: 'monthlyCalls', monthly: 1000 },
  nvidia: { kind: 'rpm', rpm: 40 },
};

function readStats() {
  const now = new Date();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const per = {};
  const recent = [];
  let lines = [];
  try { lines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n'); } catch (_) {}
  for (const line of lines) {
    let e; try { e = JSON.parse(line); } catch (_) { continue; }
    const t = Date.parse(e.t);
    const pid = String(e.served || '').split('/')[0];
    if (!per[pid]) per[pid] = { today: 0, todayOk: 0, month: 0, inTok: 0, outTok: 0, neurons: 0, msSum: 0, lastStatus: null, lastAt: null };
    const s = per[pid];
    if (t >= monthStart) s.month++;
    if (t >= dayStart) {
      s.today++;
      if (e.status >= 200 && e.status < 300) s.todayOk++;
      const u = e.usage || {};
      s.inTok += u.prompt_tokens || 0; s.outTok += u.completion_tokens || 0;
      s.msSum += e.ms || 0;
      const price = QUOTA[pid] && QUOTA[pid].prices && QUOTA[pid].prices[String(e.served).slice(pid.length + 1)];
      if (price) s.neurons += ((u.prompt_tokens || 0) * price.in + (u.completion_tokens || 0) * price.out) / 1e6;
    }
    s.lastStatus = e.status; s.lastAt = e.t;
    recent.push(e);
  }
  return { per, recent: recent.slice(-20).reverse() };
}

const DASHBOARD = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>YixiuGateway</title><style>
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;background:#0f1419;color:#e6edf3}
header{padding:20px 24px 8px}h1{font-size:20px;margin:0}h1 span{color:#3fb68b}.sub{color:#8b98a5;font-size:13px;margin-top:4px}
main{padding:16px 24px 32px;max-width:1080px;margin:0 auto}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.card{background:#161d26;border:1px solid #26303c;border-radius:12px;padding:16px}
.card h2{font-size:15px;margin:0 0 2px}.model{color:#8b98a5;font-size:12px;word-break:break-all}
.big{font-size:26px;font-weight:600;margin:10px 0 2px}.lbl{color:#8b98a5;font-size:12px}
.bar{height:8px;background:#26303c;border-radius:4px;margin:10px 0 6px;overflow:hidden}.bar i{display:block;height:100%;background:#3fb68b}
.bar.warn i{background:#d8a13a}.bar.bad i{background:#d85a4a}
.row{display:flex;justify-content:space-between;font-size:13px;padding:3px 0;color:#c9d4de}.row b{color:#fff;font-weight:600}
.ok{color:#3fb68b}.err{color:#d85a4a}
section{margin-top:22px}section h3{font-size:15px;margin:0 0 10px}
table{width:100%;border-collapse:collapse;font-size:12.5px;background:#161d26;border:1px solid #26303c;border-radius:12px;overflow:hidden}
th,td{padding:8px 10px;text-align:left;border-bottom:1px solid #202a36}th{color:#8b98a5;font-weight:500}
.order{display:flex;flex-wrap:wrap;gap:8px}.chip{background:#161d26;border:1px solid #26303c;border-radius:999px;padding:6px 12px;font-size:13px}.chip b{color:#3fb68b}
#login{max-width:360px;margin:60px auto;background:#161d26;border:1px solid #26303c;border-radius:12px;padding:20px}
input{width:100%;padding:10px;border-radius:8px;border:1px solid #26303c;background:#0f1419;color:#fff;margin:10px 0}
button{width:100%;padding:10px;border:0;border-radius:8px;background:#3fb68b;color:#06281b;font-weight:600;cursor:pointer}
</style></head><body>
<div id="login" style="display:none"><h1>Yixiu<span>Gateway</span></h1><p class="sub">输入网关令牌查看用量</p><input id="tok" type="password" placeholder="gateway token"><button onclick="saveTok()">进入</button></div>
<div id="app" style="display:none"><header><h1>Yixiu<span>Gateway</span></h1><div class="sub" id="updated"></div><div style="margin-top:10px"><a href="/settings" style="color:#3fb68b;font-size:14px">⚙ 设置 API Key 与调度顺序</a></div></header><main>
<section><h3>调度顺序 · group/free-eco</h3><div class="order" id="order"></div></section>
<section><h3>供应商与额度（估算）</h3><div class="cards" id="cards"></div></section>
<section><h3>最近请求</h3><table><thead><tr><th>时间</th><th>实际服务</th><th>状态</th><th>耗时</th><th>Tokens</th></tr></thead><tbody id="recent"></tbody></table></section>
</main></div>
<script>
let tok = localStorage.getItem('yg-token') || '';
function saveTok(){ tok = document.getElementById('tok').value.trim(); localStorage.setItem('yg-token', tok); load(); }
async function load(){
  const r = await fetch('/api/stats', { headers: tok ? { Authorization: 'Bearer ' + tok } : {} });
  if (r.status === 401) { document.getElementById('login').style.display='block'; document.getElementById('app').style.display='none'; return; }
  const d = await r.json();
  document.getElementById('login').style.display='none'; document.getElementById('app').style.display='block';
  document.getElementById('updated').textContent = '更新于 ' + new Date().toLocaleTimeString() + ' · 额度为按用量估算，官方余量以各站控制台为准';
  document.getElementById('order').innerHTML = d.order.map((m,i)=>'<span class="chip"><b>'+(i+1)+'</b> '+m+'</span>').join('');
  const noKey = d.providers.filter(p=>!p.hasKey);
  document.getElementById('cards').innerHTML = (noKey.length ? '<div class="card" style="border-color:#d8a13a"><h2>还没设置 Key</h2><div class="lbl">点上面的「设置 API Key」，把三家网站拿到的 Key 粘贴保存，就能开始用了。</div></div>' : '') + d.providers.map(p=>{
    let bar='', note='';
    if (p.quota && p.quota.kind==='neurons'){ const pct=Math.min(100, p.stats.neurons/p.quota.daily*100); bar='<div class="bar '+(pct>85?'bad':pct>60?'warn':'')+'"><i style="width:'+pct+'%"></i></div>'; note='今日约 '+Math.round(p.stats.neurons)+' / '+p.quota.daily+' Neurons · '+p.quota.reset+' 重置'; }
    if (p.quota && p.quota.kind==='monthlyCalls'){ const pct=Math.min(100, p.stats.month/p.quota.monthly*100); bar='<div class="bar '+(pct>85?'bad':pct>60?'warn':'')+'"><i style="width:'+pct+'%"></i></div>'; note='本月 '+p.stats.month+' / 约 '+p.quota.monthly+' 次'; }
    if (p.quota && p.quota.kind==='rpm'){ note='无公布日上限 · 限速约 '+p.quota.rpm+' 次/分钟'; }
    const st = p.stats.lastStatus==null?'—':(p.stats.lastStatus<300?'<span class="ok">'+p.stats.lastStatus+'</span>':'<span class="err">'+p.stats.lastStatus+'</span>');
    return '<div class="card"><h2>'+p.id+'</h2><div class="model">'+p.models.join('<br>')+'</div><div class="big">'+p.stats.today+'</div><div class="lbl">今日调用（成功 '+p.stats.todayOk+'）</div>'+bar+'<div class="lbl">'+note+'</div>'
      +'<div class="row"><span>今日 Tokens</span><b>'+(p.stats.inTok+p.stats.outTok).toLocaleString()+'</b></div>'
      +'<div class="row"><span>平均耗时</span><b>'+(p.stats.today?Math.round(p.stats.msSum/p.stats.today/100)/10+'s':'—')+'</b></div>'
      +'<div class="row"><span>最近状态</span><b>'+st+'</b></div></div>';
  }).join('');
  document.getElementById('recent').innerHTML = d.recent.map(e=>'<tr><td>'+new Date(e.t).toLocaleTimeString()+'</td><td>'+e.served+'</td><td>'+(e.status<300?'<span class="ok">'+e.status+'</span>':'<span class="err">'+e.status+'</span>')+'</td><td>'+(Math.round(e.ms/100)/10)+'s</td><td>'+(e.usage?e.usage.total_tokens:'—')+'</td></tr>').join('');
}
load(); setInterval(load, 10000);
</script></body></html>`;


function isLocalRequest(req) {
  const a = req.socket.remoteAddress || '';
  const socketLocal = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  return socketLocal && !isExternalRequest(req);
}
function settingsAllowed(req) {
  if (isLocalRequest(req)) return true;
  return cfg.allowRemoteSettings === true && tokenMatches(req);
}
function maskedConfig() {
  return {
    providers: (cfg.providers || []).map(p => ({
      id: p.id, baseUrl: p.baseUrl || '', models: p.models || [],
      hasKey: !!(p.apiKeyEnv ? process.env[p.apiKeyEnv] : p.apiKey),
    })),
    groups,
    host: HOST, port: PORT, requireToken: cfg.requireToken !== false,
    hasGatewayToken: !!TOKEN, externalAccess: cfg.externalAccess === true,
    allowRemoteSettings: cfg.allowRemoteSettings === true,
  };
}
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 1024 * 1024) throw new Error('too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}
async function handleSaveSettings(req, res) {
  let data;
  try { data = JSON.parse(await readBody(req)); } catch (_) { sendJson(res, 400, { error: { message: 'invalid JSON' } }); return; }
  const next = JSON.parse(JSON.stringify(cfg));
  const byId = new Map((next.providers || []).map(p => [p.id, p]));
  for (const p of data.providers || []) {
    const cur = byId.get(p.id) || { id: p.id };
    if (typeof p.baseUrl === 'string' && p.baseUrl.trim()) cur.baseUrl = p.baseUrl.trim();
    if (typeof p.apiKey === 'string' && p.apiKey.trim()) { cur.apiKey = p.apiKey.trim(); delete cur.apiKeyEnv; }
    if (Array.isArray(p.models)) cur.models = p.models.map(x => String(x).trim()).filter(Boolean);
    byId.set(p.id, cur);
  }
  next.providers = [...byId.values()];
  if (data.groups && typeof data.groups === 'object') {
    for (const [name, list] of Object.entries(data.groups)) {
      if (Array.isArray(list)) next.groups = next.groups || {}, next.groups[name] = list.map(x => String(x).trim()).filter(Boolean);
    }
  }
  if (typeof data.gatewayToken === 'string' && data.gatewayToken.trim()) next.gatewayToken = data.gatewayToken.trim();
  if (typeof data.externalAccess === 'boolean') next.externalAccess = data.externalAccess;
  if (typeof data.allowRemoteSettings === 'boolean') next.allowRemoteSettings = data.allowRemoteSettings;
  if (next.externalAccess === true) {
    if (!next.gatewayToken) { sendJson(res, 400, { error: { message: 'external access requires a gateway token' } }); return; }
    next.requireToken = true;
  }
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, CONFIG_PATH);
  cfg = next;
  TOKEN = cfg.gatewayToken || '';
  reloadProviders();
  sendJson(res, 200, { ok: true, config: maskedConfig() });
}
async function handleTest(req, res) {
  let data;
  try { data = JSON.parse(await readBody(req)); } catch (_) { sendJson(res, 400, { error: { message: 'invalid JSON' } }); return; }
  const provider = providers.get(data.providerId || '');
  const cfgP = (cfg.providers || []).find(p => p.id === data.providerId);
  if (!provider || !cfgP || !(cfgP.models || []).length) { sendJson(res, 400, { error: { message: 'unknown provider' } }); return; }
  if (!provider.key) { sendJson(res, 400, { error: { message: 'no API key set for ' + provider.id } }); return; }
  const started = Date.now();
  try {
    const r = await callProvider({ provider, model: cfgP.models[0] }, { messages: [{ role: 'user', content: 'Reply with OK' }], max_tokens: 8 }, false);
    sendJson(res, 200, { ok: r.status >= 200 && r.status < 300, status: r.status, ms: Date.now() - started });
  } catch (e) {
    sendJson(res, 200, { ok: false, status: 0, ms: Date.now() - started, error: e.message });
  }
}

const SETTINGS_PAGE = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>YixiuGateway 设置</title><style>
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;background:#0f1419;color:#e6edf3}
main{max-width:820px;margin:0 auto;padding:24px}h1{font-size:20px}h1 span{color:#3fb68b}
.card{background:#161d26;border:1px solid #26303c;border-radius:12px;padding:18px;margin:14px 0}
label{display:block;font-size:13px;color:#8b98a5;margin:12px 0 4px}
input,textarea{width:100%;padding:10px;border-radius:8px;border:1px solid #26303c;background:#0f1419;color:#fff;font-size:14px}
button{padding:10px 18px;border:0;border-radius:8px;background:#3fb68b;color:#06281b;font-weight:600;cursor:pointer;margin-top:14px}
button.ghost{background:#26303c;color:#e6edf3;margin-left:8px}
.hint{color:#8b98a5;font-size:12.5px;line-height:1.7}.ok{color:#3fb68b}.err{color:#d85a4a}
a{color:#3fb68b}
</style></head><body><main>
<h1>Yixiu<span>Gateway</span> 设置</h1>
<p class="hint">把三家网站拿到的 API Key 粘贴到对应输入框，点保存即可，不用改任何文件。Key 只保存在这台电脑的 config.json 里，不会上传到任何地方。已经保存过的 Key 不用重填，留空表示保持不变。</p>
<div id="providers"></div>
<div class="card"><h2 style="font-size:15px;margin:0">外网访问与安全</h2>
<p class="hint">只在家里局域网用时不用开。要用 Cloudflare Tunnel 从外网访问时，先设一个网关令牌，再打开外网访问；软件里的 API Key 就填这个令牌。外网改设置默认关闭，建议保持关闭。</p>
<label>网关令牌（留空 = 不改）</label><input id="gateway-token" type="password" placeholder="外网访问必填">
<label style="display:flex;gap:8px;align-items:center;color:#e6edf3"><input id="external-access" type="checkbox" style="width:auto"> 打开外网访问（强制令牌）</label>
<label style="display:flex;gap:8px;align-items:center;color:#e6edf3"><input id="allow-remote-settings" type="checkbox" style="width:auto"> 允许外网改设置（不建议）</label>
<p class="hint" id="security-state"></p></div>
<div class="card"><h2 style="font-size:15px;margin:0">调度顺序（group/free-eco）</h2>
<p class="hint">每行一个，排前面的先用，限流或报错自动换下一行。格式：供应商/模型ID。</p>
<textarea id="order" rows="5"></textarea></div>
<button onclick="save()">保存设置</button>
<a href="/" style="margin-left:12px">← 回到用量页</a>
<p id="msg"></p>
<script>
let tok = localStorage.getItem('yg-token') || '';
function headers(){ return tok ? { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }; }
async function load(){
  const r = await fetch('/api/settings', { headers: headers() });
  if (r.status === 401 || r.status === 403) { document.getElementById('msg').innerHTML = '<span class="err">需要网关令牌：先回用量页登录，再回来设置。</span>'; return; }
  const d = await r.json();
  document.getElementById('providers').innerHTML = d.providers.map(p =>
    '<div class="card"><h2 style="font-size:15px;margin:0">' + p.id + (p.hasKey ? ' <span class="ok">● 已设置 Key</span>' : ' <span class="err">● 还没有 Key</span>') + '</h2>'
    + '<label>接口地址 baseUrl</label><input id="base-' + p.id + '" value="' + p.baseUrl + '">'
    + '<label>API Key（留空 = 不改）</label><input id="key-' + p.id + '" type="password" placeholder="' + (p.hasKey ? '已保存，留空保持不变' : '粘贴你的 Key') + '">'
    + '<label>模型 ID（多个用逗号分隔）</label><input id="models-' + p.id + '" value="' + p.models.join(', ') + '">'
    + '<button class="ghost" onclick="test(\\'' + p.id + '\\')">测试连接</button> <span id="test-' + p.id + '"></span></div>'
  ).join('');
  document.getElementById('order').value = (d.groups['free-eco'] || []).join('\\n');
  document.getElementById('external-access').checked = !!d.externalAccess;
  document.getElementById('allow-remote-settings').checked = !!d.allowRemoteSettings;
  document.getElementById('security-state').textContent = d.hasGatewayToken ? '网关令牌已设置。' : '网关令牌还没设置：打开外网访问前必须先填一个。';
}
async function test(id){
  const el = document.getElementById('test-' + id); el.textContent = '测试中…';
  const r = await fetch('/api/test', { method: 'POST', headers: headers(), body: JSON.stringify({ providerId: id }) });
  const d = await r.json();
  el.innerHTML = d.ok ? '<span class="ok">通了（' + d.ms + 'ms）</span>' : '<span class="err">没通：' + (d.error || ('状态 ' + d.status)) + '</span>';
}
async function save(){
  const ids = [...document.querySelectorAll('[id^="base-"]')].map(e => e.id.slice(5));
  const providers = ids.map(id => ({
    id,
    baseUrl: document.getElementById('base-' + id).value,
    apiKey: document.getElementById('key-' + id).value,
    models: document.getElementById('models-' + id).value.split(','),
  }));
  const groups = { 'free-eco': document.getElementById('order').value.split('\\n') };
  const security = {
    gatewayToken: document.getElementById('gateway-token').value,
    externalAccess: document.getElementById('external-access').checked,
    allowRemoteSettings: document.getElementById('allow-remote-settings').checked,
  };
  const r = await fetch('/api/settings', { method: 'POST', headers: headers(), body: JSON.stringify({ providers, groups, ...security }) });
  const d = await r.json();
  document.getElementById('msg').innerHTML = d.ok ? '<span class="ok">保存成功，立即生效。</span>' : '<span class="err">保存失败：' + ((d.error && d.error.message) || r.status) + '</span>';
  if (d.ok) load();
}
load();
</script></main></body></html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') { sendJson(res, 200, { ok: true }); return; }
  if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(DASHBOARD); return; }
  if (url.pathname === '/settings') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(SETTINGS_PAGE); return; }
  if (url.pathname === '/api/settings' || url.pathname === '/api/test') {
    if (!settingsAllowed(req)) { sendJson(res, 403, { error: { message: 'settings require local access or gateway token' } }); return; }
    if (req.method === 'GET' && url.pathname === '/api/settings') { sendJson(res, 200, maskedConfig()); return; }
    if (req.method === 'POST' && url.pathname === '/api/settings') { handleSaveSettings(req, res); return; }
    if (req.method === 'POST' && url.pathname === '/api/test') { handleTest(req, res); return; }
  }
  if (!authorized(req)) { sendJson(res, 401, { error: { message: 'unauthorized' } }); return; }
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    const data = [];
    for (const name of Object.keys(groups)) data.push({ id: 'group/' + name, object: 'model', owned_by: 'yixiu-gateway' });
    for (const p of cfg.providers || []) for (const m of p.models || []) data.push({ id: p.id + '/' + m, object: 'model', owned_by: p.id });
    sendJson(res, 200, { object: 'list', data });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/stats') {
    const { per, recent } = readStats();
    sendJson(res, 200, {
      order: groups['free-eco'] || [],
      providers: (cfg.providers || []).map(p => ({
        id: p.id, models: p.models || [], quota: QUOTA[p.id] || null, hasKey: !!(p.apiKeyEnv ? process.env[p.apiKeyEnv] : p.apiKey),
        stats: per[p.id] || { today: 0, todayOk: 0, month: 0, inTok: 0, outTok: 0, neurons: 0, msSum: 0, lastStatus: null },
      })),
      recent,
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') { handleChat(req, res); return; }
  sendJson(res, 404, { error: { message: 'not found' } });
});

server.listen(PORT, HOST, () => {
  console.log('YixiuGateway listening on http://' + HOST + ':' + PORT + (TOKEN ? ' (token required)' : ' (local only, no token)'));
});
