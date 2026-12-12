/**
 * 브라우저 저장소 (IndexedDB). 학생 자료는 서버로 가지 않고 이 컴퓨터의 이 브라우저에만 남는다.
 *
 * 키 구조
 *   workspaces            [{ id, name, pinHash, createdAt }]
 *   ws:<id>:sheets        [{ id, name, area, rows, updatedAt }]  (목록용 요약)
 *   ws:<id>:sheet:<sid>   작업표 전체
 *   ws:<id>:refs          참고자료 목록
 *   ws:<id>:prefs         작업 공간별 설정
 */

const DB_NAME = 'saegim';
let dbPromise;

function open() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction('kv', mode);
    const store = t.objectStore('kv');
    const out = fn(store);
    t.oncomplete = () => resolve(out?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('저장에 실패했습니다. 브라우저 저장 공간을 확인해 주세요.'));
  });
}

export const kv = {
  get: (key) => tx('readonly', (s) => s.get(key)),
  set: (key, value) => tx('readwrite', (s) => s.put(value, key)),
  del: (key) => tx('readwrite', (s) => s.delete(key)),
  async keys(prefix) {
    const all = await tx('readonly', (s) => s.getAllKeys());
    return (all || []).filter((k) => String(k).startsWith(prefix));
  }
};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export async function hashPin(pin, salt) {
  const data = new TextEncoder().encode(`${salt}:${pin}`);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ───────── 작업 공간 ─────────
export async function listWorkspaces() {
  return (await kv.get('workspaces')) || [];
}

export async function createWorkspace(name, pin) {
  const list = await listWorkspaces();
  const id = uid();
  const ws = { id, name: name.trim(), pinHash: pin ? await hashPin(pin, id) : '', createdAt: Date.now() };
  list.push(ws);
  await kv.set('workspaces', list);
  return ws;
}

export async function updateWorkspace(id, patch) {
  const list = await listWorkspaces();
  const ws = list.find((w) => w.id === id);
  if (!ws) return null;
  if ('pin' in patch) { ws.pinHash = patch.pin ? await hashPin(patch.pin, id) : ''; delete patch.pin; }
  Object.assign(ws, patch);
  await kv.set('workspaces', list);
  return ws;
}

export async function verifyPin(ws, pin) {
  if (!ws.pinHash) return true;
  return (await hashPin(pin, ws.id)) === ws.pinHash;
}

/** 작업 공간과 그 안의 모든 자료를 이 브라우저에서 지운다. */
export async function deleteWorkspace(id) {
  for (const k of await kv.keys(`ws:${id}:`)) await kv.del(k);
  await kv.set('workspaces', (await listWorkspaces()).filter((w) => w.id !== id));
}

// ───────── 작업 공간 안의 자료 ─────────
export function space(wsId) {
  const k = (s) => `ws:${wsId}:${s}`;
  return {
    async sheets() { return (await kv.get(k('sheets'))) || []; },
    async getSheet(id) { return kv.get(k('sheet:' + id)); },
    async saveSheet(sheet) {
      sheet.updatedAt = Date.now();
      await kv.set(k('sheet:' + sheet.id), sheet);
      const list = await this.sheets();
      const meta = { id: sheet.id, name: sheet.name, area: sheet.area, rows: sheet.rows.length, updatedAt: sheet.updatedAt };
      const i = list.findIndex((s) => s.id === sheet.id);
      if (i >= 0) list[i] = meta; else list.unshift(meta);
      await kv.set(k('sheets'), list);
    },
    async deleteSheet(id) {
      await kv.del(k('sheet:' + id));
      await kv.set(k('sheets'), (await this.sheets()).filter((s) => s.id !== id));
    },
    async refs() { return (await kv.get(k('refs'))) || []; },
    async saveRefs(list) { await kv.set(k('refs'), list); },
    async prefs() { return (await kv.get(k('prefs'))) || {}; },
    async savePrefs(p) { await kv.set(k('prefs'), p); },
    /** 작업 공간 전체 백업 (JSON) */
    async exportAll() {
      const sheets = [];
      for (const m of await this.sheets()) { const s = await this.getSheet(m.id); if (s) sheets.push(s); }
      return { app: 'saegim', version: 2, exportedAt: new Date().toISOString(), sheets, refs: await this.refs(), prefs: await this.prefs() };
    },
    async importAll(data) {
      if (!data || data.app !== 'saegim') throw new Error('새김 백업 파일이 아닙니다.');
      for (const s of data.sheets || []) await this.saveSheet(s);
      const refs = await this.refs();
      const ids = new Set(refs.map((r) => r.id));
      await this.saveRefs([...refs, ...(data.refs || []).filter((r) => !ids.has(r.id))]);
      return { sheets: (data.sheets || []).length, refs: (data.refs || []).length };
    }
  };
}
