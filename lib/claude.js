import Anthropic from '@anthropic-ai/sdk';

/**
 * Claude 호출 래퍼. API 키는 서버 환경변수 ANTHROPIC_API_KEY에서만 읽는다.
 * 브라우저는 키를 볼 수 없다.
 */

let client;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) {
    const e = new Error('서버에 ANTHROPIC_API_KEY가 설정되지 않았습니다. Vercel 프로젝트 설정 > Environment Variables에서 추가하세요.');
    e.status = 500;
    throw e;
  }
  if (!client) client = new Anthropic();
  return client;
}

export function pickModel(fast) {
  return fast
    ? (process.env.FAST_MODEL || 'claude-haiku-5-5').trim()
    : (process.env.MODEL || 'claude-opus-5-5').trim();
}

/**
 * @param {object} o
 * @param {string} o.system
 * @param {string} [o.references] 교사 참고자료 (시스템 프롬프트 뒤에 캐시 블록으로 붙는다)
 * @param {Array} o.messages
 * @param {boolean} [o.fast] 빠른 모드
 * @param {object} [o.schema] JSON 스키마를 주면 구조화 출력으로 받아 파싱해 돌려준다
 * @returns {Promise<{text?: string, json?: any, model: string}>}
 */
export async function askClaude({ system, references = '', messages, fast = false, schema = null, effort: effortOverride = null }) {
  if (process.env.MOCK_AI === '1') return mock({ messages, schema });

  const c = getClient();
  const model = pickModel(fast);
  const effort = (effortOverride || (fast ? process.env.FAST_EFFORT || 'low' : process.env.EFFORT || 'medium')).trim();
  const params = {
    model,
    max_tokens: 16000,
    // 참고자료는 같은 작업표의 여러 학생에게 똑같이 들어가므로 캐시해 비용과 시간을 줄인다.
    system: references
      ? [{ type: 'text', text: system }, { type: 'text', text: references, cache_control: { type: 'ephemeral' } }]
      : system,
    messages,
    output_config: { effort }
  };
  if (schema) params.output_config.format = { type: 'json_schema', schema };

  let res;
  // 안전 분류기가 거절하면 서버에서 다른 모델로 자동 재시도한다(지원 모델만).
  if (/^claude-(opus-5|fable-5|sonnet-5-5)/.test(model)) {
    res = await c.beta.messages.create({
      ...params,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default'
    });
  } else {
    res = await c.messages.create(params);
  }

  if (res.stop_reason === 'refusal') {
    const e = new Error('AI가 이 요청에 응답하지 않았습니다. 입력 내용을 바꿔 다시 시도해 주세요.');
    e.status = 422;
    throw e;
  }
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) {
    const e = new Error('빈 응답을 받았습니다. 다시 시도해 주세요.');
    e.status = 502;
    throw e;
  }
  if (schema) {
    try {
      return { json: JSON.parse(text), model: res.model };
    } catch {
      const e = new Error('AI 응답을 해석하지 못했습니다. 다시 시도해 주세요.');
      e.status = 502;
      throw e;
    }
  }
  return { text, model: res.model };
}

/** Anthropic SDK 오류를 사용자에게 보여 줄 한국어 메시지로 바꾼다. */
export function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return { status: 500, message: '서버의 Claude API 키가 올바르지 않습니다.' };
  if (err instanceof Anthropic.PermissionDeniedError) return { status: 500, message: 'API 키에 이 모델을 쓸 권한이 없습니다.' };
  if (err instanceof Anthropic.RateLimitError) return { status: 429, message: '요청이 많아 잠시 막혔습니다. 잠시 후 다시 시도해 주세요.' };
  if (err instanceof Anthropic.BadRequestError) return { status: 400, message: 'AI 요청 형식 오류: ' + err.message };
  if (err instanceof Anthropic.APIError) return { status: 502, message: `Claude API 오류 (${err.status ?? '연결'}): 잠시 후 다시 시도해 주세요.` };
  return { status: err.status || 500, message: err.message || '알 수 없는 오류가 발생했습니다.' };
}

// ───────── 개발용 가짜 응답 (MOCK_AI=1) ─────────
const MOCK_BASE = '모둠 활동에서 친구의 의견을 끝까지 경청하고 핵심을 정리하여 모둠의 결론을 이끌어 내는 등 배려심과 책임감이 돋보임. 발표에 대한 부담을 느끼면서도 짧은 발표를 차근차근 준비하며 자신감을 키워 가는 모습이 보임.';
const MOCK_MORE = ' 맡은 자료 조사를 끝까지 책임지고 정리하여 모둠원들이 이해하기 쉽도록 핵심 내용을 표로 나누어 공유함. 의견이 엇갈릴 때에는 각자의 근거를 차분히 묻고 공통점을 찾아 정리하는 태도를 보임.';
function mock({ messages, schema }) {
  const lastContent = messages[messages.length - 1].content;
  const last = Array.isArray(lastContent) ? lastContent.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : String(lastContent);
  if (schema && schema.properties.competencies) {
    return {
      model: 'mock',
      json: {
        topic: '(가짜 응답) 지역 하천의 수질 변화 탐구',
        process: '하천 세 지점에서 물을 채취해 pH와 탁도를 측정함. 측정값을 표와 그래프로 정리하고 강수량 자료와 비교함.',
        concepts: '산과 염기, 그래프 해석, 변인 통제',
        competencies: [{ name: '자료 해석력', evidence: '강수량과 탁도의 관계를 그래프로 비교한 부분' }],
        materials: ['측정 지점을 바꿔 가며 변인을 통제한 과정', '그래프로 강수량과 탁도의 관계를 해석한 점'],
        verify: ['모둠 과제라면 학생이 맡은 역할'],
        cautions: []
      }
    };
  }
  if (schema && schema.properties.issues) {
    const text = last.split('[검사할 문장]').pop().trim();
    const issues = [];
    if (text.includes('할수')) issues.push({ severity: '확인 권장', type: '맞춤법·띄어쓰기', found: '할수', reason: '의존 명사 "수"는 띄어 씁니다.', basis: '한글 맞춤법', suggestion: '할 수' });
    if (text.includes('그래프') && last.includes('[작성 재료]') && !last.split('[작성 재료]')[1].split('[검사할 문장]')[0].includes('그래프')) {
      issues.push({ severity: '확인 권장', type: '재료에 없는 내용', found: '그래프', reason: '작성 재료에서 그래프 활동이 확인되지 않습니다.', basis: '작성 재료 대조', suggestion: '' });
    }
    return { model: 'mock', json: { issues, summary: issues.length ? '(가짜 응답) 확인할 부분이 있습니다.' : '(가짜 응답) 지적할 부분이 없습니다.' } };
  }
  if (last.includes('기재요령 위반')) return { model: 'mock', text: MOCK_BASE + MOCK_MORE };
  if (last.includes('목표보다 짧다')) {
    const m = last.match(/(\d+)~(\d+)바이트/);
    let t = MOCK_BASE;
    while (m && Buffer.byteLength(t) < Number(m[1])) t += MOCK_MORE;
    return { model: 'mock', text: t };
  }
  if (last.includes('한도를 넘는다')) return { model: 'mock', text: MOCK_BASE };
  if (last.includes('[작성 항목]')) return { model: 'mock', text: last.includes('대회') ? MOCK_BASE + ' 교내 경시대회에서 금상을 수상함.' : MOCK_BASE };
  return { model: 'mock', text: '(개발용 가짜 응답)' };
}
