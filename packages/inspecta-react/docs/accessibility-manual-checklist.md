# Screen Reader 수동 검증 체크리스트

> **상태: 참고 자료(사전 릴리스 게이트 아님).**
> 이 문서는 접근성 표현과 browser 검증 작업에서 작성한 수동 테스트
> 절차다. [ADR-001](../../../docs/decisions/ADR-001-legacy-browser-screen-reader-reactive-policy.md)에
> 따라 NVDA+Firefox·VoiceOver+Safari 실사용 검증은 프로젝트 전체의 영구 정책으로
> 사전 릴리스 게이트가 아니라 반응형(비정기 수동 확인 + 사용자 버그 리포트 기반
> 수정)으로 처리한다. Playwright browser test
> (`browser-test/accessibility.spec.ts`, `browser-test/virtualization.spec.ts` 등)로
> 검증한 것은 DOM 구조(ARIA 속성), computed CSS(가시성/outline), 실제 keyboard focus
> 이동뿐이며, 이는 screen reader가 그 구조를 어떻게 음성으로 표현하는지까지 보장하지
> 않는다. 아래 체크리스트는 실제 스크린리더 문제를 조사·재현할 때 쓰는 참고 절차다.
> 항목 8(가상 트리)의 실제 Chrome 75 실행도 같은 정책을 따른다 — 자동 게이트는
> Chrome 83(Podman) floor validation이며, 실행 결과는
> [`virtualization-compatibility.md`](./virtualization-compatibility.md)에 기록돼 있다.

## 대상 조합

- NVDA + Firefox
- VoiceOver + Safari

두 조합 중 최소 하나는 실행해 결과를 기록한다. 가능하면 둘 다 실행한다.

## 사전 준비

1. `pnpm --filter @cp949/inspecta-react test:browser`가 통과하는 상태에서
   `pnpm --filter @cp949/inspecta-react exec vite browser-test/fixtures --port 4319`로
   fixture를 띄운다(또는 `playwright.config.ts`가 기동하는 것과 동일한 dev server).
2. 브라우저에서 `http://127.0.0.1:4319`를 열고 screen reader를 켠다.
3. fixture 값은 `{ a: 1, nested: { b: 2 }, wrapper: { reference }, branch: { holder: { target } }, list: [0,10,...,60] }`이며 `groupArraysAfterLength=3`, `onChange`/`onSelect`가 설정돼 있어 편집/삭제/추가/선택 action이 모두 렌더된다(`browser-test/fixtures/main.tsx` 참고).

## 체크리스트

### 1. tree 진입과 이름

- [ ] 페이지에서 Tab을 눌러 tree에 진입하면 screen reader가 "root, tree" (또는 동등한
      표현)로 tree의 role과 접근성 이름(`aria-label`)을 읽는다.
- [ ] tree는 페이지 전체에서 **하나의 Tab stop**이다 — Tab을 반복해도 tree 내부의
      펼치기/접기 아이콘이나 개별 항목마다 멈추지 않는다(이 작업이 `document-node-toggle`/
      `array-group` toggle/`document-reference` 버튼에 `tabIndex={-1}`을 추가해 고정한
      항목).

### 2. node 이름과 타입

- [ ] 첫 항목(`a`)에 도달했을 때 이름(`a`), 타입(`Number`), 값(`1`)이 모두 읽힌다.
- [ ] `nested`(object)에서는 항목 수(`1 item`)가 함께 읽힌다.
- [ ] `list`(array, `groupArraysAfterLength=3`)에서는 배열 항목 수가 읽힌다.

### 3. aria-expanded / group 구조

- [ ] `nested`처럼 펼쳐진 항목에서는 "expanded"(또는 동등 표현)가 읽힌다.
- [ ] 화살표 키로 `nested`를 접으면 "collapsed"로 상태가 바뀌어 읽히고, 자식 항목이
      순회 대상에서 사라진다(role="group"이 사라짐).
- [ ] `a`처럼 값 하나뿐인 leaf 항목에서는 expanded/collapsed 상태가 전혀 언급되지
      않는다(`aria-expanded` 속성 자체가 없다).
- [ ] `list`의 synthetic array-group(`인덱스 0-2` 등)도 위와 동일하게 펼침/접힘 상태가
      읽히고, 펼치면 내부 항목(`0`, `10`, `20`)을 화살표로 순회할 수 있다.

### 4. keyboard 도달성과 action toolbar

- [ ] 활성 항목에서 F2를 누르면 focus가 action toolbar(복사/편집/삭제/추가/선택)의
      첫 버튼으로 옮겨가고, screen reader가 버튼 이름(예: "a 복사, button")을 읽는다.
- [ ] toolbar 안에서 ArrowRight/ArrowLeft로 버튼 사이를 순환 이동할 수 있고, 각
      이동마다 새 버튼 이름이 읽힌다.
- [ ] toolbar 안에서 Escape를 누르면 focus가 owning treeitem으로 돌아가고, screen
      reader가 다시 treeitem 이름을 읽는다.
- [ ] toolbar 버튼(복사/편집/삭제/추가/선택)은 마우스 hover 없이도 항상 존재하며,
      F2/화살표가 아닌 일반 Tab으로는 도달하지 않는다(tree의 단일 Tab 진입점 유지).

### 5. 편집/추가 폼

- [ ] 편집 버튼 클릭(또는 F2 후 Enter) 시 focus가 즉시 textarea로 이동하고, screen
      reader가 편집 가능한 필드임을 알린다.
- [ ] Escape로 편집을 취소하면 focus가 owning treeitem으로 돌아간다.
- [ ] 잘못된 값을 입력하고 적용을 시도하면 `role="alert"` 오류 메시지가 즉시(포커스
      이동 없이) 읽힌다.
- [ ] 추가 버튼으로 진입한 새 키 입력도 위와 동일한 focus 이동/복귀가 성립한다.

### 6. reference 이동

- [ ] `wrapper.reference`처럼 다른 값을 가리키는 항목에서 Enter를 누르면(activation이
      아니라) 대상 항목으로 focus가 이동하고, screen reader가 이동한 대상의 이름을
      다시 읽는다.
- [ ] "Shared Reference" 버튼을 마우스로 클릭해도 동일하게 이동한다(이 버튼도
      `tabIndex={-1}`이라 일반 Tab으로는 만나지 않는다).

### 7. focus-visible(저시력/키보드 사용자, screen reader와 별개)

- [ ] 순수 시각 확인 항목: keyboard로 이동할 때마다 활성 treeitem 둘레에 파란색
      outline(`src/styles.css`의 `[role='treeitem']:focus-visible` 규칙)이 뚜렷하게
      보인다. 마우스 클릭만으로 이동했을 때는 브라우저 heuristic에 따라 표시되지
      않을 수 있다(의도된 동작).

### 8. 가상 트리(virtualization)

fixture는 `browser-test/fixtures/virtual.tsx`/`virtual.html`이며 URL 쿼리
`mode`로 시나리오를 고른다(`browser-test/virtualization.spec.ts`가 Chromium에서
검증하는 것과 같은 fixture). 1~7절과 같은 방식으로 dev server를 띄운 뒤
(`pnpm --filter @cp949/inspecta-react exec vite browser-test/fixtures --port 4319`)
아래 URL을 연다.

- [ ] `http://127.0.0.1:4319/virtual.html?mode=virtual`(`Uint32Array(100_000)`,
      `virtualization={{ height: 480 }}`)에 진입해 화살표로 이동하면, 실제 mount된
      행(최대 64개 + pin 개수)만 DOM에 있지만 screen reader에는 non-virtual tree와
      동일하게 "root, tree"와 각 행의 이름·값·`aria-posinset`/`aria-setsize`(정확한
      값일 때만 존재)가 읽힌다 — virtualization 여부가 읽는 경험을 바꾸지 않는다.
- [ ] 같은 페이지에서 "Navigate to 90000" 버튼을 누르면 화면에 mount돼 있지 않던
      index 90000 행까지 scroll → mount → focus가 이어지고, screen reader가 이동한
      새 행의 이름을 다시 읽는다.
- [ ] `http://127.0.0.1:4319/virtual.html?mode=search`에서 "Search to 90000"
      버튼으로 검색 결과 이동을 실행하면 위와 동일하게 offscreen 대상으로 focus가
      이동하고 이름이 읽힌다(검색은 별도 O(N) snapshot이며 이동 경로만 가상 트리와
      공유한다).
- [ ] `http://127.0.0.1:4319/virtual.html?mode=reference`에서 "Reference
      navigation" 버튼으로 하단까지 스크롤한 뒤 mount된 reference 버튼을 클릭하면
      canonical target으로 scroll·focus가 이동하고 대상 이름이 읽힌다.
- [ ] `Map`/`Set`처럼 `bounded-sequential` grade인 큰 collection에서 여러 event
      turn에 걸친 탐색이 진행되는 동안 tree(`role="tree"`)에 `aria-busy="true"`가
      표시되고, 그 동안에도 현재 활성 행에서 focus가 벗어나지 않는다(탐색 완료 후
      정상적으로 이동 결과가 읽힌다).
- [ ] `mode=virtual`에서 한 행을 편집(F2 → 편집) 상태로 둔 채 화면 밖으로
      스크롤했다가 되돌아오면 열려 있던 편집 textarea와 입력 중이던 draft가 그대로
      남아 있다. pending mutation이나 terminal error가 있는 행도 동일하게
      화면 밖에서 유지된다.
- [ ] `http://127.0.0.1:4319/virtual.html?mode=anchor`에서 "Grow anchor row"
      버튼으로 화면 밖 행의 높이를 키운 뒤 그 행이 다시 보이는 위치로 스크롤해도,
      이미 지나간 viewport의 scroll 위치가 갑자기 점프하지 않는다(anchor 유지).

## 실행 기록 (1~7, 표준 tree)

완료조건이 아니라 반응형 조사 기록용 표다(ADR-001).

| 조합               | 실행 여부 | 실행일 | 실행자 | 결과 요약 |
| ------------------ | --------- | ------ | ------ | --------- |
| NVDA + Firefox     | 미실행    | -      | -      | -         |
| VoiceOver + Safari | 미실행    | -      | -      | -         |

실행 후 위 표를 갱신하고, 실패한 항목이 있으면 이 문서 하단에 재현 절차와 함께 기록한다.

## 실행 기록 (8, 가상 트리)

완료조건이 아니라 반응형 조사 기록용 표다(ADR-001).

| 조합               | 실행 여부 | 실행일 | 실행자 | 결과 요약 |
| ------------------ | --------- | ------ | ------ | --------- |
| NVDA + Firefox     | 미실행    | -      | -      | -         |
| VoiceOver + Safari | 미실행    | -      | -      | -         |

실행 후 위 표를 갱신하고, 실패한 항목이 있으면 이 문서 하단에 재현 절차와 함께 기록한다.
