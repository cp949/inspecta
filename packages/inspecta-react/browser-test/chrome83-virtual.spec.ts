import { expect, test, type Page } from '@playwright/test';

/**
 * Chrome83(Podman) floor validation smoke.
 *
 * `virtualization.spec.ts`와 의도적으로 겹치는 시나리오가 있다 — 이 파일은
 * "최신 Chromium에서 소스가 동작하는가"가 아니라 "`tsdown.config.ts`의
 * `target: 'chrome75'`로 다운레벨된 실제 `dist/index.js`가 Chrome83에서
 * 동작하는가"를 검증 대상으로 삼는다(`playwright.config.ts`의
 * `chrome83-floor` project 주석, `docs/virtualization-compatibility.md`
 * "Chrome 83 (Podman) floor validation" 절 참고). 그래서 대상 페이지가
 * `virtual-dist.html`(빌드된 dist를 직접 import하는 `virtual-dist.tsx`)로
 * 다르다. tracked plan의 요구 case 목록(initial virtual
 * render, real scroll, expansion, Arrow/Home/End/type-ahead, dynamic
 * measurement fallback, search/reference/imperative offscreen navigation,
 * single activation)을 한 파일에 모은다.
 */

const viewport = '[data-inspecta-virtual-viewport]';

interface ActualAnchorSnapshot {
  readonly label: string;
  readonly inset: number;
  readonly scrollTop: number;
  readonly targetHeight: number;
}

async function readActualAnchor(page: Page): Promise<ActualAnchorSnapshot | null> {
  return page.locator(viewport).evaluate((node) => {
    const viewportElement = node as HTMLElement;
    const viewportBox = viewportElement.getBoundingClientRect();
    const rows = Array.from(
      viewportElement.querySelectorAll<HTMLElement>('[role="treeitem"]'),
    );
    const visible = rows
      .map((row) => ({ row, box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > viewportBox.top && box.top < viewportBox.bottom)
      .sort((left, right) => left.box.top - right.box.top);
    const first = visible[0];
    const target = rows.find((row) => row.dataset.anchorGrowTarget === 'true');
    if (first === undefined || target === undefined) return null;
    return {
      label: first.row.getAttribute('aria-label') ?? '',
      inset: viewportBox.top - first.box.top,
      scrollTop: viewportElement.scrollTop,
      targetHeight: target.getBoundingClientRect().height,
    };
  });
}

async function markGrowthTarget(page: Page): Promise<string | null> {
  return page.locator(viewport).evaluate((node) => {
    const viewportBox = node.getBoundingClientRect();
    const rows = Array.from(node.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    for (const row of rows) delete row.dataset.anchorGrowTarget;
    const candidates = rows
      .map((row) => ({ row, box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom <= viewportBox.top)
      .sort((left, right) => right.box.bottom - left.box.bottom);
    const target = (candidates[1] ?? candidates[0])?.row;
    if (target === undefined) return null;
    target.dataset.anchorGrowTarget = 'true';
    return target.getAttribute('aria-label');
  });
}

test('initial virtual render: mounted treeitem 수를 64 이하로 제한한다', async ({ page }) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  await expect(page.locator(viewport)).toHaveCount(1);
  expect(await page.getByRole('treeitem').count()).toBeLessThanOrEqual(64);
});

test('real scroll: scrollTop을 옮기면 이전에 없던 row가 mount된다', async ({ page }) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  const before = await page.getByRole('treeitem').first().getAttribute('aria-label');
  await page.locator(viewport).evaluate((node) => {
    node.scrollTop = 20_000;
    node.dispatchEvent(new Event('scroll'));
  });
  await expect
    .poll(() => page.getByRole('treeitem').first().getAttribute('aria-label'))
    .not.toBe(before);
});

test('expansion: canonical object treeitem을 접었다 펼치면 자식 row가 사라졌다 나타난다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=reference');
  // 가상화 렌더링에서는 자식이 부모 treeitem의 실제 DOM 자손(`role="group"`)이
  // 아니라 flat window 안의 형제 row로 절대 위치된다(비가상 fixture를 쓰는
  // `accessibility.spec.ts`와 다른 DOM 모양) — 그래서 자식 존재 여부는
  // `role="group"`이 아니라 자식 key("marker")의 treeitem 자체로 확인한다.
  const canonical = page.getByRole('treeitem', { name: /^canonical/ });
  const child = page.getByRole('treeitem', { name: /^marker/ });
  // 기본값은 펼쳐진 상태다(depth가 얕아 기본 collapse 대상이 아님) — 먼저
  // 접어서 aria-expanded/자식 row 소멸이 collapse를 실제로 반영하는지
  // 확인한 뒤, 다시 펼쳐 재확장도 함께 검증한다.
  await expect(canonical).toHaveAttribute('aria-expanded', 'true');
  await expect(child).toBeVisible();
  await page.getByRole('button', { name: /^canonical.*collapse/ }).click();
  await expect(canonical).toHaveAttribute('aria-expanded', 'false');
  await expect(child).toHaveCount(0);
  await page.getByRole('button', { name: /^canonical.*expand/ }).click();
  await expect(canonical).toHaveAttribute('aria-expanded', 'true');
  await expect(child).toBeVisible();
});

test('Arrow 키보드 탐색: ArrowDown으로 root에서 첫 자식까지 focus가 이동한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  const root = page.getByRole('treeitem', { name: /^root/ });
  await root.focus();
  await root.press('ArrowDown');
  const first = page.getByRole('treeitem', { name: /^0 Number/ });
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('tabindex', '0');
});

test('Home 키보드 탐색: offscreen 이동 뒤 Home을 누르면 root로 복귀한다', async ({ page }) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  await page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.navigateTo(90_000));
  const target = page.getByRole('treeitem', { name: /^90000/ });
  await expect(target).toBeFocused();
  await target.press('Home');
  await expect(page.getByRole('treeitem', { name: /^root/ })).toBeFocused();
});

test('End 키보드 탐색: End를 누르면 offscreen 마지막 항목(99999)으로 이동한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  const root = page.getByRole('treeitem', { name: /^root/ });
  await root.focus();
  await root.press('End');
  await expect
    .poll(() => page.locator(viewport).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect(page.getByRole('treeitem', { name: /^99999/ })).toBeFocused();
});

test('type-ahead 키보드 탐색: 서로 다른 문자를 연속 입력하면 buffer가 누적된다', async ({
  page,
}) => {
  // 동일 문자를 반복 입력하면(예: "9"×5) 흔한 listbox 관례대로 그 문자로
  // 시작하는 다음 항목을 순환한다(9→90→91→92→93, 직접 확인함) — 이는
  // "누적 buffer 검색"과는 다른 별도 동작이라 이 case의 목적(다중 문자
  // buffer 누적)에 맞지 않는다. 서로 다른 두 문자("8","1")를 연속 입력해
  // buffer 누적으로 "81"에 정확히 도달하는지 확인한다.
  await page.goto('/virtual-dist.html?mode=virtual');
  const root = page.getByRole('treeitem', { name: /^root/ });
  await root.focus();
  await page.keyboard.press('8');
  await page.keyboard.press('1');
  await expect(page.getByRole('treeitem', { name: /^81 Number/ })).toBeFocused();
});

test('dynamic measurement fallback: ResizeObserver 측정 후에도 actual anchor를 보존한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=anchor');
  const virtualViewport = page.locator(viewport);
  await expect(virtualViewport).toHaveCount(1);
  await virtualViewport.evaluate((node) => {
    node.scrollTop = 1_200;
    node.dispatchEvent(new Event('scroll'));
  });
  await expect.poll(() => markGrowthTarget(page)).not.toBeNull();
  await expect
    .poll(async () => (await readActualAnchor(page))?.targetHeight ?? 0)
    .toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const first = await readActualAnchor(page);
      await page.waitForTimeout(50);
      const second = await readActualAnchor(page);
      return (
        first !== null &&
        second !== null &&
        first.label === second.label &&
        Math.abs(first.inset - second.inset) < 1 &&
        Math.abs(first.scrollTop - second.scrollTop) < 1 &&
        Math.abs(first.targetHeight - second.targetHeight) < 1
      );
    })
    .toBe(true);
  const before = await readActualAnchor(page);
  if (before === null) throw new Error('measurement 전 actual anchor를 찾지 못했다.');

  await page.getByRole('button', { name: 'Grow anchor row' }).click();

  await expect
    .poll(async () => (await readActualAnchor(page))?.targetHeight ?? 0)
    .toBeGreaterThan(before.targetHeight + 80);
  // targetHeight가 커진 시점(ResizeObserver가 growth를 감지한 시점)과 이에 대한
  // scrollCorrection이 실제 scrollTop에 반영되는 시점 사이에는 프레임 레이스가
  // 있다 — growth 감지 즉시 anchor를 읽으면 아직 보정 전인 중간 상태(anchor가
  // 실제로 밀린 것처럼 보이는 상태)를 관측할 수 있다. scrollTop 보정량이 실제
  // growth 높이 증가량과 같아질 때까지(옆 virtualization.spec.ts의 동일 테스트와
  // 같은 방식) 기다려야 correction까지 반영된 안정 상태를 읽는다.
  await expect
    .poll(async () => {
      const measured = await readActualAnchor(page);
      if (measured === null) return Number.POSITIVE_INFINITY;
      const measuredHeightDelta = measured.targetHeight - before.targetHeight;
      const measuredScrollDelta = measured.scrollTop - before.scrollTop;
      return Math.abs(measuredScrollDelta - measuredHeightDelta);
    })
    .toBeLessThan(1);
  const after = await readActualAnchor(page);
  if (after === null) throw new Error('measurement 후 actual anchor를 찾지 못했다.');
  expect(after.label).toBe(before.label);
  expect(Math.abs(after.inset - before.inset)).toBeLessThan(1);
});

test('search 경로의 offscreen navigation: 검색으로 90000에 focus와 selection 1회를 전달한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=search');
  await page.getByRole('button', { name: 'Search to 90000' }).click();
  await expect(page.getByRole('treeitem', { name: /^90000/ })).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(1);
});

test('reference 경로의 offscreen navigation: canonical target으로 scroll한 뒤 focus한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=reference');
  await page.getByRole('button', { name: 'Reference navigation' }).click();
  await expect(page.getByRole('treeitem', { name: /^canonical Object/ })).toBeFocused();
});

test('imperative 경로의 offscreen navigation: expandAndFocusPath로 90000에 focus·select를 전달한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  await page.getByRole('button', { name: 'Navigate to 90000' }).click();
  await expect(page.getByRole('treeitem', { name: /^90000/ })).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(1);
});

test('single activation: virtualized flat tree는 tabIndex=0인 row를 하나만 유지한다', async ({
  page,
}) => {
  await page.goto('/virtual-dist.html?mode=virtual');
  const tree = page.getByRole('tree', { name: 'root' });
  const root = page.getByRole('treeitem', { name: /^root/ });
  await root.focus();
  await root.press('ArrowDown');
  await expect(tree.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
  const first = page.getByRole('treeitem', { name: /^0 Number/ });
  await first.press(' ');
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(1);
  await expect(tree.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
});
