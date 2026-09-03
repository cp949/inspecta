import { expect, test } from '@playwright/test';

// Task 7 독립 리뷰(2026-09-01)가 지적한 갭: theme-contrast/theme-clipboard의 jsdom 테스트는
// getThemeTokens()가 반환하는 값만 검증하고 styles.css(CSS 변수 소비 계층)는 vitest.config.ts에
// 로드되지 않아 전혀 커버되지 않는다 — styles.css를 다시 예전 토큰으로 되돌려도(오탐 없이)
// 그 테스트들은 그대로 통과한다. 이 spec은 실제 Chromium computed style로 그 두 계층
// 사이의 배선을 고정한다.

test.describe('theme contrast — CSS 레이어 실브라우저 회귀', () => {
  test('monokai에서 collection-size 배지(.object-size)는 텍스트와 다른 opaque 배경을 실제로 렌더한다', async ({
    page,
  }) => {
    await page.goto('/theme-matrix.html?theme=monokai');
    const badge = page.locator('.object-size').first();
    const style = await badge.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { color: cs.color, backgroundColor: cs.backgroundColor };
    });
    expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(style.backgroundColor).not.toBe(style.color);
  });

  test('inspecta-default에서 편집 적용 버튼(.document-edit-apply)의 텍스트는 opaque하다', async ({
    page,
  }) => {
    await page.goto('/theme-matrix.html?theme=inspecta-default');
    await page.getByRole('button', { name: 'Edit label value' }).click();
    const apply = page.locator('.document-edit-apply');
    const style = await apply.evaluate((el) => getComputedStyle(el).color);
    expect(style).not.toBe('rgba(0, 0, 0, 0)');
  });

  test('inspecta-default에서 async reject 알림(.document-transaction-error)의 텍스트는 opaque하다', async ({
    page,
  }) => {
    await page.goto('/theme-matrix.html?theme=inspecta-default');
    await page.getByRole('button', { name: 'Edit label value' }).click();
    await page.getByRole('textbox', { name: /^label value/ }).fill('changed');
    await page.getByRole('button', { name: 'Apply edit' }).click();
    await page.waitForTimeout(400);
    const alert = page.getByRole('alert').first();
    const style = await alert.evaluate((el) => getComputedStyle(el).color);
    expect(style).not.toBe('rgba(0, 0, 0, 0)');
  });
});
