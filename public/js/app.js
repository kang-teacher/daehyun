import { neisBytes, ruleCheck, sanitize } from './core.js';
import { GEN_TYPES, TYPE_LABEL, REF_KINDS } from './data.js';
import { $, $$, esc, toast, spinBtn, modal, confirmBox, download, maskSummary, SEV, sevLabel, highlight, bytesMeter } from './ui.js';
import { S, saveGlobal, savePrefs, saveRefs, callAI } from './state.js';
import * as db from './db.js';
import { extractWork, WORK_ACCEPT } from './files.js';
import { renderSheet, openImport, newSheet, leaveSheet } from './sheet.js';

const view = $('#view');

// ───────────────────────── 작업 공간 ─────────────────────────
const SESSION_KEY = 'saegim.session';
const IDLE_LOCK_MIN = 30;

async function enterWorkspace(ws) {
  S.ws = ws;
  S.sp = db.space(ws.id);
  S.prefs = Object.assign({ schoolLevel: '고등학교', extraWords: [], fast: false }, await S.sp.prefs());
  S.refs = await S.sp.refs();
  sessionStorage.setItem(SESSION_KEY, ws.id);
  S.global.lastWs = ws.id;
  saveGlobal();
  drawWsBox();
  document.body.classList.remove('locked');
  if (!location.hash || location.hash === '#/' || location.hash === '#/lock') location.hash = '#/sheets';
  else route();
}

async function lock() {
  await leaveSheet();
  sessionStorage.removeItem(SESSION_KEY);
  S.ws = null; S.sp = null; S.refs = [];
  drawWsBox();
  renderPicker();
}

function drawWsBox() {
  const box = $('#wsBox');
  if (!S.ws) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="ws-name"><small>작업 공간</small><b>${esc(S.ws.name)}</b></div>
    <button class="btn ghost sm" id="lockBtn" title="다른 선생님이 쓰기 전에 눌러 주세요">${S.ws.pinHash ? '잠그기' : '나가기'}</button>`;
  $('#lockBtn').addEventListener('click', lock);
}

/** 옛 버전(localStorage)에 있던 접속 비밀번호와 내 스타일 예시를 옮긴다. */
async function migrateOld(sp) {
  try {
    const old = JSON.parse(localStorage.getItem('saegim.settings') || 'null');
    if (old?.password && !S.global.password) { S.global.password = old.password; saveGlobal(); }
    const styles = JSON.parse(localStorage.getItem('saegim.styles') || 'null');
    const ex = (styles?.examples || []).filter((x) => String(x).trim());
    if (ex.length) {
      await sp.saveRefs(ex.map((text, i) => ({ id: db.uid(), title: `내 스타일 예시 ${i + 1}`, kind: 'example', area: 'all', auto: true, text, createdAt: Date.now() })));
      localStorage.removeItem('saegim.styles');
    }
    if (old) {
      await sp.savePrefs({ schoolLevel: old.schoolLevel || '고등학교', extraWords: old.extraWords || [], fast: !!old.fast });
      localStorage.removeItem('saegim.settings');
    }
  } catch { /* 옮길 것 없음 */ }
}

async function renderPicker() {
  document.body.classList.add('locked');
  const list = await db.listWorkspaces();
  view.innerHTML = `<div class="picker">
    <div class="picker-head">
      <img src="/img/logo.svg" alt="" width="44" height="44">
      <h1>누구의 작업 공간을 열까요?</h1>
      <p>여러 선생님이 같은 컴퓨터를 쓰면 각자 작업 공간을 만드세요. 학생 자료는 서버가 아닌 <b>이 컴퓨터의 이 브라우저</b>에만 저장됩니다.</p>
    </div>
    ${list.length ? `<div class="ws-list">${list.map((w) => `<button class="ws-item" data-id="${w.id}">
      <span class="avatar">${esc(w.name.slice(0, 1))}</span><b>${esc(w.name)}</b><small>${w.pinHash ? '🔒 PIN' : 'PIN 없음'}</small></button>`).join('')}</div>` : ''}
    <form class="card ws-new" id="wsNew">
      <div class="card-title">${list.length ? '새 작업 공간 만들기' : '처음이시네요. 작업 공간을 만들어 주세요'}</div>
      <div class="row">
        <div class="field"><label>이름 <span class="hint">예: 김새김 선생님, 2학년 국어</span></label><input class="input" name="name" maxlength="20" required></div>
        <div class="field"><label>PIN 4~8자리 <span class="hint">비워 두면 잠그지 않음</span></label><input class="input" name="pin" inputmode="numeric" pattern="\\d{4,8}" maxlength="8" autocomplete="new-password" type="password"></div>
      </div>
      <p class="note">PIN은 같은 컴퓨터를 쓰는 다른 선생님이 내 작업표를 열지 못하게 막는 잠금입니다. 잊어버리면 되찾을 수 없으니, 작업 파일을 저장해 두세요.</p>
      <div class="actions"><button class="btn primary">만들고 시작하기</button></div>
    </form>
  </div>`;
  $$('.ws-item', view).forEach((b) => b.addEventListener('click', async () => {
    const ws = list.find((w) => w.id === b.dataset.id);
    if (!ws.pinHash) return enterWorkspace(ws);
    const ok = await modal(`<div class="modal-head"><h3>${esc(ws.name)}</h3></div>
      <form class="modal-body" id="pinForm"><div class="field"><label>PIN</label><input class="input" id="pin" type="password" inputmode="numeric" maxlength="8" autofocus></div>
      <p class="err-text" id="pinErr"></p></form>
      <div class="modal-foot"><button class="btn ghost" data-close>취소</button><button class="btn primary" id="go">열기</button></div>`,
    (el, close) => {
      const go = async (e) => {
        e?.preventDefault();
        if (await db.verifyPin(ws, $('#pin', el).value)) close(true);
        else { $('#pinErr', el).textContent = 'PIN이 맞지 않습니다.'; $('#pin', el).select(); }
      };
      $('#go', el).addEventListener('click', go);
      $('#pinForm', el).addEventListener('submit', go);
      setTimeout(() => $('#pin', el).focus(), 30);
    });
    if (ok) enterWorkspace(ws);
  }));
  $('#wsNew').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const name = String(f.get('name')).trim();
    if (!name) return;
    const first = !list.length;
    const ws = await db.createWorkspace(name, String(f.get('pin') || ''));
    if (first) await migrateOld(db.space(ws.id));
    enterWorkspace(ws);
  });
}

// 30분 동안 아무 조작이 없으면 PIN이 있는 작업 공간을 잠근다.
let lastActive = Date.now();
['mousedown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));
setInterval(() => {
  if (S.ws?.pinHash && Date.now() - lastActive > IDLE_LOCK_MIN * 60000 && !document.querySelector('.running')) {
    lock(); toast(`${IDLE_LOCK_MIN}분 동안 쓰지 않아 잠갔어요`);
  }
}, 60000);

// ───────────────────────── 라우터 ─────────────────────────
const routes = { sheets: renderSheets, sheet: renderSheet, refs: renderRefs, check: renderCheck, settings: renderSettings };

async function route() {
  if (!S.ws) return renderPicker();
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  if (name !== 'sheet') await leaveSheet();
  const fn = routes[name] || renderSheets;
  const navName = name === 'sheet' ? 'sheets' : (routes[name] ? name : 'sheets');
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.route === navName));
  document.body.classList.toggle('wide', name === 'sheet');
  $('#topRight').innerHTML = '';
  closeSidebar();
  window.scrollTo(0, 0);
  await fn(arg);
}

$('#menuBtn').addEventListener('click', () => { $('#sidebar').classList.add('open'); $('#backdrop').classList.add('show'); });
$('#backdrop').addEventListener('click', closeSidebar);
function closeSidebar() { $('#sidebar').classList.remove('open'); $('#backdrop').classList.remove('show'); }
window.addEventListener('hashchange', route);

export function pageHead(title, desc) {
  return `<div class="page-head"><h1>${title}</h1>${desc ? `<p>${desc}</p>` : ''}</div>`;
}

function serverBanner() {
  if (!S.server.hasKey) return '<div class="note warn">서버에 Claude API 키가 없어 AI 기능을 쓸 수 없습니다. Vercel 환경변수 ANTHROPIC_API_KEY를 확인해 주세요.</div>';
  if (S.server.passwordRequired && !S.global.password) return '<div class="note warn">AI를 쓰려면 <a href="#/settings"><b>설정</b></a>에서 접속 비밀번호를 입력해 주세요.</div>';
  return '';
}
export { serverBanner };

const fmtDate = (t) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// ───────────────────────── 작업표 목록 ─────────────────────────
async function renderSheets() {
  const sheets = await S.sp.sheets();
  view.innerHTML = `${pageHead('작업표', '학생 한 명이 한 줄입니다. 반·과목·영역마다 작업표를 하나씩 만드세요.')}
    ${serverBanner()}
    <div class="actions start" style="margin-bottom:18px">
      <button class="btn primary" id="importBtn">엑셀·작업 파일로 시작하기</button>
      <button class="btn ghost" id="newBtn">빈 작업표 만들기</button>
    </div>
    ${sheets.length ? `<div class="sheet-cards">${sheets.map((s) => `<div class="card sheet-card">
        <a href="#/sheet/${s.id}" class="sheet-link"><b>${esc(s.name)}</b>
        <span><span class="badge blue">${esc(TYPE_LABEL[s.area] || s.area)}</span> 학생 ${s.rows}명 · ${fmtDate(s.updatedAt)} 저장</span></a>
        <div class="sheet-card-acts">
          <button class="btn sm ghost" data-copy="${s.id}">복제</button>
          <button class="btn sm ghost danger" data-del="${s.id}">삭제</button>
        </div></div>`).join('')}</div>`
    : `<div class="card how-to">
        <div class="card-title">이렇게 써요</div>
        <ol class="steps">
          <li><b>엑셀 올리기</b> 번호·이름과 관찰 기록, 키워드 같은 재료 열이 있는 파일을 올리거나 시트에서 복사해 붙여 넣어요.</li>
          <li><b>작품 붙이기</b> 수행평가 보고서·발표자료를 올리면 AI가 생기부 재료로 정리해요. (선택)</li>
          <li><b>생성</b> 체크한 행, 행 번호(2,4~6), 빈 칸 전체 중 골라서 만들어요.</li>
          <li><b>점검</b> 기재요령 규칙 점검은 자동, AI 검토는 원하는 학생만.</li>
          <li><b>저장</b> 자동 저장되고, 다른 컴퓨터로 옮길 땐 작업 파일(.xlsx)로 저장해요.</li>
        </ol></div>`}`;
  $('#importBtn').addEventListener('click', () => openImport());
  $('#newBtn').addEventListener('click', () => newSheet());
  $$('[data-copy]', view).forEach((b) => b.addEventListener('click', async () => {
    const s = await S.sp.getSheet(b.dataset.copy);
    const copy = structuredClone(s);
    copy.id = db.uid(); copy.name = s.name + ' 사본';
    copy.rows.forEach((r) => { r.id = db.uid(); });
    await S.sp.saveSheet(copy);
    renderSheets();
  }));
  $$('[data-del]', view).forEach((b) => b.addEventListener('click', async () => {
    const s = sheets.find((x) => x.id === b.dataset.del);
    if (!await confirmBox(`"${s.name}" 작업표를 지울까요?\n이 컴퓨터에서 완전히 지워지고 되돌릴 수 없습니다. 필요하면 먼저 작업 파일로 저장하세요.`, '지우기', true)) return;
    await S.sp.deleteSheet(s.id);
    renderSheets();
  }));
}

// ───────────────────────── 참고자료실 ─────────────────────────
const areaName = (a) => (a === 'all' ? '모든 영역' : TYPE_LABEL[a] || a);

function renderRefs() {
  const total = S.refs.reduce((n, r) => n + r.text.length, 0);
  view.innerHTML = `${pageHead('참고자료실', '구글 시트에 적어 두던 예시 자료와 작성 참고 내용을 모아 두는 곳입니다. 생성할 때 AI가 함께 읽습니다.')}
    <div class="grid-refs">
      <div>
        <div class="actions start" style="margin-bottom:14px">
          <button class="btn primary" id="addRef">자료 추가</button>
          <label class="btn ghost">파일에서 가져오기<input type="file" id="refFile" accept=".pdf,.docx,.pptx,.hwpx,.txt,.md" hidden multiple></label>
        </div>
        ${S.refs.length ? S.refs.map((r) => `<div class="card ref-card">
          <div class="ref-head">
            <span class="badge ${r.kind === 'guide' ? 'orange' : r.kind === 'example' ? 'green' : 'blue'}">${REF_KINDS[r.kind]?.label || '참고 내용'}</span>
            <b>${esc(r.title || '제목 없음')}</b>
            <span class="muted">${areaName(r.area)} · ${r.text.length.toLocaleString()}자</span>
            <label class="switch sm right" title="해당 영역 작업표에 기본으로 포함"><input type="checkbox" data-auto="${r.id}" ${r.auto ? 'checked' : ''}><span class="track"></span><span>기본 포함</span></label>
          </div>
          <p class="ref-text">${esc(r.text.slice(0, 260))}${r.text.length > 260 ? '…' : ''}</p>
          <div class="actions start"><button class="btn sm ghost" data-edit="${r.id}">고치기</button><button class="btn sm ghost danger" data-del="${r.id}">삭제</button></div>
        </div>`).join('') : '<div class="card empty"><div class="big">📚</div>아직 자료가 없어요. 잘 쓴 생기부 예시나 작성 지침을 넣어 보세요.</div>'}
      </div>
      <aside class="card side-help">
        <div class="card-title">자료 종류</div>
        ${Object.values(REF_KINDS).map((k) => `<p><b>${k.label}</b><br><span class="muted">${k.hint}</span></p>`).join('')}
        <hr>
        <p class="muted">'기본 포함'을 켠 자료는 같은 영역의 작업표에 자동으로 들어갑니다. 작업표마다 작업표 설정에서 따로 고를 수도 있어요.</p>
        <p class="muted">AI에 한 번에 들어가는 자료는 모두 합쳐 3만 자까지입니다. 지금 전체 ${total.toLocaleString()}자.</p>
        <p class="muted">자료 속 학생 이름은 보낼 때 가려지지만, 다른 학교 학생의 실명이 든 예시는 이름을 지우고 넣어 주세요.</p>
      </aside>
    </div>`;
  $('#addRef').addEventListener('click', () => editRef());
  $('#refFile').addEventListener('change', async (e) => {
    for (const file of e.target.files) {
      try {
        const r = await extractWork(file);
        if (r.kind !== 'text' || !r.text.trim()) { toast(`${file.name}: 글자를 읽을 수 없는 파일이에요`); continue; }
        await editRef({ title: file.name.replace(/\.[^.]+$/, ''), kind: 'info', area: 'all', auto: false, text: r.text.slice(0, 20000) });
      } catch (err) { toast(err.message); }
    }
    e.target.value = '';
  });
  $$('[data-edit]', view).forEach((b) => b.addEventListener('click', () => editRef(S.refs.find((r) => r.id === b.dataset.edit))));
  $$('[data-del]', view).forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmBox('이 자료를 지울까요?', '지우기', true)) return;
    S.refs = S.refs.filter((r) => r.id !== b.dataset.del);
    await saveRefs(); renderRefs();
  }));
  $$('[data-auto]', view).forEach((c) => c.addEventListener('change', async () => {
    S.refs.find((r) => r.id === c.dataset.auto).auto = c.checked;
    await saveRefs();
  }));
}

async function editRef(ref = null) {
  const r = ref || { title: '', kind: 'example', area: 'all', auto: true, text: '' };
  const saved = await modal(`<div class="modal-head"><h3>${ref?.id ? '자료 고치기' : '자료 추가'}</h3></div>
    <div class="modal-body">
      <div class="row">
        <div class="field"><label>제목</label><input class="input" id="rTitle" value="${esc(r.title)}" placeholder="예: 국어 세특 잘 쓴 예시"></div>
        <div class="field"><label>종류</label><select class="input" id="rKind">${Object.entries(REF_KINDS).map(([k, v]) => `<option value="${k}" ${r.kind === k ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
        <div class="field"><label>영역</label><select class="input" id="rArea"><option value="all">모든 영역</option>${GEN_TYPES.map((t) => `<option value="${t.id}" ${r.area === t.id ? 'selected' : ''}>${t.label}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label>내용 <span class="hint" id="rHint"></span></label><textarea class="input" id="rText" rows="12">${esc(r.text)}</textarea></div>
      <label class="check"><input type="checkbox" id="rAuto" ${r.auto ? 'checked' : ''}> 이 영역 작업표에 기본으로 포함</label>
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>취소</button><button class="btn primary" id="rSave">저장</button></div>`,
  (el, close) => {
    const hint = () => { $('#rHint', el).textContent = REF_KINDS[$('#rKind', el).value].hint; };
    hint(); $('#rKind', el).addEventListener('change', hint);
    $('#rSave', el).addEventListener('click', () => {
      const text = $('#rText', el).value.trim();
      if (!text) { toast('내용을 입력해 주세요'); return; }
      close({ title: $('#rTitle', el).value.trim(), kind: $('#rKind', el).value, area: $('#rArea', el).value, auto: $('#rAuto', el).checked, text });
    });
  }, { wide: true });
  if (!saved) return;
  if (ref?.id) Object.assign(ref, saved);
  else S.refs.unshift({ id: db.uid(), createdAt: Date.now(), ...saved });
  await saveRefs();
  if (location.hash.startsWith('#/refs')) renderRefs();
}

// ───────────────────────── 빠른 검사 ─────────────────────────
export function issueList(issues, { apply = false } = {}) {
  if (!issues.length) return '';
  return issues.map((i, n) => `<div class="issue ${SEV[i.severity] || 'orange'}">
    <div class="issue-head"><span class="badge ${SEV[i.severity] || 'orange'}">${sevLabel(i.severity)}</span><b>${esc(i.type)}</b><span class="found">“${esc(i.found)}”</span>
      <span class="src">${i.source === 'AI' ? 'AI' : '규칙'}</span></div>
    <p>${esc(i.reason)}</p>
    <p class="muted small">근거: ${esc(i.basis)}</p>
    ${i.source === 'AI' ? `<p class="fix">수정: ${i.suggestion ? `“${esc(i.suggestion)}”` : '이 부분 지우기'}</p>` : `<p class="fix">${esc(i.suggestion)}</p>`}
    ${apply ? `<div class="actions start">${i.source === 'AI' ? `<button class="btn sm primary" data-apply="${n}">적용</button>` : ''}<button class="btn sm ghost" data-ignore="${n}">무시</button></div>` : ''}
  </div>`).join('');
}

const quick = { text: '', area: 'subject', materials: '', ai: null };

function renderCheck() {
  view.innerHTML = `${pageHead('빠른 검사', '작업표 없이 문장만 붙여 넣어 점검합니다. 규칙 점검은 입력하는 즉시, AI 검토는 버튼을 누를 때 합니다.')}
    ${serverBanner()}
    <div class="grid2">
      <div class="card">
        <div class="row">
          <div class="field"><label>영역</label><select class="input" id="qArea">${GEN_TYPES.map((t) => `<option value="${t.id}" ${quick.area === t.id ? 'selected' : ''}>${t.full}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label>검사할 문장</label><textarea class="input" id="qText" rows="9" placeholder="생기부 문장을 붙여 넣으세요">${esc(quick.text)}</textarea><div id="qMeter"></div></div>
        <div class="field"><label>작성 재료 <span class="hint">선택. 넣으면 AI가 재료에 없는 내용을 찾아요</span></label><textarea class="input" id="qMat" rows="4">${esc(quick.materials)}</textarea></div>
        <div class="actions"><button class="btn primary" id="qAi">AI 검토</button></div>
      </div>
      <div class="card"><div class="card-title">점검 결과</div><div id="qOut"></div></div>
    </div>`;
  const draw = () => {
    quick.text = $('#qText').value; quick.area = $('#qArea').value; quick.materials = $('#qMat').value;
    const area = GEN_TYPES.find((t) => t.id === quick.area);
    $('#qMeter').innerHTML = quick.text ? bytesMeter(neisBytes(quick.text), area.bytes) : '';
    const rules = quick.text ? ruleCheck(quick.text, quick.area, neisBytes).map((i) => ({ ...i, source: '규칙' })) : [];
    const ai = (quick.ai?.issues || []).filter((i) => quick.text.includes(i.found));
    const all = [...rules, ...ai];
    $('#qOut').innerHTML = !quick.text ? '<div class="empty">문장을 넣으면 바로 점검합니다.</div>'
      : `<div class="hl-box">${highlight(quick.text, all)}</div>
        ${quick.ai ? `<p class="muted small">AI 총평: ${esc(quick.ai.summary)}</p>` : ''}
        ${all.length ? issueList(all, { apply: true }) : `<div class="ok-box">${quick.ai ? '규칙 점검과 AI 검토에서 지적할 부분이 없습니다.' : '규칙 점검 통과. 맞춤법·문맥은 AI 검토로 확인하세요.'}</div>`}`;
    $$('[data-apply]', $('#qOut')).forEach((b) => b.addEventListener('click', () => {
      const i = all[b.dataset.apply];
      $('#qText').value = quick.text.replace(i.found, i.suggestion).replace(/\s{2,}/g, ' ');
      draw();
    }));
    $$('[data-ignore]', $('#qOut')).forEach((b) => b.addEventListener('click', () => {
      const i = all[b.dataset.ignore];
      if (quick.ai) quick.ai.issues = quick.ai.issues.filter((x) => x !== i);
      b.closest('.issue').remove();
    }));
  };
  ['#qText', '#qMat'].forEach((s) => $(s).addEventListener('input', draw));
  $('#qArea').addEventListener('change', draw);
  $('#qAi').addEventListener('click', async (e) => {
    if (!quick.text.trim()) return toast('검사할 문장을 넣어 주세요');
    spinBtn(e.target, true, 'AI 검토 중');
    try {
      const { data } = await callAI('check', { text: quick.text, area: quick.area, materials: quick.materials });
      quick.ai = data;
    } catch (err) { toast(err.message); }
    spinBtn(e.target, false);
    draw();
  });
  draw();
}

// ───────────────────────── 설정 ─────────────────────────
function renderSettings() {
  const masked = sanitize('김새김 학생이 2학년 3반 5번이고 연락처는 010-1234-5678임', ['김새김'], S.prefs.extraWords);
  view.innerHTML = `${pageHead('설정')}
    <div class="grid2">
      <div>
        <div class="card">
          <div class="card-title">서버 연결</div>
          <div class="field"><label>접속 비밀번호 <span class="hint">관리자가 정한 비밀번호 (이 브라우저의 모든 작업 공간이 함께 씀)</span></label>
            <div class="row"><input class="input" id="pw" type="password" value="${esc(S.global.password || '')}"><button class="btn" id="pwTest">저장하고 연결 확인</button></div></div>
          <p class="note" id="srv">${S.server.mock ? '가짜 응답 모드' : `모델: ${esc(S.server.model)} (빠른 모드 ${esc(S.server.fastModel)})`}</p>
        </div>
        <div class="card">
          <div class="card-title">작성 기본값</div>
          <div class="field"><label>학교급</label><div class="seg" id="lvl">${['초등학교', '중학교', '고등학교'].map((l) => `<button data-v="${l}" class="${S.prefs.schoolLevel === l ? 'on' : ''}">${l}</button>`).join('')}</div></div>
          <label class="check"><input type="checkbox" id="fast" ${S.prefs.fast ? 'checked' : ''}> 빠른 모드 (더 빠르고 저렴한 모델, 완성도는 조금 낮음)</label>
          <div class="field"><label>추가로 가릴 단어 <span class="hint">학교명, 선생님 이름, 별명 등. 쉼표로 구분</span></label>
            <textarea class="input" id="extra" rows="2">${esc((S.prefs.extraWords || []).join(', '))}</textarea></div>
          <p class="note">작업표의 학생 이름은 자동으로 가려집니다. 예: “${esc(masked.text)}”</p>
        </div>
      </div>
      <div>
        <div class="card">
          <div class="card-title">내 작업 공간 · ${esc(S.ws.name)}</div>
          <div class="field"><label>이름</label><div class="row"><input class="input" id="wsName" value="${esc(S.ws.name)}"><button class="btn" id="wsRename">바꾸기</button></div></div>
          <div class="field"><label>PIN <span class="hint">${S.ws.pinHash ? '설정됨' : '없음'}. 비우고 저장하면 PIN을 없앱니다</span></label><div class="row"><input class="input" id="wsPin" type="password" inputmode="numeric" maxlength="8" autocomplete="new-password"><button class="btn" id="wsPinSave">PIN 저장</button></div></div>
          <hr>
          <p class="muted small">작업 공간 전체(작업표, 참고자료)를 한 파일로 백업하거나 다른 컴퓨터로 옮깁니다. 파일에 학생 이름이 들어 있으니 관리에 주의해 주세요.</p>
          <div class="actions start">
            <button class="btn ghost" id="backup">전체 백업 받기</button>
            <label class="btn ghost">백업 불러오기<input type="file" id="restore" accept=".json" hidden></label>
          </div>
          <hr>
          <p class="muted small">공용 컴퓨터에서 쓰기를 마쳤다면 이 컴퓨터에서 내 자료를 모두 지울 수 있습니다.</p>
          <button class="btn ghost danger" id="wsDelete">이 컴퓨터에서 내 작업 공간 지우기</button>
        </div>
      </div>
    </div>`;
  $('#pwTest').addEventListener('click', async (e) => {
    S.global.password = $('#pw').value; saveGlobal();
    spinBtn(e.target, true, '확인 중');
    try {
      const res = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-app-password': S.global.password }, body: JSON.stringify({ task: 'ping' }) });
      toast(res.status === 401 ? '비밀번호가 맞지 않습니다' : '연결됐어요');
    } catch { toast('서버에 연결하지 못했습니다'); }
    spinBtn(e.target, false);
  });
  $$('#lvl button').forEach((b) => b.addEventListener('click', async () => { S.prefs.schoolLevel = b.dataset.v; await savePrefs(); renderSettings(); }));
  $('#fast').addEventListener('change', async (e) => { S.prefs.fast = e.target.checked; await savePrefs(); });
  $('#extra').addEventListener('change', async (e) => {
    S.prefs.extraWords = e.target.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    await savePrefs(); renderSettings();
  });
  $('#wsRename').addEventListener('click', async () => {
    const name = $('#wsName').value.trim(); if (!name) return;
    S.ws = await db.updateWorkspace(S.ws.id, { name }); drawWsBox(); toast('바꿨어요');
  });
  $('#wsPinSave').addEventListener('click', async () => {
    const pin = $('#wsPin').value.trim();
    if (pin && !/^\d{4,8}$/.test(pin)) return toast('PIN은 숫자 4~8자리로 해 주세요');
    S.ws = await db.updateWorkspace(S.ws.id, { pin }); drawWsBox(); renderSettings(); toast(pin ? 'PIN을 저장했어요' : 'PIN을 없앴어요');
  });
  $('#backup').addEventListener('click', async () => {
    const data = await S.sp.exportAll();
    download(`새김_백업_${S.ws.name}_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data));
  });
  $('#restore').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const r = await S.sp.importAll(JSON.parse(await f.text()));
      S.refs = await S.sp.refs();
      toast(`작업표 ${r.sheets}개, 참고자료 ${r.refs}개를 불러왔어요`);
    } catch (err) { toast(err.message || '백업 파일을 읽지 못했습니다'); }
    e.target.value = '';
  });
  $('#wsDelete').addEventListener('click', async () => {
    if (!await confirmBox(`"${S.ws.name}" 작업 공간의 작업표와 참고자료를 이 컴퓨터에서 모두 지울까요?\n되돌릴 수 없습니다. 필요하면 먼저 백업을 받으세요.`, '모두 지우기', true)) return;
    await db.deleteWorkspace(S.ws.id);
    await lock();
  });
}

// ───────────────────────── 시작 ─────────────────────────
async function loadServer() {
  const el = $('#serverStatus');
  try {
    S.server = await (await fetch('/api/config')).json();
    el.textContent = S.server.mock ? '가짜 응답 모드' : S.server.hasKey ? 'AI 연결됨' : 'API 키 없음';
    el.classList.toggle('err', !S.server.hasKey);
  } catch {
    el.textContent = '서버에 연결하지 못함'; el.classList.add('err');
  }
}

(async () => {
  loadServer();
  const wsId = sessionStorage.getItem(SESSION_KEY);
  const ws = wsId && (await db.listWorkspaces()).find((w) => w.id === wsId);
  if (ws) await enterWorkspace(ws);
  else renderPicker();
})();

export { editRef, route };
