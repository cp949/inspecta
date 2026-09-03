# PIT-002: 구조적으로 호환되는 함수 타입이 미배선 함수를 은폐한다

- 적용 상황: `Dispatch<T>`처럼 구조적으로 호환되는 함수 타입을 여러 provider/consumer가 재사용할 때.
- 하지 말 것: 어떤 타입이 코드베이스에서 참조되고 있다는 사실만으로, 그 타입을 만든 원본 함수(reducer 등)가 실제로 호출된다고 가정하지 않는다.
- 할 것: 의심되는 함수는 실제 호출 지점(예: `useReducer(fn, ...)`)을 `grep`으로 직접 확인한다. 타입 참조와 값 호출을 구분해서 판단한다.
- 이유: TypeScript 구조적 타이핑은 인자가 더 적은 함수를 더 넓은 함수 타입에 할당 가능하다고 판단해, check-types/lint/test 세 gate 모두 미배선 함수를 조용히 통과시킨다.
- 관련 guide: 없음
- 태그: typescript, structural-typing, dead-code, gate-blind-spot
