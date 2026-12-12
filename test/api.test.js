import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.MOCK_AI = '1';
const { default: handler } = await import('../api/ai.js');

function call(body) {
  return new Promise((resolve) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(s) { resolve({ status: this.statusCode, data: JSON.parse(s) }); } };
    handler({ method: 'POST', headers: {}, body }, res);
  });
}

test('생성: 재료가 없으면 거절', async () => {
  const r = await call({ task: 'generate', type: 'subject', materials: [] });
  assert.equal(r.status, 400);
});

test('생성: 기재요령 위반이 나오면 한 번 고쳐 쓰고, 분량을 맞춘다', async () => {
  const r = await call({ task: 'generate', type: 'subject', targetBytes: 1500, materials: [{ label: '관찰', text: '교내 대회 준비 과정' }], references: [{ kind: 'example', title: '예시', text: '토론 수업에서 근거를 보강함.' }] });
  assert.equal(r.status, 200);
  assert.ok(r.data.adjusted.includes('fix'));
  assert.ok(!r.data.text.includes('수상'));
  assert.ok(r.data.bytes <= 1500);
});

test('검토: 원문에 없는 구간을 짚은 지적은 버린다', async () => {
  const r = await call({ task: 'check', text: '그래프로 정리함.', area: 'subject', materials: '설문 조사' });
  assert.equal(r.status, 200);
  assert.ok(r.data.issues.every((i) => '그래프로 정리함.'.includes(i.found)));
  assert.equal(r.data.issues[0].type, '재료에 없는 내용');
});

test('작품 분석: 내용이 없으면 거절, 있으면 카드', async () => {
  assert.equal((await call({ task: 'analyze', text: '' })).status, 400);
  const r = await call({ task: 'analyze', text: '보고서 내용', taskInfo: '탐구 보고서' });
  assert.equal(r.status, 200);
  assert.ok(r.data.card.topic);
});
