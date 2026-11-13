import { createRef, StrictMode, useEffect, useMemo, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import Inspecta from '../src/index.js';
import type { InspectaHandle } from '../src/index.js';
import type { DocumentPath } from '../src/index.js';
import type { SelectionEvent } from '../src/index.js';

/**
 * implementation 작업 B: `Inspecta`의 imperative ref `expandAndFocusPath`가 기존
 * reference navigation 메커니즘(`JsonViewer`의 `navigateReference`/`registerNode`/
 * `requestedExpansionPathKeys`/`pendingFocus`)을 재사용해 임의의 경로로 프로그래밍적으로
 * 이동(조상 펼침 + focus + 선택적 activation)하는지 검증한다.
 *
 * `useRef`는 컴포넌트 렌더 바깥(테스트 함수 본문)에서 호출하면 "Invalid hook call"로
 * 즉시 실패하므로, 브리핑의 `useRef` 예시 대신 동일한 목적의 `createRef`를 쓴다
 * (컴포넌트 렌더 없이 ref 객체만 만들어 `<Inspecta ref={ref} .../>`에 전달).
 */

function property(key: string): DocumentPath[number] {
  return { kind: 'property', key, label: key };
}

function index(i: number): DocumentPath[number] {
  return { kind: 'index', index: i, label: String(i) };
}

describe('expandAndFocusPath: virtual offscreen delivery', () => {
  it('offscreen target을 mount한 뒤 focus와 activation을 정확히 한 번 전달한다', async () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta
        ref={ref}
        value={new Uint32Array(100_000)}
        virtualization={{ height: 480 }}
        onSelect={onSelect}
      />,
    );

    act(() => ref.current?.expandAndFocusPath([index(90_000)]));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^90000\b/ })).toHaveFocus();
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: [index(90_000)] }));
  });

  it('존재하지 않는 virtual path는 scroll, focus, activation 없이 끝난다', () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta
        ref={ref}
        value={new Uint32Array(8)}
        virtualization={{ height: 48 }}
        onSelect={onSelect}
      />,
    );
    const viewport = screen.container.querySelector<HTMLElement>(
      '[data-inspecta-virtual-viewport]',
    );
    if (viewport === null) throw new Error('virtual viewport가 필요하다.');
    const root = screen.getByRole('treeitem', { name: /^root/ });
    root.focus();

    act(() => ref.current?.expandAndFocusPath([index(99)]));

    expect(viewport.scrollTop).toBe(0);
    expect(root).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('expandAndFocusPath: 여러 단계 조상 펼침 + focus', () => {
  it('배열 그룹 경계를 포함한 깊은 경로의 모든 조상을 펼치고 target에 focus를 이동한다', async () => {
    const list = Array.from({ length: 8 }, (_, i) => i * 10);
    const value = { wrapper: { mid: { list } } };
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <Inspecta ref={ref} value={value} collapsed={1} groupArraysAfterLength={3} />,
    );

    // 시작 상태: wrapper 이하 모두 접혀 있다(collapsed=1) — list의 배열 그룹도 아직 없다.
    expect(screen.queryByRole('treeitem', { name: /^mid/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: /^4 Number 40/ })).not.toBeInTheDocument();

    const targetPath: DocumentPath = [
      property('wrapper'),
      property('mid'),
      property('list'),
      index(4),
    ];

    act(() => {
      ref.current?.expandAndFocusPath(targetPath);
    });

    await waitFor(() => {
      const targetItem = screen.getByRole('treeitem', { name: /^4 Number 40/ });
      expect(targetItem).toHaveFocus();
    });

    // 중간 조상(wrapper, mid, list, 인덱스 3-5 그룹)도 모두 펼쳐졌다.
    expect(screen.getByRole('treeitem', { name: /^mid/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('treeitem', { name: /^list/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('treeitem', { name: /Index 3-5/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('collection target의 조상만 펼치고 target 자신은 접힌 채 focus와 activation을 받는다', async () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const screen = render(
      <Inspecta
        ref={ref}
        value={{ outer: { target: { child: 1 }, sibling: 2 } }}
        collapsed={1}
        onSelect={onSelect}
      />,
    );

    act(() => {
      ref.current?.expandAndFocusPath([property('outer'), property('target')]);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^target Object/ })).toHaveFocus();
    });
    expect(screen.getByRole('treeitem', { name: /^outer Object/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('treeitem', { name: /^target Object/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('treeitem', { name: /^child Number 1/ })).not.toBeInTheDocument();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: [property('outer'), property('target')] }),
    );
  });
});

describe('expandAndFocusPath: activation(onSelect) 트리거', () => {
  it('onSelect가 있으면(canSelect) target 도달 시 정확히 1회 activation된다', async () => {
    const onSelect = vi.fn();
    const value = { nested: { target: 1 } };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} onSelect={onSelect} />);

    act(() => {
      ref.current?.expandAndFocusPath([property('nested'), property('target')]);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^target Number 1/ })).toHaveFocus();
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ path: [property('nested'), property('target')] }),
    );
  });

  it('onSelect가 없으면(canSelect=false) activation 없이 focus만 이동하고 에러가 없다', async () => {
    const value = { nested: { target: 1 } };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} />);

    expect(() => {
      act(() => {
        ref.current?.expandAndFocusPath([property('nested'), property('target')]);
      });
    }).not.toThrow();

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^target Number 1/ })).toHaveFocus();
    });
  });
});

describe('expandAndFocusPath: 진행 중 요청의 supersede', () => {
  it('같은 act 안에서 나중 목적지로 대체하면 최종적으로 나중 목적지에만 focus가 도착한다', async () => {
    const value = {
      branchA: { deep: { itemA: 1 } },
      branchB: { deep: { itemB: 2 } },
    };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} />);

    const pathA: DocumentPath = [property('branchA'), property('deep'), property('itemA')];
    const pathB: DocumentPath = [property('branchB'), property('deep'), property('itemB')];

    act(() => {
      ref.current?.expandAndFocusPath(pathA);
      ref.current?.expandAndFocusPath(pathB);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^itemB Number 2/ })).toHaveFocus();
    });

    // 대체된 첫 목적지(branchA)는 펼쳐지지 않은 채로 남는다 — 진짜로 supersede됐다는 증거
    // (단순히 순차 처리됐다면 branchA도 결국 펼쳐졌을 것이다). branchB와 branchA는 자식
    // label("deep")이 동일하므로 name만으로는 구분되지 않아, branchA 자신의
    // aria-expanded와 itemA 자체의 부재로 확인한다.
    expect(screen.getByRole('treeitem', { name: /^branchA/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('treeitem', { name: /^itemA/ })).not.toBeInTheDocument();
  });
});

describe('expandAndFocusPath: 이미 mount된 target으로의 supersede(C1 회귀)', () => {
  it('pending form으로 mount된 숨은 target은 visible target으로 잘못 판정하지 않고 조상을 펼친 뒤 1회 focus/activation한다', async () => {
    const ref = createRef<InspectaHandle>();
    const onSelect = vi.fn();
    const value = { nested: { target: 1 }, sibling: 2 };
    const screen = render(
      <Inspecta
        ref={ref}
        value={value}
        onChange={() => new Promise(() => {})}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Edit target value/ }));
    const input = screen.getByRole('textbox', { name: /^target value/ });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*collapse/ }));
    expect(input).not.toBeVisible();

    act(() => ref.current?.expandAndFocusPath([property('nested'), property('target')]));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(screen.getByRole('treeitem', { name: /^target Number 1/ })).toHaveFocus();
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(
      Array.from(
        screen.container.querySelectorAll<HTMLElement>(
          '[role="tree"] [role="treeitem"][tabindex="0"]',
        ),
      ).filter((item) => item.closest('[hidden]') === null),
    ).toEqual([screen.getByRole('treeitem', { name: /^target Number 1/ })]);
  });

  it('공유 reference가 pending form으로 mount된 숨은 canonical target을 펼치고 focus한다', async () => {
    const shared = { leaf: 1 };
    const value = { wrapper: { canonical: shared }, branch: { pointer: shared } };
    const screen = render(<Inspecta value={value} onChange={() => new Promise(() => {})} />);

    fireEvent.click(screen.getByRole('button', { name: /^Edit leaf value/ }));
    const input = screen.getByRole('textbox', { name: /^leaf value/ });
    fireEvent.click(screen.getByRole('button', { name: /Apply edit/ }));
    fireEvent.click(screen.getByRole('button', { name: /^wrapper.*collapse/ }));
    expect(input).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Shared Reference' }));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^wrapper/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      expect(screen.getByRole('treeitem', { name: /^canonical Object/ })).toHaveFocus();
    });
  });

  it('미mount target이 pending인 상태에서 이미 mount된 target으로 대체하면 나중 target에만 activation된다', () => {
    // navigateTo의 "이미 mount됨" 분기(early return)가 pendingFocus/pendingActivate/
    // pendingTargetPath를 정리하지 않으면, 먼저 요청한 미mount target(deepTarget)의
    // pending 상태가 살아남아 나중에 그 target이 mount될 때 focus를 다시 훔치고
    // activation을 중복 발생시킨다. 이 테스트는 두 호출이 모두 expandAndFocusPath이고
    // (activate: true), 두 번째 호출의 target(shallow)이 처음부터 이미 mount돼 있는
    // "이미 mount된 분기"를 타도록 만든다 — 기존 supersede 테스트(둘 다 미mount)와 달리
    // C1을 실제로 잡아낸다(수정 전 코드로 확인: deepTarget이 나중에 focus/activation을
    // 훔쳐가 이 assertion들이 실패했다).
    const value = {
      shallow: 1,
      deepBranch: { nested: { deepTarget: 2 } },
    };
    const onSelect = vi.fn();
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} onSelect={onSelect} />);

    const pathDeep: DocumentPath = [
      property('deepBranch'),
      property('nested'),
      property('deepTarget'),
    ];
    const pathShallow: DocumentPath = [property('shallow')];

    act(() => {
      // deepTarget은 아직 mount 안 됨(deepBranch가 collapsed) -> pending 분기.
      ref.current?.expandAndFocusPath(pathDeep);
      // shallow는 root 직속이라 처음부터 mount돼 있음 -> "이미 mount됨" 분기.
      ref.current?.expandAndFocusPath(pathShallow);
    });

    expect(screen.getByRole('treeitem', { name: /^shallow Number 1/ })).toHaveFocus();
    // deepBranch의 펼침 요청도 함께 superseded돼야 하므로 deepTarget은 끝내 mount되지 않는다.
    expect(screen.queryByRole('treeitem', { name: /^deepTarget/ })).not.toBeInTheDocument();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ path: pathShallow }));
  });

  it('expandAndFocusPath가 pending인 상태에서 reference 클릭(navigateReference)이 발생해도 activation은 트리거되지 않는다', async () => {
    // navigateReference는 activate:false로 navigateTo를 호출한다 — "이미 mount됨" 분기가
    // pending 상태를 정리하지 않으면, 이전에 남아 있던 expandAndFocusPath의
    // pendingActivate=true가 나중에 원래 target이 mount될 때 살아남아 activation을
    // 트리거한다(reference-click은 activation 없이 이동만 한다는 계약 위반이자,
    // navigateReference 자체의 focus 결과까지 나중에 덮어써버리는 회귀).
    const target = { value: 1 };
    const value = {
      wrapper: { reference: target },
      branch: { nested: { target } },
      deepBranch: { nested: { deepTarget: 2 } },
    };
    const onSelect = vi.fn();
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: /^deepBranch.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^deepTarget/ })).not.toBeInTheDocument();

    act(() => {
      // deepTarget은 collapsed된 deepBranch 아래라 아직 mount 안 됨 -> pending 분기.
      ref.current?.expandAndFocusPath([
        property('deepBranch'),
        property('nested'),
        property('deepTarget'),
      ]);
      // 같은 act 안에서 곧바로 reference를 클릭한다 — wrapper.reference(canonical)는
      // 처음부터 mount돼 있으므로 navigateReference가 "이미 mount됨" 분기를 탄다.
      fireEvent.click(screen.getByText('Shared Reference'));
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^reference/ })).toHaveFocus();
    });

    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('expandAndFocusPath: pending 중 value가 바뀌어 target이 무효화됨(Important-1 회귀)', () => {
  // navigateTo의 무효 path 가드는 호출 시점 1회만 검사한다. expandAndFocusPath 호출
  // 이후(target이 아직 mount되지 않은 pending 상태에서) value(=snapshot)가 바뀌어 그
  // target이 더 이상 존재하지 않게 되면, pendingFocus/pendingActivate/pendingTargetPath를
  // 정리하는 경로가 전혀 없었다 — 정리는 오직 (a) target이 실제로 mount돼 registerNode가
  // 매칭할 때, (b) 다음 navigateTo 호출이 supersede할 때뿐이었다. 두 값 변경(펼침 요청 +
  // value 교체)을 같은 act() 안에 넣어, target의 조상이 아직 강제로 펼쳐지기 전(=아직
  // mount 전) 상태에서 value가 바뀌도록 강제한다 — 그래야 registerNode를 통한 자연스러운
  // 정리 기회 자체가 없는 상황이 재현된다.
  it('무효화 이후 강제 펼침이 고착되지 않고 사용자가 조상을 접을 수 있다', () => {
    const onSelect = vi.fn();
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <Inspecta ref={ref} value={{ a: { b: { c: 1 } } }} collapsed={1} onSelect={onSelect} />,
    );

    act(() => {
      ref.current?.expandAndFocusPath([property('a'), property('b'), property('c')]);
      // b/c가 더 이상 존재하지 않는 값으로 교체 — pending target(a.b.c)이 무효화된다.
      screen.rerender(
        <Inspecta ref={ref} value={{ a: { z: 1 } }} collapsed={1} onSelect={onSelect} />,
      );
    });

    const collapseButton = screen.getByRole('button', { name: /^a.*collapse/ });
    fireEvent.click(collapseButton);

    const aItem = screen.getByRole('treeitem', { name: /^a/ });
    expect(aItem).toHaveAttribute('aria-expanded', 'false');
  });

  it('무효화 이후 원래 값으로 되돌려도 onSelect가 자동 호출되지 않고 c로 focus가 옮겨가지 않는다', () => {
    const onSelect = vi.fn();
    const ref = createRef<InspectaHandle>();
    const originalValue = { a: { b: { c: 1 } } };
    const screen = render(
      <Inspecta ref={ref} value={originalValue} collapsed={1} onSelect={onSelect} />,
    );

    act(() => {
      ref.current?.expandAndFocusPath([property('a'), property('b'), property('c')]);
      screen.rerender(
        <Inspecta ref={ref} value={{ a: { z: 1 } }} collapsed={1} onSelect={onSelect} />,
      );
    });

    // 사용자 조작 없이 원래 값(a.b.c가 다시 존재)으로 되돌아간다 — stale pending이
    // 남아 있었다면 여기서 c로 자동 focus/activation이 재발화됐을 것이다.
    screen.rerender(<Inspecta ref={ref} value={originalValue} collapsed={1} onSelect={onSelect} />);

    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole('treeitem', { name: /^c Number 1/ })).not.toBeInTheDocument();
  });
});

describe('expandAndFocusPath: 존재하지 않는 path', () => {
  it('존재하지 않는 path는 무한 대기 없이 안전하게 종료되고, 이후 정상 상호작용이 계속된다', async () => {
    const value = { a: 1 };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} />);

    const invalidPath: DocumentPath = [property('missing'), property('deeper')];

    expect(() => {
      act(() => {
        ref.current?.expandAndFocusPath(invalidPath);
      });
    }).not.toThrow();

    // 이후 유효한 경로로의 이동이 정상 동작한다.
    act(() => {
      ref.current?.expandAndFocusPath([property('a')]);
    });
    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^a Number 1/ })).toHaveFocus();
    });

    // 키보드 상호작용도 계속 정상 동작한다.
    const itemA = screen.getByRole('treeitem', { name: /^a Number 1/ });
    const result = fireEvent.keyDown(itemA, { key: 'Home' });
    expect(result).toBe(false);
  });
});

describe('expandAndFocusPath: 존재하지 않는 target 탐색이 canonical/reference 배정을 오염시키지 않는다(Important-1 회귀)', () => {
  it('nonexistent target 탐색 이후 다른 위치에서 같은 공유 객체를 펼치면 정상적으로 canonical 렌더된다', async () => {
    // 회귀 대상: resolveNavigationTarget은 target을 찾기 위해 렌더 snapshot의
    // snapshot.children()을 조상 경로를 따라 eager하게 호출한다 — 이는
    // occurrence 캐시와 canonical/reference 배정(첫 resolve가 canonical을
    // 선점)에 부수효과를 남긴다. target(a.deep.nonexistent)이 끝내 존재하지
    // 않아 탐색이 실패해도, 탐색 도중 a.deep.s(shared 객체)가 이미 canonical로
    // 선점돼버리면 이후 b.s를 실제로 펼쳤을 때 그 자리가 대신 "Shared
    // Reference" placeholder로 렌더된다 — no-op 계약 위반.
    const shared = { value: 1 };
    const value = { a: { deep: { s: shared } }, b: { s: shared } };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} />);

    expect(() => {
      act(() => {
        ref.current?.expandAndFocusPath([property('a'), property('deep'), property('nonexistent')]);
      });
    }).not.toThrow();

    fireEvent.click(screen.getByRole('button', { name: /^b Object.*expand/ }));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^s Object 1/ })).toBeInTheDocument();
    });
    expect(screen.queryByText('Shared Reference')).not.toBeInTheDocument();
  });

  it('성공한 탐색이 곧바로 다른 요청으로 supersede돼도 같은 공유 객체를 다른 위치에서 펼치면 정상적으로 canonical 렌더된다', async () => {
    // 회귀 대상(두 번째 재현): 첫 호출(target a.deep.s)의 resolveNavigationTarget은
    // target에 실제 도달해 성공한다 — 하지만 같은 act() 안에서 곧바로 두 번째 호출(c)이
    // 첫 호출을 supersede하면, 첫 호출이 요청한 강제 펼침(requestedExpansionPathKeys)은
    // 두 번째 호출의 값으로 통째로 덮어써져 한 번도 커밋되지 않는다 — a.deep은 실제로는
    // 결코 펼쳐지지 않는다. 그런데도 resolveNavigationTarget은 첫 호출 안에서 이미
    // a.deep.s(shared 객체)를 동기적으로 완전히 탐색해 canonical로 선점해 버렸다면,
    // 이후 b.s를 실제로 펼쳤을 때 그 자리가 대신 "Shared Reference" placeholder로
    // 렌더된다 — target이 실제로 "존재"했고 탐색도 "성공"했다는 점에서 위 첫 번째
    // 재현(존재하지 않는 path)과는 다른 경로로 같은 오염이 발생한다.
    const shared = { value: 1 };
    const value = { a: { deep: { s: shared } }, b: { s: shared }, c: 1 };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} />);

    act(() => {
      ref.current?.expandAndFocusPath([property('a'), property('deep'), property('s')]);
      // c는 root 직속이라 처음부터 mount돼 있다 — "이미 mount됨" 분기로 즉시 supersede된다.
      ref.current?.expandAndFocusPath([property('c')]);
    });

    expect(screen.getByRole('treeitem', { name: /^c Number 1/ })).toHaveFocus();
    // 대체된 첫 목적지(a.deep)는 실제로는 펼쳐지지 않은 채로 남는다.
    expect(screen.getByRole('treeitem', { name: /^a/ })).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByRole('button', { name: /^b Object.*expand/ }));

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^s Object 1/ })).toBeInTheDocument();
    });
    expect(screen.queryByText('Shared Reference')).not.toBeInTheDocument();
  });
});

describe('expandAndFocusPath: 무효화된 pending target 탐색(resolvePath probe)이 canonical/reference 배정을 오염시키지 않는다(Important-1 잔여 회귀)', () => {
  it('snapshot 교체로 pending target이 무효화된 뒤 다른 위치에서 같은 공유 객체를 펼치면 정상적으로 canonical 렌더된다', () => {
    // 회귀 대상: resolveNavigationTarget(위 두 테스트)뿐 아니라, snapshot이 바뀔 때마다
    // pending target을 재검증하는 useEffect(`snapshot.resolvePath(pendingTargetPath.current)`)도
    // 같은 방식으로 root부터 내려가며 각 조상의 children()을 호출해 canonical/reference
    // 배정에 부수효과를 남긴다. 이 probe는 무효화 여부만 확인하려는 것이지 실제 렌더로
    // 이어지지 않는다 — 무효화로 판정되면 pending은 그대로 정리되고 어떤 mount도
    // 일어나지 않는다. expandAndFocusPath(a.l1.l2.l3.target) 호출 직후(아직 mount
    // 전, pending 상태) 같은 act() 안에서 target 필드가 없는 새 value로 교체하면 새
    // snapshot이 생기고 이 probe가 a→l1→l2→l3→s까지 내려가며 shared 객체의 canonical을
    // a.l1.l2.l3.s로 선점해버린다(무효화 판정 자체는 정상 — target이 없으므로 undefined
    // 반환) — 이 선점이 롤백되지 않으면, l1/l2/l3/s가 한 번도 실제로 렌더된 적 없는데도
    // 이후 b를 펼쳤을 때 b.s가 "Shared Reference" placeholder로 렌더된다.
    const shared = { value: 1 };
    const value = {
      a: { l1: { l2: { l3: { s: shared, target: 1 } } } },
      b: { s: shared },
    };
    const invalidatedValue = {
      a: { l1: { l2: { l3: { s: shared } } } },
      b: { s: shared },
    };
    const ref = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} />);

    act(() => {
      ref.current?.expandAndFocusPath([
        property('a'),
        property('l1'),
        property('l2'),
        property('l3'),
        property('target'),
      ]);
      // target 필드가 없는 새 value로 교체 — 새 snapshot이 생기고 pending target(a.l1.l2.l3.target)이
      // 무효화된다. a는 아직 mount 전(collapsed=1이라 강제 펼침도 아직 커밋 전)이므로 registerNode를
      // 통한 자연스러운 정리 기회가 없다 — snapshot 교체 감지 useEffect만이 유일한 정리 경로다.
      screen.rerender(<Inspecta ref={ref} value={invalidatedValue} collapsed={1} />);
    });

    fireEvent.click(screen.getByRole('button', { name: /^b Object.*expand/ }));

    expect(screen.getByRole('treeitem', { name: /^s Object 1/ })).toBeInTheDocument();
    expect(screen.queryByText('Shared Reference')).not.toBeInTheDocument();
  });
});

describe('expandAndFocusPath: 탐색이 예측한 canonical과 실제 렌더의 canonical이 어긋나지 않는다(IMP-1 3차 재검토 회귀)', () => {
  it('shouldCollapse로 기본 펼침 상태인 형제가 target보다 먼저 mount돼도 target이 reference 뒤에 숨지 않는다', async () => {
    // 회귀 대상: resolveNavigationTarget은 target 경로의 "조상"만 방문한다. 그런데 실제
    // 렌더(강제 펼침)는 펼쳐지는 각 조상의 "모든 형제"를 mount하며, 그중 shouldCollapse로
    // 기본 펼침 상태인 형제(p)는 forceExpanded effect(DocumentNode.tsx:686 부근)보다
    // 먼저 — 같은 commit의 최초 렌더에서 동기적으로(lazy useState 초기화) — mount된다.
    // 탐색을 즉시 rollback하던 이전 구현(IMP-1 2차까지)에서는: 탐색이 "a.q.s가
    // canonical"이라고 판단해 그 경로로 강제 펼침을 요청하지만, 실제 렌더에서는 p가
    // 먼저 mount되며 p.s가 canonical을 선점해버려 q.s가 reference로 바뀌고(children이
    // 비어) target(needle)이 영원히 mount되지 못했다(강제 펼침 고착).
    //
    // 수정 후에는 탐색의 canonical 선점을 즉시 롤백하지 않고 target이 실제 mount될
    // 때까지 유지(지연 확정)한다 — p가 나중에 진짜로 mount될 때는 이미 탐색이 선점해 둔
    // a.q.s가 canonical이므로, p.s가 그 canonical을 가리키는 reference가 되고(선점 순서가
    // 탐색 쪽이 먼저이므로) q.s는 그대로 canonical로 남아 needle까지 정상적으로 mount된다.
    const shared = { needle: 'x' };
    const value = { a: { p: { s: shared }, q: { s: shared } } };
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <Inspecta
        ref={ref}
        value={value}
        shouldCollapse={({ name }) => !(name === 'root' || name === 'p')}
      />,
    );

    act(() => {
      ref.current?.expandAndFocusPath([
        property('a'),
        property('q'),
        property('s'),
        property('needle'),
      ]);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^needle String x/ })).toHaveFocus();
    });
    // p가 나중에 mount되며 q(탐색이 canonical로 선점한 쪽)를 가리키는 reference가 된다 —
    // "Shared Reference"가 아예 안 보이는 게 아니라, 어느 쪽이 canonical/reference가
    // 되는지가 탐색의 판정과 일치해야 한다는 것이 이 테스트의 핵심이다.
    expect(screen.getByText('Shared Reference')).toBeInTheDocument();
  });
});

describe('expandAndFocusPath: pending 중 snapshot이 교체돼도 유효한 target에 대해 canonical 예약을 다시 만든다(Important-C 회귀)', () => {
  it('강제 펼침이 진행되는 동안 snapshot이 교체돼도 target이 reference 뒤에 숨지 않고 mount된다', async () => {
    // 회귀 대상: 무효화 감지 effect는 새 snapshot에서 target 경로가 여전히 존재하는지만
    // 순수 조회(즉시 롤백되는 exploreWithoutCommitting)로 확인하고, 존재하면 "무효화
    // 아님"으로 보고 조기 종료했다 — 하지만 그 조회 자체가 롤백되므로 새 snapshot에는
    // canonical 예약이 하나도 남지 않는다. requestedExpansionPathKeys/pendingFocus는
    // 그대로 살아있어 강제 펼침은 계속 진행되지만, 새 snapshot에서 실제 렌더가 형제(p)를
    // 먼저 resolve하면 canonical을 선점해버려 target(q.s.needle)이 reference 뒤에
    // 숨어 영원히 mount되지 못했다 — IMP-1과 동일한 실패가 (탐색이 즉시 rollback되는)
    // 네 번째 경로로 재발한 것이다.
    const shared = { needle: 'x' };
    const aObj = { p: { s: shared }, q: { s: shared } };
    const shouldCollapse = ({ name }: { name: string | null }) =>
      !(name === 'root' || name === 'p');
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <Inspecta ref={ref} value={{ a: aObj }} shouldCollapse={shouldCollapse} />,
    );

    act(() => {
      ref.current?.expandAndFocusPath([
        property('a'),
        property('q'),
        property('s'),
        property('needle'),
      ]);
      // pending 창(target이 아직 mount되기 전) 안에서 snapshot이 교체된다 — a의 값
      // 자체(aObj)는 그대로 재사용하지만 value 최상위 객체가 새로 만들어지므로
      // Inspecta의 snapshot useMemo가 새 인스턴스를 만든다.
      screen.rerender(
        <Inspecta ref={ref} value={{ a: aObj, extra: 1 }} shouldCollapse={shouldCollapse} />,
      );
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^needle String x/ })).toHaveFocus();
    });
    // p가 나중에 mount되며 q(재탐색이 canonical로 선점한 쪽)를 가리키는 reference가 된다.
    expect(screen.getByText('Shared Reference')).toBeInTheDocument();
  });
});

describe('expandAndFocusPath: 실패한 후속 호출도 이전 pending 요청 전체를 완전히 정리한다(Important-A 회귀)', () => {
  it('성공한 요청 직후 존재하지 않는 path로 호출해도 강제 펼침이 고착되지 않는다', () => {
    // 회귀 대상: navigateTo는 새 호출이 들어오면 이전 pending 탐색의 트랜잭션
    // (pendingExploration)만 롤백하고, pendingFocus/pendingActivate/pendingTargetPath/
    // requestedExpansionPathKeys는 실패 분기("존재하지 않는 path")에서 정리하지 않았다.
    // 그러면 이전 요청의 "의도"(강제 펼침 요청)는 계속 살아있는데, 그 의도가 기대는
    // canonical 선점(트랜잭션)만 사라져 IMP-1이 그대로 재현된다: 렌더에서 p가 먼저
    // mount되며 canonical을 선점해버려 q.s가 reference가 되고 needle이 영원히
    // mount되지 못하는데도, 강제 펼침 요청 자체(requestedExpansionPathKeys)는 남아있어
    // 사용자가 a를 접어도 forceExpanded effect가 즉시 재펼침한다(고착).
    const shared = { needle: 'x' };
    const value = { a: { p: { s: shared }, q: { s: shared } } };
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <Inspecta
        ref={ref}
        value={value}
        shouldCollapse={({ name }) => !(name === 'root' || name === 'p')}
      />,
    );

    act(() => {
      ref.current?.expandAndFocusPath([
        property('a'),
        property('q'),
        property('s'),
        property('needle'),
      ]);
      // 존재하지 않는 path — 실패하지만 "새 요청"이므로 위 요청을 완전히 supersede해야 한다.
      ref.current?.expandAndFocusPath([property('zzz')]);
    });

    // needle은 끝내 mount되지 않는다(두 번째 호출이 실패했으므로 어떤 target으로도 focus가
    // 도착하지 않는다).
    expect(screen.queryByRole('treeitem', { name: /^needle/ })).not.toBeInTheDocument();

    // 강제 펼침 신호가 남아있지 않아야 사용자가 a를 정상적으로 접고 펼 수 있다 — a가 이미
    // (첫 호출의 잔재로) 펼쳐져 있다면 먼저 접어서 확인하고, 아직 안 펼쳐졌다면 직접 펼친
    // 뒤 다시 접어서 "접으면 그대로 유지되는지"(고착되지 않는지)를 확인한다.
    const aItem = () => screen.getByRole('treeitem', { name: /^a/ });
    if (aItem().getAttribute('aria-expanded') === 'false') {
      fireEvent.click(screen.getByRole('button', { name: /^a.*expand/ }));
      expect(aItem()).toHaveAttribute('aria-expanded', 'true');
    }
    fireEvent.click(screen.getByRole('button', { name: /^a.*collapse/ }));
    expect(aItem()).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('expandAndFocusPath: onSelect 콜백 안에서 재진입한 새 요청이 삼켜지지 않는다(Important-B 회귀)', () => {
  it('activation이 트리거하는 onSelect 콜백 안에서 expandAndFocusPath를 다시 호출해도 새 요청이 정상적으로 처리된다', async () => {
    // 회귀 대상: registerNode는 activate(select) 호출을 pendingExploration commit/pending
    // 정리보다 먼저 실행했다. `actionsRef.current.select(node)`는 consumer의 onSelect
    // 콜백을 동기 호출하는데, 그 콜백 안에서(예: "선택 시 다음 검색 결과로 자동 이동")
    // ref.current.expandAndFocusPath를 다시 호출하면 navigateTo가 재진입해
    // pendingExploration/pendingFocus 등을 이미 "새" 요청의 것으로 바꿔 놓는다.
    // registerNode의 원래 호출이 select() 이후 이어서 실행하는 commit/정리 코드는 이를
    // 모른 채 그대로 실행돼, 새 요청의 탐색을 target mount 확인 없이 commit해버리고 새
    // 요청 자체(pendingFocus 등)도 흔적 없이 지워버린다 — 결과적으로 두 번째
    // 목적지(second.other)로는 결코 도달하지 못한다. 대조군(포인터로 직접 선택 버튼을
    // 누르는 경로)에서는 이 문제가 재현되지 않는다는 게 reviewer 확인 사항이다.
    const value = { first: { target: 1 }, second: { other: 2 } };
    const ref = createRef<InspectaHandle>();
    let alreadyTriggeredFollowUp = false;
    const onSelect = vi.fn((event: SelectionEvent) => {
      if (!alreadyTriggeredFollowUp) {
        alreadyTriggeredFollowUp = true;
        // "선택 시 다음 결과로 자동 이동" 패턴 — onSelect 콜백 안에서 재진입.
        ref.current?.expandAndFocusPath([property('second'), property('other')]);
      }
      void event;
    });
    const screen = render(<Inspecta ref={ref} value={value} collapsed={1} onSelect={onSelect} />);

    act(() => {
      ref.current?.expandAndFocusPath([property('first'), property('target')]);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^other Number 2/ })).toHaveFocus();
    });
    expect(onSelect).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ path: [property('first'), property('target')] }),
    );
    expect(onSelect).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ path: [property('second'), property('other')] }),
    );
  });
});

describe('expandAndFocusPath: registerNode의 activation이 최신 snapshot 세대를 읽는다(6차 재검토 회귀)', () => {
  it('target이 mount되는 commit과 같은 commit에서 snapshot이 교체돼도 onSelect payload가 최신 값을 전달한다', async () => {
    // 회귀 대상: JsonViewer의 snapshotRef/actionsRef 동기화가 useEffect(passive effect)였다.
    // DocumentNode의 registerNode 호출도 passive effect라서 React가 자식→부모 순서로
    // 실행하면 registerNode(자식)가 이 동기화(부모)보다 먼저 실행된다 — snapshot이 교체된
    // commit과 target이 mount되는 commit이 겹치면 registerNode의 activation이 읽는
    // snapshotRef.current가 한 세대 이전 snapshot을 가리킨 채로 읽혀, DOM에는 최신 값이
    // 정상 표시되는데 onSelect로 전달되는 payload만 죽은 세대의 값을 담는다(implementation 완료
    // 조건 6 "target 도달 시 기존 onSelect가 keyboard/pointer 선택과 동일하게 발생한다"
    // 위반 — pointer/keyboard 선택은 항상 현재 렌더 트리 노드를 전달하므로 이런 세대
    // 지연이 있을 수 없다).
    const events: SelectionEvent[] = [];
    const ref = createRef<InspectaHandle>();

    function Harness() {
      const [tick, setTick] = useState(0);
      const [armed, setArmed] = useState(false);
      const value = useMemo(() => ({ branch: { leaf: tick } }), [tick]);
      useEffect(() => {
        if (armed) {
          setTick((count) => count + 1);
        }
      }, [armed]);
      return (
        <>
          <button type="button" onClick={() => setArmed(true)}>
            arm
          </button>
          <Inspecta
            ref={ref}
            value={value}
            collapsed={1}
            onSelect={(event) => events.push(event)}
          />
        </>
      );
    }

    const screen = render(<Harness />);
    const armButton = screen.getByRole('button', { name: 'arm' });

    act(() => {
      ref.current?.expandAndFocusPath([property('branch'), property('leaf')]);
      // 같은 act() 안에서 armed → tick 갱신 → value(=snapshot) 교체가 연쇄적으로
      // 일어난다 — target(leaf)이 mount되는 commit과 snapshot이 교체되는 commit이 겹치게
      // 만들기 위함이다.
      fireEvent.click(armButton);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^leaf Number 1/ })).toHaveFocus();
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.raw).toEqual({ available: true, value: 1 });
  });
});

describe('expandAndFocusPath: ref가 null인 상태', () => {
  it('마운트 전/언마운트 후 ref.current가 null이면 호출해도 예외가 발생하지 않는다', () => {
    const ref = createRef<InspectaHandle>();
    expect(ref.current).toBeNull();
    expect(() => ref.current?.expandAndFocusPath([property('a')])).not.toThrow();

    const screen = render(<Inspecta ref={ref} value={{ a: 1 }} />);
    expect(ref.current).not.toBeNull();

    screen.unmount();
    expect(ref.current).toBeNull();
    expect(() => ref.current?.expandAndFocusPath([property('a')])).not.toThrow();
  });
});

/**
 * 회귀: 기존 reference 클릭 navigation(navigateReference, activation 없는 이동)이
 * `navigateTo`로 일반화된 뒤에도 그대로 동작한다. 이미 roving-focus.test.tsx의
 * "reference programmatic focus 후 tabIndex invariant"/"reference Enter는 activation
 * 대신 target으로 이동한다" 테스트가 이 경로를 커버하므로 여기서는 새로 만들지 않는다
 * (해당 테스트들이 여전히 통과하는지만 확인한다).
 */

describe('expandAndFocusPath: React StrictMode 이중 mount에서도 target에 실제 DOM focus가 남는다(7차 재검토 회귀, PIT-004 재발)', () => {
  // 회귀 대상: `docs/pitfalls/PIT-004-register-unregister-active-item-asymmetry.md`가
  // 다루는 "제거 후 즉시 재등록" 클래스의 문제가 React StrictMode의 dev 이중 mount
  // (setup→cleanup→setup)라는 트리거로 재발했다. follow-up implementation가 형제 재정렬 트리거는 identity/
  // field-sync effect 분리로 막았지만, StrictMode 이중 mount는 진짜 identity effect
  // cleanup+재-setup이라 그 분리로도 막히지 않는다.
  //
  // 원인 체인: 1차 setup에서 registerNode가 target에 focus+setActiveItem을 수행한다.
  // StrictMode의 cleanup에서 identity effect가 (isMountedRef 가드가 실질적으로 걸러내지
  // 못한 채) unregister → 가장 가까운 등록된 조상으로 active 이동 → 그 조상으로 실제
  // DOM focus까지 탈취한다(focusRecoveredActiveItem). 2차 setup의 register는 (수정 전)
  // activeNode===null일 때만 복구하는데 이미 조상이 active라 복구하지 않는다 — 결과적으로
  // DOM에는 조상이 focus된 채로 남는다.
  it('expandAndFocusPath로 이동한 뒤 activeElement가 조상이 아니라 target이다', async () => {
    const value = { nested: { target: 1 } };
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <StrictMode>
        <Inspecta ref={ref} value={value} collapsed={1} />
      </StrictMode>,
    );

    act(() => {
      ref.current?.expandAndFocusPath([property('nested'), property('target')]);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^target Number 1/ })).toHaveFocus();
    });
    expect(screen.getByRole('treeitem', { name: /^target Number 1/ })).toHaveAttribute(
      'tabindex',
      '0',
    );
    expect(screen.getByRole('treeitem', { name: /^nested/ })).toHaveAttribute('tabindex', '-1');
  });

  it('이 diff와 무관한 기존 navigateReference(reference 클릭) 경로에서도 같은 증상이 재현되고 해소된다', async () => {
    // roving-focus.test.tsx의 "reference programmatic focus 후 tabIndex invariant"와
    // 동일한 구성 — 값 identity 자동 dedup 규칙상 얕은 occurrence(wrapper.reference)가
    // canonical이 되고 깊은 occurrence(branch.nested.target)가 "Shared Reference"
    // 포인터가 된다. wrapper를 접어 canonical을 unmount시킨 뒤 reference를 클릭하면
    // pendingFocus 경로(강제 펼침 → registerNode)를 타게 된다 — implementation/follow-up implementation 이전부터
    // 있던 이 기존 메커니즘도 StrictMode에서 같은 근본 원인(register/unregister
    // asymmetry)으로 조상에 focus가 남는다.
    const target = { value: 1 };
    const root = { wrapper: { reference: target }, branch: { nested: { target } } };
    const screen = render(
      <StrictMode>
        <Inspecta value={root} />
      </StrictMode>,
    );

    fireEvent.click(screen.getByRole('button', { name: /^wrapper.*collapse/ }));
    expect(screen.queryByRole('treeitem', { name: /^reference/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Shared Reference'));

    await waitFor(() => {
      const targetItem = screen.getByRole('treeitem', { name: /^reference/ });
      expect(targetItem).toHaveFocus();
      expect(targetItem).toHaveAttribute('tabindex', '0');
    });
    expect(screen.getByRole('treeitem', { name: /^wrapper/ })).toHaveAttribute('tabindex', '-1');
  });

  it('(재현 A, 12차 재검토 Important) StrictMode 이중 mount 중 target이 트리 안에 focus된 상태로 treeOwnsFocus가 호출돼도, 이후 target 제거의 정당한 복구를 막지 않는다', async () => {
    // 회귀 대상: expandAndFocusPath로 target에 도달하는 과정 자체가 StrictMode
    // 이중 mount(setup→cleanup→setup)를 겪는다(바로 위 첫 테스트가 다루는 PIT-004
    // 재발 경로) — 그 cleanup에서 `focusRecoveredActiveItem` → `treeOwnsFocus()`가
    // 호출되는 시점에 target DOM은 아직 트리 안에 연결·focus된 상태다(제거된 게
    // 아니라 다음 setup에서 곧바로 재등록될 예정이므로). 11차 코드는 containment
    // 검사가 없어 이를 "트리와 무관한 다른 무언가"로 오판해 treeHasFocusRef를 false로
    // 오염시켰다 — 이 오염은 이 특정 호출의 결과(최종적으로 target에 focus가 남는지)와
    // 무관하게 ref 자체를 영구히 false로 바꾸므로, 그 뒤 target을 완전히 제거했을 때의
    // 완전히 별개인(그리고 명백히 정당한) 복구까지 조용히 막아버린다.
    const value = { nested: { target: 1 }, other: 2 };
    const ref = createRef<InspectaHandle>();
    const screen = render(
      <StrictMode>
        <Inspecta ref={ref} value={value} collapsed={1} />
      </StrictMode>,
    );

    act(() => {
      ref.current?.expandAndFocusPath([property('nested'), property('target')]);
    });

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^target Number 1/ })).toHaveFocus();
    });

    // target을 조상(nested)째로 완전히 제거한다 — model상 target은 여전히 active이므로
    // 가장 가까운 생존 조상(root)으로 focus가 복구돼야 하는 명백히 정당한 케이스다.
    screen.rerender(
      <StrictMode>
        <Inspecta ref={ref} value={{ other: 2 }} collapsed={1} />
      </StrictMode>,
    );

    // treeHasFocusRef가 앞선 StrictMode cleanup의 treeOwnsFocus 호출에서 오염되지
    // 않았어야, root로 focus가 복구된다. 오염됐다면 focus가 body로 유실된다.
    expect(screen.getByRole('treeitem', { name: /^root/ })).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });
});
