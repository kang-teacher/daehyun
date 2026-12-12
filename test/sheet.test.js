import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRowInput, maskDeep } from '../public/js/ui.js';
import { matchStudent, parseDelimited } from '../public/js/files.js';

test('행 번호 입력: 작년 시트와 같은 "2,4~6,9" 형식', () => {
  assert.deepEqual(parseRowInput('2, 4~6,9'), [2, 4, 5, 6, 9]);
  assert.deepEqual(parseRowInput('3-5,3'), [3, 4, 5]);
  assert.deepEqual(parseRowInput('abc'), []);
});

test('파일 이름으로 학생 찾기', () => {
  const rows = [{ no: '1', name: '김민준' }, { no: '5', name: '이서연' }, { no: '12', name: '박지호' }];
  assert.equal(matchStudent('05_이서연_보고서.pdf', rows).name, '이서연');
  assert.equal(matchStudent('20312 탐구.pdf', rows).name, '박지호');
  assert.equal(matchStudent('보고서.pdf', rows), null);
});

test('붙여넣기(탭 구분) 읽기', () => {
  assert.deepEqual(parseDelimited('번호\t이름\n1\t"김, 민준"\n'), [['번호', '이름'], ['1', '김, 민준']]);
  assert.deepEqual(parseDelimited('a,b\n1,"x, y"'), [['a', 'b'], ['1', 'x, y']]);
});

test('AI로 보내는 모든 글에서 명단 이름을 가린다 (그림 데이터는 건드리지 않음)', () => {
  const { body, counts } = maskDeep({ materials: [{ label: '관찰', text: '민준이가 발표함' }], images: [{ data: '김민준' }] }, ['김민준'], []);
  assert.equal(body.materials[0].text, '학생이 발표함');
  assert.equal(body.images[0].data, '김민준');
  assert.equal(counts.이름, 1);
});
