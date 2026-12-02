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

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') { sendJson(res, 200, { ok: true }); return; }
  if (!authorized(req)) { sendJson(res, 401, { error: { message: 'unauthorized' } }); return; }
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    const data = [];
    for (const name of Object.keys(groups)) data.push({ id: 'group/' + name, object: 'model', owned_by: 'yixiu-gateway' });
    for (const p of cfg.providers || []) for (const m of p.models || []) data.push({ id: p.id + '/' + m, object: 'model', owned_by: p.id });
    sendJson(res, 200, { object: 'list', data });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') { handleChat(req, res); return; }
  sendJson(res, 404, { error: { message: 'not found' } });
});

server.listen(PORT, HOST, () => {
  console.log('YixiuGateway listening on http://' + HOST + ':' + PORT + (TOKEN ? ' (token required)' : ' (local only, no token)'));
});
