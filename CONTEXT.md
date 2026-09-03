# Inspecta

JSON 문서와 선택적으로 확장된 JavaScript 값을 사람이 탐색·수정할 수 있게 표현하는 영역이다. 값 표현, 비동기 변경 트랜잭션, 대용량 트리의 가상화를 포괄한다.

## Language

### 문서 표현

**문서 값 (Document Value)**:
표시 대상인 JSON 값 또는 명시적으로 인식된 JavaScript 값이다. JSON 값은 항상 포함되며, 그 밖의 값은 확장 대상으로 인식된 경우에만 포함된다.
_Avoid_: 데이터, 객체, 임의 값

**불투명 값 (Opaque Value)**:
종류는 식별할 수 있지만 내부 구조는 안전하게 탐색할 수 없는 문서 값이다. 생성자명과 안전한 요약만 노출한다.
_Avoid_: 알 수 없는 객체, 미지원 객체

**유효하지 않은 값 (Invalid Value)**:
종류는 인식됐지만 손상되었거나 읽을 수 없어 정상적으로 표현할 수 없는 문서 값이다. 내부를 추측하지 않고 실패 상태로 표현한다.
_Avoid_: 불투명 값, 오류 객체

**참조 (Reference)**:
문서 값 그래프에서 앞서 나타난 값의 위치를 가리키는 표현이다. 조상으로 되돌아가는 순환 참조와 다른 위치에서 재사용된 공유 참조를 구분한다.
_Avoid_: 중복 값, 순환 값

**문서 경로 (Document Path)**:
문서 값 그래프에서 특정 값이나 collection entry를 식별하는 위치다. 표시용 이름과 식별 정보를 구분하며 단순 문자열 배열로 한정하지 않는다.
_Avoid_: namespace, key path

### 변경 트랜잭션

**변경 제안 (Change Proposal)**:
동기적으로 만들어지는 불변 `ChangeEvent`다. 변경 전 루트(`previousRoot`)와 변경 후 루트(`nextRoot`)를 함께 담는다.
_Avoid_: 변경 이벤트, 편집 요청

**변경 트랜잭션 (Change Transaction)**:
하나의 변경 제안과 그 pending·취소·settlement·stale-result·error·focus lifecycle 전체다.
_Avoid_: 편집 세션, 커밋

**영속화 어댑터 (Persistence Adapter)**:
비동기 seam에 위치한, consumer가 제공하는 `onChange` 함수다. 실제 저장소 접근을 캡슐화한다.
_Avoid_: 저장 콜백, onSave

**수락됨 (Accepted)**:
영속화 어댑터가 검증과 저장 작업의 성공을 보고한 변경 트랜잭션 상태다. 수락 자체는 viewer의 `value`를 바꾸지 않는다.
_Avoid_: 성공, 완료

**거부됨 (Rejected)**:
`false` 또는 구조화된 rejected decision으로 표현되는, 예상된 범위의 비즈니스 거부다.
_Avoid_: 실패, 에러

**실패함 (Failed)**:
예기치 못한 throw, rejected Promise, 비정상 thenable, 형식에 맞지 않는 결과로 나타나는 변경 트랜잭션 상태다.
_Avoid_: 거부됨, 에러

**취소됨 (Cancelled)**:
viewer가 local 변경 트랜잭션을 스스로 포기하고 signal을 abort한 상태다.
_Avoid_: 중단됨, 롤백

**대체됨 (Superseded)**:
더 새로운 외부 권위가 pending 변경 트랜잭션을 무의미하게 만든 상태다.
_Avoid_: 취소됨, 무효화됨

**롤백 (Rollback)**:
local draft·pending·error·focus 상태의 복원이다. viewer가 canonical 문서를 소유하지 않으므로 문서 자체를 되돌린다는 뜻은 아니다.
_Avoid_: undo, 되돌리기

### 가상화된 트리

**논리 행 (Logical Row)**:
source, expansion, grouping으로부터 파생된, mount 여부와 무관하게 존재하는 하나의 보이는 document node 또는 합성 array-group node다.
_Avoid_: item, DOM row

**마운트된 행 (Mounted Row)**:
viewport·overscan·pinned set에 속해 현재 DOM으로 표현되는 논리 행이다.
_Avoid_: 렌더된 행, 보이는 행

**프로젝션 프레임 (Projection Frame)**:
마운트된 행, 전체 또는 추정된 범위, busy 상태, 대기 중인 focus 요청을 담은 불변 render snapshot이다.
_Avoid_: render state, 프레임

**상호작용 고정 (Interaction Pin)**:
진행 중인 form, 실제 focus, transaction origin, terminal-error identity 계약을 지키기 위해 viewport 밖에서도 DOM에 유지되는 논리 행이다.
_Avoid_: sticky row, keep-alive row

**자식 카탈로그 (Child Catalog)**:
모든 child 값을 렌더된 node로 해석하지 않고도 개수·위치·grouping·정렬을 계산할 수 있게 하는, 순서가 있는 child metadata다.
_Avoid_: child list, index map

**인덱스 접근 (Indexed Access)**:
bound되지 않은 prefix를 스캔하지 않고 정확한 개수, bound된 range 읽기, path-segment 위치 확인이 가능한 source 접근 능력이다.
_Avoid_: random access

**순차 접근 (Sequential Access)**:
step당 작업은 bound되지만 cold seek·End·no-match 검색은 전체 O(N) 작업이 필요할 수 있는, 재개 가능한 순서 순회다.
_Avoid_: iterator access, linear scan

**즉시 평가 대체 (Eager Fallback)**:
windowed 행 해석에 앞서 전체 자식 카탈로그를 미리 만드는 접근 방식이다.
_Avoid_: full scan, non-lazy mode

**성능 등급 (Performance Grade)**:
열린 collection에 대해 실제로 보장할 수 있는 가장 강한 source-computation 등급이다. `bounded-random`, `bounded-sequential`, `eager-fallback` 중 하나다.
_Avoid_: complexity class, big-O tier
