# @cp949/inspecta-react

[English](README.md)

`@cp949/inspecta-react`는 JSON과 일반적인 JavaScript Document Value를 탐색하고 편집하는 React 컴포넌트입니다.

스칼라 루트, `Map`, `Set`, `BigInt`, 순환·공유 Reference와 소비자 정의 value adapter를 지원합니다.

## 설치

```sh
pnpm add @cp949/inspecta-react
```

React와 react-dom `^18.0.0 || ^19.0.0`이 peer dependency입니다. 스타일은 자동 주입되지 않으므로 CSS를 직접 import합니다.

```tsx
import Inspecta from "@cp949/inspecta-react";
import "@cp949/inspecta-react/index.css";

export function App() {
  return <Inspecta value={{ hello: "world", count: 1n }} />;
}
```

## Controlled 편집

`Inspecta`는 원본을 직접 변경하지 않습니다. 편집 결과로 immutable replacement를 만들며, 소비자가 새 controlled `value`로 반영해야 합니다.

```tsx
const [value, setValue] = useState({ user: { name: "Kim" } });

<Inspecta value={value} onChange={(event) => setValue(event.nextRoot)} />;
```

동기 accept는 `undefined`를 반환하면 됩니다. 비동기 handler의 계약은 다음과 같습니다.

```ts
(event, { signal }) => ChangeDecision | PromiseLike<ChangeDecision>;
```

accept 결과도 소비자가 새 값을 전달하기 전에는 viewer를 갱신하지 않습니다. structured reject는 draft를 유지하고 origin path에 오류를 표시합니다. 취소는 local lifecycle 종료와 `AbortSignal` 전달을 제공하지만 외부 side effect를 rollback하지 않습니다. timeout, automatic retry, queue, optimistic update는 제공하지 않습니다.

## Value adapter

class 인스턴스에는 `forClass`를 사용하고, 소비자가 정의한 type guard로 식별하는 값에는 `when`을 사용합니다.

```tsx
type Point = readonly [number, number];

const pointAdapter = valueAdapter("point")
  .when(
    (value): value is Point =>
      Array.isArray(value) &&
      value.length === 2 &&
      value.every((item) => typeof item === "number"),
  )
  .scalar((point) => ({
    kind: "point",
    typeLabel: "Point",
    summary: "(" + point[0] + ", " + point[1] + ")",
    tone: "number",
  }))
  .build();

<Inspecta value={[37.5665, 126.978]} adapters={[pointAdapter]} />;
```

adapter 규칙:

- consumer adapter는 등록 순서대로 built-in보다 먼저 평가됩니다.
- match, presentation, children, renderer, copy, codec, replacement phase는 동기·결정적이어야 합니다.
- phase가 throw하거나 Promise-like를 반환하면 다른 adapter로 fall through하지 않고 해당 occurrence를 fail-closed 처리합니다.
- collection child의 token은 Document Path identity이고 label은 표시 문자열입니다.
- descendant 편집은 모든 ancestor child가 immutable `replace`를 제공할 때만 가능합니다.

## 복사와 redaction

- `strict-json`은 선택 subtree가 JSON 의미를 보존할 때만 성공합니다. `BigInt`, `Map`, `Set`, Symbol, special number, binary value, Reference를 자동 변환하지 않습니다.
- `readable`은 type tag와 Reference target path를 포함하는 결정적 문자열입니다.

adapter의 `strictJson` projection으로 민감한 값을 대체하고, `hideRawSelection()`으로 selection callback의 raw value 노출을 막을 수 있습니다.

## 선택과 진단

```tsx
<Inspecta
  value={documentValue}
  onSelect={(event) => {
    console.log(event.path, event.adapterId, event.presentation);
    if (event.raw.available) console.log(event.raw.value);
  }}
  onAdapterDiagnostic={(diagnostic) => {
    console.error(diagnostic.adapterId, diagnostic.phase, diagnostic.code);
  }}
/>
```

진단은 snapshot, path, adapter, phase, code 기준으로 중복 제거됩니다. 진단 callback이 throw해도 viewer는 유지됩니다.

## 검색과 접근성

`useJsonSearch`는 headless 동기 검색 hook입니다. query input과 이동 UI는 소비자가 만들고 `next`·`previous`로 이동합니다. 검색은 virtualization과 독립된 eager snapshot을 사용합니다.

Tree는 `role="tree"`와 `role="treeitem"`, roving tabIndex를 사용합니다. 방향키로 이동하고 `Enter`로 활성화·Reference 이동, `Space`로 선택, `F2`로 action toolbar 진입을 수행합니다. active node가 사라지면 가장 가까운 생존 조상으로 focus를 복구합니다.

## 가상화

가상화는 opt-in입니다.

```tsx
<Inspecta value={value} virtualization={{ height: 480 }} />
```

`height`는 유한한 양수여야 합니다. viewer가 고정 viewport와 내부 scroll을 소유하며 overscan, measurement, work-budget 공개 옵션은 없습니다.

## 공개 진입점

- `@cp949/inspecta-react` — 컴포넌트, hook, adapter, public type
- `@cp949/inspecta-react/index.css` — 패키지 스타일
- `@cp949/inspecta-react/adapter-test` — adapter 계약 테스트 helper

## 라이선스

MIT
