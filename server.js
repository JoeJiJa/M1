import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createAppServer({
  indexPath = path.join(__dirname, 'Index.html'),
  firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json'),
  port = Number(process.env.PORT) || 8080,
  host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1'
} = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;

      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/Index.html')) {
        const html = await fs.readFile(indexPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname === '/firebase-applet-config.json') {
        const cfg = await fs.readFile(firebaseConfigPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(cfg);
        return;
      }

      if (req.method === 'GET' && pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message || 'Internal server error' }));
    }
  });

  return {
    server,
    async start() {
      await new Promise((resolve) => server.listen(port, host, resolve));
      return server.address();
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
  const app = createAppServer({ port, host });
  await app.start();
  console.log(`M1 WardFlow listening on http://localhost:${port}`);
}
