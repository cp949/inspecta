# G-STT-active-item-recovery-policy: 사라진 active item은 가장 가까운 살아있는 조상으로 복구한다

## 원칙

active item(현재 active로 취급되는 노드)이 구조 변화로 사라지면 다음 정책을 따른다.

1. 가장 가까운 살아있는(등록된/조회 가능한) 조상으로 복구한다.
2. 조상도 없으면 현재 트리의 첫 항목(root에 가장 가까운 항목)으로 복구한다.
3. 그마저 없으면 active 없음으로 둔다.

이 정책은 legacy 트리(`interaction/treeInteractionModel.ts`)와 가상 트리(`visibleTree/projection.ts`)에 **독립적으로, 그러나 의도적으로 동일하게** 구현돼 있다. 정책 자체를 바꿀 때는 반드시 두 구현을 함께 바꾼다. 두 구현을 하나의 공유 module로 합치지 않는다 — 아래 "왜 통합하지 않는가" 참고.

## 적용 방법

1. active item 복구 정책을 바꾸는 변경(예: "조상 대신 이전 형제로 복구")은 `treeInteractionModel.ts`의 조상 walk 로직과 `projection.ts`의 후보 목록 생성·조회 로직 양쪽을 함께 검토한다. 한쪽만 바꾸면 legacy/virtual 렌더 모드 간 복구 동작이 갈라진다.
2. fallback 대상의 정의 차이에 주의한다: legacy는 "현재 등록된 노드의 DFS 첫 항목", virtual은 "root"로 표현이 다르다. 대부분의 경우 같은 노드를 가리키지만, 정책을 바꿀 때는 이 fallback 정의도 함께 재검토한다.
3. 두 구현 중 하나에서만 재현되는 회귀(예: StrictMode 이중 mount, 비동기 chunk 경합)를 고칠 때, 그 수정이 반대쪽에도 같은 계열 문제가 있는지 반드시 확인한다 — 실행 모델은 다르지만 정책이 같으므로 같은 계열의 버그가 다른 표면에서 재발하기 쉽다.

## 왜 통합하지 않는가

- Legacy는 동기적으로 실행된다 — active item이 사라지는 시점에 parent 포인터로 연결된 live mutable 그래프를 즉시 walk하며 등록된 조상을 찾는다. 여러 차례 재검토를 거쳐 StrictMode 이중 mount 등 미묘한 경합까지 가드하는 epoch 기반 방어선을 갖췄다.
- Virtual은 비동기·청크 단위로 실행된다 — 후보 조상 ID 목록을 미리 만들어 두고, 새 논리 색인에서 하나씩 조회한다. 조회 자체가 여러 프레임에 걸쳐 진행될 수 있어 legacy처럼 그 자리에서 한 번에 walk할 수 없다.
- 두 구현 모두 각자의 실행 모델에 맞춰 여러 차례의 재검토를 거쳐 굳어진 코드다. 공유 module로 합치려면 "동기 그래프 walk"와 "비동기 청크 조회"를 동시에 만족하는 새 추상화가 필요한데, 이는 두 코드 모두를 다시 여는 것과 다르지 않다 — 코드 중복 제거로 얻는 이익보다 양쪽에서 이미 잡았던 경합 버그를 재도입할 위험이 크다.

## 관련 pitfall

- [PIT-004](../pitfalls/PIT-004-register-unregister-active-item-asymmetry.md)
