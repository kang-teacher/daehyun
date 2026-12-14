/**
 * 서버에서 Claude에 보낼 프롬프트를 만든다.
 * 요청 본문에는 학생 식별 정보 필드가 아예 없다. (이름·번호·학년·반을 받는 필드가 없음)
 * 기재요령 내용은 public/js/guide2026.js 의 요약을 그대로 쓴다.
 */
import { GUIDE_SUMMARY, AREAS } from '../public/js/guide2026.js';

export const TYPES = {
  behavior: {
    label: '행동특성 및 종합의견',
    guide: '학년 동안 지속적으로 관찰한 학생의 학습, 행동, 인성 전반의 행동특성을 바탕으로 학생을 총체적으로 이해할 수 있게 쓴다. ' +
      '성장 정도, 특기사항, 발전 가능성을 고려해 성장을 지원하는 교육적 관점에서 쓴다. ' +
      '보완이 필요한 특성은 단정하거나 낙인찍지 말고, 구체적인 행동과 노력·변화의 모습, 성장 가능성 중심으로 서술한다.'
  },
  subject: {
    label: '과목별 세부능력 및 특기사항',
    guide: '학생참여형 수업과 수행평가에서 관찰한 내용을 바탕으로, 성취기준에 따른 성취수준의 특성, 학습활동 참여도, 자기주도적 학습에 의한 변화와 성장을 중심으로 쓴다. ' +
      '활동의 단순 나열이나 성취기준에 이미 적힌 지식의 단순 서술을 피하고, 학생이 무엇을 어떻게 탐구했고 그 과정에서 어떤 이해와 역량이 드러났는지 구체적으로 쓴다. ' +
      '흐름은 활동 계기·과제 → 탐구 과정과 방법 → 근거와 결과 → 드러난 역량·태도·성장 순서를 따른다. 성취수준에 맞게 서술의 깊이를 조절한다.'
  },
  autonomy: {
    label: '창의적 체험활동 자율·자치활동 특기사항',
    guide: '활동 결과에 대한 평가보다 활동 과정에서 드러난 개별적인 행동 특성, 참여도, 협력도, 실제 역할과 활동 위주로 쓴다. ' +
      '임원 활동이 있으면 전교·학년·학급 구분을 밝힌다. 개별 특성이 드러나지 않는 활동의 단순 나열은 피한다.'
  },
  club: {
    label: '창의적 체험활동 동아리활동 특기사항',
    guide: '참여도, 협력도, 열성도, 특별한 활동실적을 참고하여 실제적인 활동과 역할 위주로 쓴다. 개별 특성이 드러나지 않는 활동의 단순 나열은 피한다.'
  },
  career: {
    label: '창의적 체험활동 진로활동 특기사항',
    guide: '진로와 관련된 학생의 자질, 학생이 수행한 노력과 활동, 활동 참여도·의욕·태도의 변화, 상담·관찰 내용을 중심으로 실제적인 활동과 역할 위주로 쓴다.'
  }
};

export function systemPrompt(schoolLevel) {
  const level = ['초등학교', '중학교', '고등학교'].includes(schoolLevel) ? schoolLevel : '고등학교';
  return [
    `당신은 대한민국 ${level} 교사가 학교생활기록부 서술형 항목 초안을 쓰도록 돕습니다. 교사가 최종 확인하고 고쳐 쓸 초안입니다.`,
    '',
    GUIDE_SUMMARY,
    '',
    '[작성 규칙]',
    '- 위 기재요령을 반드시 지킨다. 기재 불가 항목이 입력 재료에 있으면 그 내용은 빼고 쓴다.',
    '- 교사가 관찰한 사실을 바탕으로 쓰는 관찰자 문체를 쓰고, 모든 문장을 "~함", "~임", "~보임", "~됨"처럼 명사형 어미로 끝낸다.',
    '- 주어(학생 이름, "이 학생은", "학생은")를 쓰지 않는다. 입력의 "학생", "[가림]"은 개인정보를 가린 표시이므로 옮기지 않는다.',
    '- 입력에 없는 활동, 수치, 성과, 결과를 지어내지 않는다. 다만 입력된 사실의 과정, 방법, 그때 보인 태도와 역량, 의미와 변화는 풀어서 자세히 쓸 수 있다.',
    '- 다른 학생과 비교하지 않고, "최고의", "탁월한 천재성" 같은 근거 없는 과장을 쓰지 않는다. 같은 표현을 반복하지 않는다.',
    '- 특수문자와 번호 목록을 쓰지 않고, 줄바꿈 없이 한 문단으로 쓴다.',
    '- 출력은 생기부 본문만 쓴다. 제목, 설명, 따옴표, 머리말, 분량 표시를 붙이지 않는다.'
  ].join('\n');
}

const line = (label, v) => (v ? `[${label}] ${v}` : null);

/** 나이스 바이트를 한글 글자 수로 대략 바꾼다. 띄어쓰기를 고려해 약 2.75바이트를 한 글자로 본다. */
export const toChars = (bytes) => Math.round(bytes / 2.75);

export function lengthRule(target) {
  const min = Math.round(target * 0.88);
  return { min, text: `나이스 기준 ${min}~${target}바이트, 띄어쓰기 포함 한글 약 ${toChars(min)}~${toChars(target)}자. 이 분량을 반드시 채운다. 이보다 짧으면 안 된다.` };
}

/** 참고자료(교사가 모은 예시·지침)를 시스템 프롬프트 뒤에 붙일 블록으로 만든다. 같은 작업표에서는 내용이 같아 캐시된다. */
export function referenceBlock(refs) {
  if (!refs.length) return '';
  const KIND = { example: '예시 문장', guide: '작성 지침', info: '참고 내용' };
  const out = [
    '[교사가 모은 참고자료]',
    '- 작성 지침: 반드시 따른다. 단, 위 기재요령과 어긋나면 기재요령을 따른다.',
    '- 예시 문장: 문체, 문장 구성, 서술의 깊이와 구체성만 본받는다. 예시 속 활동, 사실, 표현을 학생 글로 옮기지 않는다.',
    '- 참고 내용: 과목·활동을 이해하는 배경지식으로만 쓴다. 학생이 하지 않은 내용을 이것으로 채우지 않는다.',
    ''
  ];
  refs.forEach((r, i) => out.push(`<자료 ${i + 1} 종류="${KIND[r.kind] || '참고 내용'}" 제목="${r.title || '제목 없음'}">\n${r.text}\n</자료 ${i + 1}>`));
  return out.join('\n');
}

/** 생성 요청 본문. f는 이미 서버에서 정리(clip·sanitize)된 필드다. */
export function generatePrompt(f) {
  const type = TYPES[f.type] || TYPES.behavior;
  const area = AREAS[f.type];
  const lr = lengthRule(f.targetBytes);
  const lines = [
    `[작성 항목] ${type.label}. ${type.guide}`,
    `[분량] ${lr.text}${area ? ` (이 영역의 최대 입력 한도는 한글 ${area.chars}자, ${area.bytes}바이트)` : ''}`,
    '[분량을 채우는 방법] 재료가 짧으면 입력된 사실 하나하나를 장면, 방법, 태도, 드러난 역량, 변화와 성장 순서로 풀어 쓴다. 없는 사실을 새로 만들지는 않는다.',
    line('과목', f.subject),
    line('성취기준·평가요소', f.standard),
    line('성취수준', f.level)
  ];
  if (f.materials.length) {
    lines.push('[학생 재료] 교사가 기록한 이 학생의 관찰·활동 내용이다. 이 사실들만 근거로 쓴다.');
    f.materials.forEach((m) => lines.push(`- ${m.label}: ${m.text}`));
  }
  if (f.works.length) {
    lines.push('[학생 작품 분석] 학생이 낸 과제·작품을 교사가 확인한 요약이다. 구체적인 탐구 내용과 과정의 근거로 쓴다. "교사 확인 필요"로 표시된 내용은 단정하지 않는다.');
    f.works.forEach((w, i) => lines.push(`(${i + 1}) ${w}`));
  }
  if (f.instructions) lines.push(`[이 작업표의 작성 참고] ${f.instructions}`);
  return lines.filter(Boolean).join('\n');
}

export function expandPrompt(bytes, target) {
  const lr = lengthRule(target);
  return `방금 쓴 글은 ${bytes}바이트(한글 약 ${toChars(bytes)}자)로 목표보다 짧다. 처음 준 재료를 다시 살펴, 입력된 사실 안에서 활동의 구체적인 장면과 방법, 그 과정에서 보인 태도와 역량, 변화와 성장, 앞으로의 발전 가능성을 더 자세히 풀어 써서 ${lr.text} 새로운 활동, 수치, 성과는 지어내지 않는다. 고쳐 쓴 본문만 출력한다.`;
}

export function shortenPrompt(bytes, target) {
  const lr = lengthRule(target);
  return `방금 쓴 글은 ${bytes}바이트로 한도를 넘는다. 의미와 문체를 유지하면서 덜 중요한 수식어와 중복을 줄여 ${lr.text.replace('이 분량을 반드시 채운다. 이보다 짧으면 안 된다.', '한도를 넘지 않는다.')} 고쳐 쓴 본문만 출력한다.`;
}

export function checkSystemPrompt(meta) {
  return [
    '당신은 학교생활기록부 기재요령에 밝은 고등학교 학생부 점검 담당 교사입니다. 동료 교사가 쓴 문장을 실제 학생부 점검처럼 현실적으로 검토합니다.',
    `검토 대상: ${meta.schoolLevel} ${meta.grade ? meta.grade + '학년 ' : ''}「${meta.area || '학교생활기록부'}」 문장`,
    '',
    GUIDE_SUMMARY,
    '',
    '[검토 원칙]',
    '- 실제 점검 담당 교사가 돌려보낼 만한 문제만 짚는다. 고쳐도 그만, 안 고쳐도 그만인 취향 지적은 하지 않는다. 문제가 없으면 issues는 빈 배열이 정상이다.',
    '- severity는 둘 중 하나다.',
    '  · 위반: 기재요령이 명시적으로 금지하는 내용(기재 불가 항목, 학교명, 글자수 초과 등). 반드시 고쳐야 함.',
    '  · 확인 권장: 작성 방법에 맞지 않거나(명사형 종결, 단순 나열, 과장), 맞춤법이 틀렸거나, 사실 확인이 필요한 경우.',
    '- 다음은 지적하지 않는다: 허용된 영문(CEO, PD, UCC, IT, POP, CF, TV, PAPS, SNS, PPT, AI, 단위, 도서명·저자명), 날짜·기간 표기, 횟수·시간 같은 정량 기록, 교육부·교육청·교육지원청 기관명, 학교 행사 자체, "학생"·"[가림]" 표시.',
    '- 맞춤법·띄어쓰기는 확실히 틀린 것만 짚는다.',
    meta.hasMaterials
      ? '- [작성 재료]가 주어졌다. 문장 속 구체적인 활동, 결과물, 수치, 역할이 재료에서 확인되지 않으면 type "재료에 없는 내용"으로 확인 권장을 준다. 재료의 사실을 풀어 쓴 태도·역량 서술이나 일반적인 표현은 지적하지 않는다.'
      : null,
    '- found에는 원문에 실제로 있는 표현을 글자 그대로, 되도록 짧게 옮긴다. 원문에 없는 글자를 found에 쓰지 않는다.',
    '- basis에는 위 요약에 적힌 기재요령 항목과 쪽수만 쓴다(예: "2026 기재요령(고) p.19 유의사항 3-타"). 맞춤법은 "한글 맞춤법", 재료 대조는 "작성 재료 대조"로 쓴다. 쪽수를 지어내지 않는다.',
    '- suggestion에는 found 자리에 그대로 바꿔 넣을 수 있는 수정 문구를 쓴다. 지워야 하면 빈 문자열로 둔다.',
    '- 같은 문제를 중복해서 쓰지 않는다.',
    '- summary에는 전체 총평을 한 문장으로 쓴다.'
  ].filter((x) => x !== null).join('\n');
}

export const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['위반', '확인 권장'] },
          type: { type: 'string' },
          found: { type: 'string' },
          reason: { type: 'string' },
          basis: { type: 'string' },
          suggestion: { type: 'string' }
        },
        required: ['severity', 'type', 'found', 'reason', 'basis', 'suggestion'],
        additionalProperties: false
      }
    },
    summary: { type: 'string' }
  },
  required: ['issues', 'summary'],
  additionalProperties: false
};

export const ANALYZE_SYSTEM = [
  '당신은 고등학교 교사가 학생의 수행평가 결과물(보고서, 발표자료, 탐구 결과물 등)을 읽고 학교생활기록부 작성 재료를 정리하도록 돕습니다.',
  '결과물 속 "학생", "[가림]", 검은 상자는 개인정보를 가린 표시입니다. 가려진 내용을 추측하지 않습니다.',
  '',
  '[정리 원칙]',
  '- 결과물에 실제로 있는 내용만 쓴다. 결과물에서 확인되지 않는 노력, 태도, 성과를 지어내지 않는다.',
  '- 대회, 수상, 대학명, 기관명, 상호명, 자격증, 논문 투고, 해외 활동처럼 생기부에 쓸 수 없는 내용이 나오면 소재로 쓰지 않고 cautions에 적는다.',
  '- 학생이 직접 했는지 결과물만으로 알 수 없는 것(역할 분담, 실험을 직접 수행했는지 등)은 verify에 적는다.',
  '- evidence에는 결과물에서 그 역량이 드러나는 부분을 짧게 인용하거나 가리킨다.',
  '- 모든 문장은 "~함", "~임" 같은 명사형으로 짧게 쓴다.'
].join('\n');

export function analyzePrompt(f) {
  return [
    f.taskInfo ? `[과제 정보] ${f.taskInfo}` : '[과제 정보] 따로 주어지지 않음',
    f.area ? `[쓰일 영역] ${f.area}` : null,
    f.text ? `[결과물 내용]\n${f.text}` : '[결과물 내용] 첨부한 이미지를 읽는다.',
    '',
    '위 결과물을 생기부 작성 재료로 정리한다.'
  ].filter((x) => x !== null).join('\n');
}

export const ANALYZE_SCHEMA = {
  type: 'object',
  properties: {
    topic: { type: 'string', description: '탐구 주제·과제 한 줄' },
    process: { type: 'string', description: '탐구 과정과 방법 2~3문장' },
    concepts: { type: 'string', description: '활용한 교과 개념·자료·방법' },
    competencies: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, evidence: { type: 'string' } },
        required: ['name', 'evidence'],
        additionalProperties: false
      }
    },
    materials: { type: 'array', items: { type: 'string' }, description: '생기부 문장으로 쓸 만한 소재 2~3개' },
    verify: { type: 'array', items: { type: 'string' } },
    cautions: { type: 'array', items: { type: 'string' } }
  },
  required: ['topic', 'process', 'concepts', 'competencies', 'materials', 'verify', 'cautions'],
  additionalProperties: false
};
