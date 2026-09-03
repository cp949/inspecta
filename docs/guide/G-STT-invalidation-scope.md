# G-STT-invalidation-scope: 참조 identity 변화로 대규모 상태를 무효화하지 않는다

## 원칙

입력 객체의 참조 identity가 바뀐다는 사실만으로 캐시·pin·expansion 같은 대규모 파생 상태를 통째로 무효화하지 않는다. 무효화 범위는 "구조적으로 무효가 되는 변화"와 "표현만 바뀌는 변화"를 구분해 결정한다.

- 구조적 변화: 파생 상태의 전제 자체가 깨지는 변화. 예: snapshot 교체, 순회/색인 방식(capability) 교체.
- 표현 변화: 특정 항목의 렌더링·분류 결과만 바뀌는 변화. 예: collapse 여부, 정렬·그룹핑 옵션, 사용자가 넘긴 callback prop.

React consumer가 표현 변화를 나타내는 prop(예: 인라인으로 정의한 predicate 함수)에 안정되지 않은 참조를 넘기는 것은 막을 수 없는 흔한 패턴이다. 이 참조 변화를 구조적 무효화 트리거로 쓰면 매 렌더마다 무효화가 실행된다.

## 적용 방법

1. 새 입력을 받는 지점에서 "무엇이 바뀌면 무엇을 버려야 하는가"를 먼저 표로 정의한다.
2. 값 비교(deep/shape 비교)가 가능한 변화는 참조 비교 대신 값 비교로 판단한다.
3. 무효화 대상이 되돌릴 수 없는 상태(예: offscreen·collapse된 항목의 캐시처럼 재구성 메커니즘이 없는 상태)를 포함하는지 먼저 확인한다. 재구성 메커니즘이 없다면 그 상태를 무효화 대상에서 제외하거나, 무효화 이전에 재구성 메커니즘을 먼저 만든다.
4. "무효화 이후 재수립 effect를 추가"하는 대안을 검토할 때는, 이미 도달 불가능해진 상태(예: 조상이 collapse되어 창 밖으로 나간 행)를 재수립할 방법이 실제로 있는지 먼저 확인한다. 없으면 무효화 범위를 좁히는 방향으로 재설계한다.

## 근거

`VisibleTreeProjection`의 입력 교체 핸들러가 표현 전용 입력(예: collapse 판정 predicate)의 참조 변화만으로 무효화 범위를 판단하면, 열린 form·transaction·terminal-error pin과 projected row 캐시가 통째로 비워진다. 화면 밖에 있던 열린 form이 강제로 unmount되고 pending transaction의 origin row pin이 제거되어, 실사용에서 도달 가능한 데이터 유실로 이어질 수 있다. 안정된 참조만 쓰는 test는 이 경로를 지나가지 않으므로, 무효화 트리거는 구조적 변화로 좁혀야 한다.

## 관련 pitfall

- [PIT-007](../pitfalls/PIT-007-prop-reference-identity-invalidation.md)
