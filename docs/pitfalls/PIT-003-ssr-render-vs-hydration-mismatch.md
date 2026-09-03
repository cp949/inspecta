# PIT-003: `renderToString` 성공과 hydration 일치는 다른 계약이다

- 적용 상황: `useSyncExternalStore` 기반 상태를 SSR 대응(`getServerSnapshot` 추가 등)시키고 회귀 테스트를 작성할 때.
- 하지 말 것: `renderToString`이 예외 없이 끝나는 것만으로 SSR 대응이 안전하다고 표현하지 않는다.
- 할 것: `renderToString` → `hydrateRoot`를 이어 붙이고 `console.error` spy로 hydration mismatch 경고 유무를 검증하는 테스트를 추가한다.
- 이유: `getServerSnapshot`이 `getSnapshot`과 다른 값을 반환해도 `renderToString`은 여전히 성공할 수 있어, render-only 테스트는 그 회귀를 잡지 못한다.
- 관련 guide: 없음
- 태그: ssr, hydration, useSyncExternalStore, test-coverage
