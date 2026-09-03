# PIT-007: prop 참조 identity 변화로 캐시·pin 상태를 통째로 지우면 안 된다

- 적용 상황: 새 입력(props/options)을 받아 캐시·pin·expansion 같은 파생 상태를 무효화하는 핸들러를 설계하거나 리뷰할 때.
- 하지 말 것: 입력 객체의 참조 identity가 바뀐다는 이유만으로 관련 파생 상태를 전부 지운다. 사용자가 인라인 함수·객체를 prop으로 넘기면 매 렌더 무효화가 실행된다.
- 할 것: 구조적으로 무효가 되는 변화(snapshot·capability 교체)와 표현만 바뀌는 변화(collapse 여부, 정렬 옵션 등)를 구분하고, 후자는 값 비교나 좁힌 범위의 무효화로 처리한다.
- 이유: 재구성 메커니즘이 없는 상태(offscreen·collapse된 항목의 pin)를 무효화하면 데이터 유실로 이어질 수 있다.
- 관련 guide: [G-STT-invalidation-scope](../guide/G-STT-invalidation-scope.md)
- 태그: invalidation, cache, identity, state-design
