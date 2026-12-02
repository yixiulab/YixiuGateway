'use strict';
// Local test: two mock providers, first returns 429, second succeeds.
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function mock(port, handler) {
  return new Promise(r => { const s = http.createServer(handler); s.listen(port, '127.0.0.1', () => r(s)); });
}

(async () => {
  const bad = await mock(19001, (req, res) => { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"rate limited"}}'); });
  const good = await mock(19002, (req, res) => {
    let b = ''; req.on('data', c => b += c); req.on('end', () => {
      const p = JSON.parse(b);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: p.model, choices: [{ message: { role: 'assistant', content: 'OK from ' + p.model } }], usage: { prompt_tokens: 5, completion_tokens: 3 } }));
    });
  });
  const cfg = {
    host: '127.0.0.1', port: 13427, gatewayToken: 'test-token', logFile: 'test-usage.jsonl',
    providers: [
      { id: 'bad', baseUrl: 'http://127.0.0.1:19001/v1', apiKey: 'k1', models: ['m1'] },
      { id: 'good', baseUrl: 'http://127.0.0.1:19002/v1', apiKey: 'k2', models: ['m2'] },
    ],
    groups: { 'free-eco': ['bad/m1', 'good/m2'] },
  };
  const cfgPath = path.join(__dirname, 'test-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg));
  const gw = spawn('node', [path.join(__dirname, 'gateway.js')], { env: { ...process.env, YIXIU_CONFIG: cfgPath } });
  await new Promise(r => setTimeout(r, 600));

  const call = (headers) => new Promise((resolve, reject) => {
    const body = JSON.stringify({ model: 'group/free-eco', messages: [{ role: 'user', content: 'mail me at a@b.com' }] });
    const req = http.request({ hostname: '127.0.0.1', port: 13427, path: '/v1/chat/completions', method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject); req.end(body);
  });

  const noAuth = await call({});
  console.log('no-auth status:', noAuth.status, noAuth.status === 401 ? 'PASS' : 'FAIL');
  const ok = await call({ Authorization: 'Bearer test-token' });
  console.log('fallback status:', ok.status, ok.body.includes('OK from m2') ? 'PASS' : 'FAIL', ok.body.slice(0, 80));
  const log = fs.readFileSync(path.join(__dirname, 'test-usage.jsonl'), 'utf8');
  console.log('log has no prompt content:', !log.includes('a@b.com') ? 'PASS' : 'FAIL');
  gw.kill(); bad.close(); good.close();
})();
