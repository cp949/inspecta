import { expect, test } from '@playwright/test';

/**
 * follow-up implementation 완료 조건: "reference 이동 후 실제 DOM focus를 검증하는 browser test가 최소 1건
 * 추가돼 있다"(implementation Minor-1 커버리지 확장). 구현 작업 A가 이 fixture 확장과 browser test
 * 추가를 이 작업(B)에 명시적으로 인계했다 — click 트리거(작업 A의 기존 로직)와 Enter
 * 트리거(이 작업이 새로 추가한 activation 분기)를 한 fixture 확장으로 함께 커버한다.
 *
 * fixture(`browser-test/fixtures/main.tsx`)는 이제 `{ a, nested }`에 더해
 * `wrapper: { reference: target }, branch: { holder: { target } } }`를 렌더링한다.
 * 얕은 occurrence(`wrapper.reference`)가 canonical, 깊은 occurrence
 * (`branch.holder.target`)가 "Shared Reference" 포인터다. canonical의 부모(`wrapper`)를
 * 접어 canonical 자신을 unmount시켜야 reference 이동이 pendingFocus(조상 강제 펼침 +
 * 지연 focus) 경로를 타게 된다 — `test/roving-focus.test.tsx`의 jsdom 테스트와 동일한 설계다.
 */

test.describe('reference 이동 후 실제 DOM focus(click과 Enter 두 경로)', () => {
  test('reference 버튼을 클릭하면 접힌 canonical 조상을 펼치고 target으로 실제 DOM focus를 옮긴다', async ({
    page,
  }) => {
    await page.goto('/');

    await page.getByRole('button', { name: /^wrapper.*collapse/ }).click();
    await expect(page.getByRole('treeitem', { name: /^reference/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Shared Reference' }).click();

    const targetItem = page.getByRole('treeitem', { name: /^reference/ });
    await expect(targetItem).toBeFocused();
    await expect(targetItem).toHaveAttribute('tabindex', '0');
  });

  test('reference treeitem에서 Enter를 누르면(activation이 아니라) target으로 실제 DOM focus를 옮긴다', async ({
    page,
  }) => {
    await page.goto('/');

    await page.getByRole('button', { name: /^wrapper.*collapse/ }).click();
    await expect(page.getByRole('treeitem', { name: /^reference/ })).toHaveCount(0);

    // reference 버튼이 아니라 treeitem 자신에 focus한 뒤 Enter를 눌러야 구현 작업 B가
    // 추가한 activation 분기(handleTreeItemKeyDown의 Enter case)가 실행된다.
    const pointerItem = page.getByRole('treeitem', { name: /^target Shared Reference/ });
    await pointerItem.focus();
    await expect(pointerItem).toBeFocused();
    await pointerItem.press('Enter');

    const targetItem = page.getByRole('treeitem', { name: /^reference/ });
    await expect(targetItem).toBeFocused();
    await expect(targetItem).toHaveAttribute('tabindex', '0');
    await expect(pointerItem).toHaveAttribute('tabindex', '-1');
  });
});
