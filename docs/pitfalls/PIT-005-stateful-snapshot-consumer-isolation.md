# PIT-005: 상태를 갖는 snapshot을 공유하면 소비자별 순회 결과가 오염된다

- 적용 상황: 순회 순서에 따라 canonical/reference 배정을 캐시하는 snapshot을 lazy renderer와 eager 분석기 등 여러 소비자가 사용할 때.
- 하지 말 것: 조회 API 모양만 보고 snapshot을 read-only로 간주해 서로 다른 순회 소비자에 같은 인스턴스를 공유하지 않는다.
- 할 것: 소비자별 snapshot을 분리하고, snapshot 간 경로는 reference를 canonical target으로 정규화한 뒤 전달한다.
- 이유: 먼저 순회한 소비자가 canonical 선점을 바꾸면 다른 소비자의 표시가 placeholder로 변하거나 경로 이동이 조용히 실패할 수 있다.
- 관련 guide: 없음
- 태그: snapshot, canonical-reference, traversal-order, consumer-isolation
