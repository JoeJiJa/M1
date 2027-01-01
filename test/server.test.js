import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { WebSocket } from 'ws';
import { createAppServer } from '../server.js';

function waitForMessage(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for WebSocket message'));
    }, 5000);

    function onMessage(raw) {
      const msg = JSON.parse(raw.toString('utf8'));
      if (predicate(msg)) {
        cleanup();
        resolve(msg);
      }
    }

    function onError(err) {
      cleanup();
      reject(err);
    }

    function cleanup() {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('error', onError);
    }

    ws.on('message', onMessage);
    ws.on('error', onError);
  });
}

describe('M1 WardFlow Sync Server', () => {
  let tmpDir;
  let app;
  let baseUrl;
  let wsUrl;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wardflow-srv-'));
    app = await createAppServer({
      dataFile: path.join(tmpDir, 'wardflow.json'),
      port: 0,
      allowedLoginIdsEnv: '200793'
    });
    const addr = await app.start();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  afterEach(async () => {
    await app.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('logs in 200792 and returns the 4 GitHub patients on /api/sync', async () => {
    const loginRes = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792', displayName: 'Dr. Joe' })
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.ok(loginJson.token);
    assert.equal(loginJson.user.loginId, '200792');

    const syncRes = await fetch(`${baseUrl}/api/sync`, {
      headers: { Authorization: `Bearer ${loginJson.token}` }
    });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.deepEqual(syncJson.patients.map(p => p.name), ['Ezhumalai', 'Parasharan', 'Dasthagiri', 'Muthiah']);
  });

  it('rejects unauthorized login IDs with 403 and unauthenticated /api/sync with 401', async () => {
    const badLogin = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '999999' })
    });
    assert.equal(badLogin.status, 403);

    const noAuth = await fetch(`${baseUrl}/api/sync`);
    assert.equal(noAuth.status, 401);
  });

  it('enforces WARD_PASSCODE when configured', async () => {
    await app.stop();
    app = await createAppServer({
      dataFile: path.join(tmpDir, 'wardflow-pass.json'),
      port: 0,
      wardPasscode: 'ward-secret'
    });
    const addr = await app.start();
    const passBase = `http://127.0.0.1:${addr.port}`;

    const cfgRes = await fetch(`${passBase}/api/auth/config`);
    const cfg = await cfgRes.json();
    assert.equal(cfg.passcodeRequired, true);

    const wrongRes = await fetch(`${passBase}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792', passcode: 'wrong' })
    });
    assert.equal(wrongRes.status, 403);

    const okRes = await fetch(`${passBase}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792', passcode: 'ward-secret' })
    });
    assert.equal(okRes.status, 200);
  });

  it('syncs mutations in real time between two connected ward users and rejects offline workspace:replace', async () => {
    const resA = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792', displayName: 'Dr. A' })
    });
    const { token: tokenA } = await resA.json();

    const resB = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200793', displayName: 'Dr. B' })
    });
    const { token: tokenB } = await resB.json();

    const wsA = new WebSocket(`${wsUrl}?token=${encodeURIComponent(tokenA)}`);
    const snapAPromise = waitForMessage(wsA, m => m.type === 'sync:snapshot');
    const wsB = new WebSocket(`${wsUrl}?token=${encodeURIComponent(tokenB)}`);
    const snapBPromise = waitForMessage(wsB, m => m.type === 'sync:snapshot');

    const [snapA, snapB] = await Promise.all([snapAPromise, snapBPromise]);
    assert.equal(snapA.data.patients.length, 4);
    assert.equal(snapB.data.patients.length, 4);

    const patchPromise = waitForMessage(wsB, m => m.type === 'sync:patch' && m.action === 'upsert');
    const ackPromise = waitForMessage(wsA, m => m.type === 'ack' && m.clientOpId === 'op_1');

    wsA.send(JSON.stringify({
      type: 'upsert',
      collection: 'patients',
      item: { id: 'p_5', name: 'Ramesh', ward: 'ICU', status: 'Admitted' },
      clientOpId: 'op_1'
    }));

    const [ack, patch] = await Promise.all([ackPromise, patchPromise]);
    assert.equal(ack.version, 2);
    assert.equal(patch.item.name, 'Ramesh');

    const errPromise = waitForMessage(wsA, m => m.type === 'error' && m.code === 'OFFLINE_REPLACE_REJECTED');
    wsA.send(JSON.stringify({
      type: 'workspace:replace',
      isOfflineReplay: true,
      data: { patients: [], logs: [], investigations: [], documents: [] },
      clientOpId: 'op_2'
    }));
    const errMsg = await errPromise;
    assert.equal(errMsg.code, 'OFFLINE_REPLACE_REJECTED');

    wsA.close();
    wsB.close();
  });

  it('rejects unauthenticated /api/sync/mutate (401) and WS /ws (4001), and invalidates session on /api/logout', async () => {
    const mutRes = await fetch(`${baseUrl}/api/sync/mutate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'delete', collection: 'logs', id: 'log_1' })
    });
    assert.equal(mutRes.status, 401);

    const badWs = new WebSocket(`${wsUrl}?token=invalid-token`);
    const closeCode = await new Promise((resolve) => {
      badWs.on('close', (code) => resolve(code));
    });
    assert.equal(closeCode, 4001);

    const loginRes = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792' })
    });
    const { token } = await loginRes.json();

    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    await waitForMessage(ws, m => m.type === 'sync:snapshot');
    const wsClosedOnLogout = new Promise((resolve) => ws.on('close', (code) => resolve(code)));

    const logoutRes = await fetch(`${baseUrl}/api/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(await wsClosedOnLogout, 4001);

    const afterLogout = await fetch(`${baseUrl}/api/sync`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(afterLogout.status, 401);
  });

  it('supports >5 MB base64 document upload and persists across server restart', async () => {
    const dataFile = path.join(tmpDir, 'large-wardflow.json');
    await app.stop();
    app = await createAppServer({ dataFile, port: 0 });
    let addr = await app.start();
    let largeBase = `http://127.0.0.1:${addr.port}`;

    const loginRes = await fetch(`${largeBase}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792' })
    });
    const { token } = await loginRes.json();

    const largeDataUrl = 'data:image/jpeg;base64,' + 'A'.repeat(6 * 1024 * 1024);
    const mutRes = await fetch(`${largeBase}/api/sync/mutate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        type: 'upsert',
        collection: 'documents',
        item: { id: 'doc_big', patientId: 'p_1', title: 'Big Scan', dataUrl: largeDataUrl }
      })
    });
    assert.equal(mutRes.status, 200);

    await app.stop();
    app = await createAppServer({ dataFile, port: 0 });
    addr = await app.start();
    largeBase = `http://127.0.0.1:${addr.port}`;

    const login2 = await fetch(`${largeBase}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792' })
    });
    const { token: token2 } = await login2.json();
    const sync2 = await fetch(`${largeBase}/api/sync`, {
      headers: { Authorization: `Bearer ${token2}` }
    });
    const snap2 = await sync2.json();
    const savedDoc = snap2.documents.find(d => d.id === 'doc_big');
    assert.ok(savedDoc);
    assert.equal(savedDoc.dataUrl.length, largeDataUrl.length);
  });

  it('revokes active session and WS when a Login ID is removed from allowlist', async () => {
    const resA = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200792' })
    });
    const { token: tokenA } = await resA.json();

    // Add 200795, log them in, then remove 200795
    await fetch(`${baseUrl}/api/sync/mutate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ type: 'auth:updateAllowlist', allowedLoginIds: ['200792', '200795'] })
    });

    const resB = await fetch(`${baseUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId: '200795' })
    });
    const { token: tokenB } = await resB.json();

    const wsB = new WebSocket(`${wsUrl}?token=${encodeURIComponent(tokenB)}`);
    await waitForMessage(wsB, m => m.type === 'sync:snapshot');
    const wsBClosed = new Promise((resolve) => wsB.on('close', (code) => resolve(code)));

    await fetch(`${baseUrl}/api/sync/mutate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ type: 'auth:updateAllowlist', allowedLoginIds: ['200792'] })
    });

    assert.equal(await wsBClosed, 4001);
    const syncB = await fetch(`${baseUrl}/api/sync`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert.equal(syncB.status, 401);
  });
});
