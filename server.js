import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { WorkspaceStore } from './lib/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MAX_PAYLOAD_BYTES = 20 * 1024 * 1024; // 20 MB for base64 clinical scans

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_PAYLOAD_BYTES) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

export async function createAppServer({
  dataFile = path.join(__dirname, 'data', 'wardflow.json'),
  indexPath = path.join(__dirname, 'Index.html'),
  port = Number(process.env.PORT) || 3000,
  allowedLoginIdsEnv = process.env.ALLOWED_LOGIN_IDS || '',
  wardPasscode = process.env.WARD_PASSCODE || ''
} = {}) {
  const store = new WorkspaceStore({ filePath: dataFile, allowedLoginIdsEnv });
  await store.init();

  const sessions = new Map(); // token -> { loginId, displayName, createdAt }
  const wsClients = new Set(); // Set<WebSocket>

  function getActiveUsers() {
    const byId = new Map();
    for (const ws of wsClients) {
      if (ws.readyState === WebSocket.OPEN && ws.user) {
        byId.set(ws.user.loginId, {
          loginId: ws.user.loginId,
          displayName: ws.user.displayName || `ID ${ws.user.loginId}`
        });
      }
    }
    return Array.from(byId.values());
  }

  function broadcast(payload, excludeWs = null) {
    const raw = JSON.stringify(payload);
    for (const client of wsClients) {
      if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  }

  function broadcastPresence() {
    broadcast({ type: 'presence:update', activeUsers: getActiveUsers() });
  }

  function revokeDisallowedSessions() {
    for (const [token, session] of sessions.entries()) {
      if (!store.isLoginAllowed(session.loginId)) {
        sessions.delete(token);
      }
    }
    for (const ws of wsClients) {
      if (!ws.user || !store.isLoginAllowed(ws.user.loginId) || !sessions.has(ws.sessionToken)) {
        ws.close(4001, 'Access revoked');
      }
    }
  }

  async function applyMutation(msg, actorUser) {
    if (!msg || typeof msg !== 'object') {
      throw Object.assign(new Error('Invalid mutation payload'), { code: 'INVALID_PAYLOAD' });
    }

    if (msg.type === 'upsert') {
      const { version, item } = await store.upsert(msg.collection, msg.item);
      return {
        version,
        patch: {
          type: 'sync:patch',
          action: 'upsert',
          collection: msg.collection,
          item,
          version,
          updatedBy: actorUser
        }
      };
    }

    if (msg.type === 'delete') {
      const { version, id } = await store.remove(msg.collection, msg.id);
      return {
        version,
        patch: {
          type: 'sync:patch',
          action: 'delete',
          collection: msg.collection,
          id,
          version,
          updatedBy: actorUser
        }
      };
    }

    if (msg.type === 'settings:update') {
      const { version, settings } = await store.updateSettings(msg.settings);
      return {
        version,
        patch: {
          type: 'sync:patch',
          action: 'settings:update',
          settings,
          version,
          updatedBy: actorUser
        }
      };
    }

    if (msg.type === 'auth:updateAllowlist') {
      const { version, allowedLoginIds } = await store.updateAllowlist(msg.allowedLoginIds);
      revokeDisallowedSessions();
      return {
        version,
        patch: {
          type: 'sync:patch',
          action: 'auth:updateAllowlist',
          allowedLoginIds,
          version,
          updatedBy: actorUser
        }
      };
    }

    if (msg.type === 'workspace:replace') {
      if (msg.isOfflineReplay) {
        throw Object.assign(
          new Error('Workspace reset/restore requires an active online connection.'),
          { code: 'OFFLINE_REPLACE_REJECTED' }
        );
      }
      const { version, snapshot } = await store.replaceWorkspace(msg.data);
      revokeDisallowedSessions();
      return {
        version,
        patch: {
          type: 'sync:snapshot',
          data: snapshot,
          activeUsers: getActiveUsers(),
          updatedBy: actorUser
        }
      };
    }

    throw Object.assign(new Error(`Unknown mutation type: ${msg.type}`), { code: 'UNKNOWN_TYPE' });
  }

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

      if (req.method === 'GET' && pathname === '/api/auth/config') {
        sendJson(res, 200, { passcodeRequired: Boolean(wardPasscode) });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/login') {
        const body = await readJsonBody(req);
        const loginId = String(body.loginId || '').trim();
        const displayName = String(body.displayName || '').trim();
        const passcode = String(body.passcode || '');

        if (!loginId || !store.isLoginAllowed(loginId)) {
          sendJson(res, 403, { error: 'Login ID is not authorized for this ward.' });
          return;
        }
        if (wardPasscode && passcode !== wardPasscode) {
          sendJson(res, 403, { error: 'Invalid ward passcode.' });
          return;
        }

        const token = crypto.randomBytes(24).toString('hex');
        const user = { loginId, displayName: displayName || `Staff ${loginId}` };
        sessions.set(token, { ...user, createdAt: Date.now() });
        sendJson(res, 200, { token, user });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/logout') {
        const token = getBearerToken(req);
        if (token) {
          sessions.delete(token);
          for (const ws of wsClients) {
            if (ws.sessionToken === token) {
              ws.close(4001, 'Logged out');
            }
          }
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/sync' || pathname === '/api/sync/mutate') {
        const token = getBearerToken(req);
        const session = sessions.get(token);
        if (!session) {
          sendJson(res, 401, { error: 'Authentication required' });
          return;
        }

        if (req.method === 'GET' && pathname === '/api/sync') {
          const snapshot = store.getSnapshot();
          sendJson(res, 200, { ...snapshot, activeUsers: getActiveUsers() });
          return;
        }

        if (req.method === 'POST' && pathname === '/api/sync/mutate') {
          const body = await readJsonBody(req);
          try {
            const { version, patch } = await applyMutation(body, session);
            broadcast(patch);
            sendJson(res, 200, { ok: true, version });
          } catch (err) {
            sendJson(res, 400, { error: err.message, code: err.code || 'MUTATION_FAILED' });
          }
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_PAYLOAD_BYTES
  });

  wss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const token = reqUrl.searchParams.get('token') || '';
    const session = sessions.get(token);

    if (!session) {
      ws.close(4001, 'Unauthorized');
      return;
    }

    ws.isAlive = true;
    ws.sessionToken = token;
    ws.user = { loginId: session.loginId, displayName: session.displayName };
    wsClients.add(ws);

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.send(JSON.stringify({
      type: 'sync:snapshot',
      data: store.getSnapshot(),
      activeUsers: getActiveUsers()
    }));
    broadcastPresence();

    ws.on('message', async (raw) => {
      if (!sessions.has(ws.sessionToken) || !store.isLoginAllowed(ws.user?.loginId)) {
        ws.close(4001, 'Unauthorized');
        return;
      }
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        ws.send(JSON.stringify({ type: 'error', code: 'BAD_JSON', message: 'Invalid JSON' }));
        return;
      }

      try {
        const { version, patch } = await applyMutation(msg, ws.user);
        ws.send(JSON.stringify({ type: 'ack', clientOpId: msg.clientOpId || null, version }));
        broadcast(patch, ws);
      } catch (err) {
        ws.send(JSON.stringify({
          type: 'error',
          code: err.code || 'MUTATION_FAILED',
          clientOpId: msg.clientOpId || null,
          message: err.message
        }));
      }
    });

    ws.on('close', () => {
      wsClients.delete(ws);
      broadcastPresence();
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const ws of wsClients) {
      if (ws.isAlive === false) {
        wsClients.delete(ws);
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);
  heartbeatInterval.unref();

  return {
    server,
    wss,
    store,
    async start() {
      await new Promise((resolve) => server.listen(port, '0.0.0.0', resolve));
      return server.address();
    },
    async stop() {
      clearInterval(heartbeatInterval);
      for (const ws of wsClients) {
        ws.terminate();
      }
      wsClients.clear();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const app = await createAppServer({ port });
  const addr = await app.start();
  console.log(`M1 WardFlow sync server listening on http://localhost:${addr.port}`);
}
