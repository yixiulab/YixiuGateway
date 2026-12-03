const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const server = require('./src/server');

function dataDir() {
  const portable = process.env.PORTABLE_EXECUTABLE_DIR;
  const base = portable || path.dirname(app.getPath('exe'));
  const dir = path.join(base, 'YixiuGatewayData');
  fs.mkdirSync(dir, { recursive: true });
  const legacyCf = 'C:\\MuseTest\\yixiu-gateway\\cloudflared.exe';
  const cf = path.join(dir, 'cloudflared.exe');
  if (!fs.existsSync(cf) && fs.existsSync(legacyCf)) fs.copyFileSync(legacyCf, cf);
  return dir;
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, json: null }); } }); }).on('error', reject);
  });
}
async function createWindow() {
  const dir = dataDir();
  await server.start({ dataDir: dir, port: 3427 });
  if (process.argv.includes('--smoke-test')) {
    const health = await getJson('http://127.0.0.1:3427/health');
    const state = await getJson('http://127.0.0.1:3427/api/state');
    fs.writeFileSync(path.join(dir, 'smoke.json'), JSON.stringify({ health: health.status, state: state.status, providers: state.json && state.json.providers && state.json.providers.length }, null, 2));
    app.quit();
    return;
  }
  const win = new BrowserWindow({ width: 1320, height: 860, minWidth: 980, minHeight: 680, title: 'YixiuGateway', backgroundColor: '#eef3f8', webPreferences: { contextIsolation: true, nodeIntegration: false } });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}
app.whenReady().then(createWindow).catch(err => { console.error(err); app.quit(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
