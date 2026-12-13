const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { loadCbs } = require('./ravens-cbs-feed');

const PORT = process.env.PORT || 3000;
const SEASON = 2026;
const WEEK1 = Date.UTC(2026, 8, 9);
function etDay(date = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const g = t => Number(p.find(x => x.type === t)?.value);
  return Math.floor(Date.UTC(g('year'), g('month') - 1, g('day')) / 86400000);
}
function currentWeek() {
  return Math.max(1, Math.min(18, Math.floor((etDay() - Math.floor(WEEK1 / 86400000)) / 7) + 1));
}
async function loadRavensState() { return (await loadCbs(SEASON, currentWeek())).ravens; }
async function loadHalftimeState() { return loadCbs(SEASON, currentWeek()); }

function homePage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>PRP Live Tools</title><style>body{margin:0;padding:32px;background:#0d0918;color:#fff;font-family:Inter,Arial,sans-serif}a{color:#cab4ff}.card{max-width:840px;margin:0 auto;background:#18122a;border:1px solid rgba(255,255,255,.08);border-radius:18px;padding:24px}code{background:rgba(255,255,255,.08);padding:2px 6px;border-radius:6px}</style></head><body><div class="card"><h1>PRP Live Tools</h1><p>Separate EVMux browser-source routes.</p><ul><li><a href="/ravens">Ravens tracker</a></li><li><a href="/halftime">Halftime review</a></li><li><a href="/api/ravens-state">Ravens data</a></li><li><a href="/api/halftime-state">Halftime data</a></li><li><a href="/health">Health check</a></li></ul></div></body></html>`;
}

const RAVENS_OVERLAY = fs.readFileSync(path.join(__dirname, 'overlay.html'), 'utf8');
const HALFTIME_OVERLAY = fs.readFileSync(path.join(__dirname, 'halftime.html'), 'utf8');
const LOGO = fs.existsSync(path.join(__dirname, 'prp-logo.svg')) ? fs.readFileSync(path.join(__dirname, 'prp-logo.svg')) : null;
function send(res, code, body, type = 'text/plain; charset=utf-8', headers = {}) {
  res.writeHead(code, { 'Content-Type': type, ...headers });
  res.end(body);
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/' || url.pathname === '/index.html') return send(res, 200, homePage(), 'text/html; charset=utf-8');
  if (url.pathname === '/health') return send(res, 200, 'Purple Reign live tools are running');
  if (url.pathname === '/ravens') return send(res, 200, RAVENS_OVERLAY, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/halftime') return send(res, 200, HALFTIME_OVERLAY, 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/prp-logo.svg' && LOGO) return send(res, 200, LOGO, 'image/svg+xml; charset=utf-8', { 'Cache-Control':'public, max-age=86400' });
  if (url.pathname === '/api/ravens-state') {
    try {
      return send(res, 200, JSON.stringify(await loadRavensState()), 'application/json; charset=utf-8', {
        'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*'
      });
    } catch (e) {
      return send(res, 503, JSON.stringify({ error: e.message || 'Tracker unavailable' }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    }
  }
  if (url.pathname === '/api/halftime-state') {
    try {
      return send(res, 200, JSON.stringify(await loadHalftimeState()), 'application/json; charset=utf-8', {
        'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*'
      });
    } catch (e) {
      return send(res, 503, JSON.stringify({ error: e.message || 'Halftime review unavailable' }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    }
  }
  return send(res, 404, 'Not found');
});
server.listen(PORT, '0.0.0.0', () => console.log(`Purple Reign live tools listening on port ${PORT}`));
