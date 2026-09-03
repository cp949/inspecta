# ADR-004: Visible Tree Virtualization 계약

## 상태

Accepted — 1.0.0에 구현됨. 계약 세부사항(interface, projection 내부 구조, performance grade, 검증 항목)은 [docs/specs/visible-tree-virtualization.md](../specs/visible-tree-virtualization.md)에 있다.

## 배경

기존 렌더러는 접힌 collection 경계에서만 lazy하다. collection이 펼쳐지면 `DocumentNode`가 `snapshot.children(node)`를 호출해 전체 child 배열을 만들고, 요청 시 정렬하고, 모든 array-group label을 만들고, 열린 group의 모든 child를 렌더링한다. 그래서 property 100,000개짜리 flat object는 그 크기에 비례하는 작업과 DOM을 만든다.

logical 보이는 순서는 mount된 `treeitem` 등록으로부터 파생된다. 이 소유권을 대체하지 않고 화면 밖 DOM만 없애면, 그 행들이 Arrow/Home/End/type-ahead/focus 복구/imperative navigation에서도 함께 사라진다.

이 설계는 기존의 네 가지 아키텍처 전제를 유지해야 한다.

- `DocumentPath`는 선택·변경·검색·reference navigation·node attribute가 쓰는 snapshot-local identity다.
- canonical/reference 배정은 상태를 가지며 순회 순서에 민감하다. 그래서 렌더링·검색·추측성 navigation은 서로 다른 snapshot 소비 규칙을 유지한다.
- 편집/add form과 비동기 change transaction은 path-local draft, pending, error, 취소, focus 동작을 갖는다([ADR-003](./ADR-003-async-change-transaction-contract.md)).
- SSR 성공과 hydration 일치는 서로 다른 검증 항목이다.

도메인 용어는 `CONTEXT.md`(Logical Row, Mounted Row, Projection Frame, Interaction Pin, Child Catalog, Indexed Access, Sequential Access, Eager Fallback, Performance Grade)를 따른다.

## 결정

viewport, overscan, interaction-pin된 행만 렌더링하는 opt-in virtualized tree 모드를 추가한다. 기존 value-adapter, 키보드, 검색 navigation, 편집, transaction, SSR, 접근성 계약은 그대로 유지한다. child 발견·해석은 모든 JavaScript collection이 viewport 크기로 bound된 random-access 작업을 제공한다고 주장하는 대신, 명시적인 performance grade(`bounded-random`/`bounded-sequential`/`eager-fallback`)를 노출한다.

기본 non-virtual 레이아웃 변경, 값 크기에 따른 자동 virtualization, 공개된 overscan·measurement 튜닝, 고정 높이 행 계약, canonical/reference identity에 필요한 semantic cache의 hard bound는 이 설계의 범위 밖이다.

공개 interface(`virtualization` prop), 내부 projection/layout 구조, work budget과 navigation 규칙, 가변 높이·windowing 규칙, SSR·접근성 계약, 캐시·메모리 계약은 [docs/specs/visible-tree-virtualization.md](../specs/visible-tree-virtualization.md)에 있다.

## 근거

- **공개 virtualizer 설정 표면 — 기각**: scroll element, overscan, estimate 콜백, measurement 콜백, range change, row key를 노출하면 모든 consumer가 구현 세부사항을 배워야 한다. 범용 virtualizer wrapper 대비 얻는 게 적다.
- **mounted interaction model 옆에 별도 projection을 두는 방식 — 기각**: mounted 등록을 하나의 visible-order 권위로 유지하면서 logical projection을 또 하나 추가하면 진실의 원천이 두 개가 된다. logical row가 여전히 존재하는데도 화면 밖 unmount가 active-item 복구를 유발하게 된다.
- **공개 height 옵션 + 내부 controller 하나 — 채택**: 호출자는 viewport height만 제공한다. `VisibleTreeProjection` controller가 logical order, expansion, navigation, work grade, window 선택, measurement, pin, focus transaction을 소유한다. React는 projection frame을 렌더링하고 browser 관측을 하나의 event 채널로 보고한다.

## 영향

- README는 opt-in 사용법과 performance-grade 제약을 문서화하고, 호환성 문서는 최신 Chromium 자동화와 Chrome 83(Podman) floor-validation smoke를 구분하며 browser/screen-reader 정책은 [ADR-001](./ADR-001-legacy-browser-screen-reader-reactive-policy.md)을 가리킨다. 내부 projection/layout/measurement/cursor/work-budget interface는 package에서 export되지 않는다.
- 관련 module 책임과 검증 항목은 [docs/specs/visible-tree-virtualization.md](../specs/visible-tree-virtualization.md)에 있다.
