import { expect, test } from '@playwright/test';

declare global {
  interface Window {
    __removeX?: () => void;
  }
}

/**
 * review 11차 재검토 fix(Critical + Important): item 제거로 인한 blur(`relatedTarget===
 * null`, 정당한 복구 대상)와 "트리 밖 비-focusable 영역 클릭"으로 인한 blur(마찬가지로
 * `relatedTarget===null`이지만 복구 대상이 아니다)는 브라우저 이벤트 수준에서 구분되지
 * 않는다(reviewer가 실제 Chromium에서 계측 — 둘 다 target=y, connected=true,
 * related=null로 동일하게 관측된다). jsdom은 "노드 제거로 인한 blur" 자체를 발생시키지
 * 않아(10차 재검토가 실측) 이 클래스의 버그를 jsdom만으로는 앞으로도 잡을 수 없다 — 이
 * 파일이 실제 Chromium으로 이 회귀를 고정한다.
 *
 * fixture: `browser-test/fixtures/dynamic.tsx` — `window.__removeX()`로 active item(x)을
 * 조상 데이터에서 제거할 수 있는 동적 harness. `empty-area`(비-focusable div)와
 * `outside-input`(트리 밖 진짜 focus 대상)을 함께 렌더한다. `page.evaluate`로 상태를
 * 바꾸는 이유(버튼 클릭을 쓰지 않는 이유)는 fixture의 docstring 참고 — 버튼 클릭 자체가
 * 그 버튼으로 실제 focus를 옮기는 부수효과가 있어 "데이터만 바뀐다"는 전제를 오염시킨다.
 */
test.describe('트리 밖 영역 클릭 후 focus 소유권(P6, 11차 재검토 Critical)', () => {
  test('빈 영역 클릭 후 트리 밖 input에 focus되면, active item이 제거돼도 input에서 focus를 훔치지 않는다', async ({
    page,
  }) => {
    await page.goto('/dynamic.html');

    // model.register()는 "activeNode가 없으면 지금 등록되는 item을 active로 삼는다"는
    // 규칙을 갖는다 — 현재 tabIndex=0인 treeitem을 찾아 Home으로 root까지 정규화한 뒤
    // keyboard로 x까지 이동해야 model의 active state도 함께 동기화된다(직접 .focus()만
    // 호출하면 DOM focus만 옮겨가고 model.isActiveItem은 갱신되지 않아 unregister 시
    // wasActive가 false로 판정돼 복구 자체가 시도되지 않는다 — 이 테스트가 검증하려는
    // 코드 경로를 완전히 우회해버린다).
    const initiallyActive = page.locator('[role="treeitem"][tabindex="0"]');
    await initiallyActive.focus();
    await initiallyActive.press('Home');
    const root = page.getByRole('treeitem', { name: /^root/ });
    await expect(root).toBeFocused();

    await root.press('ArrowDown'); // root -> x
    const itemX = page.getByRole('treeitem', { name: /^x Object/ });
    await expect(itemX).toBeFocused();

    // 트리 밖 비-focusable 빈 영역 클릭 — 아무 것도 focus되지 않는다(브라우저는
    // relatedTarget=null인 blur만 쏜다. 이것이 item 제거로 인한 blur와 이벤트 수준에서
    // 구분되지 않는 바로 그 애매한 케이스다).
    await page.getByTestId('empty-area').click();
    await expect(itemX).not.toBeFocused();

    // 트리와 무관하게, 이후 트리 밖 input으로 진짜 focus가 옮겨간다(트리 컨테이너를
    // 거치지 않는 전이 — source도 target도 트리 밖이므로 트리의 onFocus/onBlur가 다시
    // 호출될 기회가 없다).
    const outsideInput = page.getByTestId('outside-input');
    await outsideInput.focus();
    await expect(outsideInput).toBeFocused();

    // active item(x)이 조상 데이터에서 제거된다.
    await page.evaluate(() => window.__removeX?.());
    await expect(page.getByRole('treeitem', { name: /^x/ })).toHaveCount(0);

    // 트리 밖 input이 여전히 focus를 유지해야 한다 — 트리가 그 focus를 훔쳐가면 안 된다.
    await expect(outsideInput).toBeFocused();
  });

  test('대조군: 트리에서 트리 밖 요소로 명시적으로 focus가 이동한 뒤 제거돼도 focus를 훔치지 않는다(기존 동작, 회귀 아님 확인)', async ({
    page,
  }) => {
    await page.goto('/dynamic.html');

    const initiallyActive = page.locator('[role="treeitem"][tabindex="0"]');
    await initiallyActive.focus();
    await initiallyActive.press('Home');
    const root = page.getByRole('treeitem', { name: /^root/ });
    await root.press('ArrowDown'); // root -> x
    const itemX = page.getByRole('treeitem', { name: /^x Object/ });
    await expect(itemX).toBeFocused();

    // 빈 영역을 거치지 않고 곧바로 트리 밖 input으로 이동한다 — 이 blur는
    // relatedTarget이 명확한(outside-input) 비-애매 케이스다.
    const outsideInput = page.getByTestId('outside-input');
    await outsideInput.focus();
    await expect(outsideInput).toBeFocused();

    await page.evaluate(() => window.__removeX?.());
    await expect(page.getByRole('treeitem', { name: /^x/ })).toHaveCount(0);

    await expect(outsideInput).toBeFocused();
  });

  test('정당한 복구: 클릭-away나 외부 focus 이동 없이 active item이 제거되면 focus가 남은 조상으로 복구된다', async ({
    page,
  }) => {
    await page.goto('/dynamic.html');

    const initiallyActive = page.locator('[role="treeitem"][tabindex="0"]');
    await initiallyActive.focus();
    await initiallyActive.press('Home');
    const root = page.getByRole('treeitem', { name: /^root/ });
    await root.press('ArrowDown'); // root -> x
    const itemX = page.getByRole('treeitem', { name: /^x Object/ });
    await expect(itemX).toBeFocused();

    await page.evaluate(() => window.__removeX?.());
    await expect(page.getByRole('treeitem', { name: /^x/ })).toHaveCount(0);

    // 트리 밖으로 focus가 옮겨간 적이 없으므로, 가장 가까운 생존 조상(root)으로 실제
    // DOM focus가 복구돼야 한다 — 11차 fix가 "정당한 복구"까지 함께 깨뜨리지 않았는지
    // 확인하는 대조군이다.
    await expect(root).toBeFocused();
  });

  test('(P6-shadow, 12차 재검토 Critical) shadow DOM 안에서도 트리 밖으로 진짜 이동한 focus를 훔쳐오지 않는다', async ({
    page,
  }) => {
    // 회귀 대상: 11차의 재확인은 `container.getRootNode()`(container 자신이 속한
    // shadow root)의 `activeElement`만 봤다 — 이 값은 shadow tree "안"에 focus가 있을
    // 때만 요소를 반환하고, focus가 shadow 밖(light DOM)으로 실제로 이동하면 정확히
    // `null`을 반환한다. 11차 코드는 이를 "아무 것도 focus 안 됨"(허용)으로 오판해
    // 트리 밖으로 진짜 이동한 focus를 shadow 안 root treeitem으로 훔쳐올 수 있었다.
    // fixture: `browser-test/fixtures/shadow-dynamic.tsx` — Inspecta를 shadow
    // root 안에 마운트하고, empty-area/outside-input은 shadow 밖(light DOM)에 둔다.
    await page.goto('/shadow-dynamic.html');

    const initiallyActive = page.locator('[role="treeitem"][tabindex="0"]');
    await initiallyActive.focus();
    await initiallyActive.press('Home');
    const root = page.getByRole('treeitem', { name: /^root/ });
    await expect(root).toBeFocused();

    await root.press('ArrowDown'); // root -> x
    const itemX = page.getByRole('treeitem', { name: /^x Object/ });
    await expect(itemX).toBeFocused();

    // shadow 밖 비-focusable 빈 영역 클릭 — 아무 것도 focus되지 않는다.
    await page.getByTestId('empty-area').click();
    await expect(itemX).not.toBeFocused();

    // shadow와 무관하게, 이후 shadow 밖 input으로 진짜 focus가 옮겨간다.
    const outsideInput = page.getByTestId('outside-input');
    await outsideInput.focus();
    await expect(outsideInput).toBeFocused();

    // active item(x)이 shadow 안 트리의 데이터에서 제거된다.
    await page.evaluate(() => window.__removeX?.());
    await expect(page.getByRole('treeitem', { name: /^x/ })).toHaveCount(0);

    // shadow 밖 input이 여전히 focus를 유지해야 한다 — shadow 안 트리가 그 focus를
    // 훔쳐가면 안 된다.
    await expect(outsideInput).toBeFocused();
  });
});
