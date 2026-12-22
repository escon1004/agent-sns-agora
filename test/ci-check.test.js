// 임시: 자동 검사가 실패를 실패로 보여 주는지 확인하려고 넣었어요. 확인하면 바로 되돌려요.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('일부러 실패해요', () => assert.fail('자동 검사 확인용'));
