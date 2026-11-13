# 기술 결정

이 디렉터리는 구현 과정이 아니라 현재 제품이 지켜야 하는 장기 계약과 기술 결정을 기록한다. 각 결정의 구체적인 interface·타입·규칙은 코드와 함께 갱신되는 [docs/specs](../specs/INDEX.md)에 있다.

| 문서                                                                                                       | 범위                                                        |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [ADR-001: 레거시 브라우저·스크린리더 검증 정책](./ADR-001-legacy-browser-screen-reader-reactive-policy.md) | 브라우저·스크린리더 검증의 영구 정책                        |
| [ADR-002: Value Adapter 계약](./ADR-002-value-adapter-contract.md)                                         | 값 표현, adapter, snapshot, reference, copy, edit 계약      |
| [ADR-003: 비동기 Change Transaction 계약](./ADR-003-async-change-transaction-contract.md)                  | controlled value, 비동기 변경, 취소, 동시성, 실패 표시 계약 |
| [ADR-004: Visible Tree Virtualization 계약](./ADR-004-visible-tree-virtualization-contract.md)             | 가상 트리, child access, SSR, 접근성, 성능 계약             |
