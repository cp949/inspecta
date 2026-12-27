import { expect, test } from '@playwright/test';

/**
 * 구현 작업 C: roving-focus adapter의 keyboard 네비게이션을 실제 브라우저에서
 * 고정한다. jsdom(vitest)은 실제 tab 순서/포커스 이동을 완전히 재현하지 않으므로,
 * 작업 A가 만든 Vite dev server harness(`playwright.config.ts`, `browser-test/fixtures`)를
 * 재사용해 Chromium에서 tabindex 속성과 `document.activeElement`를 직접 확인한다.
 *
 * fixture(`browser-test/fixtures/main.tsx`)는 `{ a: 1, nested: { b: 2 } }`를 렌더링한다
 * (기본 `name="root"`, 기본 `collapsed=false`이므로 nested도 펼쳐져 있다).
 */

test.describe('roving tabIndex 키보드 네비게이션', () => {
  test('ArrowDown으로 자식(및 손자) treeitem까지 실제 DOM focus가 이동하고 tabIndex가 0/-1로 갈린다', async ({
    page,
  }) => {
    await page.goto('/');

    // model.register()는 "activeNode가 없으면 지금 등록되는 item을 active로 삼는다"는
    // 규칙을 갖는데, React effect는 자식 mount effect가 부모보다 먼저 실행되므로 초기
    // active item은 root가 아니라 첫 leaf(a)일 수 있다(model 문서에 명시된 동작). 현재
    // tabIndex=0인 treeitem을 찾아 focus한 뒤 Home으로 root까지 이동해 시작점을
    // 정규화한다(부수적으로 Home 동작도 검증한다).
    const initiallyActive = page.locator('[role="treeitem"][tabindex="0"]');
    await initiallyActive.focus();
    await initiallyActive.press('Home');

    const root = page.getByRole('treeitem', { name: /^root/ });
    await expect(root).toHaveAttribute('tabindex', '0');
    await expect(root).toBeFocused();

    // root -> a
    await root.press('ArrowDown');
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await expect(itemA).toBeFocused();
    await expect(itemA).toHaveAttribute('tabindex', '0');
    await expect(root).toHaveAttribute('tabindex', '-1');

    // a -> nested
    await itemA.press('ArrowDown');
    const itemNested = page.getByRole('treeitem', { name: 'nested Object 1', exact: true });
    await expect(itemNested).toBeFocused();
    await expect(itemNested).toHaveAttribute('tabindex', '0');
    await expect(itemA).toHaveAttribute('tabindex', '-1');

    // nested -> nested.b (손자 treeitem까지 keyboard로 도달)
    await itemNested.press('ArrowDown');
    const itemB = page.getByRole('treeitem', { name: /^b Number 2/ });
    await expect(itemB).toBeFocused();
    await expect(itemB).toHaveAttribute('tabindex', '0');
    await expect(itemNested).toHaveAttribute('tabindex', '-1');

    // 손자에서 ArrowLeft는 부모로 복귀하고, 부모에서 ArrowLeft는 접기만 하며 부모
    // focus를 유지한다. collapse가 unmount한 자식으로 focus를 남기면 안 된다.
    await itemB.press('ArrowLeft');
    await expect(itemNested).toBeFocused();
    await itemNested.press('ArrowLeft');
    await expect(itemNested).toHaveAttribute('aria-expanded', 'false');
    await expect(itemNested).toBeFocused();
    await expect(itemB).toHaveCount(0);

    // Home으로 root까지 한번에 복귀 — tree의 단일 Tab 진입점(tabIndex=0)이 root로 되돌아온다.
    await itemNested.press('Home');
    await expect(root).toBeFocused();
    await expect(root).toHaveAttribute('tabindex', '0');
    await expect(itemNested).toHaveAttribute('tabindex', '-1');
  });

  test('nested control(복사 버튼)에서 발생한 keydown은 tree 이동으로 처리되지 않는다', async ({
    page,
  }) => {
    await page.goto('/');

    const copyButton = page.getByRole('button', { name: 'Copy root' });
    await copyButton.focus();
    await expect(copyButton).toBeFocused();

    // 버튼 자신에서 발생한 ArrowDown은 event.target !== event.currentTarget이므로
    // treeitem의 keydown 핸들러가 무시해야 한다 — focus가 tree로 옮겨가지 않는다.
    await copyButton.press('ArrowDown');
    await expect(copyButton).toBeFocused();
  });
});
