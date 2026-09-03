import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import type { SearchMatch, UseJsonSearchOptions, UseJsonSearchResult } from './types.js';
import { searchDocumentMatches } from './valueAdapters/search.js';
import { createValueSnapshot } from './valueAdapters/snapshot.js';
import type { DocumentPath, ValueAdapter } from './valueAdapters/types.js';

/**
 * `searchDocumentMatches`(매칭 계산)와 `expandAndFocusPath`(경로 이동)를 감싸는 공개 훅이다.
 *
 * `value`/`adapters`로 렌더 snapshot과 절대 공유하지 않는 검색 전용 `ValueSnapshot`을 자체
 * 생성한다. `searchDocumentMatches`는 펼침 상태와 무관하게 전체 트리를 eager 순회하며 그
 * snapshot 인스턴스의 resolution 캐시(canonical/reference 배정)를 채우는 부수효과가 있어,
 * 렌더 snapshot과 공유하면 무매치 검색 호출만으로도 이미 렌더된 공유 참조 노드의 표시가
 * 바뀌는 회귀가 생긴다 — 별도 인스턴스로 이 부수효과를 렌더와 완전히 격리한다.
 *
 * `options.fields`는 안정적인 참조로 넘기는 것이 좋다 — 매 렌더 새 배열 리터럴(예:
 * `{ fields: ['value'] }`를 인라인으로 매번 새로 생성)을 넘기면 `matches`의 재계산
 * (전체 트리 재순회)이 매 렌더마다 다시 일어난다.
 *
 * `options.onAdapterDiagnostic`이 있으면 검색 전용 snapshot이 `searchDocumentMatches`
 * eager 순회 중 만난 adapter 실패(match/present 실패 등)를 이 콜백으로 보고한다(해당
 * 노드는 어차피 매칭에서 제외된다 — project plan 공통 결정: "adapter 실패는 기존
 * `onAdapterDiagnostic` 채널로 보고하고 매칭에서 제외한다"). 렌더 snapshot은 lazy라
 * 접힌 하위 트리를 애초에 resolve하지 않지만, 검색 전용 snapshot은 매치 여부와 무관하게
 * 전체 트리를 즉시 순회하므로 이 콜백이 없으면 그 실패들이 어디에도 보고되지 않고
 * 사라진다. `Inspecta.tsx`의 `onAdapterDiagnostic` 배선과 동일하게, snapshot
 * 생성자에는 넘기지 않고(렌더/계산 도중 임의 외부 콜백을 동기 호출하지 않기 위해)
 * `drainDiagnostics()`를 커밋 이후(`useEffect`, dep 없음)에 꺼내 흘려보낸다 — 그래서
 * `searchSnapshot`의 `useMemo` dep에도 이 콜백을 넣지 않는다(매 렌더 새 참조로 들어와도
 * 검색 전용 snapshot이 재생성되지 않는다).
 */
export function useJsonSearch(
  value: unknown,
  adapters: readonly ValueAdapter[] | undefined,
  ref: RefObject<{ readonly expandAndFocusPath: (path: DocumentPath) => void } | null>,
  query: string,
  options?: UseJsonSearchOptions,
): UseJsonSearchResult {
  const fields = options?.fields;
  const sortKeys = options?.sortKeys ?? false;
  const onAdapterDiagnostic = options?.onAdapterDiagnostic;
  const searchSnapshot = useMemo(() => createValueSnapshot(value, adapters), [value, adapters]);

  const matches = useMemo<readonly SearchMatch[]>(() => {
    const all = searchDocumentMatches(searchSnapshot, query, { sortKeys });
    if (fields === undefined) {
      return all;
    }
    return all.filter((match) =>
      fields.some((field) => (field === 'key' ? match.matchedKey : match.matchedValue)),
    );
  }, [searchSnapshot, query, fields, sortKeys]);

  // matches useMemo가 searchDocumentMatches를 호출하는 동안(렌더 중) searchSnapshot 내부
  // 진단 버퍼에 쌓인 실패를, 커밋 이후 한 번씩 꺼내 콜백으로 흘려보낸다. dep을 두지 않아
  // 항상 최신 onAdapterDiagnostic 클로저를 쓰고, 이미 drain된 진단은 다시 나오지 않으므로
  // (snapshot.ts의 diagnosticKeys 중복 제거) 매 렌더 재실행돼도 중복 보고가 없다.
  useEffect(() => {
    for (const diagnostic of searchSnapshot.drainDiagnostics()) {
      try {
        onAdapterDiagnostic?.(diagnostic);
      } catch (cause) {
        console.error(cause);
      }
    }
  });

  // query가 바뀌어 matches가 달라져도(같은 index가 다른 match를 가리키게 되어도) 이
  // 값 자체는 그대로 유지한다 — next/previous/goTo가 명시적으로 호출되기 전까지는
  // 어떤 이동도 트리거하지 않는다는 계약(검색 input 타이핑 중 focus 보호)이기 때문이다.
  const [rawIndex, setRawIndex] = useState(-1);
  // rawIndex는 matches가 줄어든 뒤에도 갱신되지 않으므로 그 값이 새 matches 길이 범위
  // 밖을 가리킬 수 있다(예: 5건 중 마지막(4)을 고른 뒤 query가 좁혀져 3건이 되면 rawIndex=4는
  // 더 이상 유효한 index가 아니다). 이 경우 "선택 없음"(-1)으로 되돌린다 — matches.length===0
  // 케이스도 이 비교식에 자연스럽게 흡수된다. next/previous는 반드시 이 파생값을 기준으로
  // 계산해야 matches[index]가 항상 유효한 범위 안에 있음이 보장된다(리뷰 Critical-1 fix).
  const currentIndex = rawIndex >= matches.length ? -1 : rawIndex;

  const next = useCallback(() => {
    if (matches.length === 0) {
      return;
    }
    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % matches.length;
    setRawIndex(nextIndex);
    ref.current?.expandAndFocusPath(matches[nextIndex]!.path);
  }, [matches, currentIndex, ref]);

  const previous = useCallback(() => {
    if (matches.length === 0) {
      return;
    }
    const previousIndex = currentIndex <= 0 ? matches.length - 1 : currentIndex - 1;
    setRawIndex(previousIndex);
    ref.current?.expandAndFocusPath(matches[previousIndex]!.path);
  }, [matches, currentIndex, ref]);

  const goTo = useCallback(
    (index: number) => {
      const target = matches[index];
      if (target === undefined) {
        return;
      }
      setRawIndex(index);
      ref.current?.expandAndFocusPath(target.path);
    },
    [matches, ref],
  );

  return { matches, currentIndex, next, previous, goTo };
}
