#!/usr/bin/env node
// Local receiver for Ambient Weather console uploads, with a live dashboard.
//
//   Console ──(HTTP GET every ≥16 s)──▶ this server ──(Server-Sent Events)──▶ browsers
//
// No dependencies; needs Node 18+.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { splitTarget, looksLikeUpload, normalize } from './lib/normalize.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.DATA_DIR ?? path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const HISTORY_HOURS = 48;
// Gzip a day's file once its last possible reading is this many hours old.
// "off" disables compression.
const COMPRESS_AFTER = parseCompressAfter(process.env.COMPRESS_AFTER_HOURS ?? '48');

function parseCompressAfter(v) {
  if (/^(off|false|no|never)$/i.test(v.trim())) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`COMPRESS_AFTER_HOURS must be a number of hours or "off" (got "${v}"); using 48.`);
    return 48;
  }
  return n;
}

fs.mkdirSync(DATA_DIR, { recursive: true });

// ── History: an in-memory window backed by one JSONL file per day ───────────
let history = [];
const clients = new Set();

function dayFile(d) {
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return path.join(DATA_DIR, `readings-${local.toISOString().slice(0, 10)}.jsonl`);
}

function loadHistory() {
  const cutoff = Date.now() - HISTORY_HOURS * 3600e3;
  const files = [2, 1, 0].map((daysAgo) => dayFile(new Date(Date.now() - daysAgo * 86400e3)));
  for (const f of new Set(files)) {
    let text;
    if (fs.existsSync(f)) text = fs.readFileSync(f, 'utf8');
    else if (fs.existsSync(f + '.gz')) text = zlib.gunzipSync(fs.readFileSync(f + '.gz')).toString('utf8');
    else continue;
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (Date.parse(r.ts) >= cutoff) history.push(r);
      } catch { /* skip a partial line */ }
    }
  }
}

// ── Compression of older daily files ────────────────────────────────────────
let compressing = false;

async function compressOldFiles() {
  if (COMPRESS_AFTER == null || compressing) return;
  compressing = true;
  try {
    const today = path.basename(dayFile(new Date()));
    for (const name of fs.readdirSync(DATA_DIR).sort()) {
      const m = name.match(/^readings-(\d{4})-(\d{2})-(\d{2})\.jsonl$/);
      if (!m || name === today) continue; // never touch the file still being written
      const endOfDay = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).getTime();
      if (Date.now() - endOfDay < COMPRESS_AFTER * 3600e3) continue;
      await compressFile(path.join(DATA_DIR, name));
    }
  } catch (err) {
    console.error('Compression pass failed:', err.message);
  } finally {
    compressing = false;
  }
}

async function compressFile(src) {
  const gz = src + '.gz';
  if (fs.existsSync(gz)) {
    // Left over from an interrupted run: the .gz is only renamed into place once
    // complete, so drop the original if the contents match; otherwise keep both.
    const same = zlib.gunzipSync(fs.readFileSync(gz)).equals(fs.readFileSync(src));
    if (same) fs.unlinkSync(src);
    else console.error(`Both ${path.basename(src)} and its .gz exist with different contents; leaving both.`);
    return;
  }
  const tmp = gz + '.tmp';
  await pipeline(fs.createReadStream(src), zlib.createGzip({ level: 9 }), fs.createWriteStream(tmp));
  fs.renameSync(tmp, gz);
  const before = fs.statSync(src).size, after = fs.statSync(gz).size;
  fs.unlinkSync(src);
  console.log(`Compressed ${path.basename(src)}: ${(before / 1e6).toFixed(2)} MB → ${(after / 1e3).toFixed(0)} KB`);
}

function record(reading) {
  history.push(reading);
  const cutoff = Date.now() - HISTORY_HOURS * 3600e3;
  while (history.length && Date.parse(history[0].ts) < cutoff) history.shift();
  fs.appendFile(dayFile(new Date(reading.ts)), JSON.stringify(reading) + '\n', (err) => {
    if (err) console.error('Could not save reading:', err.message);
  });
  const msg = `event: reading\ndata: ${JSON.stringify(reading)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ── HTTP ────────────────────────────────────────────────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

function sendJson(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

function ingest(params, req, res) {
  const reading = normalize(params);
  record(reading);
  const t = reading.tempf != null ? `${reading.tempf}°F` : '';
  console.log(`${new Date().toLocaleTimeString()}  reading from ${req.socket.remoteAddress}  ${t}`);
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('success');
}

const server = http.createServer((req, res) => {
  const { path: urlPath, query } = splitTarget(req.url ?? '/');

  // Console uploads: GET with query params (Ambient Weather / Wunderground protocol),
  // or a form-encoded POST. Accepted on any path so the console's path setting
  // can't get it wrong.
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      const params = new URLSearchParams(body + (query ? '&' + query : ''));
      if (looksLikeUpload(params)) return ingest(params, req, res);
      res.writeHead(400); res.end();
    });
    return;
  }

  const params = new URLSearchParams(query);
  if (looksLikeUpload(params)) return ingest(params, req, res);

  if (urlPath === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const last = history.at(-1);
    if (last) res.write(`event: reading\ndata: ${JSON.stringify(last)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (urlPath === '/api/latest') return sendJson(res, history.at(-1) ?? null);

  if (urlPath === '/api/history') {
    const hours = Math.min(Number(params.get('hours')) || 24, HISTORY_HOURS);
    const cutoff = Date.now() - hours * 3600e3;
    return sendJson(res, history.filter((r) => Date.parse(r.ts) >= cutoff));
  }

  serveStatic(res, urlPath);
});

// Keep SSE connections alive through proxies and sleeping Wi-Fi.
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 15000).unref();

loadHistory();
compressOldFiles();
setInterval(compressOldFiles, 3600e3).unref(); // hourly, so files are compressed soon after they pass the cutoff
server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`\nAmbient Weather local receiver on port ${PORT}`);
  console.log(`Loaded ${history.length} saved readings from ${DATA_DIR}`);
  console.log(COMPRESS_AFTER == null ? 'Compression of old files: off\n'
    : `Daily files are gzipped once they're ${COMPRESS_AFTER} hours old\n`);
  for (const ip of ips) console.log(`  Dashboard:   http://${ip}:${PORT}/`);
  console.log('\nIn the awnet app → Customized:');
  console.log('  Enable · Protocol: Ambient Weather');
  console.log(`  Server IP: ${ips[0] ?? '<this computer\'s IP>'} · Path: /data/? · Port: ${PORT} · Interval: 16\n`);
});
