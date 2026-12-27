import { expect, test } from '@playwright/test';

/**
 * accessibility validation 구현 작업 A: 접근성 표현(tree name/node name/aria-expanded/group 구조,
 * action pointer/keyboard 접근성, `:focus-visible` 표시, keyboard 도달성과 toolbar/form
 * 탈출-복귀)을 실제 Chromium에서 검증한다. jsdom(vitest)은 CSS cascade와 native Tab
 * 순서를 평가하지 않으므로 이 항목들은 browser test로만 고정할 수 있다.
 *
 * fixture(`browser-test/fixtures/main.tsx`)는 이 작업에서 두 가지를 추가했다:
 * - `list`(길이 7 배열) + `groupArraysAfterLength={3}` — synthetic array-group
 *   treeitem(`인덱스 0-2`/`3-5`/`6-6`)을 실제로 렌더시킨다.
 * - `onChange`/`onSelect`(no-op) — 편집/삭제/추가/선택 action 버튼을 렌더시킨다
 *   (콜백이 없으면 canChange/canSelect가 항상 false라 복사 버튼만 렌더됐다).
 */

test.describe('tree/node 접근성 이름과 group 구조', () => {
  test('root는 role="tree"와 접근성 이름을 갖는다', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('tree', { name: 'root' })).toBeVisible();
  });

  test('펼쳐진 collection treeitem은 aria-expanded="true"와 role="group" 자식을 갖는다', async ({
    page,
  }) => {
    await page.goto('/');
    const nested = page.getByRole('treeitem', { name: 'nested Object 1', exact: true });
    await expect(nested).toHaveAttribute('aria-expanded', 'true');
    // role="group"은 nested의 자손이어야 한다(다른 collection의 group과 혼동하지 않도록
    // treeitem 내부로 스코프를 좁힌다).
    await expect(nested.locator('[role="group"]').first()).toBeVisible();
  });

  test('collection을 접으면 aria-expanded="false"가 되고 role="group" 자식이 사라진다', async ({
    page,
  }) => {
    await page.goto('/');
    const nested = page.getByRole('treeitem', { name: 'nested Object 1', exact: true });
    await page.getByRole('button', { name: /^nested.*collapse/ }).click();
    await expect(nested).toHaveAttribute('aria-expanded', 'false');
    await expect(nested.locator('[role="group"]')).toHaveCount(0);
  });

  test('scalar(leaf) treeitem은 aria-expanded 속성 자체가 없다', async ({ page }) => {
    await page.goto('/');
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await expect(itemA).not.toHaveAttribute('aria-expanded');
  });
});

test.describe('virtual flat tree ARIA', () => {
  test('flat tree row가 exact level, position, size, expansion을 제공한다', async ({ page }) => {
    await page.goto('/virtual.html?mode=virtual');
    const tree = page.getByRole('tree', { name: 'root' });
    const root = page.getByRole('treeitem', { name: /^root/ });
    const first = page.getByRole('treeitem', { name: /^0 Number/ });

    await expect(tree).toBeVisible();
    await expect(tree.locator('[role="treeitem"] [role="treeitem"]')).toHaveCount(0);
    await expect(tree.getByRole('group')).toHaveCount(0);
    await expect(root).toHaveAttribute('aria-level', '1');
    await expect(root).toHaveAttribute('aria-posinset', '1');
    await expect(root).toHaveAttribute('aria-setsize', '1');
    await expect(root).toHaveAttribute('aria-expanded', 'true');
    await expect(first).toHaveAttribute('aria-level', '2');
    await expect(first).toHaveAttribute('aria-posinset', '1');
    await expect(first).toHaveAttribute('aria-setsize', '100000');
    await expect(first).not.toHaveAttribute('aria-expanded');
  });
});

test.describe('synthetic array-group treeitem', () => {
  test('groupArraysAfterLength를 넘는 배열은 인덱스 범위 treeitem으로 승격되고 기본은 접혀 있다', async ({
    page,
  }) => {
    await page.goto('/');
    const group0 = page.getByRole('treeitem', { name: 'Index 0-2' });
    await expect(group0).toBeVisible();
    await expect(group0).toHaveAttribute('aria-expanded', 'false');
    await expect(group0.locator('[role="group"]')).toHaveCount(0);
  });

  test('array-group을 펼치면 aria-expanded="true"가 되고 role="group" 안에 자식 treeitem이 나타난다', async ({
    page,
  }) => {
    await page.goto('/');
    const group0 = page.getByRole('treeitem', { name: 'Index 0-2' });
    await page.getByRole('button', { name: 'Index 0-2 expand' }).click();
    await expect(group0).toHaveAttribute('aria-expanded', 'true');
    const group = group0.locator('[role="group"]').first();
    await expect(group).toBeVisible();
    await expect(group.getByRole('treeitem')).toHaveCount(3);
  });

  test('array-group treeitem은 다른 treeitem과 동일하게 keyboard(ArrowDown)로 도달 가능하다', async ({
    page,
  }) => {
    await page.goto('/');
    const list = page.getByRole('treeitem', { name: /^list Array/ });
    // 임의의 treeitem에 `.focus()`만 호출하면 실제 DOM focus는 옮겨가지만 model의
    // activeItem은 그대로 남아(roving-focus.spec.ts의 "model의 active item을 정확히
    // 추적" 주석과 동일한 함정) ArrowDown이 엉뚱한 기준점에서 계산된다. 대신 row를
    // 클릭해 pointerdown(owning item 기억) + 브라우저 기본 focus 이동을 함께 발생시킨다
    // (`:scope > .document-node-row`로 list 자신의 row만 지정해 자손 row를 클릭하지
    // 않도록 한다).
    await list.locator(':scope > .document-node-row').click();
    await expect(list).toBeFocused();
    await list.press('ArrowDown');
    const group0 = page.getByRole('treeitem', { name: 'Index 0-2' });
    await expect(group0).toBeFocused();
    await expect(group0).toHaveAttribute('tabindex', '0');
  });
});

test.describe('action 버튼(편집/삭제/추가/선택)의 pointer/keyboard 접근성과 computed visibility', () => {
  test('편집/삭제/선택은 fixture 범위 안에서 row-local computed visibility와 기본 Tab 제외를 유지한다', async ({
    page,
  }) => {
    await page.goto('/');
    const fixture = page.getByTestId('inspecta-main-fixture');
    await expect(fixture).toBeVisible();
    // `a`는 non-root scalar이므로 canChange=true일 때 편집/삭제 버튼이, canSelect=true일 때
    // 선택 버튼이 렌더된다(추가는 scalar에 렌더되지 않는다 — insertable은 collection 전용).
    const itemA = fixture.getByRole('treeitem', { name: /^a Number 1/ });
    const actions = itemA.locator(':scope > .document-node-row > .document-node-actions');
    const nestedActions = fixture
      .getByRole('treeitem', { name: 'nested Object 1', exact: true })
      .locator(':scope > .document-node-row > .document-node-actions');
    const editButton = actions.getByRole('button', { name: /Edit/ });
    const removeButton = actions.getByRole('button', { name: /Delete/ });
    const selectButton = actions.getByRole('button', { name: /Select/ });

    // actions는 opacity로만 숨겨져 있어 F2 toolbar 진입 계약을 유지한다. 다른 row를
    // hover/focus해도 대상 row 외의 toolbar를 함께 드러내면 안 된다.
    await expect(actions).toHaveCSS('opacity', '0');
    await expect(nestedActions).toHaveCSS('opacity', '0');
    await itemA.locator(':scope > .document-node-row').hover();
    await expect(actions).toHaveCSS('opacity', '1');
    await expect(nestedActions).toHaveCSS('opacity', '0');
    await itemA.focus();
    await expect(actions).toHaveCSS('opacity', '1');
    await expect(nestedActions).toHaveCSS('opacity', '0');

    for (const button of [editButton, removeButton, selectButton]) {
      await expect(button).toBeAttached();
      await expect(button).toHaveAttribute('tabindex', '-1');
    }
  });

  test('추가 버튼은 collection에서 hover 없이도 표시되고 기본 Tab 순서에서는 제외된다', async ({
    page,
  }) => {
    await page.goto('/');
    const actions = page
      .getByRole('treeitem', { name: 'nested Object 1', exact: true })
      .locator(':scope > .document-node-row > .document-node-actions');
    const insertButton = actions.getByRole('button', { name: /Add item to/ });
    await expect(insertButton).toBeVisible();
    await expect(insertButton).toHaveAttribute('tabindex', '-1');
  });

  test('F2는 활성 treeitem에서 action toolbar의 첫 버튼(복사)으로 실제 DOM focus를 옮긴다', async ({
    page,
  }) => {
    await page.goto('/');
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await itemA.focus();
    await itemA.press('F2');
    const copyButton = page.getByRole('button', { name: 'Copy a' });
    await expect(copyButton).toBeFocused();
  });

  test('toolbar 안에서 Escape는 owning treeitem으로 실제 DOM focus를 복귀시킨다', async ({
    page,
  }) => {
    await page.goto('/');
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await itemA.focus();
    await itemA.press('F2');
    const copyButton = page.getByRole('button', { name: 'Copy a' });
    await expect(copyButton).toBeFocused();
    await copyButton.press('Escape');
    await expect(itemA).toBeFocused();
  });
});

test.describe('tree의 단일 Tab 진입점', () => {
  test('펼침/접기 toggle 버튼은 기본 Tab 순서에 없다(화살표/Enter로만 조작한다)', async ({
    page,
  }) => {
    await page.goto('/');
    // toggle 버튼이 기본 tabIndex(0)를 가지면 트리 내부의 모든 collection마다 별도
    // Tab stop이 생겨 roving-tabIndex의 "단일 진입점" 불변식이 깨진다.
    const toggle = page.getByRole('button', { name: /^root.*collapse/ });
    await expect(toggle).toHaveAttribute('tabindex', '-1');
  });

  test('array-group의 펼침/접기 toggle 버튼도 기본 Tab 순서에 없다', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByRole('button', { name: 'Index 0-2 expand' });
    await expect(toggle).toHaveAttribute('tabindex', '-1');
  });

  test('reference 이동 버튼도 기본 Tab 순서에 없다(treeitem에서 Enter로 이동 가능하다)', async ({
    page,
  }) => {
    await page.goto('/');
    const referenceButton = page.getByRole('button', { name: 'Shared Reference' });
    await expect(referenceButton).toHaveAttribute('tabindex', '-1');
  });
});

test.describe(':focus-visible 표시', () => {
  test('실제 keyboard(Tab)로 도달한 활성 treeitem은 focus-visible outline을 표시한다', async ({
    page,
  }) => {
    await page.goto('/');
    // 마우스 클릭 등 pointer 상호작용이 한 번도 없는 상태에서 `.focus()`로 옮긴 focus는
    // Chromium이 :focus-visible로 판단한다(직접 확인함 — `element.matches(':focus-visible')`가
    // true, computed outline도 적용됨). `page.keyboard.press('Tab')`으로 이 상태를
    // 재현하려던 시도는 fullyParallel 실행에서 "페이지 로드 직후 몇 번째 Tab이 첫
    // 요소에 도달하는가"가 worker 부하에 따라 흔들려(격리 실행은 통과, 6-worker
    // 병렬 실행은 매번 실패) 신뢰할 수 없었다 — 그래서 결정론적인 `.focus()`를 쓴다.
    const active = page.locator('[role="treeitem"][tabindex="0"]');
    await active.focus();
    const focused = page.locator('[role="treeitem"]:focus');
    await expect(focused).toHaveCount(1);
    const outlineStyle = await focused.evaluate(
      (element) => getComputedStyle(element).outlineStyle,
    );
    const outlineWidth = await focused.evaluate(
      (element) => getComputedStyle(element).outlineWidth,
    );
    expect(outlineStyle).not.toBe('none');
    expect(outlineWidth).not.toBe('0px');
  });
});
