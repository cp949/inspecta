# Pitfall INDEX

| ID | 적용 상황 | 핵심 규칙 | 태그 |
|---|---|---|---|
| [PIT-001](./PIT-001-orphaned-replacement-code.md) | 기존 구현을 새 컴포넌트/훅으로 교체하는 리팩토링을 마칠 때 | 완료 전 신규/변경 helper·hook·컴포넌트의 실제 참조를 grep으로 확인하고 미배선이면 삭제하거나 등록한다 | dead-code, refactor, cleanup |
| [PIT-002](./PIT-002-typed-dispatch-hides-dead-reducer.md) | `Dispatch<T>`처럼 구조적으로 호환되는 함수 타입을 여러 provider가 재사용할 때 | 타입 참조만으로 원본 함수가 실제 호출된다고 가정하지 말고 호출 지점을 직접 grep으로 확인한다 | typescript, structural-typing, dead-code |
| [PIT-003](./PIT-003-ssr-render-vs-hydration-mismatch.md) | `useSyncExternalStore` 기반 상태를 SSR 대응시키고 회귀 테스트를 작성할 때 | `renderToString` 성공만으로 SSR 안전을 주장하지 말고 `hydrateRoot`까지 이어 붙여 mismatch 경고를 검증한다 | ssr, hydration, test-coverage |
| [PIT-004](./PIT-004-register-unregister-active-item-asymmetry.md) | registry의 `register`/`unregister`를 제거 후 재등록 쌍으로 호출하는 effect를 설계할 때 | register가 "방금 자신의 unregister로 밀려난 active"를 복구하는 경로를 설계에 포함한다 | roving-focus, registry, interface-design |
| [PIT-005](./PIT-005-stateful-snapshot-consumer-isolation.md) | 순회 순서에 따라 canonical/reference를 캐시하는 snapshot을 여러 소비자가 사용할 때 | 소비자별 snapshot을 분리하고 snapshot 간 경로를 canonical target으로 정규화한다 | snapshot, canonical-reference, traversal-order, consumer-isolation |
| [PIT-006](./PIT-006-pnpm-filter-args-not-forwarded.md) | `pnpm --filter <pkg> <script> -- <args>`로 vitest/playwright에 특정 파일만 필터링하려 할 때 | 필터 인자가 하위 프로세스에 전달됐는지 출력으로 직접 대조한다 | pnpm, tooling, test-filtering, false-confidence |
| [PIT-007](./PIT-007-prop-reference-identity-invalidation.md) | 새 입력으로 캐시·pin·expansion 같은 파생 상태를 무효화하는 핸들러를 설계·리뷰할 때 | 구조적 변화와 표현 전용 변화를 구분하고 표현 전용 변화로는 되돌릴 수 없는 상태를 지우지 않는다 | invalidation, cache, identity, state-design |
