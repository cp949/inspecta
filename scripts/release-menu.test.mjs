import assert from 'node:assert/strict';
import test from 'node:test';

import { getMenuItems, getReleaseItArguments } from './release-menu.mjs';

test('release 메뉴가 필수 release 작업을 제공한다', () => {
  assert.deepEqual(getMenuItems(), [
    ['1', '빌드'],
    ['2', '전체 검증'],
    ['3', 'pack dry-run'],
    ['4', 'release-it dry-run'],
    ['5', '실제 release-it'],
    ['q', '종료'],
  ]);
});

test('release 메뉴의 dry-run과 실제 실행 인자를 구분한다', () => {
  assert.deepEqual(getReleaseItArguments('4'), ['exec', 'release-it', '--dry-run']);
  assert.deepEqual(getReleaseItArguments('5'), ['exec', 'release-it']);
  assert.equal(getReleaseItArguments('1'), null);
});
