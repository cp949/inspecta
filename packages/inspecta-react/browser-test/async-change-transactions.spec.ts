import { expect, test, type Page } from '@playwright/test';

type CollapseMode = 'none' | 'all' | 'depth' | 'shouldCollapse';

declare global {
  interface Window {
    __acceptChange?: () => void;
    __rejectChange?: (message?: string) => void;
    __failChange?: (cause?: unknown) => void;
    __publishExpectedEcho?: () => void;
    __replaceExternally?: () => void;
    __restoreInitialValue?: () => void;
    __focusNestedChild?: () => void;
    __setCollapseMode?: (mode: CollapseMode) => void;
    __showSecondViewer?: () => void;
    __setDismissInterruption?: (mode: 'external' | 'reenter' | null) => void;
  }
}

function primaryTree(page: Page) {
  return page.getByRole('tree', { name: 'primary' });
}

async function submitNestedPending(page: Page, origin: 'form' | 'immediate') {
  const tree = primaryTree(page);
  if (origin === 'form') {
    await tree.getByRole('button', { name: /^Edit child value/ }).click();
    await tree.getByRole('textbox', { name: /^child value/ }).fill('7');
    await tree.getByRole('button', { name: /Apply edit/ }).click();
    return;
  }
  const child = tree.getByRole('treeitem', { name: /^child Number 2/ });
  await child.focus();
  await tree.getByRole('button', { name: /^Delete child/ }).click();
}

test.describe('비동기 변경 transaction의 실제 Chromium 계약', () => {
  test('pending origin의 조상 collapse/expand 동안 접근 가능한 status와 cancel은 항상 하나다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    await page.evaluate(() => {
      const records: Array<{ status: number; cancel: number; treeTabZero: number }> = [];
      const sample = () => {
        const viewer = document.querySelector('.inspecta-react');
        const tree = viewer?.querySelector('[role="tree"]');
        const visible = (element: Element) =>
          element.closest('[hidden]') === null &&
          (!(element instanceof HTMLElement) || element.checkVisibility());
        records.push({
          status: Array.from(viewer?.querySelectorAll('[role="status"]') ?? []).filter(visible)
            .length,
          cancel: Array.from(
            viewer?.querySelectorAll('button[aria-label="Cancel change"]') ?? [],
          ).filter(visible).length,
          treeTabZero: Array.from(
            tree?.querySelectorAll('[role="treeitem"][tabindex="0"]') ?? [],
          ).filter(visible).length,
        });
      };
      const viewer = document.querySelector('.inspecta-react');
      const observer = new MutationObserver(sample);
      if (viewer !== null)
        observer.observe(viewer, { attributes: true, childList: true, subtree: true });
      Object.assign(window, {
        __readAsyncInvariantCounts: () => {
          sample();
          observer.disconnect();
          return records;
        },
      });
    });

    await page.getByRole('button', { name: /^Delete child/ }).click();
    const origin = page.getByRole('treeitem', { name: /^child Number 2/ });
    await origin.locator('button[aria-label="Cancel change"]').evaluate((button) => {
      const input = button.closest('[role="treeitem"]');
      if (input instanceof HTMLElement) input.dataset.pendingOriginIdentity = 'retained';
    });
    await page.getByRole('button', { name: /^nested.*collapse/ }).click();

    const fallback = page.getByRole('button', { name: 'Cancel change' });
    await expect(fallback).toHaveCount(1);
    expect(await fallback.evaluate((button) => button.closest('[role="tree"]') === null)).toBe(
      true,
    );
    await expect(page.locator('[data-pending-origin-identity="retained"]')).toHaveCount(1);
    await expect(page.locator('[data-pending-origin-identity="retained"]')).toBeHidden();
    await expect(page.locator('[role="tree"] [role="treeitem"][tabindex="0"]:visible')).toHaveCount(
      1,
    );

    await page.getByRole('button', { name: /^nested.*expand/ }).click();

    await expect(page.locator('[data-pending-origin-identity="retained"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel change' })).toHaveCount(1);
    const records = await page.evaluate(() =>
      (
        window as Window & {
          __readAsyncInvariantCounts?: () => Array<{
            status: number;
            cancel: number;
            treeTabZero: number;
          }>;
        }
      ).__readAsyncInvariantCounts?.(),
    );
    expect(records).toBeDefined();
    expect(records?.every(({ status, cancel }) => status <= 1 && cancel <= 1)).toBe(true);
    expect(records?.every(({ treeTabZero }) => treeTabZero === 1)).toBe(true);
  });

  test('reject 후 draft focus와 path-local alert를 복구하고 pending을 접근 가능하게 알린다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    await page.getByRole('button', { name: /^Edit a value/ }).click();
    const input = page.getByRole('textbox', { name: /^a value/ });
    await input.fill('2');
    await page.getByRole('button', { name: /Apply edit/ }).click();

    await expect(page.locator('.inspecta-react')).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(input).toHaveAttribute('readonly', '');
    const pendingStatus = page.getByRole('status');
    await expect(pendingStatus).toHaveAttribute('aria-live', 'polite');
    await expect(pendingStatus).toHaveText('Saving edit…');
    await expect(pendingStatus).toHaveClass(/document-transaction-status/);
    await page.evaluate(() => window.__rejectChange?.('저장 거부'));

    await expect(input).toBeFocused();
    await expect(input).toHaveValue('2');
    await expect(page.getByRole('alert')).toHaveText(/Save failed: 저장 거부/);
    await expect(page.locator('.inspecta-react')).not.toHaveAttribute('aria-busy', 'true');
  });

  test('조상 collapse 중 form DOM을 보존하고 reject 시 같은 draft와 focus를 복구한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    await page.getByRole('button', { name: /^Edit child value/ }).click();
    const input = page.getByRole('textbox', { name: /^child value/ });
    await input.fill('7');
    await input.evaluate((element) => {
      element.dataset.pendingDraftIdentity = 'retained';
    });
    await page.getByRole('button', { name: /Apply edit/ }).click();
    await page.getByRole('button', { name: /^nested.*collapse/ }).click();

    const retained = page.locator('[data-pending-draft-identity="retained"]');
    await expect(retained).toHaveCount(1);
    await expect(retained).toBeHidden();
    const fallback = page.getByRole('button', { name: 'Cancel change' });
    await expect(fallback).toHaveCount(1);
    expect(await fallback.evaluate((button) => button.closest('[role="tree"]') === null)).toBe(
      true,
    );

    await page.evaluate(() => window.__rejectChange?.('다시 확인'));

    await expect(page.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(retained).toBeVisible();
    await expect(retained).toHaveValue('7');
    await expect(retained).not.toHaveAttribute('readonly', '');
    await expect(retained).toBeFocused();
    await expect(page.getByRole('alert')).toHaveText(/다시 확인/);
  });

  test('object-add pending form은 path-local polite status를 노출한다', async ({ page }) => {
    await page.goto('/async-change.html');
    await page.getByRole('button', { name: /^Add item to root/ }).click();
    const input = page.getByRole('textbox', { name: 'New key' });
    await input.fill('added');
    await page.getByRole('button', { name: /Apply add/ }).click();

    const pendingStatus = page.getByRole('status');
    await expect(pendingStatus).toHaveAttribute('aria-live', 'polite');
    await expect(pendingStatus).toHaveText('Saving item…');
    await expect(pendingStatus).toHaveClass(/document-transaction-status/);
    await expect(input).toHaveAttribute('readonly', '');
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  });

  test('user cancel은 signal을 abort하고 draft를 닫은 뒤 owning treeitem으로 focus한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await page.getByRole('button', { name: /^Edit a value/ }).click();
    const input = page.getByRole('textbox', { name: /^a value/ });
    await input.fill('2');
    await page.getByRole('button', { name: /Apply edit/ }).click();

    await page.getByRole('button', { name: /Cancel edit/ }).click();

    await expect(page.getByTestId('abort-state')).toHaveText('aborted');
    await expect(input).toHaveCount(0);
    await expect(itemA).toBeFocused();
    await expect(page.locator('.inspecta-react')).not.toHaveAttribute('aria-busy', 'true');
  });

  test('immediate remove cancel은 signal을 abort하고 owning treeitem으로 focus한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await page.getByRole('button', { name: /^Delete a/ }).click();
    const cancel = page.getByRole('button', { name: 'Cancel change' });

    await cancel.click();

    await expect(page.getByTestId('abort-state')).toHaveText('aborted');
    await expect(cancel).toHaveCount(0);
    await expect(itemA).toBeFocused();
  });

  test('mount된 숨은 target으로 imperative 이동하면 조상을 펼치고 유일한 visible tab owner에 focus한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const child = page.getByRole('treeitem', { name: /^child Number 2/ });
    await child.focus();
    await page.getByRole('button', { name: /^Delete child/ }).click();
    await page.getByRole('button', { name: /^nested.*collapse/ }).click();
    await expect(child).toBeHidden();

    await page.evaluate(() => window.__focusNestedChild?.());

    await expect(page.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(child).toBeVisible();
    await expect(child).toBeFocused();
    await expect(page.locator('[role="tree"] [role="treeitem"][tabindex="0"]:visible')).toHaveCount(
      1,
    );
  });

  test('숨은 nested immediate remove reject는 ancestry와 path-local alert/focus를 복구한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const child = page.getByRole('treeitem', { name: /^child Number 2/ });
    await child.focus();
    await page.getByRole('button', { name: /^Delete child/ }).click();
    await page.getByRole('button', { name: /^nested.*collapse/ }).click();
    await expect(child).toBeHidden();

    await page.evaluate(() => window.__rejectChange?.('삭제 거부'));

    await expect(page.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(child).toBeVisible();
    await expect(child).toBeFocused();
    await expect(child.getByRole('alert')).toHaveText(/삭제 거부/);
  });

  for (const collapseMode of ['all', 'depth', 'shouldCollapse'] as const) {
    for (const origin of ['form', 'immediate'] as const) {
      test(`${collapseMode} prop-derived collapse는 disabled ${origin} submit이 body로 보낸 focus를 visible owner로 복구한다`, async ({
        page,
      }) => {
        const reactWarnings: string[] = [];
        page.on('console', (message) => {
          if (message.type() === 'warning' || /React.*warning|Warning:/.test(message.text())) {
            reactWarnings.push(message.text());
          }
        });
        await page.goto('/async-change.html');
        await submitNestedPending(page, origin);

        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        await page.evaluate((mode) => window.__setCollapseMode?.(mode), collapseMode);

        const tree = primaryTree(page);
        const owner =
          collapseMode === 'all'
            ? tree.getByRole('treeitem', { name: /^root/ })
            : tree.getByRole('treeitem', { name: /^nested/ });
        await expect(owner).toHaveAttribute('aria-expanded', 'false');
        await expect(owner).toBeFocused();
        await expect(tree.locator('[role="treeitem"][tabindex="0"]:visible')).toHaveCount(1);
        await expect(page.getByRole('status')).toHaveCount(1);
        await expect(page.getByRole('button', { name: 'Cancel change' })).toHaveCount(1);
        expect(reactWarnings).toEqual([]);
      });
    }
  }

  for (const focusOwner of ['external', 'other-viewer'] as const) {
    test(`prop-derived collapse는 ${focusOwner} focus를 훔치지 않는다`, async ({ page }) => {
      await page.goto('/async-change.html');
      await submitNestedPending(page, 'form');
      const focused =
        focusOwner === 'external'
          ? page.getByRole('textbox', { name: '외부 입력' })
          : await (async () => {
              await page.evaluate(() => window.__showSecondViewer?.());
              return page
                .getByRole('tree', { name: 'secondary' })
                .getByRole('treeitem', { name: /^root/ });
            })();
      await focused.focus();

      await page.evaluate(() => window.__setCollapseMode?.('depth'));

      await expect(primaryTree(page).getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await expect(focused).toBeFocused();
      await expect(
        primaryTree(page).locator('[role="treeitem"][tabindex="0"]:visible'),
      ).toHaveCount(1);
    });
  }

  test('pending remove expected echo 뒤 fallback cancel은 lock을 풀고 생존 조상으로 focus한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const root = page.getByRole('treeitem', { name: /^root Object/ });
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await itemA.focus();
    await page.getByRole('button', { name: /^Delete a/ }).click();

    await page.evaluate(() => window.__publishExpectedEcho?.());

    await expect(itemA).toHaveCount(0);
    const pendingStatus = page.getByRole('status');
    await expect(pendingStatus).toHaveAttribute('aria-live', 'polite');
    await expect(pendingStatus).toHaveText(/Deleting…/);
    const fallbackCancel = page.getByRole('button', { name: 'Cancel change' });
    await expect(fallbackCancel).toHaveCount(1);
    await fallbackCancel.click();

    await expect(page.getByTestId('abort-state')).toHaveText('aborted');
    await expect(fallbackCancel).toHaveCount(0);
    await expect(page.locator('.inspecta-react')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByRole('button', { name: /^Delete nested/ })).toBeEnabled();
    await expect(root).toBeFocused();

    await page.evaluate(() => window.__acceptChange?.());

    await expect(root).toBeFocused();
    await expect(page.getByRole('status')).toHaveCount(0);
  });

  for (const outcome of ['rejected', 'failed'] as const) {
    test(`pending remove expected echo 뒤 ${outcome}는 tree 밖 유일한 safe alert와 dismiss를 제공한다`, async ({
      page,
    }) => {
      await page.goto('/async-change.html');
      const tree = primaryTree(page);
      const child = tree.getByRole('treeitem', { name: /^child Number 2/ });
      await child.focus();
      await tree.getByRole('button', { name: /^Delete child/ }).click();
      await page.evaluate(() => window.__publishExpectedEcho?.());
      await expect(child).toHaveCount(0);
      await page.getByRole('button', { name: 'Cancel change' }).focus();

      if (outcome === 'rejected') {
        await page.evaluate(() => window.__rejectChange?.('안전한 삭제 거부'));
      } else {
        await page.evaluate(() => window.__failChange?.());
      }

      const alert = page.getByRole('alert');
      await expect(alert).toHaveCount(1);
      await expect(alert).toHaveText(
        outcome === 'rejected' ? /안전한 삭제 거부/ : /Validation Error/,
      );
      expect(await alert.evaluate((element) => element.closest('[role="tree"]') === null)).toBe(
        true,
      );
      await expect(page.getByText('internal fixture persistence detail')).toHaveCount(0);
      const dismiss = page.getByRole('button', { name: 'Dismiss change error' });
      await expect(dismiss).toHaveCount(1);
      await expect(dismiss).toBeFocused();
      await dismiss.click();
      await expect(alert).toHaveCount(0);
      await expect(tree.getByRole('button', { name: /^Delete nested/ })).toBeEnabled();
      await expect(tree.getByRole('treeitem', { name: /^nested Object/ })).toBeFocused();
    });
  }

  test('terminal dismiss click과 recovery commit 사이의 외부 focus를 보존한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const tree = primaryTree(page);
    const child = tree.getByRole('treeitem', { name: /^child Number 2/ });
    await child.focus();
    await tree.getByRole('button', { name: /^Delete child/ }).click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    await page.getByRole('button', { name: 'Cancel change' }).focus();
    await page.evaluate(() => window.__rejectChange?.('삭제 거부'));
    const dismiss = page.getByRole('button', { name: 'Dismiss change error' });
    await expect(dismiss).toBeFocused();
    await page.evaluate(() => window.__setDismissInterruption?.('external'));

    await dismiss.click();

    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '외부 입력' })).toBeFocused();
  });

  test('terminal dismiss의 stale generation은 재진입한 다음 transaction을 종료해도 focus하지 않는다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const tree = primaryTree(page);
    const child = tree.getByRole('treeitem', { name: /^child Number 2/ });
    await child.focus();
    await tree.getByRole('button', { name: /^Delete child/ }).click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    await page.getByRole('button', { name: 'Cancel change' }).focus();
    await page.evaluate(() => window.__rejectChange?.('삭제 거부'));
    const dismiss = page.getByRole('button', { name: 'Dismiss change error' });
    await expect(dismiss).toBeFocused();
    await page.evaluate(() => window.__setDismissInterruption?.('reenter'));

    await dismiss.click();

    const nextCancel = page.getByRole('button', { name: 'Cancel change' });
    await expect(nextCancel).toHaveCount(1);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await nextCancel.evaluate((button) => (button as HTMLButtonElement).click());

    await expect(nextCancel).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  test('terminal fallback origin이 같은 generation에서 remount되면 inline alert로 중복 없이 전이한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const tree = primaryTree(page);
    const child = tree.getByRole('treeitem', { name: /^child Number 2/ });
    await child.focus();
    await tree.getByRole('button', { name: /^Delete child/ }).click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    await expect(child).toHaveCount(0);
    await page.evaluate(() => window.__rejectChange?.('삭제 재확인'));
    await expect(page.getByRole('alert')).toHaveCount(1);
    await page.evaluate(() => {
      const viewer = document.querySelector('.inspecta-react');
      const counts: number[] = [];
      const sample = () => counts.push(viewer?.querySelectorAll('[role="alert"]').length ?? 0);
      const observer = new MutationObserver(sample);
      if (viewer !== null) observer.observe(viewer, { childList: true, subtree: true });
      Object.assign(window, {
        __readTerminalAlertCounts: () => {
          sample();
          observer.disconnect();
          return counts;
        },
      });
    });

    await page.evaluate(() => window.__restoreInitialValue?.());

    const restoredChild = tree.getByRole('treeitem', { name: /^child Number 2/ });
    await expect(restoredChild).toBeVisible();
    await expect(restoredChild).toBeFocused();
    const alert = page.getByRole('alert');
    await expect(alert).toHaveCount(1);
    expect(await alert.evaluate((element) => element.closest('[role="treeitem"]') !== null)).toBe(
      true,
    );
    const counts = await page.evaluate(() =>
      (
        window as Window & { __readTerminalAlertCounts?: () => number[] }
      ).__readTerminalAlertCounts?.(),
    );
    expect(counts).toBeDefined();
    expect(counts?.every((count) => count <= 1)).toBe(true);
  });

  test('expected echo terminal fallback은 external focus와 다른 viewer focus를 훔치지 않는다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const tree = primaryTree(page);
    await tree.getByRole('button', { name: /^Delete child/ }).click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    const outside = page.getByRole('textbox', { name: '외부 입력' });
    await outside.focus();
    await page.evaluate(() => window.__rejectChange?.('삭제 거부'));
    await expect(outside).toBeFocused();

    await page.reload();
    await primaryTree(page)
      .getByRole('button', { name: /^Delete child/ })
      .click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    await page.evaluate(() => window.__showSecondViewer?.());
    const otherViewerItem = page
      .getByRole('tree', { name: 'secondary' })
      .getByRole('treeitem', { name: /^root/ });
    await otherViewerItem.focus();
    await page.evaluate(() => window.__rejectChange?.('삭제 거부'));
    await expect(otherViewerItem).toBeFocused();
  });

  test('immediate array insert expected echo는 collection path의 inline terminal owner를 유지한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const tree = primaryTree(page);
    const list = tree.getByRole('treeitem', { name: /^list Array/ });
    await tree.getByRole('button', { name: /^Add item to list/ }).click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    await page.evaluate(() => window.__rejectChange?.('배열 추가 거부'));

    const alert = page.getByRole('alert');
    await expect(alert).toHaveCount(1);
    await expect(alert).toHaveText(/배열 추가 거부/);
    expect(await alert.evaluate((element) => element.closest('[role="treeitem"]') !== null)).toBe(
      true,
    );
    await expect(list).toContainText('배열 추가 거부');
  });

  test('terminal fallback 뒤 external replacement는 matching UI를 정리하고 외부 focus를 보존한다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    const tree = primaryTree(page);
    await tree.getByRole('button', { name: /^Delete child/ }).click();
    await page.evaluate(() => window.__publishExpectedEcho?.());
    await page.evaluate(() => window.__rejectChange?.('삭제 거부'));
    await expect(page.getByRole('alert')).toHaveCount(1);
    const outside = page.getByRole('textbox', { name: '외부 입력' });
    await outside.focus();

    await page.evaluate(() => window.__replaceExternally?.());

    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(outside).toBeFocused();
  });

  test('external supersession은 signal을 abort하고 late accept를 canonical UI에 반영하지 않는다', async ({
    page,
  }) => {
    await page.goto('/async-change.html');
    await page.getByRole('button', { name: /^Edit a value/ }).click();
    const input = page.getByRole('textbox', { name: /^a value/ });
    await input.fill('2');
    await page.getByRole('button', { name: /Apply edit/ }).click();

    await page.evaluate(() => window.__replaceExternally?.());
    await expect(page.getByTestId('abort-state')).toHaveText('aborted');
    await expect(input).toHaveCount(0);
    await expect(page.getByRole('treeitem', { name: /^a Number 99/ })).toBeVisible();

    await page.evaluate(() => window.__acceptChange?.());
    await expect(page.getByRole('treeitem', { name: /^a Number 99/ })).toBeVisible();
    await expect(page.getByRole('treeitem', { name: /^a Number 2/ })).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('.inspecta-react')).not.toHaveAttribute('aria-busy', 'true');
  });

  test('accepted remove는 사라진 origin 대신 생존 조상으로 focus를 복구한다', async ({ page }) => {
    await page.goto('/async-change.html');
    const root = page.getByRole('treeitem', { name: /^root Object/ });
    const itemA = page.getByRole('treeitem', { name: /^a Number 1/ });
    await itemA.focus();
    await page.getByRole('button', { name: /^Delete a/ }).click();

    await expect(page.getByRole('status')).toHaveText(/Saving…/);
    await page.evaluate(() => window.__acceptChange?.());

    await expect(itemA).toHaveCount(0);
    await expect(root).toBeFocused();
    await expect(page.locator('.inspecta-react')).not.toHaveAttribute('aria-busy', 'true');
  });
});
