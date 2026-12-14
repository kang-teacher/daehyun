/** 화면 공통 도구 */
import { neisBytes, sanitize, maskedTotal } from './core.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  toast('복사했어요');
}

export function spinBtn(btn, on, label) {
  if (!btn) return;
  if (on) {
    btn.dataset.label = btn.innerHTML;
    btn.innerHTML = `<span class="spin"></span>${label || '처리 중'}`;
    btn.disabled = true;
  } else {
    btn.innerHTML = btn.dataset.label || btn.innerHTML;
    btn.disabled = false;
  }
}

export function bytesMeter(bytes, target) {
  const over = target && bytes > target;
  const pct = target ? Math.min(100, (bytes / target) * 100) : 0;
  return `<div class="meter ${over ? 'over' : ''}">
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="txt"><span>나이스 <b>${bytes.toLocaleString()}</b>${target ? ' / ' + target.toLocaleString() : ''} 바이트</span>
    <span>${over ? (bytes - target).toLocaleString() + '바이트 초과' : '한글 약 ' + Math.round(bytes / 3).toLocaleString() + '자'}</span></div>
  </div>`;
}

/** 모달. 닫힐 때 resolve. body는 HTML, onMount(el, close)로 이벤트를 단다. */
export function modal(html, onMount, { wide = false } = {}) {
  return new Promise((resolve) => {
    const root = $('#modalRoot');
    const wrap = document.createElement('div');
    wrap.className = 'modal-back';
    wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
    root.appendChild(wrap);
    const close = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape' && !wrap.dataset.busy) close(null); };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap && !wrap.dataset.busy) close(null); });
    $$('[data-close]', wrap).forEach((b) => b.addEventListener('click', () => close(null)));
    onMount?.($('.modal', wrap), close, wrap);
  });
}

export function confirmBox(message, okLabel = '확인', danger = false) {
  return modal(`<div class="modal-body"><p style="white-space:pre-line">${esc(message)}</p></div>
    <div class="modal-foot"><button class="btn ghost" data-close>취소</button><button class="btn ${danger ? 'danger-fill' : 'primary'}" id="ok">${esc(okLabel)}</button></div>`,
  (el, close) => $('#ok', el).addEventListener('click', () => close(true)));
}

export function download(filename, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** "2,4~6,9" → [2,4,5,6,9] (작년 시트의 여러 행 생성과 같은 형식) */
export function parseRowInput(input) {
  const out = [];
  String(input).replace(/\s/g, '').split(',').forEach((part) => {
    if (!part) return;
    const m = part.split(/[~\-]/).map(Number);
    if (m.length === 2 && m.every(Number.isFinite) && m[0] <= m[1] && m[1] - m[0] < 500) for (let i = m[0]; i <= m[1]; i++) out.push(i);
    else if (m.length === 1 && Number.isFinite(m[0])) out.push(m[0]);
  });
  return [...new Set(out)].sort((a, b) => a - b);
}

export function maskSummary(counts) {
  const n = maskedTotal(counts);
  if (!n) return '가린 개인정보 없음';
  return '가린 항목: ' + Object.entries(counts).filter(([, v]) => v).map(([k, v]) => `${k} ${v}건`).join(', ');
}

/** 객체 속 모든 문자열을 가린다. names는 브라우저에만 있고 서버로 가지 않는다. */
export function maskDeep(body, names, extraWords) {
  const list = [...new Set(names.map((s) => String(s || '').trim()).filter((s) => s.length >= 2))];
  const counts = {};
  const add = (c) => Object.entries(c).forEach(([k, v]) => { counts[k] = (counts[k] || 0) + v; });
  const walk = (v, key) => {
    if (key === 'images') return v;
    if (typeof v === 'string') { const r = sanitize(v, list, extraWords); add(r.counts); return r.text; }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return { body: walk(body), counts };
}

export const SEV = { 위반: 'red', '수정 권장': 'orange', '확인 필요': 'orange', '확인 권장': 'orange' };
export const sevLabel = (s) => (s === '위반' ? '위반' : '확인 권장');

export function highlight(text, issues) {
  const marks = [];
  issues.forEach((i) => {
    if (!i.found) return;
    let from = 0, idx;
    while ((idx = text.indexOf(i.found, from)) !== -1) { marks.push([idx, idx + i.found.length, i.severity]); from = idx + i.found.length; }
  });
  marks.sort((a, b) => a[0] - b[0]);
  let out = '', pos = 0;
  marks.forEach(([s, e, sev]) => {
    if (s < pos) return;
    out += esc(text.slice(pos, s)) + `<mark class="${sev === '위반' ? 'red' : 'orange'}">${esc(text.slice(s, e))}</mark>`;
    pos = e;
  });
  return out + esc(text.slice(pos));
}

export { neisBytes };
