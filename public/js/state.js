/** 화면 전체가 함께 쓰는 상태와 서버 호출 */
import { maskDeep } from './ui.js';

const GLOBAL_KEY = 'saegim.global';

export const S = {
  server: { hasKey: true, passwordRequired: false, model: '', fastModel: '', mock: false },
  /** 이 브라우저 공통: 사이트 접속 비밀번호 */
  global: (() => { try { return JSON.parse(localStorage.getItem(GLOBAL_KEY)) || {}; } catch { return {}; } })(),
  ws: null, // 현재 작업 공간 { id, name, pinHash }
  sp: null, // space(ws.id)
  prefs: { schoolLevel: '고등학교', extraWords: [], fast: false },
  refs: []
};

export function saveGlobal() {
  try { localStorage.setItem(GLOBAL_KEY, JSON.stringify(S.global)); } catch { /* 저장 공간 없음 */ }
}

export async function savePrefs() { await S.sp.savePrefs(S.prefs); }
export async function saveRefs() { await S.sp.saveRefs(S.refs); }

/**
 * AI 서버 호출. body 안의 모든 글은 보내기 전에 가린다.
 * @param {string} task generate | check | analyze
 * @param {object} body
 * @param {string[]} names 가릴 학생 이름 (명단)
 * @returns {Promise<{data: any, sent: object, counts: object}>}
 */
export async function callAI(task, body, names = []) {
  const { body: masked, counts } = maskDeep(body, names, S.prefs.extraWords || []);
  const res = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-app-password': S.global.password || '' },
    body: JSON.stringify({ task, schoolLevel: S.prefs.schoolLevel, fast: !!S.prefs.fast, ...masked })
  });
  let data = {};
  try { data = await res.json(); } catch { /* 빈 응답 */ }
  if (!res.ok) throw new Error(data.error || `서버 오류 (${res.status})`);
  return { data, sent: masked, counts };
}

/** 작업표에서 AI가 참고할 자료 */
export function selectedRefs(sheet) {
  return S.refs.filter((r) => (Array.isArray(sheet.refIds)
    ? sheet.refIds.includes(r.id)
    : r.auto && (r.area === 'all' || r.area === sheet.area)));
}
