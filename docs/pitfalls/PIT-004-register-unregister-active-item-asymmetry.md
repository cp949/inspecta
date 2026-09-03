# PIT-004: register/unregister 비대칭이 재등록 시 active 상태를 복구하지 못한다

- 적용 상황: registry(roving focus model 등)의 `register`/`unregister`를 "제거 후 재등록" 쌍으로 호출하는 React effect를 설계할 때.
- 하지 말 것: `register`가 "이 item이 방금 자신의 unregister로 active에서 밀려난 것"인지 구분하지 않고 "현재 active가 비어 있는가" 같은 전역 조건만으로 승격 여부를 판단하게 두지 않는다.
- 할 것: unregister가 active를 다른 곳으로 옮긴 뒤 같은 item이 곧바로 재등록되면 원래 active를 복구하는 경로를 설계에 포함한다. 최소한 이 비대칭을 인지한 상태로 effect dependency를 설계한다.
- 이유: 형제 재정렬처럼 "진짜 unmount가 아닌" cleanup+재-setup이 발생하면 registry 내부 active 상태와 렌더링(`tabIndex=0`)이 desync된다. mount 여부 가드는 DOM focus 탈취만 막을 뿐 이 desync 자체는 해결하지 못한다.
- 관련 guide: 없음
- 태그: roving-focus, registry, react-effect, interface-design
