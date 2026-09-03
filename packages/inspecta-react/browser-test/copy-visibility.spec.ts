import { expect, test } from '@playwright/test';

/**
 * implementation 작업 A 회귀 고정: `styles.css`의 legacy selector(`object-key-val`,
 * `variable-row`, `object-meta-data`)가 실제 렌더링 클래스명(`document-node`,
 * `document-node-row`, `document-node-actions`)과 어긋나서 복사 버튼의
 * `.copy-to-clipboard-container`가 hover 여부와 무관하게 항상
 * `display: none`이었던 회귀를 실제 브라우저(Chromium)로 고정한다.
 *
 * jsdom(vitest)은 CSS cascade를 평가하지 않으므로 이 회귀를 잡을 수 없다 —
 * 그래서 Vite dev server가 서빙하는 실제 package 소스(src/index.ts →
 * styles.css)를 Playwright로 로드해 getComputedStyle을 직접 확인한다.
 */

test.describe('복사 버튼 가시성', () => {
  test('복사 버튼은 hover 없이도 항상 표시된다', async ({ page }) => {
    await page.goto('/');

    // 의도적으로 hover를 수행하지 않는다 — legacy CSS는 `:hover`가 있어야만
    // display를 되돌렸으므로, hover 없이도 보여야 회귀가 해결된 것이다.
    // CSS class selector로 먼저 찾아 computed display를 직접 확인한다 —
    // display:none 요소는 accessibility tree에서 제외되어 getByRole이
    // "찾을 수 없음"으로만 실패하므로, 근본 원인(display:none)을 명시적으로
    // 드러내기 위해 순서를 이렇게 둔다.
    const container = page.locator('.copy-to-clipboard-container').first();
    await expect(container).not.toHaveCSS('display', 'none');

    const button = page.getByRole('button', { name: 'Copy root' });
    await expect(button).toBeVisible();
  });

  test('복사 버튼은 hover 없이 키보드 포커스만으로 도달 가능하다', async ({ page }) => {
    await page.goto('/');

    // display:none인 요소는 포커스를 받을 수 없어 tab 순서에서 제외된다.
    // 포커스가 실제로 이동하는지 확인해 키보드 접근성을 함께 고정한다.
    const button = page.getByRole('button', { name: 'Copy root' });
    await button.focus();
    await expect(button).toBeFocused();
  });
});
