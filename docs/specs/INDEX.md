# 설계 사양

이 디렉터리는 현재 구현을 설명하는 살아있는 기술 참조 문서를 담는다. `docs/decisions`(ADR)가 "무엇을 왜 결정했는가"를 기록하는 불변 문서라면, 이곳은 "지금 어떻게 동작하는가"를 담아 구현이 바뀔 때 함께 갱신한다. 그래서 이 문서들에는 예시 코드와 타입 구조가 들어가지만, 정확한 타입은 항상 실제 소스가 최종 근거다.

| 문서                                                            | 범위                                                                                                                       | 관련 ADR                                                                |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [value-adapter](./value-adapter.md)                             | value adapter interface, 타입, resolution/safety invariant, snapshot/reference 규칙, built-in adapter, 복사·편집·오류 처리 | [ADR-002](../decisions/ADR-002-value-adapter-contract.md)               |
| [async-change-transaction](./async-change-transaction.md)       | `onChange` interface, transaction 상태 머신, 동시성, 취소/supersession, pending·실패 UI                                    | [ADR-003](../decisions/ADR-003-async-change-transaction-contract.md)    |
| [visible-tree-virtualization](./visible-tree-virtualization.md) | virtualization interface, projection/layout 내부 구조, performance grade, SSR/접근성, 검증 항목                            | [ADR-004](../decisions/ADR-004-visible-tree-virtualization-contract.md) |
