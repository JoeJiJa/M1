import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { WorkspaceStore } from '../lib/store.js';

describe('WorkspaceStore', () => {
  let tmpDir;
  let dataFile;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wardflow-store-'));
    dataFile = path.join(tmpDir, 'wardflow.json');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('seeds initial 4 GitHub patients, logs, investigations, and default allowlist 200792', async () => {
    const store = new WorkspaceStore({ filePath: dataFile });
    await store.init();
    const snap = store.getSnapshot();

    assert.equal(snap.version, 1);
    assert.deepEqual(snap.patients.map(p => p.name), ['Ezhumalai', 'Parasharan', 'Dasthagiri', 'Muthiah']);
    assert.equal(snap.logs.length, 4);
    assert.equal(snap.investigations.length, 13);
    assert.deepEqual(snap.allowedLoginIds, ['200792']);
    assert.equal(store.isLoginAllowed('200792'), true);
    assert.equal(store.isLoginAllowed('999999'), false);
  });

  it('persists upserts and deletes atomically across store reloads', async () => {
    const store1 = new WorkspaceStore({ filePath: dataFile });
    await store1.init();

    const { version } = await store1.upsert('patients', {
      id: 'p_5',
      name: 'Ramesh',
      ward: 'ICU',
      status: 'Admitted'
    });
    assert.equal(version, 2);

    await store1.remove('logs', 'log_1');

    const store2 = new WorkspaceStore({ filePath: dataFile });
    await store2.init();
    const snap2 = store2.getSnapshot();

    assert.equal(snap2.version, 3);
    assert.equal(snap2.patients.some(p => p.id === 'p_5' && p.name === 'Ramesh'), true);
    assert.equal(snap2.logs.some(l => l.id === 'log_1'), false);
  });

  it('merges ALLOWED_LOGIN_IDS env var and protects 200792 when updating allowlist', async () => {
    const store = new WorkspaceStore({
      filePath: dataFile,
      allowedLoginIdsEnv: '200793, 200794'
    });
    await store.init();

    assert.equal(store.isLoginAllowed('200792'), true);
    assert.equal(store.isLoginAllowed('200793'), true);
    assert.equal(store.isLoginAllowed('200794'), true);

    const { allowedLoginIds } = await store.updateAllowlist(['200795']);
    assert.equal(allowedLoginIds.includes('200792'), true);
    assert.equal(allowedLoginIds.includes('200793'), true);
    assert.equal(allowedLoginIds.includes('200794'), true);
    assert.equal(allowedLoginIds.includes('200795'), true);
    assert.equal(store.isLoginAllowed('200795'), true);
  });

  it('recovers write queue after a transient _persist failure', async () => {
    const store = new WorkspaceStore({ filePath: dataFile });
    await store.init();

    // Inject a rejected write into _writeChain to simulate transient disk failure
    store._writeChain = store._writeChain.then(() => {
      throw new Error('Simulated disk error');
    });
    await assert.rejects(() => store._writeChain, /Simulated disk error/);

    // Subsequent upsert must succeed rather than staying poisoned
    const { version } = await store.upsert('patients', {
      id: 'p_recover',
      name: 'Recovered',
      ward: 'MMW',
      status: 'Admitted'
    });
    assert.equal(version, 2);
  });
});
