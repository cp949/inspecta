import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import Inspecta, { type ChangeDecision, valueAdapter } from '../src/index.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * tree interaction model과 roving-focus adapter의 키보드·포인터 동작을 검증한다.
 *
 * 주요 검증 범위:
 * 1. 자식 treeitem에 keyboard로 도달하지 못하는 기존 동작 (아래 '키보드 이동' describe)
 * 2. reference programmatic focus 후 root/target의 tabindex invariant 붕괴 (아래 'reference' describe)
 * 3. 여러 viewer 독립 상태와 nested-control key 격리 (아래 '여러 viewer' 테스트)
 */

/**
 * model의 register()는 "activeNode가 없으면 지금 등록되는 item을 active로 삼는다"는
 * 규칙을 갖는데, React effect는 자식 mount effect가 부모보다 먼저 실행되므로(model
 * 문서에 명시된 동작) 초기 active item은 root가 아니라 가장 먼저 mount-effect가 도는
 * 자식(대개 첫 leaf)일 수 있다. 테스트는 특정 초기 active item에 의존하지 않도록,
 * 현재 tabIndex=0인 treeitem을 찾아 focus한 뒤 Home으로 root까지 이동해 시작점을
 * 정규화한다(부수적으로 Home 동작도 검증한다).
 */
function focusRootViaHome(scope: HTMLElement): HTMLElement {
  const active = scope.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
  if (active === null) {
    throw new Error('활성(tabindex=0) treeitem을 찾을 수 없다');
  }
  active.focus();
  fireEvent.keyDown(active, { key: 'Home' });
  const root = scope.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
  if (root === null) {
    throw new Error('Home 이동 후 활성 treeitem을 찾을 수 없다');
  }
  return root;
}

describe('roving tabIndex 키보드 이동', () => {
  it('ArrowDown/ArrowUp/Home/End로 focus가 이동하고 활성 treeitem만 tabIndex=0을 유지한다', () => {
    const screen = render(<Inspecta value={{ a: 1, b: 2, c: 3 }} />);
    const root = focusRootViaHome(screen.container);
    expect(root).toHaveFocus();
    expect(root).toHaveAttribute('tabindex', '0');

    // 처리한 key(ArrowDown)는 preventDefault되어 dispatchEvent가 false를 반환한다.
    const downResult = fireEvent.keyDown(root, { key: 'ArrowDown' });
    expect(downResult).toBe(false);

    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();
    expect(itemA).toHaveAttribute('tabindex', '0');
    expect(root).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(itemA, { key: 'ArrowDown' });
    const itemB = screen.getByRole('treeitem', { name: /^b Number 2/ });
    expect(itemB).toHaveFocus();
    expect(itemB).toHaveAttribute('tabindex', '0');
    expect(itemA).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(itemB, { key: 'ArrowDown' });
    const itemC = screen.getByRole('treeitem', { name: /^c Number 3/ });
    expect(itemC).toHaveFocus();
    expect(itemC).toHaveAttribute('tabindex', '0');

    // 마지막 item에서 ArrowDown은 그대로 유지된다(clamp).
    fireEvent.keyDown(itemC, { key: 'ArrowDown' });
    expect(itemC).toHaveFocus();

    fireEvent.keyDown(itemC, { key: 'ArrowUp' });
    expect(itemB).toHaveFocus();
    expect(itemB).toHaveAttribute('tabindex', '0');
    expect(itemC).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(itemB, { key: 'Home' });
    expect(root).toHaveFocus();
    expect(root).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(root, { key: 'End' });
    expect(itemC).toHaveFocus();
    expect(itemC).toHaveAttribute('tabindex', '0');

    // 처리하지 않은 key(Tab)는 preventDefault되지 않는다 — tree의 단일 Tab 진입점 유지.
    const tabResult = fireEvent.keyDown(itemC, { key: 'Tab' });
    expect(tabResult).toBe(true);
  });

  it('type-ahead 문자 입력으로 정규화된 label prefix가 일치하는 다음 항목으로 이동한다', () => {
    const screen = render(<Inspecta value={{ alpha: 1, bravo: 2, charlie: 3 }} />);
    const root = focusRootViaHome(screen.container);

    fireEvent.keyDown(root, { key: 'c' });

    const charlie = screen.getByRole('treeitem', { name: /^charlie Number 3/ });
    expect(charlie).toHaveFocus();
    expect(charlie).toHaveAttribute('tabindex', '0');
    expect(root).toHaveAttribute('tabindex', '-1');
  });
});

describe('reference programmatic focus 후 tabIndex invariant', () => {
  it('접힌 조상을 강제로 펼치고 나중에 focus하는 경로(pendingFocus)에서도 invariant를 유지한다', async () => {
    const target = { value: 1 };
    // 값 identity 자동 dedup 규칙상 얕은 occurrence(wrapper.reference, depth 2)가
    // canonical이 되고 깊은 occurrence(branch.nested.target, depth 3)가 "Shared
    // Reference" 포인터가 된다 — canonical의 부모(wrapper)를 접어서 canonical
    // 자신을 unmount시켜야 reference 클릭이 pendingFocus 경로를 타게 된다.
    const root = { wrapper: { reference: target }, branch: { nested: { target } } };
    const screen = render(<Inspecta value={root} />);

    const rootItem = focusRootViaHome(screen.container);
    expect(rootItem).toHaveAttribute('tabindex', '0');

    fireEvent.click(screen.getByRole('button', { name: /^wrapper.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^reference/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Shared Reference'));

    await waitFor(() => {
      const targetItem = screen.getByRole('treeitem', { name: /^reference/ });
      expect(targetItem).toHaveFocus();
      expect(targetItem).toHaveAttribute('tabindex', '0');
    });
    expect(rootItem).toHaveAttribute('tabindex', '-1');
  });
});

describe('PIT-004 재등록 후 DOM focus 복구', () => {
  it('identity effect setup-cleanup-setup에서 생존 조상으로 밀려난 item의 실제 focus를 다시 item으로 복구한다', () => {
    const labeledEntry = valueAdapter('labeled-entry')
      .when(
        (value): value is { token: string; label: string } =>
          value !== null && typeof value === 'object' && 'token' in value && 'label' in value,
      )
      .collection(
        () => ({ kind: 'labeled-entry', typeLabel: 'LabeledEntry', summary: '1 item' }),
        (value, child) => [child.property('token', value.token, { label: value.label })],
      )
      .build();
    const screen = render(
      <StrictMode>
        <Inspecta
          value={{ token: 'value', label: 'before' }}
          adapters={[labeledEntry]}
        />
      </StrictMode>,
    );
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const before = screen.getByRole('treeitem', { name: /^before String value/ });
    expect(before).toHaveFocus();

    screen.rerender(
      <StrictMode>
        <Inspecta
          value={{ token: 'value', label: 'after' }}
          adapters={[labeledEntry]}
        />
      </StrictMode>,
    );

    const after = screen.getByRole('treeitem', { name: /^after String value/ });
    expect(after).toHaveAttribute('tabindex', '0');
    expect(after).toHaveFocus();
  });

  it('밀려난 뒤 트리 밖으로 나갔다가 같은 생존 조상으로 재진입하면 재등록 item이 focus를 탈취하지 않는다', () => {
    function Harness({ hasD }: { hasD: boolean }) {
      return (
        <>
          <Inspecta value={{ p: hasD ? { d: 1, q: 2 } : { q: 2 } }} />
          <input aria-label="focus-reentry-outside" />
        </>
      );
    }

    const screen = render(<Harness hasD={true} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const pItem = screen.getByRole('treeitem', { name: /^p/ });
    fireEvent.keyDown(pItem, { key: 'ArrowDown' });
    expect(screen.getByRole('treeitem', { name: /^d Number 1/ })).toHaveFocus();

    screen.rerender(<Harness hasD={false} />);
    expect(pItem).toHaveFocus();
    expect(pItem).toHaveAttribute('tabindex', '0');

    const outside = screen.getByRole('textbox', { name: 'focus-reentry-outside' });
    outside.focus();
    expect(outside).toHaveFocus();
    pItem.focus();
    expect(pItem).toHaveFocus();

    screen.rerender(<Harness hasD={true} />);

    expect(pItem).toHaveFocus();
    expect(pItem).toHaveAttribute('tabindex', '0');
    const restoredD = screen.getByRole('treeitem', { name: /^d Number 1/ });
    expect(restoredD).toHaveAttribute('tabindex', '-1');
  });

  it('closed shadow root 안의 identity setup-cleanup-setup도 item DOM focus와 tabIndex를 함께 복구한다', () => {
    const labeledEntry = valueAdapter('closed-shadow-labeled-entry')
      .when(
        (value): value is { token: string; label: string } =>
          value !== null && typeof value === 'object' && 'token' in value && 'label' in value,
      )
      .collection(
        () => ({ kind: 'labeled-entry', typeLabel: 'LabeledEntry', summary: '1 item' }),
        (value, child) => [child.property('token', value.token, { label: value.label })],
      )
      .build();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const closedRoot = host.attachShadow({ mode: 'closed' });
    const mountPoint = document.createElement('div');
    closedRoot.appendChild(mountPoint);

    try {
      const screen = render(
        <StrictMode>
          <Inspecta
            value={{ token: 'value', label: 'before' }}
            adapters={[labeledEntry]}
          />
        </StrictMode>,
        { container: mountPoint },
      );
      const root = focusRootViaHome(mountPoint);
      fireEvent.keyDown(root, { key: 'ArrowDown' });
      expect(closedRoot.activeElement).toBe(
        screen.getByRole('treeitem', { name: /^before String value/ }),
      );

      screen.rerender(
        <StrictMode>
          <Inspecta
            value={{ token: 'value', label: 'after' }}
            adapters={[labeledEntry]}
          />
        </StrictMode>,
      );

      const after = screen.getByRole('treeitem', { name: /^after String value/ });
      expect(closedRoot.activeElement).toBe(after);
      expect(after).toHaveAttribute('tabindex', '0');
    } finally {
      host.remove();
    }
  });
});

/**
 * `pendingActiveRestoration` 복구가
 * 만료 조건 없이 남아 있으면, 데이터 변경으로 active였던 자식이 조상으로 복구된
 * 뒤 사용자가 트리를 조작하기만 해도(위/아래 이동, 펼치기, 외부 focus 이동 후 복귀 등)
 * 뒤늦게 발동해 무관한 pointer·keyboard·외부 focus를 탈취할 수 있다.
 */
describe('PIT-004 복구는 unregister 직후(다른 model 연산이 끼어들지 않은 채) 곧바로 재등록될 때만 발동한다(8차 재검토 Critical 회귀)', () => {
  // p는 shouldCollapse가 `flag` 값에 따라 펼침/접힘을 결정한다(데이터 의존) — flag가
  // false로 바뀌면 p가 접히며 자식(d, q)이 unregister된다.
  const shouldCollapse = ({ name, src }: { name: string | null; src: object }) =>
    name === 'p' ? !(src as { flag: boolean }).flag : false;

  /** d를 active로 만들고("p가 접히기 전" 상태), 이후 p 접힘으로 active가 p로 복구된 상태까지 준비한다. */
  function setupDisplacedToP(screen: ReturnType<typeof render>) {
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> p
    const pItem = screen.getByRole('treeitem', { name: /^p/ });
    expect(pItem).toHaveFocus();
    fireEvent.keyDown(pItem, { key: 'ArrowDown' }); // p -> d(p의 첫 자식)
    const dItem = screen.getByRole('treeitem', { name: /^d/ });
    expect(dItem).toHaveFocus();
    return dItem;
  }

  it('(R5) p가 데이터 변경으로 접혀 active가 p로 복구된 뒤, ArrowRight로 p를 펼치기만 해도 focus가 d로 튀면 안 된다', () => {
    const screen = render(
      <Inspecta
        value={{ p: { d: { v: 1 }, q: { v: 2 }, flag: true } }}
        shouldCollapse={shouldCollapse}
      />,
    );
    setupDisplacedToP(screen);

    // flag: false로 값이 바뀌어 p가 접힌다 — d/q가 unregister되고 active/focus가 p로 복구된다.
    screen.rerender(
      <Inspecta
        value={{ p: { d: { v: 1 }, q: { v: 2 }, flag: false } }}
        shouldCollapse={shouldCollapse}
      />,
    );
    const pItem = screen.getByRole('treeitem', { name: /^p/ });
    expect(pItem).toHaveFocus();
    expect(pItem).toHaveAttribute('aria-expanded', 'false');

    // WAI-ARIA tree 규약: 접힌 노드에서 ArrowRight는 펼치기만 하고 focus는 그 노드에 유지한다.
    fireEvent.keyDown(pItem, { key: 'ArrowRight' });

    expect(pItem).toHaveFocus();
    expect(pItem).toHaveAttribute('tabindex', '0');
    expect(pItem).toHaveAttribute('aria-expanded', 'true');
    const dItemAgain = screen.getByRole('treeitem', { name: /^d/ });
    expect(dItemAgain).not.toHaveFocus();
    expect(dItemAgain).toHaveAttribute('tabindex', '-1');
  });

  it('(R2) 같은 상태에서 toggle 버튼을 pointer로 클릭해 펼쳐도 focus가 d로 튀면 안 된다', () => {
    const screen = render(
      <Inspecta
        value={{ p: { d: { v: 1 }, q: { v: 2 }, flag: true } }}
        shouldCollapse={shouldCollapse}
      />,
    );
    setupDisplacedToP(screen);

    screen.rerender(
      <Inspecta
        value={{ p: { d: { v: 1 }, q: { v: 2 }, flag: false } }}
        shouldCollapse={shouldCollapse}
      />,
    );
    const pItem = screen.getByRole('treeitem', { name: /^p/ });
    expect(pItem).toHaveFocus();

    // toggle 버튼 클릭 — pointerdown이 owning item(p)까지 버블링돼 model.setActiveItem(p)를
    // 명시적으로 호출한 뒤, onClick이 model.setExpanded(p, true)로 펼친다.
    const toggleButton = screen.getByRole('button', { name: /^p.*expand/ });
    fireEvent.pointerDown(toggleButton);
    fireEvent.click(toggleButton);

    expect(pItem).toHaveAttribute('tabindex', '0');
    const dItemAgain = screen.getByRole('treeitem', { name: /^d/ });
    expect(dItemAgain).toHaveAttribute('tabindex', '-1');
    expect(dItemAgain).not.toHaveFocus();
  });

  it('(R3) active였던 노드가 데이터에서 완전히 사라졌다가 되돌아와도, 그 사이 트리 밖으로 옮겨간 focus를 훔치지 않는다', () => {
    function Harness({ hasA }: { hasA: boolean }) {
      const value = hasA ? { a: { v: 1 }, other: { v: 2 } } : { other: { v: 2 } };
      return (
        <>
          <input aria-label="검색" />
          <Inspecta value={value} />
        </>
      );
    }

    const screen = render(<Harness hasA={true} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> a
    const aItem = screen.getByRole('treeitem', { name: /^a/ });
    expect(aItem).toHaveFocus();

    // a가 데이터에서 완전히 사라진다 — 진짜 unmount(unregister). active/focus가 root로 복구된다.
    screen.rerender(<Harness hasA={false} />);
    expect(screen.getByRole('treeitem', { name: /^root/ })).toHaveFocus();

    // 사용자가 트리 밖의 검색 input으로 focus를 옮긴다(tree 쪽은 아무 model 연산도 호출하지
    // 않는다 — activeNode/restorationEpoch는 그대로다).
    const searchInput = screen.getByLabelText('검색');
    searchInput.focus();
    expect(searchInput).toHaveFocus();

    // 데이터가 원래대로 되돌아온다 — a가 다시 mount(register)된다.
    screen.rerender(<Harness hasA={true} />);

    // model 관점에서는 "unregister 직후 즉시 재등록"과 구분되지 않아 active 자체는 a로
    // 복구될 수 있지만(model 단위 계약), 실제 DOM focus는 여전히 검색 input에 남아있어야
    // 한다 — 트리가 focus를 강탈하면 안 된다.
    expect(searchInput).toHaveFocus();
    expect(screen.getByRole('treeitem', { name: /^a/ })).not.toHaveFocus();
  });

  it('(R3, 9차 재검토 잔존 회귀) React StrictMode에서도 트리 밖으로 옮겨간 focus를 훔치지 않는다', () => {
    // 회귀 대상: 8차 재검토가 register 쪽 복구(`focusIfTreeStillOwnsFocus`)만 가드했다 —
    // 같은 identity effect의 cleanup에서 실행되는 focusRecoveredActiveItem(unregister로
    // 밀려난 active를 조상으로 복구)에는 가드가 없었다. StrictMode의 3-pass
    // mount(setup→cleanup→setup)에서: pass1의 register가 model의 activeNode를
    // a로 복구하지만(가드가 정상적으로 DOM focus는 차단) → pass2의 cleanup(unregister)이
    // 가드 없는 focusRecoveredActiveItem으로 root에 DOM focus를 끌어옴 → pass3의
    // register가 "이제 트리 안이 focus돼 있다"(2단계가 만든 상태)를 보고 containment
    // 검사를 통과시켜 결국 a로 focus를 훔친다 — 비-StrictMode에서는 이 3단계 왕복이
    // 없어 재현되지 않는다(바로 위 비-StrictMode 테스트는 통과).
    function Harness({ hasA }: { hasA: boolean }) {
      return (
        <StrictMode>
          <input aria-label="검색" />
          <Inspecta value={hasA ? { a: { v: 1 }, o: 1 } : { o: 1 }} />
        </StrictMode>
      );
    }

    const screen = render(<Harness hasA={true} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> a
    const aItem = screen.getByRole('treeitem', { name: /^a/ });
    expect(aItem).toHaveFocus();

    screen.rerender(<Harness hasA={false} />); // a 제거 → active/focus가 root로 복구
    expect(screen.getByRole('treeitem', { name: /^root/ })).toHaveFocus();

    const searchInput = screen.getByLabelText('검색');
    searchInput.focus(); // 사용자가 트리 밖 input으로 이동
    expect(searchInput).toHaveFocus();

    screen.rerender(<Harness hasA={true} />); // a 복귀

    expect(searchInput).toHaveFocus();
    expect(screen.getByRole('treeitem', { name: /^a/ })).not.toHaveFocus();
  });
});

/**
 * focus 소유권은 `document.activeElement`의 사후 스냅샷이 아니라 focusin/focusout으로
 * 명시적으로 추적해야 한다. 사후 추론은 shadow DOM에서 전역 document만 확인하고,
 * body 예외만으로 이전 소유를 증명할 수 없다.
 */
describe('focus 소유권 판정은 사후 스냅샷 추론이 아니라 focusin/focusout 기반 명시적 추적이어야 한다(10차 재검토 Critical 회귀)', () => {
  it('(C-1) shadow DOM 안에 렌더해도 keyboard(Home/ArrowDown)로 실제 DOM focus가 이동한다', () => {
    // 회귀 대상: 9차의 `focusNode` 가드가 전역 `document.activeElement`로 tree
    // container의 `.contains()`를 검사했다 — shadow DOM 안에서는 전역
    // document.activeElement가 shadow host를 가리키므로(shadow 안의 실제 focus
    // 대상이 아니다) 이 판정이 항상 실패해, ArrowDown/Home 등 keyboard 이동의
    // 유일한 focus 이동 경로(`focusNode`)가 아예 동작하지 않았다. 10차 수정은
    // `focusNode`에서 이 가드 자체를 제거했으므로(키보드 이동은 항상 트리 안
    // treeitem에서 발생한 keydown이라 가드가 불필요) shadow DOM 여부와 무관하게
    // 정상 동작해야 한다.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: 'open' });
    const mountPoint = document.createElement('div');
    shadowRoot.appendChild(mountPoint);

    try {
      const screen = render(<Inspecta value={{ a: 1, b: 2 }} />, { container: mountPoint });

      const root = focusRootViaHome(mountPoint);
      // 전역 document.activeElement는 shadow 안의 실제 focus 대상을 반영하지 않으므로
      // (shadow host를 가리킨다) shadowRoot.activeElement로 검증해야 한다.
      expect(shadowRoot.activeElement).toBe(root);
      expect(root).toHaveAttribute('tabindex', '0');

      fireEvent.keyDown(root, { key: 'ArrowDown' });

      const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
      expect(shadowRoot.activeElement).toBe(itemA);
      expect(itemA).toHaveAttribute('tabindex', '0');
    } finally {
      host.remove();
    }
  });

  it('(C-2 시나리오 A) 다른 viewer 인스턴스가 focus를 갖고 있어도, focus가 없던 viewer가 대신 focus를 훔쳐가지 않는다', () => {
    // 회귀 대상: 9차의 body 예외는 "이 트리의 item이 실제로 제거됐다"뿐 아니라 "전혀
    // 다른 viewer 인스턴스의 item이 제거됐다"에도 참이 된다. 사용자의 실제 focus는
    // viewer A의 a에 있는데, 두 viewer의 a가 동시에 제거되면 viewer B(focus를 가진
    // 적이 없다)도 자신의 root로 focus를 끌어올 수 있었다. 10차 수정은 viewer마다
    // 독립적인 treeHasFocusRef로 "내가 실제로 focus를 받은 적이 있는가"만 추적하므로,
    // 한 번도 focus를 받지 않은 viewer(B)는 복구를 시도하지 않는다.
    //
    // 테스트 순서(중요): "focus를 가졌던 쪽(A)"을 JSX상 먼저, "spurious active만 있는
    // 쪽(B)"을 나중에 선언한다. 같은 커밋 안에서 여러 형제의 effect cleanup이 도는
    // 순서는 대개 선언 순서를 따르므로, 가드가 없으면 나중에 실행되는 B의
    // focusRecoveredActiveItem 호출이 "마지막 승자"가 되어 A의 정당한 복구를 덮어써
    // 버그가 안정적으로 재현된다. (반대 순서로 배치하면 우연히 나중에 실행되는 A의
    // 정당한 호출이 "마지막 승자"가 되어 가드가 없어도 우연히 통과해버려, 회귀를
    // 잡아내지 못하는 취약한 테스트가 된다 — 실제로 처음엔 이 순서로 작성했다가
    // 가드를 bypass해도 통과하는 것을 발견하고서 순서를 바로잡았다.)
    function Harness({ hasA }: { hasA: boolean }) {
      const value = hasA ? { a: { v: 1 }, other: { v: 2 } } : { other: { v: 2 } };
      return (
        <>
          <div data-testid="viewer-a">
            <Inspecta value={value} />
          </div>
          <div data-testid="viewer-b">
            <Inspecta value={value} />
          </div>
        </>
      );
    }

    const screen = render(<Harness hasA={true} />);
    const viewerA = screen.getByTestId('viewer-a');
    const viewerB = screen.getByTestId('viewer-b');

    // viewer A: 사용자의 진짜 focus. root -> a로 keyboard 이동해 genuine DOM focus를
    // 만든다.
    const rootA = focusRootViaHome(viewerA);
    fireEvent.keyDown(rootA, { key: 'ArrowDown' }); // viewer A: root -> a
    const aInA = within(viewerA).getByRole('treeitem', { name: /^a/ });
    expect(aInA).toHaveFocus();

    // viewer B: pointerDown은 model의 active item만 옮기고 실제 DOM focus는 옮기지
    // 않는다(클릭 대상 focus를 방해하지 않으면서 owning item을 model에만 기억시키는
    // 경로 — DocumentNode의 handlePointerDown 참고). 이렇게 하면 viewer B의 model도
    // 'a'를 active item으로 기억하게 되어(제거 시 wasActive=true로 복구 시도 대상이
    // 됨) 실제로는 한 번도 genuine focus를 받은 적이 없는 상태를 만들 수 있다. 이
    // 설정이 없으면 model의 초기 active item이 우연히 'a'가 아닐 수 있어(register
    // 순서 비결정성) 버그를 재현하지 못한 채 테스트가 우연히 통과할 수 있다.
    const aInB = within(viewerB).getByRole('treeitem', { name: /^a/ });
    fireEvent.pointerDown(aInB);
    expect(aInB).not.toHaveFocus();

    // 두 viewer의 a가 동시에 제거된다 — viewer A는 genuine하게 focus를 받았었고,
    // viewer B는 model상 'a'가 active였지만 실제로 focus를 받은 적이 없다.
    screen.rerender(<Harness hasA={false} />);

    // focus는 여전히(genuine하게 focus를 갖고 있었던) viewer A의 root에 있어야 한다.
    expect(within(viewerA).getByRole('treeitem', { name: /^root/ })).toHaveFocus();
    const rootB = within(viewerB).getByRole('treeitem', { name: /^root/ });
    expect(rootB).not.toHaveFocus();
  });

  it('(C-2 시나리오 B) 아무 것도 focus되지 않은 상태에서 active item이 사라졌다 되돌아와도 focus를 훔치지 않는다', () => {
    // 회귀 대상: model은 "activeNode가 없으면 지금 등록되는 item을 즉시 active로
    // 삼는다"(ruling 5) — 페이지 로드 직후 사용자가 아무 것도 focus하지 않아도 어떤
    // item은 model 상 "active"가 된다. 9차의 body 예외(document.activeElement===body,
    // 즉 페이지 로드 직후의 평범한 상태에서도 참이다)는 이 model-active item이
    // unregister→register를 거치면(예: 데이터가 사라졌다 되돌아옴) 실제로 아무도
    // focus한 적이 없는데도 DOM focus를 끌어왔다. 10차 수정은 treeHasFocusRef가
    // focusin으로만 true가 되므로, 진짜 focus 이벤트가 한 번도 없었다면 복구가
    // 발동하지 않는다.
    function Harness({ hasA }: { hasA: boolean }) {
      const value = hasA ? { a: { v: 1 }, other: { v: 2 } } : { other: { v: 2 } };
      return <Inspecta value={value} />;
    }

    const screen = render(<Harness hasA={true} />);
    expect(document.activeElement).toBe(document.body);

    screen.rerender(<Harness hasA={false} />);
    screen.rerender(<Harness hasA={true} />);

    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('treeitem', { name: /^a/ })).not.toHaveFocus();
  });

  it('(P6, 11차 재검토 Critical) 트리 밖 빈 영역으로 blur된 뒤 트리 밖 input이 진짜 focus를 가져가면, active item이 제거돼도 그 input에서 focus를 훔치지 않는다', () => {
    // 회귀 대상: item 제거로 인한 blur(relatedTarget=null, 정당한 복구 대상)와 "트리 밖
    // 비-focusable 영역 클릭"으로 인한 blur(relatedTarget=null, 복구 대상 아님)는 브라우저
    // 이벤트 수준에서 서로 구분되지 않는다(11차 재검토가 실제 Chromium에서 계측). 10차
    // 수정은 이 애매한 blur를 만나면 판정을 보류(treeHasFocusRef 유지)했는데, 그 뒤 트리
    // 밖 다른 요소(예: 이 input)로 진짜 focus가 옮겨가도 그 전환은 트리 컨테이너를
    // 거치지 않으므로(source도 target도 트리 밖) treeHasFocusRef가 절대 교정되지 않았다
    // — 이후 active item이 제거되면 이 stale한 true를 근거로 input에서 focus를 훔쳐왔다.
    // 11차 수정은 복구가 실제로 필요한 시점(treeOwnsFocus 호출 시점)에
    // container.getRootNode().activeElement로 "지금 이 순간" 실제 focus 상태를 다시
    // 확인해 이 staleness를 바로잡는다.
    //
    // jsdom은 "노드 제거로 인한 blur" 이벤트 자체는 쏘지 않지만(10차 재검토 실측),
    // 명시적 .blur()/.focus() 호출은 정상적으로 처리하므로 "빈 영역 클릭"(relatedTarget=
    // null인 명시적 blur)과 "트리 밖 input으로 진짜 focus 이동"(트리를 거치지 않는 별도
    // 전이)의 조합은 jsdom에서도 재현 가능하다 — 다만 이 메커니즘의 가장 신뢰할 수 있는
    // 증거는 실제 Chromium(browser-test/focus-recovery.spec.ts)이다.
    function Harness({ hasX }: { hasX: boolean }) {
      const value = hasX ? { x: { y: 1 }, other: { v: 2 } } : { other: { v: 2 } };
      return (
        <>
          <Inspecta value={value} />
          <input aria-label="outside-input" />
        </>
      );
    }

    const screen = render(<Harness hasX={true} />);
    const root = focusRootViaHome(document.body);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> x
    const itemX = screen.getByRole('treeitem', { name: /^x/ });
    expect(itemX).toHaveFocus();

    // 트리 밖 빈 영역 클릭을 흉내낸다 — relatedTarget=null인 blur(빈 영역은 focusable하지
    // 않으므로 실제 브라우저도 이 이벤트만 쏘고 아무 것도 focus하지 않는다).
    itemX.blur();
    expect(document.activeElement).toBe(document.body);

    // 트리와 무관하게, 나중에 트리 밖 input으로 진짜 focus가 옮겨간다.
    const outsideInput = screen.getByRole('textbox', { name: 'outside-input' });
    outsideInput.focus();
    expect(outsideInput).toHaveFocus();

    // active item(x)이 제거된다.
    screen.rerender(<Harness hasX={false} />);

    // 트리 밖 input이 여전히 focus를 유지해야 한다 — 트리가 그 focus를 훔쳐가면 안 된다.
    expect(outsideInput).toHaveFocus();
  });

  it('(P6-shadow, 12차 재검토 Critical) shadow DOM 안에서도 트리 밖으로 진짜 이동한 focus를 훔쳐오지 않는다', () => {
    // 회귀 대상: 11차의 재확인은 `container.getRootNode()`(container 자신이 속한
    // shadow root)의 `activeElement`만 봤다 — viewer를 shadow root 안에 렌더한 상태에서
    // focus가 shadow **밖**(light DOM)으로 실제로 이동하면 그 shadow root 안에는 아무
    // 것도 focus돼 있지 않으므로 `ShadowRoot.activeElement`는 정확히 `null`을 반환한다.
    // 11차 코드는 이를 "아무 것도 focus 안 됨"(허용)으로 오판해 트리 밖으로 진짜 이동한
    // focus를 여전히 shadow 안 root treeitem으로 훔쳐올 수 있었다. 12차 수정은
    // `document.activeElement`에서 시작해 shadow 경계를 끝까지 따라 내려가는
    // `getDeepActiveElement()`로 이 문제를 없앤다 — light DOM에 있는 진짜 focus 대상을
    // 정확히 찾아내 container 밖임을 올바르게 판정한다.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: 'open' });
    const mountPoint = document.createElement('div');
    shadowRoot.appendChild(mountPoint);
    // outside-input/empty-area는 shadow 밖(light DOM)에 둔다 — P6와 동일한 구성이지만
    // 이번엔 shadow 경계를 하나 더 두어 11차 수정의 shadow 맹점을 재현한다.
    const outsideInput = document.createElement('input');
    document.body.appendChild(outsideInput);

    try {
      function Harness({ hasX }: { hasX: boolean }) {
        const value = hasX ? { x: { y: 1 }, other: { v: 2 } } : { other: { v: 2 } };
        return <Inspecta value={value} />;
      }

      const screen = render(<Harness hasX={true} />, { container: mountPoint });
      const root = focusRootViaHome(mountPoint);
      fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> x
      const itemX = screen.getByRole('treeitem', { name: /^x/ });
      expect(shadowRoot.activeElement).toBe(itemX);

      // 트리 밖(shadow 밖) 빈 영역 클릭을 흉내낸다 — relatedTarget=null인 blur.
      itemX.blur();
      expect(shadowRoot.activeElement).toBeNull();

      // 트리와 무관하게, 나중에 shadow 밖 input으로 진짜 focus가 옮겨간다.
      outsideInput.focus();
      expect(document.activeElement).toBe(outsideInput);
      expect(shadowRoot.activeElement).toBeNull();

      // active item(x)이 제거된다.
      screen.rerender(<Harness hasX={false} />);

      // shadow 밖 input이 여전히 focus를 유지해야 한다 — shadow 안 트리가 그 focus를
      // 훔쳐가면 안 된다.
      expect(document.activeElement).toBe(outsideInput);
      expect(shadowRoot.activeElement).toBeNull();
    } finally {
      host.remove();
      outsideInput.remove();
    }
  });

  it('(재현 B, 12차 재검토 Important — 13차 재검토로 재설계) 폼이 트리 안 다른 treeitem으로 focus가 옮겨간 상태에서 강제 취소돼도, 이후 진짜 active item(자기 자신) 제거의 정당한 복구를 막지 않는다', () => {
    // 회귀 대상: 11차의 재확인은 containment 검사가 없어서 "지금 활성 요소가 container
    // 안(트리 안 다른 treeitem)"인 경우에도 "이 트리와 무관한 다른 무언가"로 오판해
    // treeHasFocusRef를 false로 오염시켰다. 이 오염은 그 뒤에 벌어지는 완전히 별개의
    // (그리고 명백히 정당한) active item 제거 복구까지 조용히 막아버린다.
    //
    // model의 active item과
    // a인데 DOM focus는 b에 있는 상태에서 a를 제거하면 root로 복구된다"를 정답으로
    // 단언했다 — 하지만 이건 그 자체로 틀린 기대다(그 상황에선 b가 정당하게 focus를
    // 갖고 있으므로 root로 뺏어오면 안 된다 — 아래 P1 테스트가 이 경우를 정확히
    // 검증한다). "오염 금지"만 순수하게 검증하려면, 폼 취소로 인한 canRecoverFocusNow
    // 호출("b" 폼을 취소, 이 시점 실제 focus는 트리 안 다른 곳인 c)과, 그 뒤에 벌어지는
    // 완전히 별개의 "정당한 복구"(a 자신이 실제로 focus된 채 제거됨)를 서로 다른
    // 노드로 분리해야 한다.
    //
    // 재현: b에 편집 폼을 연다 → (키보드 nav를 거치지 않고) DOM focus만 c로 직접
    // 옮긴다(model의 active item은 여전히 b다) → b와 무관한 값 변경으로 b의 폼이
    // 강제 취소된다(formCancelFocusToken). 이 시점에 실제 focus는 c(트리 안)에 있다 —
    // 13차 수정이 있어야 이 재확인이 이동을 승인하지 않으면서도(c의 focus를 빼앗지
    // 않으면서도) treeHasFocusRef를 오염시키지 않는다. 그 다음 a로 keyboard 이동해(model
    // active와 DOM focus 둘 다 a) a 자신을 데이터에서 제거해 가장 가까운 생존
    // 조상(root)으로 focus가 복구되는지 확인한다.
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1, b: 1, c: 1, d: 1 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> a
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /^a Number 1/ }), { key: 'ArrowDown' }); // a -> b
    const itemB = screen.getByRole('treeitem', { name: /^b Number 1/ });
    expect(itemB).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Edit b value/ }));
    expect(screen.getByRole('textbox', { name: /^b value/ })).toHaveFocus();

    // 키보드 nav/pointerdown을 거치지 않고 DOM focus만 c로 옮긴다 — model의 active
    // item은 여전히 b다.
    const itemC = screen.getByRole('treeitem', { name: /^c Number 1/ });
    itemC.focus();
    expect(itemC).toHaveFocus();

    // b와 무관한 값 변경(d) — snapshot이 교체되며 b의 열린 폼이 강제 취소된다.
    screen.rerender(<Inspecta value={{ a: 1, b: 1, c: 1, d: 99 }} onChange={onChange} />);
    expect(screen.queryByRole('textbox', { name: /^b value/ })).not.toBeInTheDocument();

    // 이동은 승인되지 않았어야 한다 — c가 여전히 focus를 갖고 있어야 한다(13차가 고친
    // "강탈" 버그가 재발하지 않았음을 이 자리에서도 함께 확인한다).
    expect(itemC).toHaveFocus();

    // a로 keyboard 이동한다 — Home은 root로 이동하므로(가장 먼저인 visible item),
    // ArrowDown을 한 번 더 눌러 a까지 이동해야 model active와 실제 DOM focus 둘 다
    // a가 된다.
    fireEvent.keyDown(itemC, { key: 'Home' });
    expect(root).toHaveFocus();
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> a
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    // a 자신을 제거한다 — 방금 진짜로 focus를 갖고 있었으므로 명백히 정당한 복구 대상이다.
    screen.rerender(<Inspecta value={{ b: 1, c: 1, d: 99 }} onChange={onChange} />);

    // treeHasFocusRef가 앞선 b 폼 취소 재확인에서 오염되지 않았어야, 가장 가까운 생존
    // 조상(root)으로 focus가 복구된다. 오염됐다면 focus가 body로 유실된다.
    expect(root).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('(P1, 13차 재검토 Important) model-active와 실제 DOM focus가 다른 노드에 있는 상태에서 model-active를 제거해도, 실제로 focus를 갖고 있던 노드에서 focus를 빼앗지 않는다', () => {
    // 회귀 대상: 12차의 `treeOwnsFocus` 분기 2는 "container.contains(deepActive)"일 때
    // `true`를 반환했고, 모든 호출자가 이를 "지금 옮겨도 된다"로 해석했다. model의
    // active item(a)과 실제 DOM focus(b)가 다른 노드에 있는 상태에서 a가 제거되면,
    // `focusRecoveredActiveItem`은 `model.getActiveItem()`(unregister가 이미 조상으로
    // 옮겨둔 새 active, 보통 root)으로 `focusNode`를 호출한다 — canRecoverFocusNow()가
    // 이 시점 실제 focus(b, 트리 안)를 보고 `true`를 반환하면 이 이동이 승인돼 b가
    // 정당하게 갖고 있던 focus를 강탈해 root로 옮겨버린다. 13차 수정은 분기 2가
    // `false`(이동 불허)를 반환하므로 b가 focus를 유지한다.
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1, b: 2 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> a (model active = a)
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    // 키보드 nav/pointerdown을 거치지 않고 DOM focus만 b로 옮긴다 — model의 active
    // item은 여전히 a다.
    const itemB = screen.getByRole('treeitem', { name: /^b Number 2/ });
    itemB.focus();
    expect(itemB).toHaveFocus();

    // model상 여전히 active인 a를 제거한다 — 실제로 focus를 갖고 있던 건 b다.
    screen.rerender(<Inspecta value={{ b: 2 }} onChange={onChange} />);

    // b가 실제로 갖고 있던 focus를 빼앗기면 안 된다.
    expect(itemB).toHaveFocus();
    expect(root).not.toHaveFocus();
  });

  it('(재현 C, 13차 재검토 Important) 무관한 데이터 변경으로 폼이 강제 취소돼도, 트리 안 toggle 버튼에 있던 실제 focus를 부모 treeitem이 빼앗지 않는다', () => {
    // 회귀 대상(reviewer가 실제 Chromium에서 확인): a treeitem에 focus → "a 값 편집"
    // 버튼 클릭(focus가 textarea로 이동, a의 폼이 열림) → b의 펼침/접기 toggle 버튼을
    // 클릭(focus가 이제 이 toggle 버튼에 있음 — 트리 안이지만 treeitem이 아니다) →
    // 무관한 데이터(c)가 외부에서 변경돼 a의 열린 폼이 강제 취소된다
    // (formCancelFocusToken) → 이 시점 실제 focus는 방금 사용자가 누른 toggle
    // 버튼(container.contains()가 true)이므로 12차의 분기 2가 `true`를 반환해 focus가
    // toggle 버튼에서 a treeitem으로 강제로 튀었다. 13차 수정은 분기 2가 `false`(이동
    // 불허)를 반환하므로 toggle 버튼이 focus를 유지한다.
    const onChange = vi.fn();
    const screen = render(
      <Inspecta value={{ a: 1, b: { z: 2 }, c: 1 }} onChange={onChange} />,
    );
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' }); // root -> a
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    expect(screen.getByRole('textbox', { name: /^a value/ })).toHaveFocus();

    // b의 펼침/접기 toggle 버튼을 클릭한다 — 트리 안이지만 treeitem이 아니다. jsdom은
    // 실제 브라우저와 달리 버튼 클릭의 기본 동작(클릭 시 그 버튼으로 focus 이동)을
    // 구현하지 않으므로 명시적으로 focus한다(실제 브라우저에서 사용자가 버튼을 클릭하면
    // 자연히 벌어지는 일을 재현 — 이 테스트가 검증하려는 것은 클릭 자체가 아니라 "클릭
    // 이후 toggle 버튼에 남아 있는 focus"이므로 이 방식이 동등하다).
    const toggleButton = screen.getByRole('button', { name: /^b.*collapse/ });
    fireEvent.click(toggleButton);
    toggleButton.focus();
    expect(toggleButton).toHaveFocus();

    // a와 무관한 값 변경(c) — snapshot이 교체되며 a의 열린 폼이 강제 취소된다.
    screen.rerender(<Inspecta value={{ a: 1, b: { z: 2 }, c: 99 }} onChange={onChange} />);
    expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();

    // toggle 버튼이 여전히 focus를 갖고 있어야 한다 — a treeitem으로 강탈되면 안 된다.
    expect(toggleButton).toHaveFocus();
    expect(itemA).not.toHaveFocus();
  });
});

describe('여러 viewer 독립 상태와 nested-control key 격리', () => {
  it('viewer마다 model이 독립적이고, 자식 button에서 발생한 keydown은 tree 이동으로 처리되지 않는다', () => {
    const screen = render(
      <>
        <Inspecta value={{ a: 1, b: 2 }} name="viewerA" />
        <Inspecta value={{ a: 1, b: 2 }} name="viewerB" />
      </>,
    );
    const trees = screen.getAllByRole('tree');
    const treeA = within(trees[0]!);
    const rootA = focusRootViaHome(trees[0]!);
    const rootB = focusRootViaHome(trees[1]!);
    rootA.focus();

    fireEvent.keyDown(rootA, { key: 'ArrowDown' });

    const childA = treeA.getByRole('treeitem', { name: /^a Number 1/ });
    expect(childA).toHaveFocus();
    expect(childA).toHaveAttribute('tabindex', '0');
    expect(rootA).toHaveAttribute('tabindex', '-1');

    // viewer B는 전혀 영향받지 않는다 — 독립된 model 인스턴스.
    expect(rootB).toHaveAttribute('tabindex', '0');
    expect(rootB).not.toHaveFocus();

    // nested control(복사 버튼) 위에서 발생한 keydown은 무시된다
    // (event.target !== event.currentTarget이므로 tree 이동으로 처리하지 않는다).
    const copyButtonA = treeA.getByRole('button', { name: /^Copy a/ });
    copyButtonA.focus();
    expect(copyButtonA).toHaveFocus();
    const notPrevented = fireEvent.keyDown(copyButtonA, { key: 'ArrowDown' });
    expect(notPrevented).toBe(true);
    expect(copyButtonA).toHaveFocus();
  });
});

describe('type-ahead fallback이 처리하지 않은 key는 preventDefault하지 않는다', () => {
  it('Space는 어떤 label과도 매칭되지 않아도 네이티브 스크롤 동작을 막지 않는다', () => {
    const screen = render(<Inspecta value={{ alpha: 1, bravo: 2 }} />);
    const root = focusRootViaHome(screen.container);

    // Space는 type-ahead 후보로 취급되지 않으므로 preventDefault되지 않는다
    // (dispatchEvent가 true를 반환 = 취소되지 않음).
    const spaceResult = fireEvent.keyDown(root, { key: ' ' });
    expect(spaceResult).toBe(true);
    // active item도 바뀌지 않는다.
    expect(root).toHaveFocus();
    expect(root).toHaveAttribute('tabindex', '0');
  });

  it('Ctrl+C 같은 모디파이어+단일 문자 조합은 type-ahead로 소비되지 않고 네이티브 단축키를 막지 않는다', () => {
    const screen = render(<Inspecta value={{ alpha: 1, bravo: 2, charlie: 3 }} />);
    const root = focusRootViaHome(screen.container);

    // 'c'로 시작하는 label(charlie)이 존재하지만, Ctrl 모디파이어가 있으므로
    // type-ahead 매칭 자체를 시도하지 않고 네이티브 복사 단축키를 그대로 통과시킨다.
    const ctrlCResult = fireEvent.keyDown(root, { key: 'c', ctrlKey: true });
    expect(ctrlCResult).toBe(true);
    expect(root).toHaveFocus();
    expect(root).toHaveAttribute('tabindex', '0');
  });
});

describe('pointer down으로 owning item 기억', () => {
  it('클릭 대상 focus를 방해하지 않으면서 owning item을 model에 기억시킨다', () => {
    const screen = render(<Inspecta value={{ a: 1, b: 2, c: 3 }} />);
    const rootItem = focusRootViaHome(screen.container);
    expect(rootItem).toHaveAttribute('tabindex', '0');

    const copyButtonB = screen.getByRole('button', { name: /^Copy b/ });
    copyButtonB.focus();
    expect(copyButtonB).toHaveFocus();

    fireEvent.pointerDown(copyButtonB);

    // 클릭 대상(button)의 focus는 방해받지 않는다.
    expect(copyButtonB).toHaveFocus();

    // owning item(b)이 active로 기억되어 tabIndex invariant가 옮겨간다.
    const itemB = screen.getByRole('treeitem', { name: /^b Number 2/ });
    expect(itemB).toHaveAttribute('tabindex', '0');
    expect(rootItem).toHaveAttribute('tabindex', '-1');

    // 이후 keyboard 이동은 b를 기준으로 이어진다.
    fireEvent.keyDown(itemB, { key: 'ArrowDown' });
    const itemC = screen.getByRole('treeitem', { name: /^c Number 3/ });
    expect(itemC).toHaveFocus();
  });
});

/**
 * interaction model이 collection expansion의 유일한 source가 되면서
 * 추가된 Right/Left/collection Enter keyboard 규약(표준 WAI-ARIA treeview 패턴)을 검증한다.
 */
describe('ArrowRight/ArrowLeft/Enter로 collection을 펼치고 접는다', () => {
  it('ArrowRight: 접힌 collection은 펼치기만 하고(focus 유지), 펼쳐진 collection은 첫 자식으로 이동한다', () => {
    const screen = render(<Inspecta value={{ nested: { a: 1, b: 2 } }} collapsed={1} />);
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    nested.focus();
    expect(nested).toHaveAttribute('aria-expanded', 'false');

    const firstPress = fireEvent.keyDown(nested, { key: 'ArrowRight' });
    expect(firstPress).toBe(false); // 처리했으므로 preventDefault됨
    expect(nested).toHaveAttribute('aria-expanded', 'true');
    expect(nested).toHaveFocus(); // 펼치기만 하고 focus는 그대로 유지한다

    fireEvent.keyDown(nested, { key: 'ArrowRight' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus(); // 두 번째 Right는 이미 펼쳐져 있으므로 첫 자식으로 이동한다
  });

  it('ArrowRight: leaf(scalar) item에서는 아무 일도 하지 않는다(preventDefault하지 않는다)', () => {
    const screen = render(<Inspecta value={{ a: 1 }} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    const result = fireEvent.keyDown(itemA, { key: 'ArrowRight' });
    expect(result).toBe(true); // 처리하지 않았으므로 preventDefault되지 않는다
    expect(itemA).toHaveFocus();
  });

  it('ArrowLeft: 펼쳐진 collection은 접고, 접혀 있거나 leaf면 부모로 이동한다', () => {
    const screen = render(<Inspecta value={{ nested: { a: 1 } }} collapsed={1} />);
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    fireEvent.click(screen.getByRole('button', { name: /^nested.*expand/ }));
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    // leaf(a)에서 Left를 누르면 부모(nested)로 이동한다.
    fireEvent.keyDown(itemA, { key: 'ArrowLeft' });
    expect(nested).toHaveFocus();
    expect(nested).toHaveAttribute('aria-expanded', 'true');

    // 펼쳐진 nested에서 Left를 누르면 접는다(focus는 유지).
    const collapsePress = fireEvent.keyDown(nested, { key: 'ArrowLeft' });
    expect(collapsePress).toBe(false);
    expect(nested).toHaveAttribute('aria-expanded', 'false');
    expect(nested).toHaveFocus();

    // 이미 접혀 있는 nested에서 다시 Left를 누르면 부모(root)로 이동한다.
    fireEvent.keyDown(nested, { key: 'ArrowLeft' });
    const root = screen.getByRole('treeitem', { name: /^root/ });
    expect(root).toHaveFocus();
  });

  it('ArrowLeft: 부모가 없는 leaf root에서는 아무 일도 하지 않는다', () => {
    // scalar root(leaf, isExpandable=false)이면서 부모도 없는 경우를 확인한다.
    // object/array root라면 ArrowLeft가 "펼쳐진 collection을 접는다" 규칙에 먼저 해당하므로
    // 이 케이스와 구분하기 위해 scalar 값을 쓴다.
    const screen = render(<Inspecta value={42} />);
    const root = screen.getByRole('treeitem', { name: /^root/ });
    root.focus();

    const result = fireEvent.keyDown(root, { key: 'ArrowLeft' });
    expect(result).toBe(true); // 처리하지 않았으므로 preventDefault되지 않는다
    expect(root).toHaveFocus();
  });

  it('Enter: collection을 펼친다(이미 펼쳐져 있으면 그대로 유지) — scalar Enter는 건드리지 않는다', () => {
    const screen = render(<Inspecta value={{ nested: { a: 1 } }} collapsed={1} />);
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    nested.focus();

    const expandPress = fireEvent.keyDown(nested, { key: 'Enter' });
    expect(expandPress).toBe(false);
    expect(nested).toHaveAttribute('aria-expanded', 'true');

    // 이미 펼쳐진 상태에서 Enter를 눌러도 접히지 않는다(collection Enter는 펼침 트리거일 뿐이다).
    fireEvent.keyDown(nested, { key: 'Enter' });
    expect(nested).toHaveAttribute('aria-expanded', 'true');

    // scalar(leaf) Enter는 이 작업(A) 소관이 아니므로 아무 것도 하지 않는다(작업 B가 activation을 담당).
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();
    const scalarEnterResult = fireEvent.keyDown(itemA, { key: 'Enter' });
    expect(scalarEnterResult).toBe(true); // 처리하지 않았으므로 preventDefault되지 않는다
  });
});

/**
 * array range group(`groupArraysAfterLength`)이 synthetic identity를
 * 가진 keyboard treeitem으로 승격된다. 라벨(`[start-end]`)과 클릭 펼치기/접기 UX는 동결
 * 대상이므로 기존 `test/array-group.test.tsx`가 그대로 검증한다 — 여기서는 keyboard treeitem
 * 자격(등록, tabIndex, Right/Left/Enter, Up/Down 참여)만 검증한다.
 */
describe('array-group의 keyboard treeitem 승격', () => {
  it('array-group이 treeitem으로 등록되어 Up/Down/Right/Left/Enter로 다른 treeitem과 동일하게 탐색된다', () => {
    const items = Array.from({ length: 5 }, (_, index) => index * 10);
    const screen = render(<Inspecta value={{ list: items }} groupArraysAfterLength={2} />);

    // model의 active item을 정확히 추적하기 위해 DOM .focus()가 아니라 keyboard 이동으로
    // list까지 이동한다(다른 테스트의 focusRootViaHome과 같은 이유 — 초기 active item은
    // React effect 실행 순서상 root가 아닐 수 있다).
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const list = screen.getByRole('treeitem', { name: /^list/ });
    expect(list).toHaveFocus();
    fireEvent.keyDown(list, { key: 'ArrowDown' });

    const group0 = screen.getByRole('treeitem', { name: /Index 0-1/ });
    expect(group0).toHaveFocus();
    expect(group0).toHaveAttribute('tabindex', '0');
    expect(group0).toHaveAttribute('aria-expanded', 'false');
    expect(list).toHaveAttribute('tabindex', '-1');

    // ArrowRight: 접혀 있으므로 펼치기만 한다(focus 유지).
    fireEvent.keyDown(group0, { key: 'ArrowRight' });
    expect(group0).toHaveAttribute('aria-expanded', 'true');
    expect(group0).toHaveFocus();

    // 두 번째 ArrowRight: 펼쳐졌으므로 첫 자식(index 0)으로 이동한다.
    fireEvent.keyDown(group0, { key: 'ArrowRight' });
    const item0 = screen.getByRole('treeitem', { name: /^0 Number 0/ });
    expect(item0).toHaveFocus();

    // ArrowDown으로 그룹 내부를 순회하다 다음 그룹으로 넘어간다(DFS 순서에 synthetic identity가 참여).
    fireEvent.keyDown(item0, { key: 'ArrowDown' });
    const item1 = screen.getByRole('treeitem', { name: /^1 Number 10/ });
    expect(item1).toHaveFocus();

    fireEvent.keyDown(item1, { key: 'ArrowDown' });
    const group1 = screen.getByRole('treeitem', { name: /Index 2-3/ });
    expect(group1).toHaveFocus();
    expect(group1).toHaveAttribute('aria-expanded', 'false'); // 두 번째 그룹은 아직 접힌 채다

    // ArrowLeft: leaf(item1)에서 부모(group0)로 이동 -> 펼쳐진 group0에서 Left -> 접힌다.
    fireEvent.keyDown(item1, { key: 'ArrowLeft' });
    expect(group0).toHaveFocus();
    fireEvent.keyDown(group0, { key: 'ArrowLeft' });
    expect(group0).toHaveAttribute('aria-expanded', 'false');
    expect(group0).toHaveFocus();

    // Enter로도 group을 펼칠 수 있다.
    fireEvent.keyDown(group0, { key: 'Enter' });
    expect(group0).toHaveAttribute('aria-expanded', 'true');
  });

  it('클릭으로 펼친 group도 이후 keyboard로 접근 가능한 treeitem이다(기존 UX와 model 등록이 함께 동작)', () => {
    const items = Array.from({ length: 5 }, (_, index) => index * 10);
    const screen = render(<Inspecta value={{ list: items }} groupArraysAfterLength={2} />);

    fireEvent.click(screen.getByRole('button', { name: /Index 0-1 expand/ }));
    const group0 = screen.getByRole('treeitem', { name: /Index 0-1/ });
    expect(group0).toHaveAttribute('aria-expanded', 'true');

    // pointerdown으로 owning item(group0)을 model active item으로 기억시킨 뒤 keyboard로 이동한다
    // pointerdown으로 owning item을 기억하는 계약과 같은 방식이다.
    group0.focus();
    fireEvent.pointerDown(group0);
    fireEvent.keyDown(group0, { key: 'ArrowDown' });
    const item0 = screen.getByRole('treeitem', { name: /^0 Number 0/ });
    expect(item0).toHaveFocus();
  });

  it('groupArraysAfterLength 변경으로 group 0의 key는 유지된 채(unmount 없이) rangeLabel만 바뀌어도 model에 등록된 label이 함께 갱신된다', () => {
    // DocumentNode/DocumentArrayGroup의 identity/field-sync effect를 공유 hook으로
    // 추출하기 전에 고정해야 할 회귀 대상. 이 field-sync effect가 실제로 커버해야
    // 하는 트리거는 배열 원소 삭제가 아니라
    // (뒤따르는 모든 원소의 index path가 바뀌어 key 자체가 달라지므로 그냥
    // 재mount된다) groupArraysAfterLength prop 변경이다 — group 0의 children[0]은
    // 항상 배열 index 0이라 key(`childKey`)가 그대로 유지돼 컴포넌트 instance는
    // 살아남고, field-sync effect만 실행돼 rangeLabel을 model에 다시 등록해야 한다.
    // 이 경로는 이전에 어떤 테스트도 커버하지 않았다(array-group.test.tsx는
    // 렌더링/편집 offset만 검증).
    //
    // treeitem의 aria-label은 render prop(rangeLabel)에서 바로 나오므로 field-sync
    // effect 없이도 갱신된다 — "model.register()가 실제로 새 label로 다시 불렸는가"는
    // type-ahead로만 관측할 수 있다(model.typeAhead는 등록된 label을 검색하지 render
    // prop을 보지 않는다). group 0의 변경 전 label과 정확히 같은 문자열("0-1")을 가진
    // 결정용 property를 심어, 이 property(decoy)로 이동하려면 group 0의 label이 실제로
    // "0-3"으로 갱신돼 더 이상 "0-1"과 매칭되지 않아야 한다 — 만약 model 등록이 갱신되지
    // 않았다면(회귀) type-ahead 검색이 decoy보다 먼저 group 0에서 멈춘다.
    const items = Array.from({ length: 5 }, (_, index) => index * 10);
    const value = { list: items, '0-1': 'decoy' };
    const screen = render(<Inspecta value={value} groupArraysAfterLength={2} />);

    const group0Before = screen.getByRole('treeitem', { name: 'Index 0-1' });
    screen.rerender(<Inspecta value={value} groupArraysAfterLength={4} />);
    const group0After = screen.getByRole('treeitem', { name: 'Index 0-3' });
    // 같은 DOM node가 살아남아야 한다 — unmount+remount가 아니라 field-sync effect만
    // 실행됐다는 증거다.
    expect(group0After).toBe(group0Before);

    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: '0' });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: '-' });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: '1' });

    const decoy = screen.getByRole('treeitem', { name: /^0-1/ });
    expect(decoy).toHaveFocus();
    expect(group0After).not.toHaveFocus();
  });
});

/**
 * `DocumentNode`의 `forceExpanded`와
 * `DocumentArrayGroup`의 `forceOpen`이 render 단계에서 동기적으로
 * `model.setExpanded(...)`를 호출해 "Cannot update a component (`DocumentNode`)
 * while rendering a different component" React 경고와 cascading 이중 렌더를
 * 유발하지 않고, 두 경로 모두 commit 이후(`useEffect`)에 model을 변경하는지 검증한다.
 */
describe('forceExpanded/forceOpen는 render 중 다른 컴포넌트를 갱신하지 않는다', () => {
  it('DocumentNode의 forceExpanded(조상 강제 펼침) 경로에서 render-phase 갱신 경고가 발생하지 않는다', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const shared = { value: 1 };
    // 얕은 occurrence(shallow.mid.inner.canonicalSlot)가 canonical, 깊은
    // occurrence(deep.d1.d2.d3.pointerSlot)가 "Shared Reference" 포인터다.
    // canonical 경로의 조상 3단계(shallow/mid/inner)를 모두 개별적으로 접어야
    // 한 번의 reference 탐색이 여러 depth를 동시에 강제로 펼치게 되어, 단일
    // depth 강제 펼침(자기 자신의 render 안에서 자기 자신을 갱신하는 "self"
    // 케이스, React가 경고 없이 허용하는 파생 상태 패턴)과 달리 조상->자손으로
    // 이어지는 cascading 갱신이 실제로 재현된다(회귀 전에는 여기서 콘솔 경고가
    // 발생했다 — 리뷰의 Profiler 실측 "nested-update" 2회와 동일한 근본 원인).
    const root = {
      shallow: { mid: { inner: { canonicalSlot: shared } } },
      deep: { d1: { d2: { d3: { pointerSlot: shared } } } },
    };
    const screen = render(<Inspecta value={root} />);

    fireEvent.click(screen.getByRole('button', { name: /^shallow.*collapse/ }));
    fireEvent.click(screen.getByText('Shared Reference'));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^canonicalSlot/ })).toHaveFocus();
    });

    const renderPhaseWarning = errorSpy.mock.calls.find((call) =>
      String(call[0]).includes('Cannot update a component'),
    );
    expect(renderPhaseWarning).toBeUndefined();
    errorSpy.mockRestore();
  });

  it('DocumentArrayGroup의 forceOpen(그룹 강제 펼침) 경로에서 render-phase 갱신 경고가 발생하지 않는다', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const shared = { marker: 'target' };
    const list = Array.from({ length: 150 }, (_, index) => (index === 120 ? shared : index));
    const screen = render(<Inspecta value={{ list, wrapper: { later: shared } }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Shared Reference' }));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /120 Object 1/ })).toHaveFocus();
    });

    const renderPhaseWarning = errorSpy.mock.calls.find((call) =>
      String(call[0]).includes('Cannot update a component'),
    );
    expect(renderPhaseWarning).toBeUndefined();
    errorSpy.mockRestore();
  });
});

/**
 * 이동(Up/Down/Home/End/type-ahead)과 activation(onSelect)을 분리한다.
 * 두 동작이 서로 영향을 주지 않는다는 계약을 회귀 테스트로 고정한다.
 */
describe('이동 key는 activation(onSelect)을 호출하지 않는다', () => {
  it('ArrowDown/ArrowUp/Home/End/type-ahead 이동은 onSelect를 한 번도 호출하지 않는다', () => {
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ alpha: 1, bravo: 2 }} onSelect={onSelect} />);
    const root = focusRootViaHome(screen.container);

    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const itemAlpha = screen.getByRole('treeitem', { name: /^alpha Number 1/ });
    fireEvent.keyDown(itemAlpha, { key: 'ArrowDown' });
    const itemBravo = screen.getByRole('treeitem', { name: /^bravo Number 2/ });
    fireEvent.keyDown(itemBravo, { key: 'ArrowUp' });
    fireEvent.keyDown(itemAlpha, { key: 'Home' });
    fireEvent.keyDown(root, { key: 'End' });
    fireEvent.keyDown(itemBravo, { key: 'b' });

    expect(onSelect).not.toHaveBeenCalled();
  });
});

/**
 * scalar Enter와 selectable node(canSelect) Space가 activation을
 * 정확히 한 번 발생시킨다. reference Enter는 activation이 아니라 navigateReference다.
 * collection Enter는 작업 A의 expansion 전용이며 activation을 침범하지 않는다.
 */
describe('scalar Enter / selectable node Space의 activation', () => {
  it('scalar Enter는 actions.select(node)를 정확히 한 번 호출한다', () => {
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onSelect={onSelect} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    const result = fireEvent.keyDown(itemA, { key: 'Enter' });
    expect(result).toBe(false); // 처리했으므로 preventDefault됨
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: [{ kind: 'property', key: 'a', label: 'a' }] }),
    );
  });

  it('onSelect가 없으면 scalar Enter는 아무 것도 하지 않는다(preventDefault하지 않는다)', () => {
    const screen = render(<Inspecta value={{ a: 1 }} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    const result = fireEvent.keyDown(itemA, { key: 'Enter' });
    expect(result).toBe(true);
  });

  it('collection Enter는 canSelect가 true여도 펼치기만 하고 activation을 호출하지 않는다', () => {
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta value={{ nested: { a: 1 } }} collapsed={1} onSelect={onSelect} />,
    );
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    nested.focus();

    fireEvent.keyDown(nested, { key: 'Enter' });
    expect(nested).toHaveAttribute('aria-expanded', 'true');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('reference Enter는 activation 대신 target으로 이동한다(select는 호출되지 않는다)', async () => {
    const onSelect = vi.fn();
    const target = { value: 1 };
    const root = { wrapper: { reference: target }, branch: { nested: { target } } };
    const screen = render(<Inspecta value={root} onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: /^wrapper.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^reference/ })).not.toBeInTheDocument();

    const pointerItem = screen.getByRole('treeitem', { name: /^target Shared Reference/ });
    pointerItem.focus();
    const result = fireEvent.keyDown(pointerItem, { key: 'Enter' });
    expect(result).toBe(false);

    await waitFor(() => {
      const targetItem = screen.getByRole('treeitem', { name: /^reference/ });
      expect(targetItem).toHaveFocus();
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('Space는 kind와 무관하게 canSelect가 true인 노드를 activation한다(collection 포함)', () => {
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ nested: { a: 1 } }} onSelect={onSelect} />);
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    nested.focus();

    const result = fireEvent.keyDown(nested, { key: ' ' });
    expect(result).toBe(false);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('canSelect가 false면 Space는 아무 것도 하지 않는다', () => {
    const screen = render(<Inspecta value={{ a: 1 }} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    const result = fireEvent.keyDown(itemA, { key: ' ' });
    expect(result).toBe(true);
  });
});

/**
 * F2는 첫 사용 가능 action(복사/편집/삭제/추가/선택 중 실제 렌더된 것)으로
 * focus를 옮긴다. 기존 "선택" 버튼은 유지되며 Enter/Space activation은 이를 대체하지 않는다.
 */
describe('F2로 action toolbar에 진입한다', () => {
  it('F2는 사용 가능한 첫 action(복사)에 focus한다', () => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} onSelect={onSelect} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    const result = fireEvent.keyDown(itemA, { key: 'F2' });
    expect(result).toBe(false);
    const copyButton = screen.getByRole('button', { name: /^Copy a/ });
    expect(copyButton).toHaveFocus();
  });

  it('복사가 없으면 F2는 다음 사용 가능 action(편집)으로 이동한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} copy={false} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    fireEvent.keyDown(itemA, { key: 'F2' });
    const editButton = screen.getByRole('button', { name: /^Edit a value/ });
    expect(editButton).toHaveFocus();
  });

  it('사용 가능한 action이 없으면 F2는 아무 일도 하지 않는다', () => {
    const screen = render(<Inspecta value={{ a: 1 }} copy={false} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();

    const result = fireEvent.keyDown(itemA, { key: 'F2' });
    expect(result).toBe(true);
    expect(itemA).toHaveFocus();
  });
});

describe('가상 projection generation focus pin', () => {
  // 같은 ID라도 새 projection을 그대로 재사용하면
  // 조기 반환하면 실제 focus row가 offscreen 이동에서 unmount된다.
  it('snapshot 교체 뒤 실제 focused row를 새 projection에 다시 pin한다', async () => {
    const first = Array.from({ length: 5_000 }, (_, index) => index);
    const screen = render(
      <Inspecta
        value={first}
        groupArraysAfterLength={10_000}
        virtualization={{ height: 480 }}
      />,
    );
    const focused = screen.getByRole('treeitem', { name: /^5 Number/ });
    focused.focus();
    expect(focused).toHaveFocus();
    const second = [...first];
    second[5] = 5_005;

    screen.rerender(
      <Inspecta
        value={second}
        groupArraysAfterLength={10_000}
        virtualization={{ height: 480 }}
      />,
    );
    expect(focused).toHaveAccessibleName(/^5 Number 5005/);
    const viewport = screen.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);

    await waitFor(() => {
      expect(screen.getAllByRole('treeitem', { name: /^41\d\d Number/ }).length).toBeGreaterThan(0);
    });
    expect(focused).toBeInTheDocument();
    expect(focused).toHaveFocus();
  });

  // replace 입력이 canChange generation pin을
  // 비운 뒤 projection identity만 비교하면 실제 focused row가 다음 scroll에서 unmount된다.
  it('동일 projection의 change capability 교체 뒤 실제 focused row를 다시 pin한다', async () => {
    const value = Array.from({ length: 5_000 }, (_, index) => index);
    const screen = render(
      <Inspecta
        value={value}
        groupArraysAfterLength={10_000}
        onChange={() => undefined}
        virtualization={{ height: 480 }}
      />,
    );
    const focused = screen.getByRole('treeitem', { name: /^5 Number/ });
    focused.focus();
    expect(focused).toHaveFocus();

    screen.rerender(
      <Inspecta
        value={value}
        groupArraysAfterLength={10_000}
        virtualization={{ height: 480 }}
      />,
    );
    expect(focused).toHaveFocus();
    const viewport = screen.container.querySelector<HTMLElement>('[data-inspecta-virtual-viewport]');
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);

    await waitFor(() => {
      expect(screen.getAllByRole('treeitem', { name: /^41\d\d Number/ }).length).toBeGreaterThan(0);
    });
    expect(focused).toBeInTheDocument();
    expect(focused).toHaveFocus();
  });
});

/**
 * action toolbar(`document-node-actions`)는 Left/Right 순환 이동,
 * Home/End 처음/끝 이동, Escape로 owning treeitem 복귀를 제공한다. Tab은 가로채지 않아
 * toolbar 밖(다음 문서 요소)으로 자연스럽게 빠져나간다(focus trap 없음).
 */
describe('action toolbar 내부 이동(Left/Right/Home/End/Escape)', () => {
  it('Right/Left는 순환 이동하고 End/Home은 끝/처음으로 이동한다', () => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} onSelect={onSelect} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();
    fireEvent.keyDown(itemA, { key: 'F2' });

    const copyButton = screen.getByRole('button', { name: /^Copy a/ });
    const editButton = screen.getByRole('button', { name: /^Edit a value/ });
    const removeButton = screen.getByRole('button', { name: /^Delete a/ });
    const selectButton = screen.getByRole('button', { name: /^Select a value/ });
    expect(copyButton).toHaveFocus();

    fireEvent.keyDown(copyButton, { key: 'ArrowRight' });
    expect(editButton).toHaveFocus();

    fireEvent.keyDown(editButton, { key: 'ArrowRight' });
    expect(removeButton).toHaveFocus();

    fireEvent.keyDown(removeButton, { key: 'End' });
    expect(selectButton).toHaveFocus();

    // 순환: 마지막(선택)에서 Right -> 처음(복사)로 wrap
    fireEvent.keyDown(selectButton, { key: 'ArrowRight' });
    expect(copyButton).toHaveFocus();

    // 순환: 처음(복사)에서 Left -> 마지막(선택)로 wrap
    fireEvent.keyDown(copyButton, { key: 'ArrowLeft' });
    expect(selectButton).toHaveFocus();

    fireEvent.keyDown(selectButton, { key: 'Home' });
    expect(copyButton).toHaveFocus();
  });

  it('Escape는 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();
    fireEvent.keyDown(itemA, { key: 'F2' });
    const copyButton = screen.getByRole('button', { name: /^Copy a/ });
    expect(copyButton).toHaveFocus();

    const result = fireEvent.keyDown(copyButton, { key: 'Escape' });
    expect(result).toBe(false);
    expect(itemA).toHaveFocus();
    expect(itemA).toHaveAttribute('tabindex', '0');
  });

  it('toolbar 안에서 Tab은 가로채지 않는다(tree 밖으로 자연스럽게 빠져나간다)', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();
    fireEvent.keyDown(itemA, { key: 'F2' });
    const copyButton = screen.getByRole('button', { name: /^Copy a/ });

    const result = fireEvent.keyDown(copyButton, { key: 'Tab' });
    expect(result).toBe(true);
  });

  // disabled mutation button을 toolbar roving target으로 그대로 두면
  // F2/화살표 탐색이 비활성 control에 멈춰 사용 가능한 copy/select에 닿지 못한다.
  it('pending 중 F2/toolbar 탐색은 disabled mutation을 건너뛰고 copy/select를 유지한다', () => {
    const gate = new Promise<ChangeDecision>(() => {});
    const onChange = vi.fn(() => gate);
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta value={{ a: 1, b: 2 }} onChange={onChange} onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));

    const itemB = screen.getByRole('treeitem', { name: /^b Number 2/ });
    itemB.focus();
    fireEvent.keyDown(itemB, { key: 'F2' });
    const copy = screen.getByRole('button', { name: /^Copy b/ });
    const select = screen.getByRole('button', { name: /^Select b value/ });
    expect(copy).toHaveFocus();

    fireEvent.keyDown(copy, { key: 'ArrowRight' });
    expect(select).toHaveFocus();
    fireEvent.click(select);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);

    // native disabled control은 Enter/Space activation도 adapter 호출로 이어지면 안 된다.
    const disabledRemove = screen.getByRole('button', { name: /^Delete b/ });
    fireEvent.keyDown(disabledRemove, { key: 'Enter' });
    fireEvent.keyUp(disabledRemove, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

/**
 * action 버튼은 평상시 기본 Tab 순서에서 제외된다(`tabIndex=-1`)하되
 * 시각적으로는 그대로 표시된다 — 표준 treegrid action 패턴을 따르는 의도된 변경이다(회귀 아님).
 * F2/toolbar 화살표로는 여전히 도달 가능하다(위 describe 블록들이 이를 검증한다).
 */
describe('action 버튼은 기본적으로 tabIndex=-1이다(의도된 변경, 회귀 아님)', () => {
  it('복사/편집/삭제/선택 버튼이 평상시 tabIndex=-1이다', () => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} onSelect={onSelect} />);
    const copyButton = screen.getByRole('button', { name: /^Copy a/ });
    const editButton = screen.getByRole('button', { name: /^Edit a value/ });
    const removeButton = screen.getByRole('button', { name: /^Delete a/ });
    const selectButton = screen.getByRole('button', { name: /^Select a value/ });

    for (const button of [copyButton, editButton, removeButton, selectButton]) {
      expect(button).toHaveAttribute('tabindex', '-1');
    }
  });
});

/**
 * F2/버튼으로 editMode/addMode가 켜지면 새로 렌더된 textarea/input으로
 * 실제 DOM focus가 즉시 이동하고, 그 안에서 Ctrl(Cmd)+Enter(적용)/Enter(편집=줄바꿈,
 * 추가=적용)/Escape(취소)를 처리한다. 완료·취소 후에는 owning treeitem으로 focus가
 * 복귀하고, validation 실패 시에는 입력과 focus를 그대로 보존한다.
 */
describe('edit textarea/add-key input의 focus 진입과 키보드 lifecycle', () => {
  it('F2 -> 편집 버튼으로 editMode가 켜지면 textarea로 focus가 즉시 이동한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    itemA.focus();
    fireEvent.keyDown(itemA, { key: 'F2' });

    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));

    expect(screen.getByRole('textbox', { name: /^a value/ })).toHaveFocus();
  });

  it('F2 -> 추가 버튼으로 addMode가 켜지면 새 키 input으로 focus가 즉시 이동한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'F2' });

    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));

    expect(screen.getByRole('textbox', { name: /^New key/ })).toHaveFocus();
  });

  it('Ctrl+Enter는 편집을 적용하고 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const textarea = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(textarea, { target: { value: '2' } });

    const result = fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    expect(result).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ previousValue: 1, nextValue: 2 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();
    expect(itemA).toHaveFocus();
  });

  // accepted outcome을 관찰하기 전에 submit 시점에서 form을 닫거나
  // focus를 복구하면 async persistence 완료 전 draft를 잃거나 완료 후 focus가 남는다.
  it('async accepted edit은 outcome 뒤에만 form을 닫고 owning treeitem으로 focus를 복귀시킨다', async () => {
    let resolve!: (decision: ChangeDecision) => void;
    const gate = new Promise<ChangeDecision>((done) => {
      resolve = done;
    });
    const onChange = vi.fn(() => gate);
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const textarea = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(textarea, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Apply edit/ }));

    expect(textarea).toBeInTheDocument();
    await act(async () => resolve({ status: 'accepted' }));
    expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();
    expect(itemA).toHaveFocus();
  });

  // controlled value replacement와 synchronous accepted가
  // 같은 render에 도착했을 때 accepted focus recovery가 외부가 가진 focus를 훔친다.
  it('same-render external replacement와 accepted settlement 뒤에는 focus를 훔치지 않는다', () => {
    const replacement = { a: 99 };
    const outside = document.createElement('button');
    document.body.append(outside);
    let screen!: ReturnType<typeof render>;
    const onChange = vi.fn(() => {
      screen.rerender(<Inspecta value={replacement} onChange={onChange} />);
      outside.focus();
      return undefined;
    });
    try {
      screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
      fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
      fireEvent.change(screen.getByRole('textbox', { name: /^a value/ }), { target: { value: '2' } });

      fireEvent.click(screen.getByRole('button', { name: /^Apply edit/ }));

      expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();
      expect(screen.getByRole('treeitem', { name: /^a Number 99/ })).toBeInTheDocument();
      expect(outside).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  it('Cmd(meta)+Enter도 편집을 적용한다(mac 지원)', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const textarea = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(textarea, { target: { value: '2' } });

    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ previousValue: 1, nextValue: 2 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('일반 Enter는 single-line 편집을 적용한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const input = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(input, { target: { value: '2' } });

    const result = fireEvent.keyDown(input, { key: 'Enter' });

    expect(result).toBe(false); // preventDefault되어 편집이 적용됨
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ previousValue: 1, nextValue: 2 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('String multiline에서는 일반 Enter가 줄바꿈 기본 동작을 막지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 'one line' }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    fireEvent.click(screen.getByRole('button', { name: /Multiline edit/ }));
    const textarea = screen.getByRole('textbox', { name: /^a value/ });

    const result = fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(result).toBe(true); // preventDefault하지 않음 -> 네이티브 줄바꿈 동작 유지
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /^a value/ })).toBeInTheDocument();
  });

  it('Escape는 편집을 취소하고 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const textarea = screen.getByRole('textbox', { name: /^a value/ });
    fireEvent.change(textarea, { target: { value: '999' } });

    const result = fireEvent.keyDown(textarea, { key: 'Escape' });

    expect(result).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();
    expect(itemA).toHaveFocus();
    expect(itemA).toHaveAttribute('tabindex', '0');
  });

  it('"편집 취소" 버튼도 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));

    fireEvent.click(screen.getByRole('button', { name: /^Cancel edit/ }));

    expect(itemA).toHaveFocus();
  });

  it('validation 실패(codec parse 오류) 시 Ctrl+Enter를 눌러도 입력과 focus를 보존한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ count: 1n }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Edit count value/ }));
    const textarea = screen.getByRole('textbox', { name: /count value/ });
    fireEvent.change(textarea, { target: { value: '1.2n' } });

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).not.toBeEmptyDOMElement();
    expect(screen.getByRole('textbox', { name: /count value/ })).toHaveValue('1.2n');
    expect(screen.getByRole('textbox', { name: /count value/ })).toHaveFocus();
  });

  it('Enter는 새 키 추가를 적용하고 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    const input = screen.getByRole('textbox', { name: /^New key/ });
    fireEvent.change(input, { target: { value: 'b' } });

    const result = fireEvent.keyDown(input, { key: 'Enter' });

    expect(result).toBe(false);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'insert', nextValue: null }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.queryByRole('textbox', { name: /^New key/ })).not.toBeInTheDocument();
    expect(root).toHaveFocus();
  });

  it('빈 키 또는 중복 키 상태에서 Enter는 "추가 적용" 버튼과 동일하게 아무 것도 하지 않는다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    const input = screen.getByRole('textbox', { name: /^New key/ });

    // 빈 키 상태 — "추가 적용" 버튼 자체가 렌더되지 않는 조건과 동일하다.
    expect(screen.queryByRole('button', { name: /Apply add/ })).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toBeInTheDocument();
    expect(input).toHaveFocus();

    // 중복 키 상태
    fireEvent.change(input, { target: { value: 'a' } });
    expect(screen.queryByRole('button', { name: /Apply add/ })).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /^New key/ })).toHaveValue('a');
  });

  it('Escape는 새 키 추가를 취소하고 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    const input = screen.getByRole('textbox', { name: /^New key/ });
    fireEvent.change(input, { target: { value: 'b' } });

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /^New key/ })).not.toBeInTheDocument();
    expect(root).toHaveFocus();
  });

  it('"추가 취소" 버튼도 owning treeitem으로 focus를 복귀시킨다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));

    fireEvent.click(screen.getByRole('button', { name: /^Cancel add/ }));

    expect(root).toHaveFocus();
  });

  it('편집 textarea 안에서 Tab은 가로채지 않는다(새 focus trap을 만들지 않는다)', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    const textarea = screen.getByRole('textbox', { name: /^a value/ });

    expect(fireEvent.keyDown(textarea, { key: 'Tab' })).toBe(true);
  });

  it('추가 키 input 안에서 Tab은 가로채지 않는다(새 focus trap을 만들지 않는다)', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    const input = screen.getByRole('textbox', { name: /^New key/ });

    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true);
  });
});

/**
 * collapse로 활성 자식이 unmount되면(lazy enumeration 계약에 따라)
 * 작업 A) 동일한 unregister 경로를 타므로 collapse한 조상으로 focus가 복구돼야 한다.
 * 이 경로는 `explicitlyRemoved`가 아니므로 pruneUnregistered는 호출되지 않는다(수동
 * 확장 상태가 나중에도 기억되는 기존 계약 보존, regression.test.tsx 참고).
 */
describe('collapse 후 focus recovery', () => {
  it('활성 자식을 포함한 collection을 접으면 focus가 그 collection으로 복구된다', () => {
    const screen = render(<Inspecta value={{ nested: { a: 1, b: 2 } }} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    fireEvent.keyDown(nested, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));

    expect(screen.queryByRole('treeitem', { name: /^a Number/ })).not.toBeInTheDocument();
    expect(nested).toHaveFocus();
    expect(nested).toHaveAttribute('tabindex', '0');
  });
});

/**
 * 삭제로 인해 model이 unregister되면(soft-delete), model이 계산한
 * 새 active item(가장 가까운 생존 조상, 없으면 root)의 실제 DOM으로 focus를 옮긴다.
 * 이 recovery는 change/select callback을 추가로 호출하지 않는다.
 */
describe('삭제 후 focus recovery', () => {
  it('pending remove expected echo가 origin을 제거해도 fallback으로 취소하고 late settle을 무시한다', async () => {
    let publishExpectedEcho!: () => void;
    let resolve!: (decision: ChangeDecision) => void;
    const abort = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    function ControlledViewer() {
      const [value, setValue] = useState({ a: 1, b: 2 });
      return (
        <Inspecta
          value={value}
          onChange={(event, { signal }) => {
            signal.addEventListener('abort', abort);
            publishExpectedEcho = () => setValue(event.nextRoot);
            return new Promise<ChangeDecision>((done) => {
              resolve = done;
            });
          }}
        />
      );
    }

    const screen = render(<ControlledViewer />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));

    act(publishExpectedEcho);

    expect(screen.queryByRole('treeitem', { name: /^a Number/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Cancel change' })).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Deleting…');
    const fallbackCancel = screen.getByRole('button', { name: 'Cancel change' });
    fallbackCancel.focus();
    fireEvent.click(fallbackCancel);

    expect(abort).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Cancel change' })).not.toBeInTheDocument();
    expect(screen.container.querySelector('.inspecta-react')).not.toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByRole('button', { name: /^Delete b/ })).toBeEnabled();
    expect(root).toHaveFocus();

    await act(async () => resolve({ status: 'accepted' }));

    expect(abort).toHaveBeenCalledTimes(1);
    expect(root).toHaveFocus();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  // terminal fallback dismiss로 focused button이 unmount되면 model의
  // visible active item은 유효해도 DOM focus만 body로 유실된다.
  it('StrictMode에서 focused terminal dismiss를 누르면 생존 조상으로 한 번만 focus를 복구한다', async () => {
    const initial = { nested: { child: 1 }, a: 2 };
    const gate = deferred<ChangeDecision>();
    function ControlledViewer() {
      const [value, setValue] = useState(initial);
      return (
        <Inspecta
          value={value}
          onChange={(event) => {
            setValue(event.nextRoot);
            return gate.promise;
          }}
        />
      );
    }

    const screen = render(
      <StrictMode>
        <ControlledViewer />
      </StrictMode>,
    );
    const child = screen.getByRole('treeitem', { name: /^child Number 1/ });
    child.focus();
    fireEvent.pointerDown(child);
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    const fallbackCancel = screen.getByRole('button', { name: 'Cancel change' });
    fallbackCancel.focus();

    await act(async () => gate.resolve({ status: 'rejected', message: '삭제 거부' }));

    const dismiss = screen.getByRole('button', { name: 'Dismiss change error' });
    expect(dismiss).toHaveFocus();
    const nested = screen.getByRole('treeitem', { name: /^nested Object/ });
    const focus = vi.spyOn(nested, 'focus');

    fireEvent.click(dismiss);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(nested).toHaveFocus();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('terminal dismiss handler와 recovery commit 사이에 외부 focus가 생기면 그 focus를 보존한다', async () => {
    const initial = { nested: { child: 1 }, a: 2 };
    const gate = deferred<ChangeDecision>();
    function ControlledViewer() {
      const [value, setValue] = useState(initial);
      return (
        <div
          onClick={(event) => {
            if ((event.target as HTMLElement).getAttribute('aria-label') === 'Dismiss change error') {
              event.currentTarget.querySelector<HTMLElement>('[aria-label="외부 입력"]')?.focus();
            }
          }}
        >
          <input aria-label="외부 입력" />
          <Inspecta
            value={value}
            onChange={(change) => {
              setValue(change.nextRoot);
              return gate.promise;
            }}
          />
        </div>
      );
    }

    const screen = render(<ControlledViewer />);
    const child = screen.getByRole('treeitem', { name: /^child Number 1/ });
    child.focus();
    fireEvent.pointerDown(child);
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    screen.getByRole('button', { name: 'Cancel change' }).focus();
    await act(async () => gate.resolve({ status: 'rejected', message: '삭제 거부' }));
    const dismiss = screen.getByRole('button', { name: 'Dismiss change error' });
    expect(dismiss).toHaveFocus();

    fireEvent.click(dismiss);

    expect(screen.getByRole('textbox', { name: '외부 입력' })).toHaveFocus();
  });

  it('terminal dismiss의 stale generation은 재진입한 다음 transaction이 idle이 될 때 focus하지 않는다', async () => {
    const initial = { nested: { child: 1 }, a: 2 };
    const first = deferred<ChangeDecision>();
    const second = new Promise<ChangeDecision>(() => {});
    let submitCount = 0;
    function ControlledViewer() {
      const [value, setValue] = useState(initial);
      return (
        <div
          onClick={(event) => {
            if ((event.target as HTMLElement).getAttribute('aria-label') === 'Dismiss change error') {
              event.currentTarget.querySelector<HTMLButtonElement>('button[aria-label^="Delete a"]')?.click();
            }
          }}
        >
          <Inspecta
            value={value}
            onChange={(change) => {
              submitCount += 1;
              if (submitCount === 1) {
                setValue(change.nextRoot);
                return first.promise;
              }
              return second;
            }}
          />
        </div>
      );
    }

    const screen = render(<ControlledViewer />);
    const child = screen.getByRole('treeitem', { name: /^child Number 1/ });
    child.focus();
    fireEvent.pointerDown(child);
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    screen.getByRole('button', { name: 'Cancel change' }).focus();
    await act(async () => first.resolve({ status: 'rejected', message: '삭제 거부' }));
    const dismiss = screen.getByRole('button', { name: 'Dismiss change error' });
    expect(dismiss).toHaveFocus();

    fireEvent.click(dismiss);

    expect(submitCount).toBe(2);
    const nextCancel = screen.getByRole('button', { name: 'Cancel change' });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(nextCancel);

    expect(screen.queryByRole('button', { name: 'Cancel change' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  // immediate remove cancel로 focused cancel button만 unmount되면 DOM focus가
  // body로 유실된다. cancel generation의 owning treeitem으로 복구해야 한다.
  it('remove pending의 focused 변경 취소를 누르면 owning treeitem으로 focus를 복구한다', () => {
    const gate = new Promise<ChangeDecision>(() => {});
    const screen = render(<Inspecta value={{ a: 1 }} onChange={() => gate} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    const cancel = screen.getByRole('button', { name: 'Cancel change' });
    cancel.focus();

    fireEvent.click(cancel);

    expect(screen.queryByRole('button', { name: 'Cancel change' })).not.toBeInTheDocument();
    expect(itemA).toHaveFocus();
  });

  // form 없는 array insert cancel도 remove와 동일한 focus 복구를 거치지
  // 않으면 focused cancel button unmount 뒤 parent origin의 focus를 잃는다.
  it('array insert pending의 focused 변경 취소를 누르면 parent treeitem으로 focus를 복구한다', () => {
    const gate = new Promise<ChangeDecision>(() => {});
    const screen = render(<Inspecta value={{ list: [1] }} onChange={() => gate} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const list = screen.getByRole('treeitem', { name: /^list Array/ });
    fireEvent.click(screen.getByRole('button', { name: /^Add item to list/ }));
    const cancel = screen.getByRole('button', { name: 'Cancel change' });
    cancel.focus();

    fireEvent.click(cancel);

    expect(screen.queryByRole('button', { name: 'Cancel change' })).not.toBeInTheDocument();
    expect(list).toHaveFocus();
  });

  // cancel control이 실제 focus를 소유했는지 확인하지 않고 무조건 origin을
  // focus하면, programmatic activation 사이에 사용자가 옮긴 외부 focus를 훔친다.
  it('immediate 변경 취소는 이미 focus를 가진 외부 control에서 focus를 훔치지 않는다', () => {
    const gate = new Promise<ChangeDecision>(() => {});
    const screen = render(
      <>
        <input aria-label="외부 입력" />
        <Inspecta value={{ a: 1 }} onChange={() => gate} />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    const outside = screen.getByRole('textbox', { name: '외부 입력' });
    outside.focus();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel change' }));

    expect(outside).toHaveFocus();
  });

  it('활성 leaf를 삭제하면 남은 조상(root)으로 실제 DOM focus가 복구된다', () => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} onSelect={onSelect} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    // Inspecta는 controlled component다 — onChange만으로는 트리가 갱신되지 않으므로
    // 실제 unmount(및 그로 인한 unregister)를 일으키려면 nextRoot로 명시적으로 rerender한다.
    const nextRoot = (onChange.mock.calls.at(-1)![0] as { nextRoot: unknown }).nextRoot;
    screen.rerender(<Inspecta value={nextRoot} onChange={onChange} onSelect={onSelect} />);

    expect(screen.queryByRole('treeitem', { name: /^a /})).not.toBeInTheDocument();
    expect(root).toHaveFocus();
    expect(root).toHaveAttribute('tabindex', '0');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('활성 자식을 삭제하면 가장 가까운 생존 조상으로 focus가 복구된다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ nested: { a: 1, b: 2 } }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const nested = screen.getByRole('treeitem', { name: /^nested/ });
    fireEvent.keyDown(nested, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    const nextRoot = (onChange.mock.calls.at(-1)![0] as { nextRoot: unknown }).nextRoot;
    screen.rerender(<Inspecta value={nextRoot} onChange={onChange} />);

    expect(screen.queryByRole('treeitem', { name: /^a Number/ })).not.toBeInTheDocument();
    expect(nested).toHaveFocus();
    expect(nested).toHaveAttribute('tabindex', '0');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  // async acceptance와 controlled echo 사이에서 remove marker를 지우면
  // origin unmount가 prune/focus fallback을 일반 snapshot 교체처럼 처리한다.
  it('async accepted remove의 controlled echo는 생존 조상으로 focus를 복구한다', async () => {
    let resolve!: (decision: ChangeDecision) => void;
    let publish!: () => void;
    function ControlledViewer() {
      const [value, setValue] = useState({ a: 1 });
      return (
        <Inspecta
          value={value}
          onChange={(event) => {
            publish = () => setValue(event.nextRoot);
            return new Promise<ChangeDecision>((done) => {
              resolve = done;
            });
          }}
        />
      );
    }
    const screen = render(<ControlledViewer />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    expect(itemA).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    await act(async () => {
      publish();
      resolve({ status: 'accepted' });
    });

    expect(screen.queryByRole('treeitem', { name: /^a Number/ })).not.toBeInTheDocument();
    expect(root).toHaveFocus();
  });
});

/**
 * value/src prop이 교체돼 snapshot이 바뀌면, 열려 있던 edit/add
 * 폼은 즉시 취소(미저장 입력 폐기)되고, 삭제와 동일한 focus recovery 규칙이 적용된다.
 * activation이 다른 곳으로 옮겨간 적이 없다면 이 노드 자신(= 가장 가까운 "생존 조상")이
 * 대상이므로 owning treeitem에 focus가 남는다.
 */
describe('snapshot/value 교체로 인한 form 강제 취소와 focus recovery', () => {
  it('편집 도중 value가 교체되면 폼을 취소하고 focus를 복구한다(추가 callback 없이)', () => {
    const onChange = vi.fn();
    const onSelect = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} onSelect={onSelect} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    expect(screen.getByRole('textbox', { name: /^a value/ })).toHaveFocus();

    screen.rerender(<Inspecta value={{ a: 99 }} onChange={onChange} onSelect={onSelect} />);

    expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();
    expect(itemA).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('추가 도중 value가 교체되면 폼을 취소하고 focus를 복구한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    expect(screen.getByRole('textbox', { name: /^New key/ })).toHaveFocus();

    screen.rerender(<Inspecta value={{ a: 1, extra: true }} onChange={onChange} />);

    expect(screen.queryByRole('textbox', { name: /^New key/ })).not.toBeInTheDocument();
    expect(root).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('pending external replacement는 다른 비mutation control의 focus를 훔치지 않는다', async () => {
    let resolve!: (decision: ChangeDecision) => void;
    let signal!: AbortSignal;
    const gate = new Promise<ChangeDecision>((done) => {
      resolve = done;
    });
    const onChange = vi.fn((_event, context) => {
      signal = context.signal;
      return gate;
    });
    const screen = render(<Inspecta value={{ a: 1, b: 2 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /^a value/ }), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    const copyB = screen.getByRole('button', { name: /^Copy b/ });
    copyB.focus();

    screen.rerender(<Inspecta value={{ a: 99, b: 2 }} onChange={onChange} />);

    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('textbox', { name: /^a value/ })).not.toBeInTheDocument();
    expect(copyB).toHaveFocus();
    await act(async () => resolve({ status: 'accepted' }));
    expect(copyB).toHaveFocus();
  });
});

/**
 * unregister는 삭제(remove())뿐 아니라 collapse나 snapshot 교체로도
 * 일어난다. pruneUnregistered는 "영구 삭제"로 확인된 경우에만 호출해야 "사용자가 수동으로
 * 펼치거나 접은 상태가 이후에도 기억된다"는 기존 계약(regression.test.tsx)을 깨지 않는다.
 * 이 테스트는 명시적 삭제 이후 실제로 pruneUnregistered가 호출됐음을, 같은 키를 다시
 * 추가했을 때 이전 접힘 상태가 재사용되지 않는 것으로 간접 확인한다.
 */
describe('명시적 삭제는 pruneUnregistered로 model 기록을 정리한다', () => {
  it('삭제된 노드의 model 기록이 정리되어 같은 키를 다시 추가하면 기본(펼침) 상태로 시작한다', async () => {
    const onChange = vi.fn();
    function ControlledViewer() {
      const [current, setCurrent] = useState<Record<string, unknown>>({ child: { a: 1 } });
      return (
        <Inspecta
          value={current}
          defaultValue={{ a: 1 }}
          onChange={(event, context) => {
            onChange(event, context);
            setCurrent(event.nextRoot);
          }}
        />
      );
    }
    const screen = render(<ControlledViewer />);

    // 기본값은 펼쳐진 상태다 — 수동으로 접는다.
    expect(screen.getByRole('treeitem', { name: /^a Number 1/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^a Number 1/ })).not.toBeInTheDocument();

    // child를 삭제한다.
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    expect(screen.queryByRole('treeitem', { name: /^child/ })).not.toBeInTheDocument();
    // accepted prune은 origin unregister passive cleanup 뒤 microtask에서 실행된다.
    await act(async () => {});

    // 같은 키 이름, 같은 shape으로 다시 추가한다.
    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /^New key/ }), { target: { value: 'child' } });
    fireEvent.click(screen.getByRole('button', { name: /^Apply add/ }));

    // pruneUnregistered가 정리하지 않았다면 이전 explicitExpanded=false가 재사용되어
    // 새 occurrence도 접힌 채로 남는다. 정리됐다면 기본값(펼침)으로 시작한다.
    expect(screen.getByRole('treeitem', { name: /^a Number 1/ })).toBeInTheDocument();
  });

  it('accepted 삭제가 canonical echo 없이 끝난 뒤 collapse/remount를 영구 삭제로 오인하지 않는다', () => {
    const onChange = vi.fn(() => ({ status: 'accepted' as const }));
    const screen = render(
      <Inspecta value={{ child: { nested: 1 } }} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    expect(onChange).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /^root.*collapse/ }));
    fireEvent.click(screen.getByRole('button', { name: /^root.*expand/ }));

    expect(screen.getByRole('treeitem', { name: /^child Object 1/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('treeitem', { name: /^nested Number 1/ })).not.toBeInTheDocument();
  });

  // adapter가 아직 pending인데 expected nextRoot를 publish하면 remove
  // marker가 accepted가 아닌데도 prune되어, 뒤늦은 reject/cancel 뒤 원래 value를 복원할 때
  // 사용자가 고른 collapse state와 interaction model 기록을 잃는다.
  it.each(['rejected', 'cancelled'] as const)(
    'pending expected echo 뒤 %s면 복원된 child의 collapse state를 보존한다',
    async (outcome) => {
      let resolve!: (decision: ChangeDecision) => void;
      const pending = new Promise<ChangeDecision>((done) => {
        resolve = done;
      });
      const initial = { child: { nested: 1 }, other: 0 };
      const onChange = vi.fn<(...args: [unknown, unknown]) => Promise<ChangeDecision>>();
      onChange.mockReturnValue(pending);
      const screen = render(<Inspecta value={initial} onChange={onChange} />);

      fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
      expect(screen.queryByRole('treeitem', { name: /^nested Number 1/ })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
      const expectedRoot = (onChange.mock.calls[0]![0] as { nextRoot: typeof initial }).nextRoot;

      screen.rerender(<Inspecta value={expectedRoot} onChange={onChange} />);
      expect(screen.queryByRole('treeitem', { name: /^child/ })).not.toBeInTheDocument();

      if (outcome === 'rejected') {
        await act(async () => resolve({ status: 'rejected' }));
      } else {
        screen.rerender(<Inspecta value={expectedRoot} />);
      }
      screen.rerender(<Inspecta value={initial} onChange={onChange} />);

      expect(screen.getByRole('treeitem', { name: /^child Object 1/ })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      expect(screen.queryByRole('treeitem', { name: /^nested Number 1/ })).not.toBeInTheDocument();
    },
  );

  // pending expected echo가 origin을 먼저 unmount한 뒤 async accepted되면,
  // unmount cleanup의 한 번뿐인 microtask는 아직 accepted가 아니라 prune을 건너뛴다. 이후
  // 같은 key를 다시 추가하면 stale collapse/interaction record가 재사용된다.
  it('pending expected echo 뒤 async accepted되면 같은 key 재추가 전에 interaction 기록을 prune한다', async () => {
    let resolve!: (decision: ChangeDecision) => void;
    let publishRemove!: () => void;
    function ControlledViewer() {
      const [value, setValue] = useState({ child: { nested: 1 }, other: 0 });
      return (
        <Inspecta
          value={value}
          defaultValue={{ nested: 1 }}
          onChange={(event) => {
            if (event.kind === 'remove') {
              publishRemove = () => setValue(event.nextRoot);
              return new Promise<ChangeDecision>((done) => {
                resolve = done;
              });
            }
            setValue(event.nextRoot);
            return { status: 'accepted' };
          }}
        />
      );
    }
    const screen = render(<ControlledViewer />);

    fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^nested Number 1/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    act(publishRemove);
    expect(screen.queryByRole('treeitem', { name: /^child/ })).not.toBeInTheDocument();

    await act(async () => resolve({ status: 'accepted' }));

    fireEvent.click(screen.getByRole('button', { name: /^Add item to root/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /^New key/ }), { target: { value: 'child' } });
    fireEvent.click(screen.getByRole('button', { name: /^Apply add/ }));

    expect(screen.getByRole('treeitem', { name: /^nested Number 1/ })).toBeInTheDocument();
  });

  it.each(['snapshot 교체', 'change capability 제거'] as const)(
    'pending 삭제 뒤 %s는 영구 삭제 marker를 버린다',
    (supersession) => {
      const onChange = vi.fn(() => new Promise<void>(() => {}));
      let current = { child: { a: 1 }, other: 0 };
      const screen = render(<Inspecta value={current} onChange={onChange} />);

      fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
      fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));

      if (supersession === 'snapshot 교체') {
        current = { child: { a: 1 }, other: 1 };
        screen.rerender(<Inspecta value={current} onChange={onChange} />);
      } else {
        screen.rerender(<Inspecta value={current} />);
      }

      fireEvent.click(screen.getByRole('button', { name: /^root.*collapse/ }));
      fireEvent.click(screen.getByRole('button', { name: /^root.*expand/ }));

      expect(screen.getByRole('treeitem', { name: /^child Object 1/ })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      expect(screen.queryByRole('treeitem', { name: /^a Number 1/ })).not.toBeInTheDocument();
    },
  );

  it('pending 삭제 도중 arbitrary root 교체가 같은 commit에서 origin을 unmount해도 model 기록을 지우지 않는다', () => {
    const onChange = vi.fn(() => new Promise<void>(() => {}));
    const screen = render(
      <Inspecta value={{ child: { a: 1 }, other: 0 }} onChange={onChange} />,
    );

    // 기본값은 펼쳐진 상태다 — 수동으로 접는다.
    expect(screen.getByRole('treeitem', { name: /^a Number 1/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^a Number 1/ })).not.toBeInTheDocument();

    // child 삭제를 pending 상태로 남긴다(onChange가 절대 resolve되지 않는다) — 이 순간
    // DocumentNode(child)는 자신의 marker-reset effect를 아직 다시 돌 기회가 없었다.
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));
    expect(onChange).toHaveBeenCalledTimes(1);

    // pending 삭제와 무관한 arbitrary root 교체가 같은 rerender에서 child 경로 자체를
    // 트리에서 없앤다 — DocumentNode(child)는 자기 자신을 다시 렌더링할 기회 없이 바로
    // unregister cleanup을 맞이한다(supersession은 useChangeTransaction의 effect가
    // 따로 처리하지만, 그 effect가 실행되는 시점과 무관하게 이 unmount는 이미 일어난다).
    screen.rerender(<Inspecta value={{ other: 99 }} onChange={onChange} />);
    expect(screen.queryByRole('treeitem', { name: /^child/ })).not.toBeInTheDocument();

    // child를 같은 shape으로 되돌린다 — 진짜 accepted 삭제가 아니었으므로 이전 접힘
    // 기록이 보존돼야 한다.
    screen.rerender(<Inspecta value={{ child: { a: 1 }, other: 99 }} onChange={onChange} />);

    expect(screen.getByRole('treeitem', { name: /^child Object 1/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('treeitem', { name: /^a Number 1/ })).not.toBeInTheDocument();
  });

  it('다른 mutation pending 중 무시된 삭제는 영구 삭제 marker를 남기지 않는다', () => {
    const onChange = vi.fn(() => new Promise<void>(() => {}));
    const screen = render(
      <Inspecta value={{ a: 1, child: { nested: 1 } }} onChange={onChange} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^child.*collapse/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Edit a value/ }));
    fireEvent.change(screen.getByRole('textbox', { name: /^a value/ }), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Delete child/ }));

    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /^root.*collapse/ }));
    fireEvent.click(screen.getByRole('button', { name: /^root.*expand/ }));

    expect(screen.getByRole('treeitem', { name: /^child Object 1/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('treeitem', { name: /^nested Number 1/ })).not.toBeInTheDocument();
  });
});

/**
 * array-group도 DocumentNode와 동일한 unregister 경로를 공유하므로,
 * 배열 자체가 삭제돼 활성 group이 사라지면 동일하게 가장 가까운 생존 조상으로 focus가
 * 복구돼야 한다.
 */
describe('array-group unregister 후 focus recovery', () => {
  it('활성 array-group을 포함해 배열 전체가 삭제되면 가장 가까운 생존 조상(root)으로 focus가 복구된다', () => {
    const onChange = vi.fn();
    const items = Array.from({ length: 150 }, (_, index) => index);
    const screen = render(<Inspecta value={{ list: items }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const list = screen.getByRole('treeitem', { name: /^list/ });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    const group0 = screen.getByRole('treeitem', { name: /^Index 0-99/ });
    fireEvent.keyDown(group0, { key: 'ArrowDown' });
    const group1 = screen.getByRole('treeitem', { name: /^Index 100-149/ });
    expect(group1).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Delete list/ }));
    const nextRoot = (onChange.mock.calls.at(-1)![0] as { nextRoot: unknown }).nextRoot;
    screen.rerender(<Inspecta value={nextRoot} onChange={onChange} />);

    expect(screen.queryByRole('treeitem', { name: /^list/ })).not.toBeInTheDocument();
    expect(root).toHaveFocus();
    expect(root).toHaveAttribute('tabindex', '0');
  });
});

/**
 * 앞선 형제가 삭제·삽입되면
 * 살아남는 형제의 `siblingIndex`가 바뀌어(같은 React 인스턴스인데도) model 등록 effect가
 * cleanup+즉시 재-setup을 겪는다 — 진짜 unmount가 아니다. `isMountedRef` 가드가 없으면
 * 이 경우 unregister→focus 복구 배선이 실제 DOM focus를 엉뚱한 조상으로 훔쳐간다. 이
 * 테스트는 그 focus-steal이 일어나지 않음을 고정한다 — 다만 model 내부 active 상태와
 * tabIndex 렌더링 자체의 desync(register/unregister 비대칭, 구현 소유)는 이
 * 작업의 범위 밖이라 남아있을 수 있다(pending-learning 참고, 이 테스트가 판정하지 않는다).
 */
describe('형제 재정렬(siblingIndex 변경)은 unregister-focus 복구를 오발동하지 않는다', () => {
  it('앞 형제를 삭제해도 살아남은 활성 형제의 실제 DOM focus는 그대로 유지된다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1, b: 2, c: 3 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /^a Number/ }), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /^b Number/ }), { key: 'ArrowDown' });
    const itemC = screen.getByRole('treeitem', { name: /^c Number 3/ });
    expect(itemC).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    const nextRoot = (onChange.mock.calls.at(-1)![0] as { nextRoot: unknown }).nextRoot;
    screen.rerender(<Inspecta value={nextRoot} onChange={onChange} />);

    // c는 삭제되지 않았다 — 여전히 DOM에 있고(siblingIndex만 2->1로 바뀜) 실제 DOM
    // focus도 그대로 c에 남아 있어야 한다(엉뚱한 조상으로 focus가 튀지 않는다).
    const itemCAfter = screen.getByRole('treeitem', { name: /^c Number 3/ });
    expect(itemCAfter).toBe(itemC);
    expect(itemCAfter).toHaveFocus();
  });

  /**
   * 위 테스트는 "DOM focus가 훔쳐지지
   * 않는다"만 확인하지만, `treeInteractionModel.ts`의 `register`가 "activeNode===null일
   * 때만" active를 복구하는 비대칭 때문에 `unregister`(형제 재정렬로 인한 오발동)가
   * activeNode를 조상/root로 옮겨버린 뒤 그대로 남는 desync가 있었다 — 실제 DOM focus는
   * c에 있는데 tabIndex=0은 root가 가로채는 상태. 이 테스트는 "정확히 하나의
   * tabIndex=0"이 "실제 DOM focus 위치"와 반드시 일치하는지를 직접 검증한다
   * 활성 treeitem 하나만 `tabIndex=0`이 되는지 직접 검증한다.
   */
  it('앞 형제를 삭제해도 tabIndex=0 소유권이 실제 DOM focus 위치(c)와 일치한다', () => {
    const onChange = vi.fn();
    const screen = render(<Inspecta value={{ a: 1, b: 2, c: 3 }} onChange={onChange} />);
    const root = focusRootViaHome(screen.container);
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /^a Number/ }), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('treeitem', { name: /^b Number/ }), { key: 'ArrowDown' });
    const itemC = screen.getByRole('treeitem', { name: /^c Number 3/ });
    expect(itemC).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: /^Delete a/ }));
    const nextRoot = (onChange.mock.calls.at(-1)![0] as { nextRoot: unknown }).nextRoot;
    screen.rerender(<Inspecta value={nextRoot} onChange={onChange} />);

    const itemCAfter = screen.getByRole('treeitem', { name: /^c Number 3/ });
    expect(itemCAfter).toHaveFocus();
    expect(itemCAfter).toHaveAttribute('tabindex', '0');
    const zeroTabIndexOwners = screen.container.querySelectorAll('[role="treeitem"][tabindex="0"]');
    expect(zeroTabIndexOwners).toHaveLength(1);
    expect(zeroTabIndexOwners[0]).toBe(itemCAfter);
  });
});
