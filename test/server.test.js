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
});
