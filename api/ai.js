import { askClaude, describeError } from '../lib/claude.js';
import { checkPassword, readJson, send } from '../lib/http.js';
import {
  TYPES, systemPrompt, generatePrompt, shortenPrompt, expandPrompt, lengthRule, referenceBlock,
  checkSystemPrompt, CHECK_SCHEMA, ANALYZE_SYSTEM, analyzePrompt, ANALYZE_SCHEMA
} from '../lib/prompts.js';
import { neisBytes, sanitize, ruleCheck, AREAS } from '../public/js/core.js';

/**
 * POST /api/ai  { task: 'generate' | 'check' | 'analyze', ... }
 *
 * 개인정보 원칙
 *  - 이 API에는 학생 이름·번호·학년·반을 받는 필드가 없다.
 *  - 학생 이름은 브라우저에서 이미 "학생"으로 바뀌어 들어온다.
 *  - 서버도 한 번 더 연락처·이메일·주민번호·학년반번호 패턴을 가린다.
 *  - 요청 내용은 저장하거나 로그로 남기지 않는다.
 */

const clip = (v, n = 6000) => sanitize(String(v ?? '').slice(0, n)).text.trim();
const SCHOOL_LEVELS = ['초등학교', '중학교', '고등학교'];
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

function cleanOutput(s) {
  return String(s).replace(/\r?\n+/g, ' ').replace(/^["“'\s]+|["”'\s]+$/g, '').replace(/\s{2,}/g, ' ').trim();
}

/** 참고자료: 최대 20개, 모두 합쳐 3만 자까지 */
function cleanRefs(list) {
  let total = 0;
  const out = [];
  for (const r of (Array.isArray(list) ? list : []).slice(0, 20)) {
    const text = clip(r?.text, 8000);
    if (!text || total + text.length > 30000) continue;
    total += text.length;
    out.push({ kind: ['example', 'guide', 'info'].includes(r.kind) ? r.kind : 'info', title: clip(r.title, 80), text });
  }
  return out;
}

const fixPrompt = (issues) =>
  `방금 쓴 글에 기재요령 위반 표현이 있다: ${issues.map((i) => `"${i.found}"(${i.type})`).join(', ')}. ` +
  '이 내용은 생기부에 쓸 수 없으니 해당 사실을 빼거나, 기재 가능한 관찰 내용(과정, 태도, 역량)으로만 바꿔 다시 쓴다. 분량은 비슷하게 유지한다. 고쳐 쓴 본문만 출력한다.';

async function generate(b) {
  const type = TYPES[b.type] ? b.type : 'behavior';
  const max = AREAS[type]?.bytes || 4000;
  const target = Math.min(Math.max(parseInt(b.targetBytes, 10) || max, 100), 4000);
  const f = {
    type,
    targetBytes: target,
    subject: clip(b.subject, 100),
    standard: clip(b.standard, 2000),
    level: ['상', '중', '하', 'A', 'B', 'C', 'D', 'E'].includes(b.level) ? b.level : '',
    materials: (Array.isArray(b.materials) ? b.materials : []).slice(0, 12)
      .map((m) => ({ label: clip(m?.label, 40) || '기록', text: clip(m?.text, 3000) })).filter((m) => m.text),
    works: (Array.isArray(b.works) ? b.works : []).slice(0, 5).map((w) => clip(w, 2500)).filter(Boolean),
    instructions: clip(b.instructions, 2000)
  };
  if (!f.materials.length && !f.works.length) throw bad('재료 칸이나 작품 요약이 비어 있습니다.');
  const system = systemPrompt(b.schoolLevel);
  const references = referenceBlock(cleanRefs(b.references));
  const user = generatePrompt(f);
  const fast = !!b.fast;
  const { min } = lengthRule(target);
  const ask = (messages, effort) => askClaude({ system, references, messages, fast, effort });

  const messages = [{ role: 'user', content: user }];
  let { text, model } = await ask(messages);
  text = cleanOutput(text);
  const passes = [];

  // 1) 기재요령 위반(글자수 제외)이 있으면 한 번 고쳐 쓴다.
  const violations = ruleCheck(text).filter((i) => i.severity === '위반');
  if (violations.length) {
    messages.push({ role: 'assistant', content: text }, { role: 'user', content: fixPrompt(violations) });
    text = cleanOutput((await ask(messages, 'low')).text);
    passes.push('fix');
  }

  // 2) 분량: 짧으면 재료 안에서 보강, 길면 줄이기. 최대 2번.
  let bytes = neisBytes(text);
  for (let i = 0; i < 2 && (bytes < min || bytes > target); i++) {
    const action = bytes > target ? 'shorten' : 'expand';
    messages.push({ role: 'assistant', content: text });
    messages.push({ role: 'user', content: action === 'shorten' ? shortenPrompt(bytes, target) : expandPrompt(bytes, target) });
    const next = cleanOutput((await ask(messages, 'low')).text);
    const nb = neisBytes(next);
    passes.push(action);
    if (nb > target && bytes <= target && i === 1) break;
    text = next; bytes = nb;
  }
  return { text, bytes, target, min, overLimit: bytes > target, short: bytes < min, adjusted: passes, model, sent: user };
}

async function check(b) {
  const text = clip(b.text, 5000);
  if (!text) throw bad('검사할 문장을 입력해 주세요.');
  const materials = clip(b.materials, 8000);
  const meta = {
    schoolLevel: SCHOOL_LEVELS.includes(b.schoolLevel) ? b.schoolLevel : '고등학교',
    grade: /^[1-6]$/.test(String(b.grade)) ? String(b.grade) : '',
    area: AREAS[b.area]?.label || clip(b.area, 40),
    hasMaterials: !!materials
  };
  const user = (materials ? `[작성 재료]\n${materials}\n\n` : '') + `[검사할 문장]\n${text}`;
  const { json, model } = await askClaude({
    system: checkSystemPrompt(meta), messages: [{ role: 'user', content: user }], fast: !!b.fast, schema: CHECK_SCHEMA
  });
  // 원문에 실제로 없는 구간을 짚은 지적은 버린다. (비현실적인 지적 줄이기)
  const issues = (json.issues || []).filter((i) => i && i.found && text.includes(i.found))
    .map((i) => ({ ...i, severity: i.severity === '위반' ? '위반' : '확인 권장', source: 'AI' }));
  return { issues, summary: String(json.summary || ''), model };
}

const IMG_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

async function analyze(b) {
  const text = clip(b.text, 30000);
  const images = (Array.isArray(b.images) ? b.images : []).slice(0, 4)
    .filter((im) => im && IMG_TYPES.includes(im.mediaType) && typeof im.data === 'string' && im.data.length < 2_000_000 && /^[A-Za-z0-9+/=]+$/.test(im.data));
  if (!text && !images.length) throw bad('분석할 작품 내용이 없습니다.');
  const f = { taskInfo: clip(b.taskInfo, 2000), area: AREAS[b.area]?.label || '', text };
  const content = [
    ...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } })),
    { type: 'text', text: analyzePrompt(f) }
  ];
  const { json, model } = await askClaude({
    system: ANALYZE_SYSTEM, messages: [{ role: 'user', content }], fast: !!b.fast, schema: ANALYZE_SCHEMA
  });
  return { card: json, model };
}

const TASKS = { generate, check, analyze };

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST만 지원합니다.' });
  if (!checkPassword(req)) return send(res, 401, { error: '접속 비밀번호가 맞지 않습니다. 설정에서 비밀번호를 입력해 주세요.' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: '요청 형식이 올바르지 않습니다.' }); }
  const fn = TASKS[body.task];
  if (!fn) return send(res, 400, { error: '알 수 없는 작업입니다.' });
  try {
    return send(res, 200, await fn(body));
  } catch (err) {
    const { status, message } = describeError(err);
    return send(res, status, { error: message });
  }
}
