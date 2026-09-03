import { expect, test, type Page } from '@playwright/test';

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

test('initial DOM을 제한하고 offscreen target을 scroll과 mount 뒤 focus·activation한다', async ({ page }) => {
  await page.goto('/virtual.html?mode=virtual');
  await expect(page.locator(viewport)).toHaveCount(1);
  expect(await page.getByRole('treeitem').count()).toBeLessThanOrEqual(64);

  await page.getByRole('button', { name: 'Navigate to 90000' }).click();

  await expect
    .poll(() => page.locator(viewport).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect(page.getByRole('treeitem', { name: /^90000/ })).toHaveCount(1);
  await expect(page.getByRole('treeitem', { name: /^90000/ })).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.focusCount))
    .toBe(1);
});

test('flat virtual tree는 roving active row를 하나만 유지하고 keyboard activation을 한 번 전달한다', async ({ page }) => {
  await page.goto('/virtual.html?mode=virtual');
  const tree = page.getByRole('tree', { name: 'root' });
  const root = page.getByRole('treeitem', { name: /^root/ });
  await root.focus();

  await root.press('ArrowDown');

  const first = page.getByRole('treeitem', { name: /^0 Number/ });
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('tabindex', '0');
  await expect(tree.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
  await first.press(' ');
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(1);
});

test('검색 path도 같은 offscreen delivery로 정확히 한 번 선택한다', async ({ page }) => {
  await page.goto('/virtual.html?mode=search');
  await expect(page.locator(viewport)).toHaveCount(1);

  await page.getByRole('button', { name: 'Search to 90000' }).click();

  await expect
    .poll(() => page.locator(viewport).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect(page.getByRole('treeitem', { name: /^90000/ })).toBeFocused();
  await expect(
    page.getByRole('tree', { name: 'root' }).locator('[role="treeitem"][tabindex="0"]'),
  ).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.focusCount))
    .toBe(1);
});

test('offscreen reference는 canonical target으로 scroll한 뒤 focus한다', async ({ page }) => {
  await page.goto('/virtual.html?mode=reference');
  await expect(page.locator(viewport)).toHaveCount(1);

  await page.getByRole('button', { name: 'Reference navigation' }).click();

  await expect
    .poll(() => page.locator(viewport).evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  await expect(page.getByRole('treeitem', { name: /^canonical Object/ })).toBeFocused();
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(0);
});

test('focus exit은 이전 delivery를 폐기하고 viewer 재진입도 되살리지 않는다', async ({ page }) => {
  await page.goto('/virtual.html?mode=virtual');
  await page.getByRole('treeitem', { name: /^root/ }).focus();

  await page.evaluate(() => {
    window.__INSPECTA_VIRTUAL_TEST__.navigateTo(90_000);
    document.getElementById('outside-focus')?.focus();
  });

  const target = page.getByRole('treeitem', { name: /^90000/ });
  await expect(target).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Outside focus' })).toBeFocused();
  await target.getByRole('button', { name: /^Copy 90000/ }).focus();
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.focusCount))
    .toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.__INSPECTA_VIRTUAL_TEST__.selectionCount))
    .toBe(0);
});

test('omitted와 false는 같은 non-virtual DOM을 유지한다', async ({ page }) => {
  await page.goto('/virtual.html?mode=omitted');
  const omitted = await page.locator('#root').innerHTML();
  await expect(page.locator(viewport)).toHaveCount(0);
  await page.goto('/virtual.html?mode=false');
  await expect(page.locator(viewport)).toHaveCount(0);
  expect(await page.locator('#root').innerHTML()).toBe(omitted);
});

test('측정된 short rows는 빈틈 없이 visible viewport를 덮는다', async ({ page }) => {
  await page.goto('/virtual.html?mode=short');
  for (const scrollTop of [0, 8_000]) {
    await page.locator(viewport).evaluate((node, value) => {
      node.scrollTop = value;
      node.dispatchEvent(new Event('scroll'));
    }, scrollTop);
    await expect
      .poll(() =>
        page.locator(viewport).evaluate((node) => {
          const viewportBox = node.getBoundingClientRect();
          const boxes = Array.from(node.querySelectorAll<HTMLElement>('[role="treeitem"]'))
            .map((row) => row.getBoundingClientRect())
            .sort((left, right) => left.y - right.y);
          if (boxes.length === 0) return false;
          // [role="tree"]는 상하 8px padding(src/styles.css)을 갖는 디자인 여백이다 —
          // no-gap 계약(ADR-004 L273)은 "짧은 row 사이에 빈틈이 없어야 한다"는 것이지
          // 이 여백을 없애라는 게 아니다. scrollTop=0에서만 이 padding이 viewport 상단에
          // 걸쳐 보이고, 스크롤이 진행되면 padding도 함께 스크롤되어 사라진다 — 그래서
          // "콘텐츠가 시작될 수 있는 최상단"을 viewport top과 tree의 padding 적용
          // top 중 더 아래쪽 값으로 잡는다(스크롤 중엔 tree top이 viewport 위로 멀리
          // 밀려나 있으므로 자연히 viewport top이 채택된다).
          const tree = node.querySelector('[role="tree"]');
          const treeBox = tree?.getBoundingClientRect();
          const treePaddingTop =
            tree === null ? 0 : Number.parseFloat(getComputedStyle(tree).paddingTop);
          const contentTop = Math.max(
            viewportBox.y,
            (treeBox?.y ?? viewportBox.y) + treePaddingTop,
          );
          const viewportBottom = viewportBox.y + viewportBox.height;
          let coveredBottom = boxes[0]!.y + boxes[0]!.height;
          if (boxes[0]!.y > contentTop) return false;
          for (const box of boxes.slice(1)) {
            if (box.y > coveredBottom) return false;
            coveredBottom = Math.max(coveredBottom, box.y + box.height);
          }
          return coveredBottom >= viewportBottom;
        }),
      )
      .toBe(true);
  }
});

test('ResizeObserver 측정은 native anchoring과 중복 없이 actual viewport anchor를 보존한다', async ({ page }) => {
  await page.goto('/virtual.html?mode=anchor');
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
  const heightDelta = after.targetHeight - before.targetHeight;
  const scrollDelta = after.scrollTop - before.scrollTop;
  expect(Math.abs(scrollDelta - heightDelta)).toBeLessThan(1);
  expect(after.label).toBe(before.label);
  expect(Math.abs(after.inset - before.inset)).toBeLessThan(1);
  expect(
    await virtualViewport.evaluate((node) => getComputedStyle(node).overflowAnchor),
  ).toBe('none');
});
