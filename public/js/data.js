/** 화면에서 쓰는 고정 데이터 */
import { AREAS } from './guide2026.js';

// 기본 목표 바이트 = 2026 기재요령(고) 영역별 최대 글자수 × 3 (p.208)
export const GEN_TYPES = [
  { id: 'subject', label: '교과세특', full: '과목별 세부능력 및 특기사항', bytes: AREAS.subject.bytes },
  { id: 'behavior', label: '행동특성', full: '행동특성 및 종합의견', bytes: AREAS.behavior.bytes },
  { id: 'autonomy', label: '자율·자치', full: '창체 자율·자치활동', bytes: AREAS.autonomy.bytes },
  { id: 'club', label: '동아리', full: '창체 동아리활동', bytes: AREAS.club.bytes },
  { id: 'career', label: '진로', full: '창체 진로활동', bytes: AREAS.career.bytes }
];
export const TYPE_LABEL = Object.fromEntries(GEN_TYPES.map((t) => [t.id, t.label]));

export const REF_KINDS = {
  example: { label: '예시 문장', hint: '잘 쓴 생기부 문장. 문체·구성·깊이만 본받고 내용은 가져오지 않아요.' },
  guide: { label: '작성 지침', hint: '“~으로 시작하지 않기”, “성취기준 용어 살리기”처럼 AI가 지켜야 할 규칙.' },
  info: { label: '참고 내용', hint: '과목 내용, 활동 안내문, 평가 기준 같은 배경 자료.' }
};
