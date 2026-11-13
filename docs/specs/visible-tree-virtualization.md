# Visible Tree Virtualization 사양

이 문서는 살아있는 기술 참조 문서다 — 구현이 바뀌면 이 문서도 함께 갱신한다. 이 계약을 두기로 한 결정과 근거는 [ADR-004](../decisions/ADR-004-visible-tree-virtualization-contract.md)에 있다. 정확한 타입은 항상 `packages/inspecta-react/src/visibleTree/`가 최종 근거이며, 아래 코드는 그 구조를 보여주기 위한 참고용이다.

## 범위

이 사양은 다음을 다룬다.

- 하나의 opt-in viewer 소유 scroll viewport
- mount된 DOM과 무관한 logical visible-tree projection
- document 행과 합성 array-group 행을 하나의 순서 모델로 통합
- private overscan 정책을 가진 viewport windowing
- 측정된 가변 높이 행과 scroll-anchor 보정
- 화면 밖에서도 동작하는 키보드·type-ahead·검색·reference·imperative navigation
- path-keyed interaction 상태와 DOM-identity에 민감한 동작을 위한 pinned 행
- capability 등급이 매겨진 child 접근과 예산이 있는 순차 작업
- 결정적인 SSR과 hydration 전환
- virtual 모드 ARIA metadata
- package-private virtual layout adapter
- 결정적 work-count 테스트와 browser 성능 benchmark

다음은 이 사양의 범위 밖이다.

- 기본 non-virtual 레이아웃 변경
- 값 크기에 따른 자동 virtualization
- consumer 소유 또는 자동 탐색되는 scroll 조상
- 공개된 overscan/행-추정치/range-change/measurement/item-key 튜닝
- `DocumentPath`를 document 교체 전반의 영속 identity로 바꾸는 것
- `useJsonSearch`를 incremental하거나 비동기로 만드는 것
- plain object, sparse array, 정렬된 키, 기존 consumer `Iterable` 계약에 대한 bound random-access 작업 보장
- 이 기능 안에서의 공개 paged/indexed consumer collection interface
- canvas 렌더링, 수평 virtualization, 무한 데이터 fetching, remote paging
- 고정 높이 행 계약
- canonical/reference identity에 필요한 semantic cache의 hard bound

## 용어

- **logical row**: source, expansion, grouping으로부터 파생된, mount 여부와 무관한 하나의 보이는 document node 또는 합성 array-group node.
- **mounted row**: viewport·overscan·pinned set에 있어서 현재 DOM으로 표현되는 logical row.
- **projection frame**: mount된 행, 전체 또는 추정된 범위, busy 상태, 대기 중인 focus 요청을 담은 immutable render snapshot.
- **interaction pin**: 기존 form, 실제 focus, transaction origin, terminal-error identity 계약을 지키기 위해 viewport 밖에서도 DOM에 유지되는 logical row.
- **child catalog**: 모든 child 값을 렌더된 node로 반드시 해석하지 않고도 개수·위치·grouping·정렬을 계산하는 데 필요한 순서 있는 child metadata.
- **indexed access**: bound되지 않은 prefix를 스캔하지 않고 정확한 개수, bound된 range 읽기, path-segment 위치 확인이 가능한 접근.
- **sequential access**: step당 작업은 bound되지만 cold seek, End, no-match 검색은 전체 O(N) 작업이 필요할 수 있는 재개 가능한 순서 순회.
- **eager fallback**: windowed 행 해석 전에 전체 child catalog를 만드는 방식.
- **performance grade**: 열린 collection에 대해 실제로 보장할 수 있는 가장 강한 source-computation 등급 — `bounded-random`, `bounded-sequential`, `eager-fallback` 중 하나.

source 조사, projection, interaction, path identity, grouping, work budgeting은 in-process 의존성이며 하나의 deep projection 모듈 뒤에 위치한다. browser layout은 local로 교체 가능하다 — package는 scroll·measurement에 browser adapter를, projection·SSR 테스트에는 결정적 in-memory adapter를 쓴다. consumer value adapter는 기존 in-process 확장 seam을 그대로 유지한다. built-in과 호환용 child-access adapter는 package-private로 남는다.

## 공개 interface

```ts
export interface VirtualizationOptions {
  /** viewer 소유 내부 scroll viewport 높이(CSS px). */
  readonly height: number;
}

export interface InspectaProps<Root = unknown> extends InspectaAppearanceProps {
  readonly value: Root;
  readonly virtualization?: false | VirtualizationOptions;
  // adapters, copy, selection, change, 진단 관련 prop은 그대로 유지된다.
}
```

규칙은 다음과 같다.

- 생략하거나 `false`면 기존 렌더 경로와 DOM 구조를 그대로 유지한다.
- `{ height }`는 viewer 소유 수직 viewport를 켠다.
- `height`는 유한한 양수여야 하며 source 순회 전에 검증한다.
- 잘못된 설정은 browser와 server 렌더링 모두에서 일관되게 `RangeError`를 던진다.
- 기존 prop의 의미는 바뀌지 않는다.
- `InspectaHandle.expandAndFocusPath()`와 `useJsonSearch()`는 공개 signature를 유지한다.
- 값이 크다는 이유만으로 virtualization이 자동으로 켜지지 않는다.

외부 scroll-owner 옵션은 공개 표면에 두지 않는다. 이 seam은 구체적인 scroll-owner adapter 최소 두 개와 그 SSR/nested-scroll 계약이 확보된 뒤에만 재검토 대상이 된다.

## 내부 projection interface

```ts
interface VisibleTreeProjection {
  read(): ProjectionFrame;
  send(event: ProjectionEvent): void;
  subscribe(listener: () => void): () => void;
}

interface ProjectionInputs {
  readonly snapshot: ValueSnapshot<unknown>;
  readonly appearance: InspectaAppearanceProps;
  readonly viewportHeight: number;
  readonly transaction: ChangeTransactionState;
}

interface ItemId {
  readonly kind: 'document' | 'array-group';
  readonly rawId: string;
}

type TreeIntent =
  | {
      readonly type: 'move';
      readonly direction: 'up' | 'down' | 'home' | 'end';
    }
  | { readonly type: 'type-ahead'; readonly text: string }
  | { readonly type: 'expand'; readonly id: ItemId; readonly expanded: boolean }
  | { readonly type: 'activate'; readonly id: ItemId }
  | { readonly type: 'focus-actions'; readonly id: ItemId }
  | {
      readonly type: 'focus-path';
      readonly path: DocumentPath;
      readonly activate: boolean;
    };

interface FocusRequest {
  readonly generation: number;
  readonly id: ItemId;
  readonly activate: boolean;
}

interface ProjectionFrame {
  readonly revision: number;
  readonly rows: readonly ProjectedRow[];
  readonly totalHeight: number;
  readonly extent: 'exact' | 'estimated';
  readonly busy: false | 'indexing' | 'seeking' | 'type-ahead';
  readonly performanceGrade: 'bounded-random' | 'bounded-sequential' | 'eager-fallback';
  readonly focusRequest: FocusRequest | null;
}

type ProjectionEvent =
  | { readonly type: 'replace-inputs'; readonly inputs: ProjectionInputs }
  | {
      readonly type: 'viewport';
      readonly scrollTop: number;
      readonly height: number;
    }
  | {
      readonly type: 'measure';
      readonly revision: number;
      readonly rows: readonly {
        readonly id: ItemId;
        readonly height: number;
      }[];
    }
  | { readonly type: 'intent'; readonly intent: TreeIntent }
  | {
      readonly type: 'mounted';
      readonly id: ItemId;
      readonly mounted: boolean;
    };
```

`read()`는 실제로 frame이 바뀌기 전까지 참조가 안정적이다. React는 `useSyncExternalStore`로 이를 소비한다. `send()`는 source 교체, viewport 이동, measurement, interaction intent, DOM 가용성을 직렬화해서 호출자가 독립된 mutable store를 직접 조율하지 않게 한다. controller는 `HTMLElement`를 직접 받지 않는다 — React adapter가 element 참조를 들고 있다가 해당 행이 mounted를 보고한 뒤에만 `FocusRequest`를 소비한다.

이 모듈은 `treeInteractionModel`이 갖고 있던 logical expansion과 active-item 소유권을 흡수한다. React adapter에는 focus 전달과 실제 DOM 소유 확인만을 위한 더 작은 mounted-element registry가 남아 있으며, 이 registry는 logical visibility를 정의할 수 없다.

## projected row와 identity

```ts
type ProjectedRow = ProjectedDocumentRow | ProjectedArrayGroupRow;

interface ProjectedRowBase {
  readonly id: ItemId;
  readonly parent: ItemId | null;
  readonly depth: number;
  readonly siblingIndex: number;
  readonly label: string;
  readonly top: number;
  readonly estimatedHeight: number;
  readonly active: boolean;
  readonly expanded: boolean | undefined;
  readonly ariaPosInSet: number | undefined;
  readonly ariaSetSize: number | undefined;
  readonly detached: boolean;
}
```

document 행은 label과 무관한 `DocumentPath` identity를 쓴다. array-group 행은 owner document identity에 group 순번과 grouping 설정을 더해 쓴다. `groupArraysAfterLength`는 계속 공개 appearance 계약이자 합성 행 종류로 남으며, virtualization이 이를 대체하지 않는다.

path 안정성은 하나의 snapshot 안에서의 결정적 identity를 뜻한다. 배열 삽입·삭제·재정렬·교체나 새 snapshot은 같은 index path가 다른 값을 가리키게 만들 수 있다. 공개된 영속 행 identity는 도입하지 않는다.

## child access와 performance grade

all-or-nothing이던 `ValueSnapshot.children()` 구현은 내부적으로 catalog 발견과 occurrence 해석을 분리할 수 있는 child access로 교체된다. 기존 non-virtual 동작은 같은 구현을 통해 전체 range를 요청할 수 있다.

실제로 보장되는 내용은 다음과 같다.

| source 형태               | grade                | 계약                                                                               |
| ------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| 정확히 indexed된 source   | `bounded-random`     | window 읽기와 위치 확인이 요청한 행 수만큼만 걸린다                                |
| 크기를 아는 cursor source | `bounded-sequential` | 각 step은 work budget이 있지만 cold seek는 전체 O(N) 작업이 걸릴 수 있다           |
| plain object              | `eager-fallback`     | `Reflect.ownKeys()`가 O(N) catalog를 만든다 — occurrence 해석과 DOM만 windowed된다 |
| 일반 또는 sparse array    | `eager-fallback`     | enumerable own-index semantic을 보존하려면 index catalog가 필요하다                |
| `sortKeys=true`           | `eager-fallback`     | 정확한 표시 순서를 위해 전체 catalog 정렬(O(N log N))이 필요하다                   |
| 기존 consumer `Iterable`  | `eager-fallback`     | 기존의 결정성·중복 segment·fail-closed 계약을 지키려면 전체 검증이 필요하다        |

eager source에 대해 `bounded-random`을 보고하는 일은 없다. 하나의 frame은 그 frame에 기여하는 열린 collection 중 가장 약한 등급을 보고한다.

adapter throw, Promise-like 결과, 잘못된 child, 중복 segment, Proxy 실패, 읽을 수 없는 descriptor는 기존의 occurrence-local Opaque/Invalid 처리와 `onAdapterDiagnostic` 동작을 그대로 따른다. virtualization이 adapter 실패를 loading 에러로 바꾸거나 React를 통해 throw하지 않는다.

`useJsonSearch`는 계속 별도의 eager snapshot과 전체 문서 O(N) 순회를 유지한다. 이 계약은 렌더링과 navigation 전달만 bound하며 검색 계산 자체는 bound하지 않는다. 검색 결과 path도 같은 projection navigation transaction으로 들어간다.

## work budget과 navigation

logical interaction은 mounted row가 아니라 logical row 위에서 동작한다.

- Up/Down/Home/End와 type-ahead는 먼저 logical target을 선택한다.
- Right/Left와 collection Enter는 projection expansion을 갱신한다.
- Space activation과 scalar/reference Enter는 기존 의미를 유지한다.
- F2는 행이 mount된 뒤 그 행의 action toolbar를 대상으로 한다.
- 검색, reference, `expandAndFocusPath()`는 같은 path-navigation transaction을 공유한다.

화면 밖 대상에 대한 전달 순서는 다음과 같다.

```text
logical target을 해석하거나 seek한다
  -> target을 projection frame에 포함시킨다
  -> target을 내부 viewport 안으로 스크롤한다
  -> 현재 generation에서 target mount를 관찰한다
  -> target에 focus를 준다
  -> 필요하면 정확히 한 번 activate한다
```

각 navigation은 generation을 갖는다. source 교체, 더 새로운 navigation, 명시적인 외부 focus 이동, unmount는 이전 작업을 무효화한다. 취소되거나 superseded된 generation의 늦은 seek 완료·measurement·mount 알림은 focus나 activate를 할 수 없다.

Home은 즉시 알 수 있다. End, 역방향 cursor 이동, cold path 위치 확인, no-match type-ahead는 순차 작업이 필요할 수 있다. projection은 현재 active 행을 안정적으로 유지하고, `aria-busy="true"`를 노출하고, bound된 continuation 작업을 수행하며, target을 알게 됐을 때만 새 active 행을 확정한다. 어떤 작업도 조용히 mounted-row 전용 동작으로 낮아지지 않는다.

## 가변 높이와 windowing

custom renderer, detail 텍스트, 줄바꿈, 편집 textarea, add form, pending 상태, 에러가 block 크기를 바꿀 수 있으므로 행은 가변 높이다. virtual 모드는 고정 행 높이를 강제하지 않는다.

layout adapter는 measurement 이전에는 package-private 24px 초기 추정치를, 이후에는 성긴 측정값을 쓰며 — 가장 최근에 압축·측정된 경계 바로 다음 고정된 lookahead 범위의 행에 한해서는 — flat 추정치 대신 압축된 prefix의 집계 밀도를 쓴다. 이렇게 해서 짧은 행 prefix를 evict해도 그 prefix가 이미 닫았던 coverage gap이 다시 열리지 않는다. viewport 위의 행이 높이를 바꾸면 adapter는 첫 번째로 보이는 logical row와 그 안에서의 offset을 보존한다. measurement는 projection revision과 행 identity를 함께 담으며, stale하거나 0 이하인 measurement는 무시한다.

`VirtualLayout`은 package-private 교체 경계다. `visibleTree/types.ts`가 `replace-source`/`set-viewport`/`measure`/`scroll-to-index`를 위한 `VirtualLayoutMutation` union을 소유하고, `VirtualLayoutOperation`이 읽기 전용 순서 있는 `batch`를 더하며, `VirtualLayoutPlan`은 `{indices, scrollTop?}`을 반환한다. 모든 layout adapter는 `plan(operation): VirtualLayoutPlan`을 구현하며, planning은 side-effect가 없고 package 소유 타입만 노출한다. projection은 매칭되는 mutation을 실행하기 전에 planned index를 전부 resolve한다. 여러 mutation이 첫 mutation 실행 전에 모두 안전해야 할 때는 projection이 하나의 batch를 계획하고, adapter가 그 mutation들을 순서대로 시뮬레이션하며, 반환된 index는 그 중복 제거된 합집합을 담는다. 어떤 adapter도 symbol이나 의존성 전용 타입 뒤에 추가 런타임 capability를 숨길 수 없다. 측정되지 않은 행 높이를 추정하는 방식을 바꾸더라도 각 mutation의 `plan(operation).indices` 증가폭은 고정 상수로 bound되어야 하고, projection의 resolution loop 자체도 공유 continuation-step budget으로 bound되어 무한히 반복하는 대신 기존 terminal 상태를 반환해야 한다 — 그래야 수렴이 하나의 continuation budget 안에서 관찰 가능하다.

overscan은 private다. 정책은 보이는 범위의 위·아래로 각각 한 viewport씩을 덮는다. consumer는 이를 튜닝할 수 없고, 구현은 유난히 짧게 측정된 행 때문에 보이는 빈틈이 남는 방식으로 행 수를 제한해서는 안 된다.

layout 구현은 package-private다. 현재 선택된 구현은 stable-key, variable-measurement, SSR initial-rect, pinned-range, scroll-to-index primitive를 가진 결정적 내부 adapter다. [ADR-001](../decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md)에 따라, 향후 다른 구현 후보를 도입하려면 React 18/19와 Chrome 83(Podman) floor-validation gate를 모두 통과해야 한다.

## 편집, transaction, pin

화면 밖 행이 unmount될 수 있어 행 단위 React state는 authoritative할 수 없다. 편집/add draft와 terminal interaction metadata는 현재 snapshot과 change capability에 generation이 묶인 path-keyed logical state로 옮겨진다. 이 draft·pending·error lifecycle 자체는 [async-change-transaction 사양](./async-change-transaction.md)이 정의한다.

기존의 DOM-identity에 민감한 동작은 pin으로 보존한다.

- 실제로 focus된 treeitem, toolbar, form 행은 pin된다.
- 열려 있는 모든 편집/add form은 collapse나 viewport 이동에도 기존 DOM identity가 살아남아야 하는 동안 pin된다.
- viewer 전체에서 하나뿐인 pending transaction origin은 settlement까지 pin된다.
- 거부되거나 실패한 origin은 재시도·dismiss·supersession·snapshot 교체 전까지 pin된 채로 남는다.
- focus 복구 대상은 그 복구 generation 동안만 pin된다.

그래서 mounted-row 상한은 다음과 같다.

```text
viewport 행 + overscan 행 + interaction pin
```

이 설계는 consumer가 bound되지 않은 수의 form을 열어 둘 때 절대적인 DOM 상수를 보장하지 않는다. 그런 form을 조용히 버리거나 다시 mount하는 것보다 정확성과 기존 form identity 계약을 우선한다.

## SSR과 hydration

서버 렌더링은 `window`, `document`, layout, `ResizeObserver`, scroll 상태를 읽지 않는다. 명시적 height, package-private 24px 추정치, `scrollTop=0`, 결정적 source 작업만으로 최초 frame을 만든다.

첫 client 렌더는 동일한 frame을 쓴다. browser 관측과 measurement는 hydration commit 이후에만 시작한다. 이후 크기 보정은 viewport anchor를 보존한다. 추정된 전체 범위는 measurement나 순차 catalog 완료 이후 바뀔 수 있지만 logical row identity는 바뀌지 않는다.

SSR 게이트는 항상 `renderToString`에 이어 `hydrateRoot`를 실행하고 hydration mismatch 진단이 없는지 확인한다([PIT-003](../pitfalls/PIT-003-ssr-render-vs-hydration-mismatch.md)). render만 성공하는 것으로는 충분하지 않다.

## 접근성

non-virtual DOM은 그대로다. logical 조상이 mount 범위 밖에 있을 수 있으므로 virtual 모드는 하나의 `role="tree"` 아래 flat window를 렌더링한다. 각 행은 다음을 명시적으로 제공한다.

- `role="treeitem"`
- `aria-level`
- 정확한 형제 metadata를 알 때의 `aria-posinset`, `aria-setsize`
- 펼칠 수 있는 행의 `aria-expanded`
- mount된 active 행에 대한 roving `tabIndex`
- 기존의 접근 가능한 이름과 action label

순차 작업 중에는 현재 focus된 행을 유지하면서 tree에 `aria-busy="true"`를 설정한다. status·error live-region 동작은 계속 path-local이다.

자동화된 접근성 테스트가 실제 Chromium에서 role, 이름, logical position, active-row 유일성, focus 전달, 모든 키보드 명령을 검증한다. screen reader(NVDA, VoiceOver 등)는 별도로 테스트하지 않는다([ADR-001](../decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md) 참고).

## 캐시와 메모리 계약

mount된 DOM, 해석되지 않은 child 읽기, layout 작업 데이터는 현재 window, overscan, pin, `bounded-random` source에 설정된 continuation budget으로 bound된다.

이 설계는 순회 이력과 무관한 총 heap을 보장하지 않는다. canonical/reference identity, 열린 form 상태, transaction 상태, eager catalog, cursor checkpoint, 측정된 행은 semantic 정보를 계속 들고 있을 수 있다. layout 전용 캐시는 evict 가능해야 하지만, eviction이 canonical/reference 배정이나 `DocumentPath`의 의미를 바꿔서는 안 된다. 메모리 benchmark는 현재 크기와 방문 집합 증가를 DOM 상한 뒤에 숨기지 않고 따로 보고한다.

## 오류 처리

- 잘못된 공개 virtualization 설정은 순회 전에 `RangeError`를 던진다.
- source와 adapter 실패는 기존의 fail-closed snapshot 진단을 그대로 쓴다.
- 지원되지 않는 strict random access는 런타임 에러 대신 정직하게 `eager-fallback`이나 `bounded-sequential` 등급이 된다.
- browser measurement가 없어도 추정치 기반 렌더링은 계속 동작하며 정밀도만 낮아진다.
- stale 작업은 generation과 revision 확인으로 무시한다.
- viewer가 더 이상 focus를 소유하지 않을 때는 focus를 옮기지 않는다.

## 검증

- **projection interface**: expansion이 만드는 document/array-group 행의 결정성, mount/unmount와 무관한 logical 순서, viewport·overscan·pin 조합의 중복 없음, stale measurement/generation 무시, 가변 높이 갱신의 anchor 보존, 등급 보고의 정직성.
- **child access/snapshot**: 등급별 fixture(indexed/cursor/plain object/sparse array/`sortKeys`/consumer Iterable), accessor·symbol·hole·Proxy·중복 segment·throw·Promise-like에 대한 fail-closed 유지, 추측성 navigation의 commit/rollback, 검색·렌더 snapshot 격리([PIT-005](../pitfalls/PIT-005-stateful-snapshot-consumer-isolation.md)).
- **interaction/React**: 기존 키보드·activation·toolbar·form·collapse·삭제·focus 복구·reference·검색·imperative navigation이 virtual 모드에서도 동작, 화면 밖 target의 scroll→mount→focus→(선택적) activate 순서, 외부 focus 탈취 금지, React 18/19 StrictMode에서 등록·focus·activation·adapter 작업 중복 없음([PIT-004](../pitfalls/PIT-004-register-unregister-active-item-asymmetry.md)).
- **SSR/접근성/호환성**: `renderToString` + `hydrateRoot` mismatch 없음, virtual tree ARIA 속성 정확성, 최신 Chromium 자동화와 Chrome 83(Podman) floor-validation 구분.
- **결정적 work-count 게이트**: indexed 100,000행 fixture, 480px viewport, 24px fixture 행 기준 — 초기 resolve된 child ≤ 64, mounted `treeitem` ≤ `64 + interaction pin 개수`, steady scroll은 새로 window에 들어오는 행만 resolve, 반복 scroll이 path identity나 진단을 중복시키지 않음. 기록된 참조 환경에서 초기 렌더 p95 ≤ 100ms, warm steady-scroll commit p95 ≤ 16ms — 타이밍 benchmark는 이 work-count 게이트를 보완할 뿐 대체하지 않는다.

## module 책임

대표 파일이며 전체 목록은 아니다.

- `types.ts`: 공개 `VirtualizationOptions`와 prop
- `visibleTree/`: projection controller, 행 타입, work grade, logical interaction, navigation generation, window/pin 구성(`projection.ts`, `logicalIndex.ts`, `rowMath.ts`, `interactionState.ts`, `layout.ts`, `childAccess.ts`, `types.ts`)
- `valueAdapters/internalTypes.ts`: projection과 non-virtual 전체 range 렌더링이 함께 쓰는 내부 child-access 표면
- `valueAdapters/snapshot.ts`: lazy range 해석, catalog 소유권, 진단, 추측성 navigation 호환성
- `valueAdapters/traversal.ts`: catalog 구성과 descriptor-safe child access
- `components/JsonViewer.tsx`: React adapter, viewport DOM, external-store 구독, SSR frame, focus 전달
- `components/DocumentNode.tsx`: logical registry를 소유하지 않는 행 renderer
- `components/DocumentValueEditor.tsx`: logical interaction 상태를 위한 controlled draft adapter
- `context/nodeAttributes.tsx`: path-keyed UI 상태 통합
- `interaction/treeInteractionModel.ts`: non-virtual 모드의 focus fallback만 소유하며, 병행하는 logical visibility 권위는 두지 않는다
