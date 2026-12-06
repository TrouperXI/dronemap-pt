// Servidor local sem dependências: serve a app e faz proxy/cache dos dados oficiais da ANAC.
// A ANAC não envia cabeçalhos CORS, por isso o browser não pode ir buscar os dados diretamente.
'use strict';
const http = require('http');
const fs = require('fs/promises');
const path = require('path');
const zlib = require('zlib');

const PORT = Number(process.env.PORT) || 8765;
const ROOT = path.join(__dirname, 'public');
const CACHE_FILE = path.join(__dirname, 'data', 'zones.json');
const SOURCE = 'https://dnt.anac.pt/index.php?action=download-json';
const TTL_MS = 60 * 60 * 1000; // volta a perguntar à ANAC no máximo de hora a hora

let mem = null; // { gz, fetchedAt, checkedAt, source }

async function loadZones() {
  if (mem && Date.now() - mem.checkedAt < TTL_MS) return mem;
  try {
    const res = await fetch(SOURCE, {
      headers: { 'user-agent': 'DroneMap-PT (app pessoal de consulta)' },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const n = JSON.parse(text).features.length; // valida antes de guardar
    await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
    await fs.writeFile(CACHE_FILE, text);
    mem = { gz: zlib.gzipSync(text), fetchedAt: Date.now(), checkedAt: Date.now(), source: 'anac' };
    console.log(`[dados] ${n} zonas descarregadas da ANAC`);
  } catch (err) {
    console.warn('[dados] falhou a ligação à ANAC:', err.message);
    if (mem) {
      mem.checkedAt = Date.now(); // mantém os dados antigos e tenta de novo mais tarde
    } else {
      const text = await fs.readFile(CACHE_FILE, 'utf8'); // sem cache -> erro 502 abaixo
      const st = await fs.stat(CACHE_FILE);
      mem = { gz: zlib.gzipSync(text), fetchedAt: st.mtimeMs, checkedAt: Date.now(), source: 'cache' };
    }
  }
  return mem;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/zones') {
      const z = await loadZones();
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-encoding': 'gzip',
        'cache-control': 'no-cache',
        'x-data-fetched-at': new Date(z.fetchedAt).toISOString(),
        'x-data-source': z.source,
        'access-control-expose-headers': 'x-data-fetched-at, x-data-source',
      });
      return res.end(z.gz);
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    const body = await fs.readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch (err) {
    const notFound = err.code === 'ENOENT' && !req.url.startsWith('/api/');
    res.writeHead(notFound ? 404 : 502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(notFound ? 'Não encontrado' : 'Dados indisponíveis: ' + err.message);
  }
});

// Só aceita ligações da própria máquina.
server.listen(PORT, '127.0.0.1', () => console.log(`DroneMap PT em http://localhost:${PORT}`));
