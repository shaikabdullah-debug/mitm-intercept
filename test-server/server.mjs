// Tiny local test target for MITM. Binds to 127.0.0.1 only.
// Run: npm run test-server   then open http://localhost:3000
import express from 'express';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 3000;
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const app = express();

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(express.text({ type: 'text/*', limit: '1mb' }));
app.use(express.static(here('./public')));

const pick = (h) => ({ 'content-type': h['content-type'], 'content-length': h['content-length'], 'x-test': h['x-test'] });

// fetch POST: echoes what actually arrived, so edits made in MITM are visible.
app.post('/api/echo', (req, res) => {
  res.json({ method: req.method, url: req.originalUrl, headers: pick(req.headers), received: req.body });
});
app.put('/api/echo', (req, res) => res.json({ method: req.method, received: req.body }));

// XHR GET target. Edit the response in MITM and the page shows your version.
app.get('/api/profile', (req, res) => {
  res.json({ user: 'alice', role: 'viewer', query: req.query, servedAt: new Date().toISOString() });
});

// A nested JSON response for demos and store screenshots (the JSON tree view).
app.get('/api/orders', (req, res) => {
  res.json({
    customer: { id: 'c_1042', name: 'Alice Martin', tier: 'standard', verified: true },
    orders: [
      { id: 'o_9001', status: 'shipped', total: 129.5, currency: 'EUR', items: [{ sku: 'KB-01', qty: 1, price: 89.5 }, { sku: 'MS-07', qty: 2, price: 20 }] },
      { id: 'o_9002', status: 'processing', total: 42, currency: 'EUR', items: [{ sku: 'CB-12', qty: 3, price: 14 }] },
    ],
    page: { size: 2, next: null },
    flags: { betaCheckout: false, discount: null },
    query: req.query,
  });
});

// Classic form submit (application/x-www-form-urlencoded).
app.post('/form', (req, res) => {
  const rows = Object.entries(req.body)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(String(v))}</td></tr>`).join('');
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Form received</title>
    <link rel="stylesheet" href="/page.css"><main><h1>Form received</h1>
    <table id="received">${rows}</table><p><a href="/">Back to the test page</a></p></main>`);
});

// Responses that must be continued, not fulfilled.
app.get('/api/redirect', (_req, res) => res.redirect(302, '/api/profile?from=redirect'));
app.delete('/api/nocontent', (_req, res) => res.status(204).end());

// Pre-compressed body: MITM must drop Content-Encoding when it fulfils with decoded text.
app.get('/api/gzip', (_req, res) => {
  const body = gzipSync(JSON.stringify({ compressed: true, note: 'served with content-encoding: gzip' }));
  res.set({ 'content-type': 'application/json', 'content-encoding': 'gzip' }).send(body);
});

// Binary body: shown as base64 in MITM.
const png = readFileSync(here('../public/icons/icon48.png'));
app.get('/api/binary', (_req, res) => res.type('application/octet-stream').send(png));

function esc(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

app.listen(PORT, '127.0.0.1', () => console.log(`MITM test server on http://localhost:${PORT}`));
