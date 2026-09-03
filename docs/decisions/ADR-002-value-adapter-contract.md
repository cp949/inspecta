# ADR-002: Value Adapter 계약

## 상태

Accepted — 1.0.0에 구현됨. 계약 세부사항(interface, 타입, invariant, built-in adapter 목록)은 [docs/specs/value-adapter.md](../specs/value-adapter.md)에 있다.

## 배경

Document Value를 표시·선택·복사·편집하는 판단이 렌더링/선택/복사/편집 경로마다 따로 이루어지면, `Map`, `Set`, `BigInt`, 순환·공유 참조 같은 값에서 경로마다 다른 결과가 나올 수 있다. 하나의 value-presentation 모듈이 이 판단을 한 곳에서 하고, 렌더링·선택·복사·편집이 그 결과를 공유해야 한다.

도메인 용어는 `CONTEXT.md`(Document Value, Opaque Value, Invalid Value, Reference, Document Path)를 따른다.

## 결정

흩어져 있던 값 타입 판단을 하나의 value-presentation 모듈로 통합한다. 이 모듈은 JSON scalar/object/array(scalar root 포함), 흔한 JavaScript 값을 위한 built-in adapter, consumer가 우선순위를 갖는 instance-scoped custom adapter, 렌더링·선택·복사·편집이 공유하는 semantic presentation, snapshot-local Document Path와 순환·공유 Reference, strict JSON·readable 복사, 명시적으로 지원되는 scalar 값의 동기 편집, adapter 진단을 다룬다.

검색, 전체 키보드 트리 상호작용, 비동기 편집 lifecycle, virtualization, diff 모드는 이 모듈의 범위 밖이며 각각 [ADR-003](./ADR-003-async-change-transaction-contract.md), [ADR-004](./ADR-004-visible-tree-virtualization-contract.md)가 다룬다.

resolution 순서(consumer adapter → built-in adapter → Opaque Value fallback), fail-closed 매칭, adapter별로 격리된 실패 처리, lazy child 열거, snapshot당 하나의 reference index 같은 핵심 invariant와 정확한 interface·타입·built-in adapter 표는 [docs/specs/value-adapter.md](../specs/value-adapter.md)에 있다.

## 근거

- 순수 `adapt()` 객체만 쓰는 방식은 선언 수는 줄지만 잘못된 descriptor 구성을 막지 못하고 optional capability 조합에 대한 타입 추론이 약해진다. match와 presentation도 결합돼 match만 실행하고 싶을 때도 분리할 수 없다.
- 공개 headless `DocumentSnapshot`(inspect/children/copy/edit/select를 직접 노출)은 유연하지만 snapshot paging·replacement·진단 동작을 영구적인 공개 interface로 고정시킨다. React 외의 두 번째 호출자가 아직 없어 이 seam을 정당화하지 못한다.
- renderer/serializer/editor를 별도 registry로 나누면 seam이 세 개로 늘고, 같은 Document Value에 대해 표시·redaction·복사·편집 규칙이 서로 어긋날 수 있다.

## 영향

- 이전 `src`/`namespace`/`onEdit`·`onAdd`·`onDelete`/`enableClipboard` interface에서 `value`/`DocumentPath`/`onChange`/`copy`로 이행하는 마이그레이션 표와 예시는 소비자 대상 README([`packages/inspecta-react/README.md`](../../packages/inspecta-react/README.md))가 담당한다.
- 관련 module 책임은 [docs/specs/value-adapter.md](../specs/value-adapter.md)에 있다.
