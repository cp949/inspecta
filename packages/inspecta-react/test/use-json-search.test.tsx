import { createRef, type RefObject } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import Inspecta from '../src/index.js';
import type { InspectaHandle } from '../src/index.js';
import { useJsonSearch } from '../src/useJsonSearch.js';
import { valueAdapter } from '../src/valueAdapters/builder.js';

/**
 * 구현 작업 A: `useJsonSearch`가 검색 매칭(`searchDocumentMatches`)과
 * 경로 이동(`expandAndFocusPath`)을 올바르게 감싸는지 검증한다.
 *
 * `useJsonSearch`는 `RefObject`를 인자로 받는 일반 훅이라(컴포넌트 트리 없이도)
 * `@testing-library/react`의 `renderHook`으로 직접 테스트할 수 있다 — 이 저장소에
 * `renderHook` 사용 전례는 없지만 브리핑이 명시적으로 허용한 방식이다.
 */

interface NavHandle {
  readonly expandAndFocusPath: (path: unknown) => void;
}

function createNavRef(
  handle: NavHandle | null = { expandAndFocusPath: vi.fn() },
): RefObject<NavHandle | null> {
  return { current: handle };
}

describe('useJsonSearch: query 동기 재계산', () => {
  it('query 변경 시 매치가 동기적으로 갱신된다', () => {
    const value = { alpha: 1, beta: 2 };
    const navRef = createNavRef();
    const { result, rerender } = renderHook(
      ({ query }) => useJsonSearch(value, undefined, navRef, query),
      {
        initialProps: { query: '' },
      },
    );

    expect(result.current.matches).toEqual([]);

    act(() => {
      rerender({ query: 'alpha' });
    });

    expect(result.current.matches).toEqual([
      {
        path: [{ kind: 'property', key: 'alpha', label: 'alpha' }],
        matchedKey: true,
        matchedValue: false,
      },
    ]);
  });
});

describe('useJsonSearch: query 변경만으로는 이동하지 않음', () => {
  it('매치가 새로 생겨도 next()를 호출하기 전에는 focus/펼침이 발생하지 않는다', () => {
    const value = { alpha: 1 };
    const navRef = createNavRef();
    const { result, rerender } = renderHook(
      ({ query }) => useJsonSearch(value, undefined, navRef, query),
      {
        initialProps: { query: '' },
      },
    );

    act(() => {
      rerender({ query: 'alpha' });
    });

    expect(result.current.matches).toHaveLength(1);
    expect(navRef.current?.expandAndFocusPath).not.toHaveBeenCalled();
  });
});

describe('useJsonSearch: next/previous wrap-around', () => {
  it('경계에서 반대쪽 끝으로 순환 이동하고, 매 호출마다 해당 match의 path로 expandAndFocusPath가 호출된다', () => {
    const value = { a: 'needle', b: 'needle', c: 'needle' };
    const navRef = createNavRef();
    const { result } = renderHook(() => useJsonSearch(value, undefined, navRef, 'needle'));

    expect(result.current.matches).toHaveLength(3);
    const paths = result.current.matches.map((match) => match.path);
    const expandAndFocusPath = navRef.current!.expandAndFocusPath;

    act(() => result.current.next());
    expect(result.current.currentIndex).toBe(0);
    expect(expandAndFocusPath).toHaveBeenLastCalledWith(paths[0]);
    act(() => result.current.next());
    expect(result.current.currentIndex).toBe(1);
    expect(expandAndFocusPath).toHaveBeenLastCalledWith(paths[1]);
    act(() => result.current.next());
    expect(result.current.currentIndex).toBe(2);
    expect(expandAndFocusPath).toHaveBeenLastCalledWith(paths[2]);
    act(() => result.current.next());
    expect(result.current.currentIndex).toBe(0);
    expect(expandAndFocusPath).toHaveBeenLastCalledWith(paths[0]);

    act(() => result.current.previous());
    expect(result.current.currentIndex).toBe(2);
    expect(expandAndFocusPath).toHaveBeenLastCalledWith(paths[2]);
    act(() => result.current.previous());
    expect(result.current.currentIndex).toBe(1);
    expect(expandAndFocusPath).toHaveBeenLastCalledWith(paths[1]);

    expect(expandAndFocusPath).toHaveBeenCalledTimes(6);
  });
});

describe('useJsonSearch: sortKeys 표시 순서', () => {
  it('sortKeys=true면 object match와 next() 목적지가 정렬된 a,b 순서이고 기본값은 삽입 b,a 순서다', () => {
    const value = { b: 'q', a: 'q' };
    const sortedNavRef = createNavRef();
    const { result: sorted } = renderHook(() =>
      useJsonSearch(value, undefined, sortedNavRef, 'q', { sortKeys: true }),
    );

    expect(sorted.current.matches.map((match) => match.path[0]?.label)).toEqual(['a', 'b']);
    act(() => sorted.current.next());
    expect(sortedNavRef.current?.expandAndFocusPath).toHaveBeenLastCalledWith([
      { kind: 'property', key: 'a', label: 'a' },
    ]);
    act(() => sorted.current.next());
    expect(sortedNavRef.current?.expandAndFocusPath).toHaveBeenLastCalledWith([
      { kind: 'property', key: 'b', label: 'b' },
    ]);

    const defaultNavRef = createNavRef();
    const { result: insertionOrder } = renderHook(() =>
      useJsonSearch(value, undefined, defaultNavRef, 'q'),
    );
    expect(insertionOrder.current.matches.map((match) => match.path[0]?.label)).toEqual(['b', 'a']);
  });
});

describe('useJsonSearch: matches 축소 후 stale index(리뷰 Critical-1 회귀)', () => {
  it('next()로 마지막 index를 가리킨 뒤 query가 좁혀져 matches가 줄어도 previous()가 크래시 없이 유효한 index로 이동한다', () => {
    // dup을 제외한 나머지가 'common' 부분만 공유하도록 만들어, query를 'common-x'로
    // 좁히면 d(값 'common-y')만 탈락하고 a/b/c 3건만 남는다 — d를 가리키던 stale index(3)가
    // 범위를 벗어나는 상황을 재현한다.
    const value = { a: 'common-x', b: 'common-x', c: 'common-x', d: 'common-y' };
    const navRef = createNavRef();
    const { result, rerender } = renderHook(
      ({ query }) => useJsonSearch(value, undefined, navRef, query),
      {
        initialProps: { query: 'common' },
      },
    );

    expect(result.current.matches).toHaveLength(4);
    // next()는 직전 렌더에서 확정된 currentIndex를 closure로 캡처하므로, 각 호출 사이에
    // 리렌더가 커밋돼야 다음 호출이 갱신된 index를 본다 — 한 act() 안에 몰아넣으면 batching
    // 때문에 모든 호출이 동일한 stale currentIndex(-1)를 봐서 결국 index 0으로만 수렴한다.
    act(() => result.current.next()); // 0
    act(() => result.current.next()); // 1
    act(() => result.current.next()); // 2
    act(() => result.current.next()); // 3 (d)
    expect(result.current.currentIndex).toBe(3);

    act(() => {
      rerender({ query: 'common-x' });
    });
    // matches가 3건(a/b/c)으로 줄어 stale index(3)가 범위 밖이 된다 — "선택 없음"으로 되돌아간다.
    expect(result.current.matches).toHaveLength(3);
    expect(result.current.currentIndex).toBe(-1);

    expect(() => {
      act(() => {
        result.current.previous();
      });
    }).not.toThrow();

    // currentIndex(-1)에서 previous()는 기존 규약대로 마지막 유효 index로 wrap한다.
    expect(result.current.currentIndex).toBe(2);
    expect(navRef.current!.expandAndFocusPath).toHaveBeenLastCalledWith(
      result.current.matches[2]!.path,
    );
  });
});

describe('useJsonSearch: goTo', () => {
  it('지정한 index로 정확히 이동하고 해당 match의 path로 expandAndFocusPath가 호출된다', () => {
    const value = { a: 'needle', b: 'needle', c: 'needle' };
    const navRef = createNavRef();
    const { result } = renderHook(() => useJsonSearch(value, undefined, navRef, 'needle'));

    act(() => result.current.goTo(2));

    expect(result.current.currentIndex).toBe(2);
    expect(navRef.current?.expandAndFocusPath).toHaveBeenCalledWith(
      result.current.matches[2]!.path,
    );
  });
});

describe('useJsonSearch: ref.current가 null인 상태', () => {
  it('마운트 전/언마운트 후 상태에서 next/previous/goTo 호출이 에러 없이 무시된다', () => {
    const value = { a: 'needle' };
    const navRef = createNavRef(null);
    const { result } = renderHook(() => useJsonSearch(value, undefined, navRef, 'needle'));

    expect(() => {
      act(() => {
        result.current.next();
        result.current.previous();
        result.current.goTo(0);
      });
    }).not.toThrow();
  });
});

describe('useJsonSearch: 매치 0개', () => {
  it('매치가 없으면 currentIndex는 -1이고 이동 호출은 아무 것도 하지 않는다', () => {
    const value = { a: 1 };
    const navRef = createNavRef();
    const { result } = renderHook(() => useJsonSearch(value, undefined, navRef, 'no-match'));

    expect(result.current.matches).toEqual([]);
    expect(result.current.currentIndex).toBe(-1);

    act(() => {
      result.current.next();
      result.current.previous();
      result.current.goTo(0);
    });

    expect(result.current.currentIndex).toBe(-1);
    expect(navRef.current?.expandAndFocusPath).not.toHaveBeenCalled();
  });
});

describe('useJsonSearch: fields 옵션 필터링', () => {
  it('fields: ["value"]는 key로만 매치된 항목을 제거한다', () => {
    const value = { needle: 'other', tag: 'needle' };
    const navRef = createNavRef();
    const { result } = renderHook(() =>
      useJsonSearch(value, undefined, navRef, 'needle', { fields: ['value'] }),
    );

    expect(result.current.matches).toEqual([
      {
        path: [{ kind: 'property', key: 'tag', label: 'tag' }],
        matchedKey: false,
        matchedValue: true,
      },
    ]);
  });

  it('fields: ["key"]는 value로만 매치된 항목을 제거한다', () => {
    const value = { needle: 'other', tag: 'needle' };
    const navRef = createNavRef();
    const { result } = renderHook(() =>
      useJsonSearch(value, undefined, navRef, 'needle', { fields: ['key'] }),
    );

    expect(result.current.matches).toEqual([
      {
        path: [{ kind: 'property', key: 'needle', label: 'needle' }],
        matchedKey: true,
        matchedValue: false,
      },
    ]);
  });

  it('fields를 생략하면 key/value 매치를 모두 포함한다', () => {
    const value = { needle: 'other', tag: 'needle' };
    const navRef = createNavRef();
    const { result } = renderHook(() => useJsonSearch(value, undefined, navRef, 'needle'));

    expect(result.current.matches).toHaveLength(2);
  });
});

describe('useJsonSearch: 검색 전용 snapshot 격리(렌더 snapshot 오염 방지 회귀)', () => {
  it('검색이 먼저 실행돼도, 나중에 사용자가 펼치는 순서가 렌더 snapshot의 canonical/reference 배정을 그대로 결정한다', async () => {
    // target을 wrapper.reference와 branch.nested.target 두 곳에서 참조한다. object key
    // 순서상(wrapper가 branch보다 먼저) 검색 전용 snapshot의 eager DFS는 항상
    // wrapper.reference를 canonical로 잡는다. collapsed={1}로 렌더해 그 자식(reference/
    // nested.target)이 아직 렌더 snapshot에는 전혀 resolve되지 않은 상태로 검색을 먼저
    // 실행한 뒤, 사용자가 검색과 반대 순서(branch를 wrapper보다 먼저)로 펼친다 — 격리가
    // 올바르면 "내가 먼저 펼친" branch.nested.target이 렌더 snapshot의 canonical이 돼야
    // 한다. 만약 검색이 렌더 snapshot을 오염시켰다면(회귀), 검색이 이미 wrapper.reference를
    // canonical로 선점해버려 이 결과가 뒤집힌다 — 이 뒤집힘 여부가 실제 회귀 가드다.
    // (raw ValueSnapshot API로 이 메커니즘 자체를 별도 검증한 절차는 report의 "Fix Round 2" 참고.)
    const target = { value: 1 };
    const value = { wrapper: { reference: target }, branch: { nested: { target } } };
    const screen = render(<Inspecta value={value} collapsed={1} />);

    // wrapper/branch 자체는 보이지만(root는 항상 펼쳐짐) 그 자식은 아직 렌더 snapshot에
    // resolve된 적이 없다 — children()이 호출된 적이 없기 때문이다.
    expect(screen.queryByRole('treeitem', { name: /^reference/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: /^nested/ })).not.toBeInTheDocument();

    // useJsonSearch는 렌더와 별도인 자체 snapshot 인스턴스로 검색하므로, 무매치 검색이
    // 전체 트리를 eager 순회해도(구조상 wrapper.reference를 그 자신의 snapshot 안에서
    // canonical로 잡더라도) 렌더 snapshot의 resolution 캐시는 전혀 건드리지 않아야 한다.
    const navRef = createNavRef();
    const { result } = renderHook(() =>
      useJsonSearch(value, undefined, navRef, 'no-match-anywhere'),
    );
    expect(result.current.matches).toEqual([]);

    // 검색과 반대 순서로 펼친다: branch -> nested (target 최초 resolve, canonical 선점) ->
    // 마지막으로 wrapper -> reference(target이 이미 canonical이므로 reference가 돼야 한다).
    fireEvent.click(screen.getByRole('button', { name: /^branch.*expand/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*expand/ }));
    fireEvent.click(screen.getByRole('button', { name: /^wrapper.*expand/ }));

    // "Shared Reference"는 나중에 펼친 wrapper.reference 쪽에서만 나타나야 한다 — 검색이
    // 오염시켰다면 반대로 branch.nested.target 쪽이 "Shared Reference"가 됐을 것이다.
    expect(screen.queryAllByText('Shared Reference')).toHaveLength(1);
    expect(
      screen.getByRole('treeitem', { name: /^reference Shared Reference/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('treeitem', { name: /^target.*Shared Reference/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: /^target Object/ })).toBeInTheDocument();
  });
});

describe('useJsonSearch + navigateTo: 검색/렌더 snapshot의 canonical divergence 정규화(리뷰 Important-2 회귀)', () => {
  it('검색 snapshot이 canonical로 잡은 path가 렌더 snapshot에서는 reference일 때, 실제 렌더 canonical로 focus가 이동한다', async () => {
    // target을 wrapper.dup과 branch.nested.target 두 곳에서 참조한다. wrapper가 구조상
    // 먼저 나오므로 검색 snapshot(eager DFS)은 wrapper.dup을 canonical로 잡는다. 반면 이
    // 테스트는 렌더에서 branch.nested.target을 먼저 펼쳐(wrapper는 끝까지 collapsed로
    // 남겨둔다) 렌더 snapshot의 canonical은 branch.nested.target이 되도록 순서를 뒤집는다
    // — 두 snapshot의 canonical/reference 배정이 실제로 갈리는 상황을 재현한다.
    const target = {};
    const value = { wrapper: { dup: target }, branch: { nested: { target } } };
    const viewerRef = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={viewerRef} value={value} collapsed={1} />);

    fireEvent.click(screen.getByRole('button', { name: /^branch.*expand/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*expand/ }));

    // 렌더 snapshot은 이 시점에 branch.nested.target을 canonical로 확정했다. wrapper는
    // 여전히 collapsed라 wrapper.dup occurrence는 아직 resolve된 적이 없다.
    expect(screen.getByRole('treeitem', { name: /^target/ })).toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: /^dup/ })).not.toBeInTheDocument();

    // 검색 전용 snapshot은 렌더 상태(펼침 여부)와 무관하게 구조 순서(DFS)로만 판단하므로
    // wrapper.dup을 canonical로 잡는다 — 'dup'이라는 key 자체로 그 occurrence를 매치시킨다.
    const { result } = renderHook(() => useJsonSearch(value, undefined, viewerRef, 'dup'));
    expect(result.current.matches).toEqual([
      {
        path: [
          { kind: 'property', key: 'wrapper', label: 'wrapper' },
          { kind: 'property', key: 'dup', label: 'dup' },
        ],
        matchedKey: true,
        matchedValue: false,
      },
    ]);

    act(() => {
      result.current.next();
    });

    // 정규화가 없다면 wrapper.dup은 렌더 snapshot에서 reference로 판정돼(canonical을
    // branch.nested.target이 선점) resolvePath가 하위로 못 내려가 조용히 no-op된다 —
    // 즉 focus 이동이 전혀 일어나지 않는다. 정규화가 canonical(branch.nested.target)로
    // target을 교체해야만 이미 mount돼 있는 그 노드로 실제 focus가 도착한다.
    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^target/ })).toHaveFocus();
    });
    // wrapper 쪽으로는 이동하지 않았다(wrapper.dup은 여전히 미mount 상태로 남는다).
    expect(screen.queryByRole('treeitem', { name: /^dup/ })).not.toBeInTheDocument();
  });
});

describe('useJsonSearch + navigateTo: 공유 subtree 내부의 leaf value 매치도 정규화된다(follow-up implementation 통합 리뷰 Critical 회귀)', () => {
  it('매치 path가 reference 자신이 아니라 그 하위(leaf)를 가리켜도 실제 렌더 canonical 하위 leaf로 focus가 이동한다', async () => {
    // target 내부에 leaf 'marker'를 둬서, 검색 결과 path가 공유 객체 "자신"(wrapper.dup)이
    // 아니라 그 안쪽(wrapper.dup.marker)을 가리키게 만든다 — 위 Important-2 테스트(target
    // 자신이 reference로 판정되는 경우)와 달리, 이 경우 (다단 정규화 이전) resolvePath는
    // 중간 segment('dup')에서 reference를 만나는 순간 그 자리에서 곧장 undefined를
    // 반환한다 — target 끝(marker)까지는 내려가 보지도 못한다. 검색 결과 대부분이 이런
    // leaf value 매치라는 게 이번 리뷰의 핵심 지적이다.
    const target = { marker: 'needle-value' };
    const value = { wrapper: { dup: target }, branch: { nested: { target } } };
    const viewerRef = createRef<InspectaHandle>();
    const screen = render(<Inspecta ref={viewerRef} value={value} collapsed={1} />);

    fireEvent.click(screen.getByRole('button', { name: /^branch.*expand/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*expand/ }));

    // 렌더 snapshot은 이 시점에 branch.nested.target을 canonical로 확정했다. wrapper는
    // 여전히 collapsed라 wrapper.dup(과 그 하위 marker)은 아직 resolve된 적이 없다.
    expect(screen.getByRole('treeitem', { name: /^target/ })).toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: /^dup/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('treeitem', { name: /^marker/ })).not.toBeInTheDocument();

    // 검색 전용 snapshot은 구조 순서(DFS)로 wrapper.dup을 canonical로 잡고 그 하위
    // marker까지 내려가 leaf value 매치를 만든다 — path 길이가 3(공유 객체 자신이 아니라
    // 그 내부를 가리킴)이라는 점이 이 테스트의 핵심이다.
    const { result } = renderHook(() => useJsonSearch(value, undefined, viewerRef, 'needle'));
    expect(result.current.matches).toEqual([
      {
        path: [
          { kind: 'property', key: 'wrapper', label: 'wrapper' },
          { kind: 'property', key: 'dup', label: 'dup' },
          { kind: 'property', key: 'marker', label: 'marker' },
        ],
        matchedKey: false,
        matchedValue: true,
      },
    ]);

    act(() => {
      result.current.next();
    });

    // 정규화가 target 자신만(끝 segment만) 처리했다면(수정 전) resolvePath가 중간
    // segment('dup')에서 곧장 undefined를 반환해 이 이동은 조용히 no-op된다 — focus가
    // 어디로도 옮겨가지 않는다. 다단(mid-path) 정규화가 있어야만 canonical
    // (branch.nested.target) 하위의 실제 marker leaf로 focus가 도착한다.
    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^marker/ })).toHaveFocus();
    });
    // wrapper 쪽으로는 이동하지 않았다(wrapper.dup/marker는 여전히 미mount 상태로 남는다).
    expect(screen.queryByRole('treeitem', { name: /^dup/ })).not.toBeInTheDocument();
  });
});

describe('useJsonSearch + virtual navigation: 검색 snapshot path 정규화', () => {
  it('검색 snapshot의 reference 하위 leaf path를 virtual 렌더 snapshot의 canonical leaf로 이동한다', async () => {
    const target = { marker: 'needle-value' };
    const value = { wrapper: { dup: target }, branch: { nested: { target } } };
    const viewerRef = createRef<InspectaHandle>();
    const screen = render(
      <Inspecta ref={viewerRef} value={value} collapsed={1} virtualization={{ height: 480 }} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /^branch.*expand/ }));
    fireEvent.click(screen.getByRole('button', { name: /^nested.*expand/ }));
    expect(screen.getByRole('treeitem', { name: /^target Object/ })).toBeInTheDocument();

    const { result } = renderHook(() => useJsonSearch(value, undefined, viewerRef, 'needle'));
    expect(result.current.matches[0]?.path).toEqual([
      { kind: 'property', key: 'wrapper', label: 'wrapper' },
      { kind: 'property', key: 'dup', label: 'dup' },
      { kind: 'property', key: 'marker', label: 'marker' },
    ]);

    act(() => result.current.next());

    await waitFor(() => {
      expect(screen.getByRole('treeitem', { name: /^marker String needle-value/ })).toHaveFocus();
    });
    expect(screen.queryByRole('treeitem', { name: /^dup/ })).not.toBeInTheDocument();
  });
});

describe('useJsonSearch: adapter 진단이 onAdapterDiagnostic으로 보고된다(follow-up implementation 통합 리뷰 Important 회귀)', () => {
  it('검색 전용 snapshot에서 adapter present 실패가 onAdapterDiagnostic으로 보고되고 매칭에서 제외된다', () => {
    class Boom {}
    const boom = valueAdapter('boom-adapter')
      .forClass(Boom)
      .scalar(() => {
        throw new Error('boom');
      })
      .build();
    const value = { widget: new Boom() };
    const navRef = createNavRef();
    const onAdapterDiagnostic = vi.fn();

    const { result } = renderHook(() =>
      useJsonSearch(value, [boom], navRef, 'widget', { onAdapterDiagnostic }),
    );

    // core는 present 실패 시 summary를 placeholder 문자열로 채운다 — adapterFailure가
    // 있는 노드는 value 매칭에서 완전히 제외돼야 한다(implementation 계약, value-search.test.ts와
    // 동일한 기대).
    expect(result.current.matches).toEqual([
      {
        path: [{ kind: 'property', key: 'widget', label: 'widget' }],
        matchedKey: true,
        matchedValue: false,
      },
    ]);

    // 검색 전용 snapshot은 lazy 렌더와 달리 즉시 전체를 순회하므로, onAdapterDiagnostic이
    // 없으면 이 실패는 어디에도 보고되지 않고 사라진다 — renderHook의 초기 렌더는 act()로
    // 감싸여 있어 dep 없는 useEffect도 이 시점에 이미 커밋 후 실행됐다.
    expect(onAdapterDiagnostic).toHaveBeenCalledTimes(1);
    expect(onAdapterDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'boom-adapter',
        phase: 'present',
        code: 'ADAPTER_THROW',
        path: [{ kind: 'property', key: 'widget', label: 'widget' }],
      }),
    );
  });
});
