# ADR-003: 비동기 Change Transaction 계약

## 상태

Accepted — 1.0.0에 구현됨. 계약 세부사항(타입, 상태 머신, UI 규칙)은 [docs/specs/async-change-transaction.md](../specs/async-change-transaction.md)에 있다.

## 배경

동기 immutable change 제안만으로는 pending 표시, 취소, stale 결과 격리, mutation 동시성 제어, path-local 실패 표시, focus 복구를 표현할 수 없다. persistence가 원격 I/O를 포함하는 비동기 작업이 되는 순간, 이 lifecycle 전체를 library가 소유해야 한다.

`onChange`는 계속 유일한 persistence adapter이고 `value` prop은 계속 유일한 canonical document다. 이 계약은 [ADR-002](./ADR-002-value-adapter-contract.md)가 정의한 value adapter의 동기 판단(match/presentation/child/renderer/copy/codec)에는 영향을 주지 않는다.

도메인 용어는 `CONTEXT.md`(Change Proposal, Change Transaction, Persistence Adapter, Accepted, Rejected, Failed, Cancelled, Superseded, Rollback)를 따른다.

## 결정

`onChange`를 하나의 공개 interface로 확장해 동기·비동기 decision을 모두 받는다. `value`는 계속 유일한 canonical document이고, 이 모듈은 viewer 전체의 single-flight in-flight mutation, `AbortSignal` 기반 취소, generation 기반 late-result 격리, controlled-value·adapter·capability·unmount에 의한 supersession, replace/insert/remove 각각의 path-local pending·실패 표시, 거부·실패 이후의 draft 보존을 소유한다.

자동 재시도, timeout, offline persistence, undo, server 보정, path-parallel mutation, rebasing, merging, mutation queue, package 소유 HTTP/storage/protocol adapter, 내부 optimistic document나 uncontrolled mode는 이 계약의 범위 밖이다.

decision 정규화 규칙, transaction 상태 머신, 동시성 규칙, 취소·supersession 조건, pending·실패 UI 규칙, 정확한 공개 interface는 [docs/specs/async-change-transaction.md](../specs/async-change-transaction.md)에 있다.

## 근거

- **기존 `onChange`를 확장 — 채택**: `onChange`는 이미 모든 replace/insert/remove proposal을 받는다. abort context와 awaitable decision을 추가하면 mutation 진입점이 하나로 유지되고 기존의 유효한 동기 handler도 호환된다.
- **별도 transaction prop 추가 — 기각**: 두 번째 콜백을 두면 검증/persistence와 controlled state publish가 두 개의 공개 진입점으로 나뉜다. 둘의 순서와 이중 실패 처리를 호출자가 알아야 해서 interface가 얕아진다.
- **내부 optimistic root 렌더링 — 기각**: 문서 authority가 두 개가 되고, 임의의 외부 `value` 변경과의 조정이 필요해지며, rollback이 viewer가 통제할 수 없는 mutation에 의존하게 된다.

## 영향

- 유효한 1-argument 동기 handler는 소스 변경 없이 계속 동작하고 `false`는 계속 `validationMessage`를 쓴다. Promise-like 결과는 이제 pending으로 들어가고, 거부·실패한 편집/add 제출은 draft를 보존하며, validation은 전역 배너 대신 origin path에 표시된다. 과거의 Promise rejection이나 전역 배너 동작을 보존하는 호환 모드는 없다.
- 관련 module 책임은 [docs/specs/async-change-transaction.md](../specs/async-change-transaction.md)에 있다.
