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
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

const HOST = cfg.host || '127.0.0.1';
const PORT = cfg.port || 3427;
const TOKEN = cfg.gatewayToken || '';
const TIMEOUT_MS = (cfg.timeoutSec || 120) * 1000;
const REDACT = cfg.redact !== false;
const LOG_FILE = cfg.logFile ? path.resolve(path.dirname(CONFIG_PATH), cfg.logFile) : null;

const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
if (!isLocal && !TOKEN) {
  console.error('Refusing to listen on a non-local address without gatewayToken set.');
  process.exit(1);
}

const providers = new Map();
for (const p of cfg.providers || []) {
  const key = p.apiKeyEnv ? (process.env[p.apiKeyEnv] || '') : (p.apiKey || '');
  providers.set(p.id, { id: p.id, baseUrl: String(p.baseUrl || '').replace(/\/+$/, ''), key });
}
const groups = cfg.groups || {};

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

function authorized(req) {
  if (cfg.requireToken === false) return true;
  if (!TOKEN) return true;
  const h = req.headers.authorization || '';
  const given = h.startsWith('Bearer ') ? h.slice(7) : '';
  const a = Buffer.from(given), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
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
<div id="app" style="display:none"><header><h1>Yixiu<span>Gateway</span></h1><div class="sub" id="updated"></div></header><main>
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
  document.getElementById('cards').innerHTML = d.providers.map(p=>{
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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') { sendJson(res, 200, { ok: true }); return; }
  if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(DASHBOARD); return; }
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
        id: p.id, models: p.models || [], quota: QUOTA[p.id] || null,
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
