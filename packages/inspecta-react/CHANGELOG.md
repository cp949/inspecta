# Changelog

## 1.0.0

최초 공개 릴리스. 이전 공개 버전이 없으므로 지금까지의 개발 이력을 개별 기록하는 대신, 릴리스 시점 기준 전체 기능을 하나로 정리한다.

### Added

- JSON 값과 확장 JavaScript 값(스칼라 루트, `Map`, `Set`, `BigInt`, `Date`, `RegExp`, `URL`, `TypedArray`/`ArrayBuffer`/`DataView`, `Symbol`, `Function`, `Error`, 순환·공유 Reference)을 Document Value/Document Path 모델로 표시.
- `value` controlled prop과 `onChange` 기반 controlled async change transaction(`replace`/`insert`/`remove`). `onChange`는 `ChangeDecision | PromiseLike<ChangeDecision>`을 반환하며, accepted여도 consumer가 `event.nextRoot`를 새 `value`로 반영해야 화면에 반영된다. cancel은 local lifecycle과 `AbortSignal`만 보장하고, timeout·automatic retry·queue·optimistic update는 제공하지 않는다.
- rejected/failed edit·add transaction은 실패한 path에 한정해 draft와 에러를 보존해 재시도할 수 있게 한다(path-local validation). mutation은 viewer 전체에서 single-flight다.
- `valueAdapter` builder를 통한 커스텀 value adapter 등록(scalar/collection shape, match/present/children/edit/strictJson)과 `@cp949/inspecta-react/adapter-test` contract test helper.
- `copy` 설정(strict JSON/readable 포맷, `allowAlternateFormat`, `onCopy` 콜백)을 통한 클립보드 복사.
- `onSelect`(path, adapterId, semantic presentation, 허용된 경우 raw value 포함)와 `useJsonSearch` 훅(key/value 필드 검색, `sortKeys` 동기화, `next`/`previous`/`goTo` 이동 API).
- `theme`(base16 preset 또는 custom `ThemeObject`), `iconStyle`, `indentWidth`, `collapsed`/`shouldCollapse`, `collapseStringsAfterLength`, `groupArraysAfterLength`, `displayObjectSize`/`displayDataTypes`/`quotesOnKeys`/`displayArrayKey`, `sortKeys`, `defaultValue` 등 표시·편집 옵션.
- `labels` prop으로 라이브러리 소유 UI/접근성 문자열, built-in 타입 라벨, built-in 에러 메시지를 override(기본값은 영어) — 다국어 대응의 진입점.
- `role="tree"`/`role="treeitem"` 기반 접근성과 roving `tabIndex` 키보드 탐색.
- opt-in `virtualization`(고정 height viewport, 보이는 행만 mount, edit/add/pending/error 상태 행의 pin 유지, SSR/hydration 안정성, `aria-level`/`aria-posinset`/`aria-setsize`/`aria-busy` 유지). 계약 세부사항은 [ADR-004](../../docs/decisions/ADR-004-visible-tree-virtualization-contract.md).
- `onAdapterDiagnostic`을 통한 adapter 실패 진단 보고.

### 기술 결정

- [ADR-002: Value Adapter 계약](../../docs/decisions/ADR-002-value-adapter-contract.md)
- [ADR-003: 비동기 Change Transaction 계약](../../docs/decisions/ADR-003-async-change-transaction-contract.md)
- [ADR-004: Visible Tree Virtualization 계약](../../docs/decisions/ADR-004-visible-tree-virtualization-contract.md)
