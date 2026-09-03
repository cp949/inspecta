import type { ResolvedNode, ValueSnapshot } from './internalTypes.js';
import { orderResolvedChildren } from './orderChildren.js';
import type { DocumentPath } from './types.js';

export interface DocumentSearchMatch {
  readonly path: DocumentPath;
  readonly matchedKey: boolean;
  readonly matchedValue: boolean;
}

export interface SearchDocumentOptions {
  readonly sortKeys?: boolean;
}

/**
 * `snapshot.rootValue`부터 전체 트리(렌더/펼침 상태와 무관)를 DFS pre-order로
 * 순회하며, 각 node의 key(property segment)와 value(presentation.summary)를
 * 대소문자 무시 substring으로 query와 비교한다.
 *
 * 어댑터 해석은 `snapshot.resolve()`/`snapshot.children()`에 위임한다 — 이
 * module은 traversal primitive(`collectBuiltInChildren` 등)를 직접 호출하지
 * 않고, 이미 계산된 `ResolvedNode.presentation.summary`를 읽기만 한다.
 *
 * React/DOM에는 의존하지 않지만, `snapshot.resolve()`와 `snapshot.children()` 호출
 * 자체가 순수하지 않다 — 그 snapshot 인스턴스의 내부 resolution 캐시를 mutate하고,
 * canonical/reference(순환·공유 참조) 배정("먼저 resolve된 경로가 canonical을
 * 선점", `snapshot.ts`의 `applyReference` 참고)에 참여한다. 렌더와 같은 snapshot
 * 인스턴스를 공유해 이 함수를 호출하면 그 부수효과가 렌더 결과에 보일 수 있다
 * (매치가 없어도 이미 렌더된 공유 객체 노드의 표시가 바뀔 수 있음).
 * 렌더링과 검색에서 snapshot 인스턴스를 공유하지 않는 호출 경계를 유지해야 한다.
 */
export function searchDocumentMatches(
  snapshot: ValueSnapshot<unknown>,
  query: string,
  options?: SearchDocumentOptions,
): readonly DocumentSearchMatch[] {
  if (query === '') {
    return [];
  }

  const needle = query.toLowerCase();
  const matches: DocumentSearchMatch[] = [];
  const root = snapshot.resolve(snapshot.rootValue, [], null);
  visit(snapshot, root, needle, options?.sortKeys ?? false, matches);
  return matches;
}

function visit(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  needle: string,
  sortKeys: boolean,
  matches: DocumentSearchMatch[],
): void {
  // consumer collection adapter가 이 호출에서 처음 실패할 수 있다. value
  // match를 확정하기 전에 materialize해 adapterFailure의 최종 상태를 반영하되, 실제
  // 결과 push는 아래에서 먼저 수행해 유효한 노드의 DFS pre-order는 유지한다.
  const children =
    node.documentKind === 'collection'
      ? orderResolvedChildren(
          snapshot.children(node),
          sortKeys,
          node.compiledAdapter?.builtIn?.collection,
        )
      : [];
  const lastSegment = node.path[node.path.length - 1];
  const matchedKey =
    lastSegment !== undefined &&
    lastSegment.kind === 'property' &&
    lastSegment.key.toLowerCase().includes(needle);
  // collection summary를 전부 배제하면 consumer의
  // `.collection(present, children)` adapter가 만든 summary(실제 데이터 텍스트, 예:
  // "bag of a-b-c")까지 지워버려 value 검색 계약을 위반한다. 배제 대상은 core가 합성한
  // 개수 placeholder("3 items", "2 entries" 등)뿐이다 — 이 placeholder는 오직 built-in
  // collection adapter(`builtins.ts`)에서만 나온다.
  //
  // built-in adapter 판별: `snapshot.ts`의 `validateAdapterId`가 consumer adapter id에
  // "inspecta." 접두사 사용을 금지하므로(예약 접두사), collection node의 `adapterId`가 "inspecta."로
  // 시작하면 반드시 built-in이다. `adapterId === null`도 함께 포함하는 이유는
  // `materializeBuiltInState`(snapshot.ts)의 배열/plain-object fallback 분기(어떤 built-in
  // adapter도 매칭하지 못했을 때의 방어적 fallback)가 `adapterId: null`로 collection 상태를
  // 만드는데, 이 역시 core가 합성한 placeholder("N items"/"Object")이지 consumer 데이터가
  // 아니기 때문이다. `compiledAdapter?.builtIn` 필드(DocumentNode.tsx가 array 판별에 쓰는
  // 것과 같은 필드)도 built-in 여부를 나타내지만, 위 fallback 분기에서는 `compiledAdapter`
  // 자체가 `undefined`라 이 필드로는 fallback 케이스를 구분하지 못한다 — `adapterId` 기준이
  // 더 정확하다.
  const isCoreSynthesizedCollectionSummary =
    node.documentKind === 'collection' &&
    (node.adapterId === null || node.adapterId.startsWith('inspecta.'));
  const matchedValue =
    node.adapterFailure === undefined &&
    node.documentKind !== 'reference' &&
    !isCoreSynthesizedCollectionSummary &&
    node.presentation.summary.toLowerCase().includes(needle);

  if (matchedKey || matchedValue) {
    matches.push({ path: node.path, matchedKey, matchedValue });
  }

  for (const child of children) {
    visit(snapshot, child.node, needle, sortKeys, matches);
  }
}
