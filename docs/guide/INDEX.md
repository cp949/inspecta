# Guide INDEX

## Domain Registry

| Domain | 의미  | 책임                                              |
| ------ | ----- | ------------------------------------------------- |
| `STT`  | State | 내부 상태·캐시·파생값의 무효화 경계와 소유권 설계 |

새 domain은 기존 domain으로 표현할 수 없을 때만, 최종 심사에서 추가한다.

## Guide 목록

| ID                                                                          | 제목                                                        | Domain | 태그                                                    |
| --------------------------------------------------------------------------- | ----------------------------------------------------------- | ------ | ------------------------------------------------------- |
| [G-STT-invalidation-scope](./G-STT-invalidation-scope.md)                   | 참조 identity 변화로 대규모 상태를 무효화하지 않는다        | `STT`  | invalidation, cache, identity, state-design             |
| [G-STT-active-item-recovery-policy](./G-STT-active-item-recovery-policy.md) | 사라진 active item은 가장 가까운 살아있는 조상으로 복구한다 | `STT`  | active-item, recovery, ownership, legacy-virtual-parity |
