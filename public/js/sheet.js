/**
 * 작업표: 학생 한 명이 한 줄. 재료 → 생성 → 점검 → 저장을 한 화면에서 한다.
 * (작년 구글 시트의 "왼쪽 칸 재료 → 오른쪽 칸 결과" 흐름을 옮긴 것)
 */
import { neisBytes, ruleCheck, sanitize } from './core.js';
import { GEN_TYPES, TYPE_LABEL, REF_KINDS } from './data.js';
import { $, $$, esc, toast, copyText, spinBtn, bytesMeter, modal, confirmBox, parseRowInput, maskSummary, highlight } from './ui.js';
import { S, callAI, selectedRefs } from './state.js';
import { uid } from './db.js';
import { readTableFile, readSaegimData, writeXlsx, extractWork, toJpegPayload, matchStudent, parseDelimited, WORK_ACCEPT } from './files.js';
import { pageHead, serverBanner, issueList, editRef } from './app.js';

const view = $('#view');
const CONCURRENCY = 3;

let sheet = null; // 열려 있는 작업표
let selId = null; // 오른쪽에 열린 학생
const checked = new Set();
let run = null; // { stop: bool, total, done }

// ───────────────────────── 저장 ─────────────────────────
let saveTimer;
function save(now = false) {
  clearTimeout(saveTimer);
  const doSave = async () => {
    if (!sheet) return;
    try { await S.sp.saveSheet(sheet); setSaved('자동 저장됨'); } catch (e) { setSaved('저장 실패: ' + e.message, true); }
  };
  if (now) return doSave();
  setSaved('저장 중…');
  saveTimer = setTimeout(doSave, 600);
}
function setSaved(text, err) {
  const el = $('#savedState');
  if (el) { el.textContent = text; el.classList.toggle('err', !!err); }
}

export async function leaveSheet() {
  if (run) run.stop = true;
  if (sheet) { clearTimeout(saveTimer); await S.sp.saveSheet(sheet); }
  sheet = null; selId = null; checked.clear();
}

// ───────────────────────── 작업표 만들기 ─────────────────────────
function blankSheet(name, area) {
  const t = GEN_TYPES.find((x) => x.id === area) || GEN_TYPES[0];
  return {
    id: uid(), name: name || '새 작업표', area: t.id, targetBytes: t.bytes,
    subject: '', standard: '', taskInfo: '', instructions: '', refIds: null,
    matCols: ['관찰 기록'], rows: [], createdAt: Date.now()
  };
}
const blankRow = (no = '', name = '') => ({ id: uid(), no, name, mats: {}, works: [], output: '', history: [], status: '', error: '', ai: null, ignored: [], sent: '' });

export async function newSheet() {
  const res = await modal(`<div class="modal-head"><h3>빈 작업표 만들기</h3></div>
    <div class="modal-body">
      <div class="field"><label>작업표 이름</label><input class="input" id="nName" placeholder="예: 2-3 국어 세특"></div>
      <div class="row">
        <div class="field"><label>영역</label><select class="input" id="nArea">${GEN_TYPES.map((t) => `<option value="${t.id}">${t.full}</option>`).join('')}</select></div>
        <div class="field"><label>학생 수</label><input class="input" id="nCount" type="number" min="0" max="60" value="25"></div>
      </div>
      <p class="note">번호만 채운 빈 줄을 만듭니다. 이름과 재료는 표에서 바로 쓰거나 엑셀에서 붙여 넣으세요.</p>
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>취소</button><button class="btn primary" id="nOk">만들기</button></div>`,
  (el, close) => $('#nOk', el).addEventListener('click', () => close({ name: $('#nName', el).value.trim(), area: $('#nArea', el).value, count: Math.min(60, Math.max(0, parseInt($('#nCount', el).value, 10) || 0)) })));
  if (!res) return;
  const s = blankSheet(res.name, res.area);
  for (let i = 1; i <= res.count; i++) s.rows.push(blankRow(String(i)));
  await S.sp.saveSheet(s);
  location.hash = '#/sheet/' + s.id;
}

// ───────────────────────── 엑셀 올리기 ─────────────────────────
const PII_COL = /연락|전화|휴대|주소|생년|생일|이메일|메일|성별|보호자|주민|학부모/;
const GRADE_COL = /^학년$|^반$|학년\s*반/;
const NO_COL = /^(번호|번|no\.?|출석\s*번호)$/i;
const ID_COL = /학번/;
const NAME_COL = /이름|성명|학생\s*명|^학생$/;
const MAT_HINT = /재료|기록|키워드|메모|관찰|활동|수준|성취|진로|역할|특성|강점|보완|태도/;
const OUT_COL = /결과|초안|생기부|특기사항|종합의견|세특|행특|완성/;

function guessRole(h) {
  if (PII_COL.test(h) || GRADE_COL.test(h)) return 'lock';
  if (NO_COL.test(h)) return 'no';
  if (ID_COL.test(h)) return 'off';
  if (NAME_COL.test(h)) return 'name';
  if (MAT_HINT.test(h)) return 'mat';
  if (OUT_COL.test(h)) return 'out';
  return 'mat';
}

/**
 * 엑셀·CSV·붙여넣기로 학생 값을 올린다.
 * @param {object} [target] 이 작업표에 합칠 때
 */
export async function openImport(target = null) {
  let tables = null; // [{ name, rows }]
  let pick = 0;
  let restored = null;
  await modal(`<div class="modal-head"><h3>${target ? '이 작업표에 학생 값 올리기' : '엑셀·작업 파일로 시작하기'}</h3></div>
    <div class="modal-body" id="impBody"></div>
    <div class="modal-foot" id="impFoot"></div>`,
  (el, close) => {
    const body = $('#impBody', el), foot = $('#impFoot', el);
    const step1 = () => {
      body.innerHTML = `<label class="drop" id="impDrop"><input type="file" id="impFile" accept=".xlsx,.xls,.csv,.tsv" hidden>
          <b>엑셀(.xlsx)·CSV 파일 또는 새김 작업 파일을 끌어다 놓거나 클릭하세요</b>첫 줄은 열 제목이어야 해요. 예: 번호 | 이름 | 관찰 기록 | 키워드</label>
        <div class="or">또는 구글 시트·엑셀에서 열 제목까지 복사해 붙여 넣기</div>
        <textarea class="input" id="impPaste" rows="5" placeholder="여기에 Ctrl+V"></textarea>
        <p class="note">학년·반, 연락처, 이메일, 주소 같은 열은 읽지 않습니다. 번호·이름은 화면에서 줄을 맞추는 데만 쓰고 AI로 보내지 않아요.</p>`;
      foot.innerHTML = '<button class="btn ghost" data-x>닫기</button><button class="btn primary" id="pasteGo">붙여 넣은 내용 쓰기</button>';
      $('[data-x]', foot).addEventListener('click', () => close());
      const drop = $('#impDrop', el);
      const onFile = async (f) => {
        if (!f) return;
        drop.querySelector('b').textContent = '읽는 중… ' + f.name;
        try {
          const r = await readTableFile(f);
          restored = await readSaegimData(r.wb);
          if (restored?.sheet) return stepRestore(f.name);
          tables = r.sheets.filter((s) => s.rows.length > 1);
          if (!tables.length) throw new Error('읽을 표가 없습니다. 첫 줄에 열 제목, 둘째 줄부터 학생이 있어야 해요.');
          tables.fileName = f.name.replace(/\.[^.]+$/, '');
          step2();
        } catch (e) { toast(e.message); step1(); }
      };
      $('#impFile', el).addEventListener('change', (e) => onFile(e.target.files[0]));
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
      drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drag'); onFile(e.dataTransfer.files[0]); });
      $('#pasteGo', el).addEventListener('click', () => {
        const rows = parseDelimited($('#impPaste', el).value).map((r) => r.map((x) => x.trim()));
        if (rows.length < 2) return toast('열 제목과 학생 한 줄 이상을 붙여 넣어 주세요');
        tables = [{ name: '붙여넣기', rows }]; tables.fileName = '붙여넣기';
        step2();
      });
    };

    const stepRestore = (fileName) => {
      const s = restored.sheet;
      body.innerHTML = `<div class="ok-box">새김 작업 파일입니다: <b>${esc(s.name)}</b> (학생 ${s.rows.length}명, ${esc(TYPE_LABEL[s.area] || '')})</div>
        <p class="note">${esc(fileName)}에 저장된 재료, 작품 요약, 결과, 점검 기록을 그대로 불러옵니다.</p>`;
      foot.innerHTML = '<button class="btn ghost" data-x>취소</button><button class="btn" id="asCopy">사본으로 불러오기</button><button class="btn primary" id="asSame">불러오기</button>';
      $('[data-x]', foot).addEventListener('click', () => close());
      const go = async (copy) => {
        const existing = (await S.sp.sheets()).find((x) => x.id === s.id);
        if (existing && !copy && !await confirmBox(`이 컴퓨터에 같은 작업표("${existing.name}")가 있습니다. 파일 내용으로 덮어쓸까요?`, '덮어쓰기')) return;
        if (copy) { s.id = uid(); s.name += ' (불러옴)'; }
        await S.sp.saveSheet(s);
        close();
        if (sheet && sheet.id === s.id) { sheet = s; selId = s.rows[0]?.id || null; drawAll(); } else location.hash = '#/sheet/' + s.id;
      };
      $('#asSame', el).addEventListener('click', () => go(false));
      $('#asCopy', el).addEventListener('click', () => go(true));
    };

    const step2 = () => {
      const t = tables[pick];
      const head = t.rows[0].map((h, i) => h || `열 ${i + 1}`);
      const roles = head.map(guessRole);
      // 이름 열·번호 열이 여럿이면 첫 번째만
      ['no', 'name', 'out'].forEach((r) => { let seen = false; roles.forEach((x, i) => { if (x === r) { if (seen) roles[i] = r === 'out' ? 'mat' : 'off'; seen = true; } }); });
      const preview = t.rows.slice(1, 4);
      const ROLE_OPTS = [['no', '번호 (화면용)'], ['name', '이름 (화면용)'], ['mat', '재료 (AI로 보냄)'], ['out', '기존 생기부 문장'], ['off', '사용 안 함']];
      body.innerHTML = `${tables.length > 1 ? `<div class="field"><label>시트</label><select class="input" id="impSheet">${tables.map((s, i) => `<option value="${i}" ${i === pick ? 'selected' : ''}>${esc(s.name)} (${s.rows.length - 1}줄)</option>`).join('')}</select></div>` : ''}
        <p class="note">열마다 쓰임을 확인해 주세요. <b>재료</b>로 고른 열만 이름을 가린 뒤 AI로 보냅니다.</p>
        <div class="table-wrap"><table class="map-table"><thead><tr><th>열 제목</th><th>쓰임</th><th>예시 (처음 3명)</th></tr></thead><tbody>
        ${head.map((h, i) => `<tr><td><b>${esc(h)}</b></td><td>${roles[i] === 'lock'
          ? '<span class="badge red">개인정보 · 읽지 않음</span>'
          : `<select class="input sm" data-col="${i}">${ROLE_OPTS.map(([v, l]) => `<option value="${v}" ${roles[i] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`}</td>
          <td class="muted small">${roles[i] === 'lock' ? '—' : preview.map((r) => esc(String(r[i] ?? '').slice(0, 30))).join(' / ')}</td></tr>`).join('')}
        </tbody></table></div>
        ${target ? `<p class="note">번호나 이름이 같은 학생 줄에 합칩니다. 없는 학생은 아래에 새로 추가해요. 비어 있는 칸은 덮어쓰지 않습니다.</p>`
        : `<div class="row"><div class="field"><label>작업표 이름</label><input class="input" id="impName" value="${esc(tables.fileName)}"></div>
          <div class="field"><label>영역</label><select class="input" id="impArea">${GEN_TYPES.map((g) => `<option value="${g.id}">${g.full}</option>`).join('')}</select></div></div>`}`;
      foot.innerHTML = `<button class="btn ghost" id="back">다시 고르기</button><button class="btn primary" id="impGo">${target ? '합치기' : `학생 ${t.rows.length - 1}명으로 만들기`}</button>`;
      $('#impSheet', el)?.addEventListener('change', (e) => { pick = Number(e.target.value); step2(); });
      $$('[data-col]', el).forEach((s) => s.addEventListener('change', () => { roles[s.dataset.col] = s.value; }));
      $('#back', el).addEventListener('click', step1);
      $('#impGo', el).addEventListener('click', async () => {
        const s = target || blankSheet($('#impName', el).value.trim(), $('#impArea', el).value);
        if (!target) s.matCols = [];
        const matIdx = roles.map((r, i) => (r === 'mat' ? i : -1)).filter((i) => i >= 0);
        matIdx.forEach((i) => { if (!s.matCols.includes(head[i])) s.matCols.push(head[i]); });
        if (!s.matCols.length) s.matCols = ['관찰 기록'];
        const iNo = roles.indexOf('no'), iName = roles.indexOf('name'), iOut = roles.indexOf('out');
        let added = 0, merged = 0;
        t.rows.slice(1).forEach((cells) => {
          const no = iNo >= 0 ? String(cells[iNo] ?? '').trim() : '';
          const name = iName >= 0 ? String(cells[iName] ?? '').trim() : '';
          let row = target && s.rows.find((r) => (name && r.name === name) || (!name && no && r.no === no));
          if (row) merged++; else { row = blankRow(no || String(s.rows.length + 1), name); s.rows.push(row); added++; }
          if (no && !row.no) row.no = no;
          if (name && !row.name) row.name = name;
          matIdx.forEach((i) => { const v = String(cells[i] ?? '').trim(); if (v) row.mats[head[i]] = v; });
          if (iOut >= 0 && String(cells[iOut] ?? '').trim()) row.output = String(cells[iOut]).trim();
        });
        await S.sp.saveSheet(s);
        close();
        toast(target ? `${merged}명 합침, ${added}명 추가` : `학생 ${added}명으로 작업표를 만들었어요`);
        if (target) { sheet = s; drawAll(); } else location.hash = '#/sheet/' + s.id;
      });
    };
    step1();
  }, { wide: true });
}

// ───────────────────────── 점검 ─────────────────────────
const rowNames = () => sheet.rows.map((r) => r.name).filter((n) => n && n.length >= 2);
const ignoreKey = (i) => `${i.type}|${i.found}`;

/** 규칙 점검 + 작업표 이름 점검 + (아직 유효한) AI 지적 */
function rowIssues(row) {
  const text = row.output || '';
  if (!text.trim()) return [];
  const rules = ruleCheck(text, sheet.area, neisBytes).map((i) => ({ ...i, source: '규칙' }));
  rowNames().forEach((n) => {
    const short = n.length >= 3 ? n.slice(1) : null;
    const hit = text.includes(n) ? n : short && new RegExp(`(^|[^가-힣])${short}(?=[^가-힣]|$|[이가은는을를의와도])`).test(text) ? short : null;
    if (hit) rules.unshift({ type: '학생 이름', severity: '위반', found: hit, reason: '문장에 학생 이름이 들어 있습니다. 생기부 서술형 항목에는 주어(이름)를 쓰지 않습니다.', basis: '2026 기재요령(고) p.30 서술형 항목 입력 시 유의사항', suggestion: '이름을 지우고 문장을 다듬기', source: '규칙' });
  });
  const ai = (row.ai?.issues || []).filter((i) => text.includes(i.found));
  return [...rules, ...ai].filter((i) => !row.ignored.includes(ignoreKey(i)));
}

function checkBadge(row) {
  if (row.status === 'running') return '<span class="muted">작성 중…</span>';
  if (!row.output?.trim()) return '';
  const is = rowIssues(row);
  const v = is.filter((i) => i.severity === '위반').length;
  const w = is.length - v;
  const aiDone = row.ai && row.ai.forText === row.output;
  if (!is.length) return aiDone ? '<span class="badge green">지적 없음</span>' : '<span class="badge gray" title="규칙 점검 통과. AI 검토는 아직">규칙 통과</span>';
  return `${v ? `<span class="badge red">위반 ${v}</span>` : ''}${w ? `<span class="badge orange">확인 ${w}</span>` : ''}`;
}

// ───────────────────────── 생성 ─────────────────────────
const rowNo = (row, i) => (/^\d+$/.test(String(row.no)) ? Number(row.no) : i + 1);
const hasMaterial = (row) => sheet.matCols.some((c) => String(row.mats[c] || '').trim()) || row.works.some((w) => w.use && w.card);

function genBody(row) {
  return {
    type: sheet.area,
    targetBytes: sheet.targetBytes,
    subject: sheet.subject,
    standard: sheet.standard,
    materials: sheet.matCols.map((c) => ({ label: c, text: String(row.mats[c] || '').trim() })).filter((m) => m.text),
    works: row.works.filter((w) => w.use && w.card).map((w) => w.card),
    instructions: sheet.instructions,
    references: selectedRefs(sheet).map((r) => ({ kind: r.kind, title: r.title, text: r.text }))
  };
}

async function generateRow(row) {
  const sh = sheet;
  row.status = 'running'; row.error = '';
  drawRow(row);
  try {
    const { data, sent, counts } = await callAI('generate', genBody(row), [...rowNames(), row.name]);
    if (row.output?.trim()) row.history = [row.output, ...row.history].slice(0, 3);
    row.output = data.text;
    row.status = 'done';
    row.sent = previewSent(sent, counts);
    row.ai = null;
    row.note = data.short ? '목표보다 조금 짧아요. 재료를 보태면 길어져요.' : data.overLimit ? '한도를 넘었어요. 줄여 주세요.' : '';
  } catch (e) {
    row.status = 'error'; row.error = e.message;
  }
  if (sheet !== sh) { await S.sp.saveSheet(sh); return; } // 생성 중에 다른 화면으로 옮긴 경우
  drawRow(row);
  if (row.id === selId) drawDetail();
  save();
}

function previewSent(sent, counts) {
  const lines = [];
  lines.push(`[영역] ${TYPE_LABEL[sent.type] || sent.type} · 목표 ${sent.targetBytes}바이트`);
  if (sent.subject) lines.push(`[과목] ${sent.subject}`);
  if (sent.standard) lines.push(`[성취기준] ${sent.standard}`);
  sent.materials.forEach((m) => lines.push(`[${m.label}] ${m.text}`));
  sent.works.forEach((w, i) => lines.push(`[작품 ${i + 1}] ${w}`));
  if (sent.instructions) lines.push(`[작성 참고] ${sent.instructions}`);
  if (sent.references.length) lines.push(`[참고자료] ${sent.references.map((r) => r.title || '제목 없음').join(', ')}`);
  lines.push('', maskSummary(counts));
  return lines.join('\n');
}

async function runRows(rows, label) {
  if (run) return toast('이미 생성 중이에요');
  rows = rows.filter(hasMaterial);
  if (!rows.length) return toast('재료가 있는 학생이 없어요');
  if (S.server.passwordRequired && !S.global.password) return toast('설정에서 접속 비밀번호를 먼저 입력해 주세요');
  run = { stop: false, total: rows.length, done: 0, label };
  drawRunBar();
  const queue = [...rows];
  const worker = async () => {
    while (queue.length && !run.stop) {
      const row = queue.shift();
      await generateRow(row);
      run.done++;
      drawRunBar();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));
  const stopped = run.stop;
  const failed = rows.filter((r) => r.status === 'error').length;
  run = null;
  drawRunBar();
  await save(true);
  toast(stopped ? '생성을 멈췄어요' : failed ? `완료. ${failed}명은 실패했어요 (다시 시도 가능)` : '생성을 마쳤어요');
}

function drawRunBar() {
  const bar = $('#runBar');
  if (!bar) return;
  if (!run) { bar.innerHTML = ''; bar.classList.remove('running'); return; }
  bar.classList.add('running');
  bar.innerHTML = `<span class="spin dark"></span><b>${esc(run.label)}</b> ${run.done} / ${run.total}명
    <div class="bar"><i style="width:${(run.done / run.total) * 100}%"></i></div>
    <button class="btn sm ghost" id="stopRun">${run.stop ? '멈추는 중…' : '중지'}</button>`;
  $('#stopRun').addEventListener('click', () => { run.stop = true; drawRunBar(); });
}

// ───────────────────────── 화면 ─────────────────────────
export async function renderSheet(id) {
  if (!sheet || sheet.id !== id) {
    await leaveSheet();
    sheet = await S.sp.getSheet(id);
    if (!sheet) { view.innerHTML = '<div class="empty">작업표를 찾을 수 없어요. <a href="#/sheets">목록으로</a></div>'; return; }
    selId = sheet.rows[0]?.id || null;
  }
  drawAll();
}

function drawAll() {
  const refs = selectedRefs(sheet);
  view.innerHTML = `
    <div class="wb-head">
      <a href="#/sheets" class="back">← 작업표</a>
      <input class="title-input" id="shName" value="${esc(sheet.name)}" aria-label="작업표 이름">
      <select class="input sm auto" id="shArea">${GEN_TYPES.map((t) => `<option value="${t.id}" ${sheet.area === t.id ? 'selected' : ''}>${t.full}</option>`).join('')}</select>
      <label class="inline-field">목표 <input class="input sm num" id="shTarget" type="number" min="100" max="4000" step="10" value="${sheet.targetBytes}"> 바이트</label>
      <span class="saved" id="savedState">자동 저장됨</span>
    </div>
    ${serverBanner()}
    <details class="card sheet-opts">
      <summary><b>작업표 설정</b> <span class="muted">과목·성취기준, 과제 정보, 작성 참고, 참고자료 ${refs.length}개</span></summary>
      <div class="opts-grid">
        <div>
          <div class="row"><div class="field"><label>과목</label><input class="input" data-opt="subject" value="${esc(sheet.subject)}" placeholder="예: 국어"></div></div>
          <div class="field"><label>성취기준·평가요소 <span class="hint">반 전체에 공통</span></label><textarea class="input" data-opt="standard" rows="3">${esc(sheet.standard)}</textarea></div>
          <div class="field"><label>과제 정보 <span class="hint">작품 해석 때 AI가 이 기준으로 읽어요</span></label><textarea class="input" data-opt="taskInfo" rows="3" placeholder="예: 사회 문제를 주제로 한 논설문 쓰기. 평가 기준: 주장의 타당성, 근거의 적절성">${esc(sheet.taskInfo)}</textarea></div>
        </div>
        <div>
          <div class="field"><label>작성 참고 <span class="hint">구글 시트의 프롬프트 칸처럼 이 작업표에만 쓰는 지시</span></label>
            <textarea class="input" data-opt="instructions" rows="5" placeholder="예: 탐구 과정을 먼저 쓰고 마지막에 성장한 점을 한 문장으로. '~을 통해'로 시작하지 말 것.">${esc(sheet.instructions)}</textarea></div>
          <div class="field"><label>AI가 참고할 자료 <span class="hint"><a href="#/refs">참고자료실</a>에서 관리</span></label>
            <div class="ref-pick">${S.refs.length ? S.refs.map((r) => `<label class="check"><input type="checkbox" data-ref="${r.id}" ${refs.includes(r) ? 'checked' : ''}> <span class="badge ${r.kind === 'guide' ? 'orange' : r.kind === 'example' ? 'green' : 'blue'}">${REF_KINDS[r.kind]?.label}</span> ${esc(r.title || '제목 없음')}</label>`).join('') : '<span class="muted small">아직 자료가 없어요. <a href="#" id="quickRef">바로 추가</a></span>'}</div></div>
        </div>
      </div>
    </details>
    <div class="toolbar wb-tools">
      <div class="tgroup">
        <button class="btn sm" id="tImport">엑셀 올리기·붙여넣기</button>
        <label class="btn sm">작품 파일 올리기<input type="file" id="tWorks" accept="${WORK_ACCEPT}" multiple hidden></label>
        <button class="btn sm ghost" id="tAddRow">학생 추가</button>
      </div>
      <div class="tgroup gen">
        <span class="tlabel">생성</span>
        <button class="btn sm primary" id="gChecked">체크한 행 <span id="ckCount"></span></button>
        <span class="row-input"><input class="input sm" id="gRowsIn" placeholder="2,4~6"><button class="btn sm" id="gRows">행 번호</button></span>
        <button class="btn sm" id="gEmpty">빈 칸 전체</button>
        <button class="btn sm ghost" id="gAll">전체 다시</button>
      </div>
      <div class="tgroup">
        <span class="tlabel">점검</span>
        <button class="btn sm" id="cChecked">체크한 행 AI 검토</button>
      </div>
      <div class="tgroup right">
        <button class="btn sm" id="tSave">작업 파일 저장</button>
        <button class="btn sm ghost" id="tExport">결과만 엑셀로</button>
      </div>
    </div>
    <div id="runBar" class="run-bar"></div>
    <div class="wb">
      <div class="wb-table card">${tableHtml()}</div>
      <aside class="wb-detail card" id="detail"></aside>
    </div>`;
  bindHead();
  drawDetail();
  drawRunBar();
  updateCheckedCount();
}

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

function tableHtml() {
  if (!sheet.rows.length) return `<div class="empty"><div class="big">📋</div>학생이 없어요.<br><button class="btn primary" id="emptyImport" style="margin-top:12px">엑셀 올리기·붙여넣기</button></div>`;
  const all = sheet.rows.every((r) => checked.has(r.id));
  return `<table class="sheet-table"><thead><tr>
      <th class="ck"><input type="checkbox" id="ckAll" ${all ? 'checked' : ''} aria-label="전체 선택"></th>
      <th class="no">번호</th><th class="nm">이름</th>
      ${sheet.matCols.map((c) => `<th class="mat">${esc(c)}</th>`).join('')}
      <th class="wk">작품</th><th class="chk">점검</th><th class="by">바이트</th><th class="out">결과</th>
    </tr></thead><tbody>${sheet.rows.map((r, i) => rowHtml(r, i)).join('')}</tbody></table>`;
}

function rowHtml(r, i) {
  const bytes = neisBytes(r.output || '');
  const over = bytes > sheet.targetBytes;
  const outCell = r.status === 'running' ? '<span class="muted">작성 중…</span>'
    : r.status === 'error' ? `<span class="err-text" title="${esc(r.error)}">실패: ${esc(clip(r.error, 30))}</span>`
      : esc(clip(r.output, 60)) || '<span class="muted">—</span>';
  return `<tr data-id="${r.id}" class="${r.id === selId ? 'sel' : ''} ${r.status === 'running' ? 'running' : ''}">
    <td class="ck"><input type="checkbox" data-ck="${r.id}" ${checked.has(r.id) ? 'checked' : ''} aria-label="선택"></td>
    <td class="no">${esc(r.no || rowNo(r, i))}</td><td class="nm">${esc(r.name) || '<span class="muted">—</span>'}</td>
    ${sheet.matCols.map((c) => `<td class="mat">${esc(clip(r.mats[c], 40))}</td>`).join('')}
    <td class="wk">${r.works.length ? `<span class="badge blue">${r.works.length}</span>` : ''}</td>
    <td class="chk">${checkBadge(r)}</td>
    <td class="by ${over ? 'over' : ''}">${r.output ? bytes.toLocaleString() : ''}</td>
    <td class="out">${outCell}</td></tr>`;
}

function drawRow(row) {
  const tr = $(`tr[data-id="${row.id}"]`);
  if (!tr) return;
  const i = sheet.rows.indexOf(row);
  tr.outerHTML = rowHtml(row, i);
}

function drawTable() {
  const box = $('.wb-table');
  if (!box) return;
  box.innerHTML = tableHtml();
  updateCheckedCount();
}

function updateCheckedCount() {
  const el = $('#ckCount');
  if (el) el.textContent = checked.size ? `(${checked.size})` : '';
}

function bindHead() {
  $('#shName').addEventListener('change', (e) => { sheet.name = e.target.value.trim() || '이름 없는 작업표'; save(); });
  $('#shArea').addEventListener('change', (e) => {
    sheet.area = e.target.value;
    const t = GEN_TYPES.find((x) => x.id === sheet.area);
    sheet.targetBytes = t.bytes;
    save(); drawAll();
  });
  $('#shTarget').addEventListener('change', (e) => {
    const max = GEN_TYPES.find((x) => x.id === sheet.area).bytes;
    let v = parseInt(e.target.value, 10) || max;
    if (v > max) { v = max; toast(`이 영역은 최대 ${max}바이트예요`); }
    sheet.targetBytes = Math.max(100, v); e.target.value = sheet.targetBytes;
    save(); drawTable(); drawDetail();
  });
  $$('[data-opt]').forEach((el) => el.addEventListener('input', () => { sheet[el.dataset.opt] = el.value; save(); }));
  $$('[data-ref]').forEach((c) => c.addEventListener('change', () => {
    sheet.refIds = $$('[data-ref]').filter((x) => x.checked).map((x) => x.dataset.ref);
    save();
    $('.sheet-opts summary .muted').textContent = `과목·성취기준, 과제 정보, 작성 참고, 참고자료 ${sheet.refIds.length}개`;
  }));
  $('#quickRef')?.addEventListener('click', async (e) => { e.preventDefault(); await editRef(); drawAll(); $('.sheet-opts').open = true; });
  $('#tImport').addEventListener('click', () => openImport(sheet));
  $('#tWorks').addEventListener('change', (e) => { openWorks([...e.target.files]); e.target.value = ''; });
  $('#tAddRow').addEventListener('click', () => {
    const r = blankRow(String(sheet.rows.length + 1));
    sheet.rows.push(r); selId = r.id; save(); drawTable(); drawDetail();
  });
  $('#gChecked').addEventListener('click', () => {
    const rows = sheet.rows.filter((r) => checked.has(r.id));
    if (!rows.length) return toast('표 왼쪽 칸에서 학생을 체크해 주세요');
    runRows(rows, '체크한 행 생성');
  });
  $('#gRows').addEventListener('click', () => {
    const nums = parseRowInput($('#gRowsIn').value);
    if (!nums.length) return toast('행 번호를 입력해 주세요. 예: 2,4~6,9');
    const rows = sheet.rows.filter((r, i) => nums.includes(rowNo(r, i)));
    if (!rows.length) return toast('그 번호의 학생이 없어요');
    runRows(rows, `${$('#gRowsIn').value}번 생성`);
  });
  $('#gRowsIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#gRows').click(); });
  $('#gEmpty').addEventListener('click', () => runRows(sheet.rows.filter((r) => !r.output?.trim()), '빈 칸 생성'));
  $('#gAll').addEventListener('click', async () => {
    const n = sheet.rows.filter((r) => r.output?.trim()).length;
    if (n && !await confirmBox(`이미 쓴 ${n}명의 결과도 새로 만듭니다. (이전 결과는 학생마다 되돌리기로 3개까지 남아요)`, '전체 다시 생성')) return;
    runRows(sheet.rows, '전체 생성');
  });
  $('#cChecked').addEventListener('click', () => {
    const rows = sheet.rows.filter((r) => checked.has(r.id) && r.output?.trim());
    if (!rows.length) return toast('결과가 있는 학생을 체크해 주세요');
    aiReviewRows(rows);
  });
  $('#tSave').addEventListener('click', saveWorkFile);
  $('#tExport').addEventListener('click', exportResults);

  const tbl = $('.wb-table');
  tbl.addEventListener('click', (e) => {
    if (e.target.id === 'emptyImport') return openImport(sheet);
    if (e.target.id === 'ckAll') {
      sheet.rows.forEach((r) => (e.target.checked ? checked.add(r.id) : checked.delete(r.id)));
      return drawTable();
    }
    if (e.target.dataset.ck) {
      e.target.checked ? checked.add(e.target.dataset.ck) : checked.delete(e.target.dataset.ck);
      return updateCheckedCount();
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) select(tr.dataset.id);
  });
}

function select(id) {
  selId = id;
  $$('.sheet-table tr.sel').forEach((t) => t.classList.remove('sel'));
  $(`tr[data-id="${id}"]`)?.classList.add('sel');
  drawDetail();
  if (window.innerWidth < 1200) $('#detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ───────────────────────── 오른쪽: 학생 자세히 ─────────────────────────
function drawDetail() {
  const box = $('#detail');
  if (!box) return;
  const row = sheet.rows.find((r) => r.id === selId);
  if (!row) { box.innerHTML = '<div class="empty">표에서 학생을 누르면 여기에서 재료를 고치고 결과를 확인해요.</div>'; return; }
  const i = sheet.rows.indexOf(row);
  const bytes = neisBytes(row.output || '');
  const issues = rowIssues(row);
  const aiDone = row.ai && row.ai.forText === row.output;
  box.innerHTML = `
    <div class="d-head">
      <button class="btn sm ghost" data-nav="-1" ${i === 0 ? 'disabled' : ''} aria-label="이전 학생">‹</button>
      <input class="input sm no-in" id="dNo" value="${esc(row.no)}" aria-label="번호">
      <input class="input sm name-in" id="dName" value="${esc(row.name)}" placeholder="이름" aria-label="이름">
      <button class="btn sm ghost" data-nav="1" ${i === sheet.rows.length - 1 ? 'disabled' : ''} aria-label="다음 학생">›</button>
      <button class="btn sm ghost danger right" id="dDel" title="이 줄 지우기">줄 삭제</button>
    </div>
    <section>
      <h4>재료 <span class="muted small">이름을 가린 뒤 AI로 보내요</span></h4>
      ${sheet.matCols.map((c, ci) => `<div class="field"><label>${esc(c)} ${sheet.matCols.length > 1 ? `<button class="link-btn" data-delcol="${ci}" title="이 재료 칸을 모든 학생에서 지우기">칸 삭제</button>` : ''}</label>
        <textarea class="input" data-mat="${esc(c)}" rows="3">${esc(row.mats[c] || '')}</textarea></div>`).join('')}
      <button class="link-btn" id="dAddCol">+ 재료 칸 추가</button>
    </section>
    <section>
      <h4>작품 <span class="muted small">${row.works.length}개</span>
        <label class="btn sm ghost right">파일 추가<input type="file" id="dWork" accept="${WORK_ACCEPT}" multiple hidden></label></h4>
      ${row.works.length ? row.works.map((w) => `<div class="work-card ${w.use ? '' : 'off'}">
        <div class="work-head"><label class="check"><input type="checkbox" data-wuse="${w.id}" ${w.use ? 'checked' : ''}> 생성에 쓰기</label><span class="muted small">${esc(w.fileName)}</span>
          <button class="link-btn danger right" data-wdel="${w.id}">지우기</button></div>
        <textarea class="input small" data-wcard="${w.id}" rows="6">${esc(w.card)}</textarea>
      </div>`).join('') : '<p class="muted small">수행평가 보고서·발표자료를 올리면 AI가 생기부 재료로 정리해요. 표 위의 <b>작품 파일 올리기</b>로 반 전체를 한 번에 올릴 수도 있어요.</p>'}
    </section>
    <section>
      <h4>결과
        <span class="right">${row.history.length ? `<button class="btn sm ghost" id="dUndo" title="이전 생성본으로">되돌리기 (${row.history.length})</button>` : ''}
        <button class="btn sm ghost" id="dCopy" ${row.output ? '' : 'disabled'}>복사</button>
        <button class="btn sm primary" id="dGen">${row.output ? '다시 생성' : '생성'}</button></span></h4>
      ${row.status === 'error' ? `<p class="err-text">${esc(row.error)}</p>` : ''}
      ${row.note ? `<p class="note">${esc(row.note)}</p>` : ''}
      <textarea class="input out-text" id="dOut" rows="9" placeholder="생성하거나 직접 써 넣으세요">${esc(row.output)}</textarea>
      <div id="dMeter">${bytesMeter(bytes, sheet.targetBytes)}</div>
      ${row.sent ? `<details class="sent"><summary>AI로 보낸 내용 보기</summary><pre>${esc(row.sent)}</pre></details>` : ''}
    </section>
    <section id="dCheck">${checkHtml(row, issues, aiDone)}</section>`;
  bindDetail(row);
}

function checkHtml(row, issues, aiDone) {
  if (!row.output?.trim()) return '<h4>점검</h4><p class="muted small">결과가 생기면 기재요령 규칙 점검을 자동으로 합니다.</p>';
  return `<h4>점검 <span class="muted small">${aiDone ? 'AI 검토 완료' : row.ai ? 'AI 검토 뒤 고쳐짐' : '규칙 점검'}</span>
      <button class="btn sm right" id="dAi">${aiDone ? 'AI 다시 검토' : 'AI 검토'}</button></h4>
    ${issues.length ? `<div class="hl-box small">${highlight(row.output, issues)}</div>${issueList(issues, { apply: true })}`
    : `<div class="ok-box">${aiDone ? `지적할 부분이 없습니다. ${esc(row.ai.summary || '')}` : '규칙 점검 통과. 맞춤법·문맥·재료에 없는 내용은 AI 검토로 확인하세요.'}</div>`}
    ${row.ignored.length ? `<button class="link-btn" id="dUnignore">무시한 지적 ${row.ignored.length}개 다시 보기</button>` : ''}`;
}

function bindDetail(row) {
  const box = $('#detail');
  $$('[data-nav]', box).forEach((b) => b.addEventListener('click', () => {
    const i = sheet.rows.indexOf(row) + Number(b.dataset.nav);
    if (sheet.rows[i]) select(sheet.rows[i].id);
  }));
  $('#dNo', box).addEventListener('input', (e) => { row.no = e.target.value.trim(); save(); drawRow(row); });
  $('#dName', box).addEventListener('input', (e) => { row.name = e.target.value.trim(); save(); drawRow(row); });
  $('#dDel', box).addEventListener('click', async () => {
    if (!await confirmBox(`${row.no || ''} ${row.name || ''} 줄을 지울까요?`, '지우기', true)) return;
    const i = sheet.rows.indexOf(row);
    sheet.rows.splice(i, 1); checked.delete(row.id);
    selId = sheet.rows[Math.min(i, sheet.rows.length - 1)]?.id || null;
    save(); drawTable(); drawDetail();
  });
  $$('[data-mat]', box).forEach((t) => t.addEventListener('input', () => { row.mats[t.dataset.mat] = t.value; save(); drawRow(row); }));
  $$('[data-delcol]', box).forEach((b) => b.addEventListener('click', async () => {
    const c = sheet.matCols[b.dataset.delcol];
    if (!await confirmBox(`모든 학생의 "${c}" 칸을 지울까요?`, '지우기', true)) return;
    sheet.matCols.splice(b.dataset.delcol, 1);
    sheet.rows.forEach((r) => delete r.mats[c]);
    save(); drawAll();
  }));
  $('#dAddCol', box).addEventListener('click', async () => {
    const name = await modal(`<div class="modal-head"><h3>재료 칸 추가</h3></div><div class="modal-body"><div class="field"><label>칸 이름</label><input class="input" id="cName" placeholder="예: 성취수준, 진로 희망, 키워드"></div></div>
      <div class="modal-foot"><button class="btn ghost" data-close>취소</button><button class="btn primary" id="cOk">추가</button></div>`,
    (el, close) => { $('#cOk', el).addEventListener('click', () => close($('#cName', el).value.trim())); setTimeout(() => $('#cName', el).focus(), 30); });
    if (!name) return;
    if (sheet.matCols.includes(name)) return toast('같은 이름의 칸이 있어요');
    sheet.matCols.push(name); save(); drawAll();
  });
  $('#dWork', box).addEventListener('change', (e) => { openWorks([...e.target.files], row); e.target.value = ''; });
  $$('[data-wuse]', box).forEach((c) => c.addEventListener('change', () => { row.works.find((w) => w.id === c.dataset.wuse).use = c.checked; c.closest('.work-card').classList.toggle('off', !c.checked); save(); }));
  $$('[data-wcard]', box).forEach((t) => t.addEventListener('input', () => { row.works.find((w) => w.id === t.dataset.wcard).card = t.value; save(); }));
  $$('[data-wdel]', box).forEach((b) => b.addEventListener('click', () => { row.works = row.works.filter((w) => w.id !== b.dataset.wdel); save(); drawRow(row); drawDetail(); }));
  $('#dGen', box).addEventListener('click', () => runRows([row], `${row.no || ''}번 생성`));
  $('#dCopy', box).addEventListener('click', () => copyText(row.output));
  $('#dUndo', box)?.addEventListener('click', () => {
    const prev = row.history.shift();
    row.history.push(row.output); row.history = row.history.filter(Boolean).slice(0, 3);
    row.output = prev; row.ai = null; save(); drawRow(row); drawDetail();
  });
  const out = $('#dOut', box);
  let t;
  out.addEventListener('input', () => {
    row.output = out.value;
    $('#dMeter', box).innerHTML = bytesMeter(neisBytes(row.output), sheet.targetBytes);
    save(); drawRow(row);
    clearTimeout(t); t = setTimeout(() => { $('#dCheck').innerHTML = checkHtml(row, rowIssues(row), row.ai && row.ai.forText === row.output); bindCheck(row); }, 400);
  });
  bindCheck(row);
}

function bindCheck(row) {
  const sec = $('#dCheck');
  const issues = rowIssues(row);
  $('#dAi', sec)?.addEventListener('click', (e) => aiReviewRows([row], e.target));
  $$('[data-apply]', sec).forEach((b) => b.addEventListener('click', () => {
    const i = issues[b.dataset.apply];
    row.output = row.output.replace(i.found, i.suggestion).replace(/\s{2,}/g, ' ').replace(/\s+([.,])/g, '$1').trim();
    if (row.ai) { row.ai.issues = row.ai.issues.filter((x) => x !== issues[b.dataset.apply] && !(x.found === i.found && x.type === i.type)); row.ai.forText = row.output; }
    save(); drawRow(row); drawDetail();
  }));
  $$('[data-ignore]', sec).forEach((b) => b.addEventListener('click', () => {
    row.ignored.push(ignoreKey(issues[b.dataset.ignore]));
    save(); drawRow(row); drawDetail();
  }));
  $('#dUnignore', sec)?.addEventListener('click', () => { row.ignored = []; save(); drawRow(row); drawDetail(); });
}

function materialsText(row) {
  return [
    ...sheet.matCols.map((c) => (row.mats[c] ? `${c}: ${row.mats[c]}` : '')),
    ...row.works.filter((w) => w.use && w.card).map((w, i) => `작품 ${i + 1}: ${w.card}`)
  ].filter(Boolean).join('\n');
}

async function aiReviewRows(rows, btn) {
  if (btn) spinBtn(btn, true, 'AI 검토 중');
  let failed = 0;
  const queue = [...rows];
  const worker = async () => {
    while (queue.length) {
      const row = queue.shift();
      try {
        const { data } = await callAI('check', { text: row.output, area: sheet.area, materials: materialsText(row) }, [...rowNames(), row.name]);
        row.ai = { issues: data.issues, summary: data.summary, forText: row.output, at: Date.now() };
      } catch (e) { failed++; if (rows.length === 1) toast(e.message); }
      drawRow(row);
      if (row.id === selId) drawDetail();
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));
  if (btn && document.body.contains(btn)) spinBtn(btn, false);
  save();
  if (rows.length > 1) toast(failed ? `${failed}명은 검토하지 못했어요` : `${rows.length}명 AI 검토를 마쳤어요`);
}

// ───────────────────────── 파일로 저장 ─────────────────────────
const today = () => new Date().toISOString().slice(0, 10);

async function saveWorkFile() {
  await save(true);
  const head = ['번호', '이름', ...sheet.matCols, '작품 요약', '결과', '바이트', '점검'];
  const rows = sheet.rows.map((r) => {
    const is = rowIssues(r);
    return [r.no, r.name, ...sheet.matCols.map((c) => r.mats[c] || ''), r.works.map((w) => w.card).join('\n\n'),
      r.output, r.output ? neisBytes(r.output) : '', is.map((i) => `[${i.severity}] ${i.type}: ${i.found}`).join('\n')];
  });
  try {
    await writeXlsx(`새김_${sheet.name}_${today()}`, [{ name: '생기부', rows: [head, ...rows], widths: [6, 10, ...sheet.matCols.map(() => 30), 30, 60, 8, 24] }],
      { app: 'saegim', type: 'sheet', version: 2, sheet });
    toast('작업 파일을 저장했어요. 다른 컴퓨터에서 이 파일을 올리면 그대로 이어서 작업해요');
  } catch (e) { toast(e.message); }
}

async function exportResults() {
  const head = ['번호', '이름', '결과', '바이트'];
  const rows = sheet.rows.map((r) => [r.no, r.name, r.output || '', r.output ? neisBytes(r.output) : '']);
  try { await writeXlsx(`${sheet.name}_결과_${today()}`, [{ name: '결과', rows: [head, ...rows], widths: [6, 10, 80, 8] }]); } catch (e) { toast(e.message); }
}

// ───────────────────────── 작품 파일 해석 ─────────────────────────
function cardToText(c) {
  return [
    c.topic && `주제: ${c.topic}`,
    c.process && `과정: ${c.process}`,
    c.concepts && `개념·방법: ${c.concepts}`,
    c.competencies?.length && `드러난 역량: ${c.competencies.map((x) => `${x.name}(근거: ${x.evidence})`).join('; ')}`,
    c.materials?.length && `생기부 소재: ${c.materials.join(' / ')}`,
    c.verify?.length && `교사 확인 필요: ${c.verify.join(' / ')}`,
    c.cautions?.length && `기재 주의: ${c.cautions.join(' / ')}`
  ].filter(Boolean).join('\n');
}

/**
 * 작품 파일 대기열. 글을 뽑고 가린 뒤 교사가 확인하면 분석한다.
 * @param {File[]} files
 * @param {object} [forRow] 특정 학생에게 붙일 때
 */
async function openWorks(files, forRow = null) {
  if (!files.length) return;
  const items = files.map((f) => ({ id: uid(), file: f, rowId: forRow?.id || matchStudent(f.name, sheet.rows)?.id || '', status: 'reading', text: '', images: [], maskedImages: null, counts: {}, note: '', error: '', confirm: false }));
  let busy = false;

  await modal(`<div class="modal-head"><h3>작품 파일 해석</h3>
      <p class="muted small">글은 이 브라우저에서 뽑고, 학생 이름을 가린 뒤 AI로 보냅니다. 원본 파일은 저장하지 않아요.</p></div>
    <div class="modal-body" id="wBody"></div>
    <div class="modal-foot"><span class="muted small" id="wInfo"></span><button class="btn ghost" id="wClose">닫기</button><button class="btn primary" id="wGo">분석 시작</button></div>`,
  async (el, close, wrap) => {
    const body = $('#wBody', el);
    const namesFor = (it) => {
      const row = sheet.rows.find((r) => r.id === it.rowId);
      const fromFile = (it.file.name.match(/[가-힣]{2,4}/g) || []).filter((w) => sheet.rows.some((r) => r.name === w));
      return [...rowNames(), ...(row ? [row.name] : []), ...fromFile];
    };
    const remask = (it) => {
      if (!it.raw) return;
      const r = sanitize(it.raw, namesFor(it), S.prefs.extraWords || []);
      it.text = r.text; it.counts = r.counts;
    };
    const ready = (it) => it.rowId && (it.status === 'text' || (it.status === 'image' && it.maskedImages && it.confirm));
    const draw = () => {
      body.innerHTML = items.map((it) => `<div class="w-item" data-w="${it.id}">
        <div class="w-top"><b>${esc(it.file.name)}</b>
          <select class="input sm" data-wrow="${it.id}" ${forRow ? 'disabled' : ''}><option value="">학생 고르기</option>${sheet.rows.map((r, i) => `<option value="${r.id}" ${it.rowId === r.id ? 'selected' : ''}>${esc(r.no || rowNo(r, i))} ${esc(r.name)}</option>`).join('')}</select>
          <span class="w-status">${{ reading: '<span class="spin dark"></span> 읽는 중', text: '<span class="badge blue">글</span>', image: '<span class="badge orange">그림</span>', sending: '<span class="spin dark"></span> 분석 중', done: '<span class="badge green">완료</span>', error: '<span class="badge red">오류</span>' }[it.status]}</span></div>
        ${it.error ? `<p class="err-text">${esc(it.error)}</p>` : ''}
        ${it.note ? `<p class="note">${esc(it.note)}</p>` : ''}
        ${it.status === 'text' ? `<details><summary>보낼 내용 확인·고치기 <span class="muted small">${esc(maskSummary(it.counts))} · ${it.text.length.toLocaleString()}자</span></summary>
          <textarea class="input small" data-wtext="${it.id}" rows="8">${esc(it.text)}</textarea>
          <p class="muted small">친구 이름처럼 가려지지 않은 개인정보가 있으면 여기서 지워 주세요.</p></details>` : ''}
        ${it.status === 'image' ? `<div class="thumbs">${(it.maskedImages || it.images).map((src) => `<img src="${src}" alt="">`).join('')}</div>
          <div class="actions start"><button class="btn sm" data-wmask="${it.id}">${it.maskedImages ? '다시 가리기' : '이름 가리기'}</button>
          <label class="check"><input type="checkbox" data-wconfirm="${it.id}" ${it.confirm ? 'checked' : ''} ${it.maskedImages ? '' : 'disabled'}> 이름·번호 등 개인정보를 모두 가렸습니다</label></div>` : ''}
        ${it.status === 'done' ? '<p class="muted small">분석 카드를 학생 줄에 붙였어요. 오른쪽 작품 칸에서 고칠 수 있어요.</p>' : ''}
      </div>`).join('');
      const n = items.filter(ready).length;
      $('#wInfo', el).textContent = `${n}개 준비됨`;
      $('#wGo', el).disabled = busy || !n;
      $$('[data-wrow]', body).forEach((s) => s.addEventListener('change', () => { const it = items.find((x) => x.id === s.dataset.wrow); it.rowId = s.value; remask(it); draw(); }));
      $$('[data-wtext]', body).forEach((t) => t.addEventListener('input', () => { items.find((x) => x.id === t.dataset.wtext).text = t.value; }));
      $$('[data-wconfirm]', body).forEach((c) => c.addEventListener('change', () => { items.find((x) => x.id === c.dataset.wconfirm).confirm = c.checked; draw(); }));
      $$('[data-wmask]', body).forEach((b) => b.addEventListener('click', async () => {
        const it = items.find((x) => x.id === b.dataset.wmask);
        const out = await maskImages(it.images);
        if (out) { it.maskedImages = out; it.confirm = false; }
        draw();
      }));
    };
    $('#wClose', el).addEventListener('click', () => { if (!busy) close(); });
    $('#wGo', el).addEventListener('click', async () => {
      busy = true; wrap.dataset.busy = '1';
      const todo = items.filter(ready);
      const queue = [...todo];
      const worker = async () => {
        while (queue.length) {
          const it = queue.shift();
          it.status = 'sending'; draw();
          try {
            const row = sheet.rows.find((r) => r.id === it.rowId);
            const images = it.maskedImages ? await Promise.all(it.maskedImages.map((s) => toJpegPayload(s))) : [];
            const { data } = await callAI('analyze', { taskInfo: [sheet.subject && `과목: ${sheet.subject}`, sheet.standard && `성취기준: ${sheet.standard}`, sheet.taskInfo].filter(Boolean).join('\n'), area: sheet.area, text: it.maskedImages ? '' : it.text, images }, namesFor(it));
            row.works.push({ id: uid(), fileName: it.file.name, card: cardToText(data.card), use: true, at: Date.now() });
            it.status = 'done';
            drawRow(row);
            if (row.id === selId) drawDetail();
          } catch (e) { it.status = it.maskedImages ? 'image' : 'text'; it.error = e.message; }
          draw();
        }
      };
      await Promise.all([worker(), worker()]);
      busy = false; delete wrap.dataset.busy;
      await save(true);
      draw();
      const done = todo.filter((x) => x.status === 'done').length;
      toast(`${done}개 작품을 분석했어요`);
    });
    draw();
    for (const it of items) {
      try {
        const r = await extractWork(it.file);
        if (r.kind === 'text') {
          if (!r.text.trim()) throw new Error('글자를 찾지 못했어요.');
          it.raw = r.text.slice(0, 30000);
          if (r.text.length > 30000) it.note = '내용이 길어 앞 3만 자만 보냅니다.';
          it.status = 'text'; remask(it);
        } else {
          it.images = r.images.slice(0, 4); it.note = r.note || ''; it.status = 'image';
        }
      } catch (e) { it.status = 'error'; it.error = e.message; }
      draw();
    }
  }, { wide: true });
  drawTable(); drawDetail();
}

/** 그림 위에 검은 상자를 그려 이름을 가린다. 가린 그림(dataURL 배열)을 돌려준다. */
function maskImages(srcs) {
  let page = 0;
  const boxes = srcs.map(() => []);
  return modal(`<div class="modal-head"><h3>개인정보 가리기</h3><p class="muted small">이름·번호·학교명이 보이는 곳을 마우스로 끌어 검은 상자로 덮으세요. 가린 그림만 보냅니다.</p></div>
    <div class="modal-body"><div class="mask-nav"></div><div class="mask-stage"><canvas id="mc"></canvas></div></div>
    <div class="modal-foot"><button class="btn ghost" id="mUndo">마지막 상자 지우기</button><button class="btn ghost" data-close>취소</button><button class="btn primary" id="mDone">가리기 완료</button></div>`,
  (el, close) => {
    const canvas = $('#mc', el), ctx = canvas.getContext('2d');
    const imgs = srcs.map((s) => { const im = new Image(); im.src = s; return im; });
    const drawPage = () => {
      const im = imgs[page];
      if (!im.complete) { im.onload = drawPage; return; }
      canvas.width = im.naturalWidth; canvas.height = im.naturalHeight;
      ctx.drawImage(im, 0, 0);
      ctx.fillStyle = '#000';
      boxes[page].forEach((b) => ctx.fillRect(b.x, b.y, b.w, b.h));
      $('.mask-nav', el).innerHTML = srcs.length > 1 ? srcs.map((_, i) => `<button class="btn sm ${i === page ? 'primary' : 'ghost'}" data-p="${i}">${i + 1}쪽</button>`).join('') : '';
      $$('[data-p]', el).forEach((b) => b.addEventListener('click', () => { page = Number(b.dataset.p); drawPage(); }));
    };
    let start = null;
    const pos = (e) => { const r = canvas.getBoundingClientRect(); const p = e.touches ? e.touches[0] : e; return { x: (p.clientX - r.left) * canvas.width / r.width, y: (p.clientY - r.top) * canvas.height / r.height }; };
    const down = (e) => { e.preventDefault(); start = pos(e); };
    const move = (e) => {
      if (!start) return;
      const p = pos(e); drawPage();
      ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(start.x, start.y, p.x - start.x, p.y - start.y);
    };
    const up = (e) => {
      if (!start) return;
      const p = pos(e.changedTouches ? e.changedTouches[0] : e);
      const b = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      if (b.w > 4 && b.h > 4) boxes[page].push(b);
      start = null; drawPage();
    };
    canvas.addEventListener('mousedown', down); canvas.addEventListener('mousemove', move); window.addEventListener('mouseup', up, { once: false });
    canvas.addEventListener('touchstart', down, { passive: false }); canvas.addEventListener('touchmove', move); canvas.addEventListener('touchend', up);
    $('#mUndo', el).addEventListener('click', () => { boxes[page].pop(); drawPage(); });
    $('#mDone', el).addEventListener('click', () => {
      const out = imgs.map((im, i) => {
        const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
        const x = c.getContext('2d'); x.drawImage(im, 0, 0); x.fillStyle = '#000';
        boxes[i].forEach((b) => x.fillRect(b.x, b.y, b.w, b.h));
        return c.toDataURL('image/jpeg', 0.9);
      });
      window.removeEventListener('mouseup', up);
      close(out);
    });
    drawPage();
  }, { wide: true });
}
