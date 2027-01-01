import fs from 'node:fs/promises';
import path from 'node:path';
import { createInitialData, DEFAULT_LOGIN_ID } from './seed.js';

export const VALID_COLLECTIONS = new Set(['patients', 'logs', 'investigations', 'documents']);

function parseAllowedIds(envValue) {
  if (!envValue) return [];
  return String(envValue)
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function normalizeAllowlist(ids, envIds = []) {
  const set = new Set([DEFAULT_LOGIN_ID]);
  for (const id of ids || []) {
    const trimmed = String(id || '').trim();
    if (trimmed) set.add(trimmed);
  }
  for (const id of envIds) {
    const trimmed = String(id || '').trim();
    if (trimmed) set.add(trimmed);
  }
  return Array.from(set);
}

export class WorkspaceStore {
  constructor({ filePath, allowedLoginIdsEnv = process.env.ALLOWED_LOGIN_IDS || '' } = {}) {
    this.filePath = filePath || path.resolve(process.cwd(), 'data', 'wardflow.json');
    this.envAllowedIds = parseAllowedIds(allowedLoginIdsEnv);
    this.state = null;
    this._writeChain = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = {
        version: Number(parsed.version) || 1,
        patients: Array.isArray(parsed.patients) ? parsed.patients : [],
        logs: Array.isArray(parsed.logs) ? parsed.logs : [],
        investigations: Array.isArray(parsed.investigations) ? parsed.investigations : [],
        documents: Array.isArray(parsed.documents) ? parsed.documents : [],
        settings: {
          geminiApiKey: parsed.settings?.geminiApiKey || '',
          theme: parsed.settings?.theme || ''
        },
        allowedLoginIds: normalizeAllowlist(parsed.allowedLoginIds, this.envAllowedIds)
      };
      await this._persist();
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const seed = createInitialData();
      this.state = {
        version: 1,
        patients: seed.patients,
        logs: seed.logs,
        investigations: seed.investigations,
        documents: seed.documents,
        settings: seed.settings,
        allowedLoginIds: normalizeAllowlist(seed.allowedLoginIds, this.envAllowedIds)
      };
      await this._persist();
    }
    return this.getSnapshot();
  }

  getSnapshot() {
    if (!this.state) throw new Error('WorkspaceStore not initialized');
    const snap = structuredClone(this.state);
    snap.lockedLoginIds = Array.from(new Set([DEFAULT_LOGIN_ID, ...this.envAllowedIds]));
    return snap;
  }

  isLoginAllowed(loginId) {
    if (!this.state) throw new Error('WorkspaceStore not initialized');
    const id = String(loginId || '').trim();
    if (!id) return false;
    return this.state.allowedLoginIds.includes(id);
  }

  async upsert(collection, item) {
    if (!VALID_COLLECTIONS.has(collection)) {
      throw new Error(`Invalid collection: ${collection}`);
    }
    if (!item || !item.id) {
      throw new Error('Item must have an id');
    }
    const clean = structuredClone(item);
    if (collection === 'patients') {
      delete clean.documents;
    }

    const list = this.state[collection];
    const idx = list.findIndex(x => x.id === clean.id);
    if (idx >= 0) {
      list[idx] = clean;
    } else {
      list.push(clean);
    }
    this.state.version += 1;
    await this._persist();
    return { version: this.state.version, item: clean };
  }

  async remove(collection, id) {
    if (!VALID_COLLECTIONS.has(collection)) {
      throw new Error(`Invalid collection: ${collection}`);
    }
    if (!id) throw new Error('Missing id');
    this.state[collection] = this.state[collection].filter(x => x.id !== id);
    this.state.version += 1;
    await this._persist();
    return { version: this.state.version, id };
  }

  async updateSettings(settings) {
    this.state.settings = {
      geminiApiKey: settings?.geminiApiKey ?? this.state.settings.geminiApiKey ?? '',
      theme: settings?.theme ?? this.state.settings.theme ?? ''
    };
    this.state.version += 1;
    await this._persist();
    return { version: this.state.version, settings: structuredClone(this.state.settings) };
  }

  async updateAllowlist(allowedLoginIds) {
    this.state.allowedLoginIds = normalizeAllowlist(allowedLoginIds, this.envAllowedIds);
    this.state.version += 1;
    await this._persist();
    return {
      version: this.state.version,
      allowedLoginIds: [...this.state.allowedLoginIds]
    };
  }

  async replaceWorkspace(data) {
    const patients = Array.isArray(data?.patients) ? structuredClone(data.patients) : [];
    const migratedDocs = Array.isArray(data?.documents) ? structuredClone(data.documents) : [];
    for (const p of patients) {
      if (Array.isArray(p.documents)) {
        for (const d of p.documents) {
          migratedDocs.push({ ...d, patientId: p.id });
        }
        delete p.documents;
      }
    }

    this.state = {
      version: this.state.version + 1,
      patients,
      logs: Array.isArray(data?.logs) ? structuredClone(data.logs) : [],
      investigations: Array.isArray(data?.investigations) ? structuredClone(data.investigations) : [],
      documents: migratedDocs,
      settings: {
        geminiApiKey: data?.settings?.geminiApiKey || '',
        theme: data?.settings?.theme || ''
      },
      allowedLoginIds: normalizeAllowlist(
        data?.allowedLoginIds || this.state.allowedLoginIds,
        this.envAllowedIds
      )
    };
    await this._persist();
    return { version: this.state.version, snapshot: this.getSnapshot() };
  }

  _persist() {
    const payload = JSON.stringify(this.state, null, 2);
    const tmpPath = `${this.filePath}.tmp`;
    this._writeChain = this._writeChain
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        await fs.writeFile(tmpPath, payload, 'utf8');
        await fs.rename(tmpPath, this.filePath);
      });
    return this._writeChain;
  }
}
