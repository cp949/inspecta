# Value Adapter 사양

이 문서는 살아있는 기술 참조 문서다 — 구현이 바뀌면 이 문서도 함께 갱신한다. 이 계약을 두기로 한 결정과 근거는 [ADR-002](../decisions/ADR-002-value-adapter-contract.md)에 있다. 정확한 타입은 항상 `packages/inspecta-react/src/valueAdapters/types.ts`가 최종 근거이며, 아래 코드는 그 구조를 보여주기 위한 참고용이다.

## 범위

value adapter 모듈은 다음을 다룬다.

- scalar root를 포함한 JSON scalar/object/array 값
- 흔한 동기 JavaScript 값을 위한 built-in adapter
- consumer가 우선순위를 갖는 instance-scoped custom adapter
- 렌더링·선택·복사·편집이 공유하는 semantic presentation
- accessor를 호출하지 않는 lazy child 열거
- snapshot-local Document Path와 순환·공유 Reference
- strict JSON과 결정적(deterministic) readable 복사 포맷
- 명시적으로 지원되는 scalar 값에 한한 동기·무손실 편집
- adapter 진단(diagnostic)과 adapter contract-test helper

검색, 전체 키보드 트리 상호작용, 비동기 편집 lifecycle, virtualization, diff 모드는 이 모듈의 범위 밖이며 각각 별도 사양([async-change-transaction](./async-change-transaction.md), [visible-tree-virtualization](./visible-tree-virtualization.md))이 다룬다.

값 판단은 전부 in-process다. adapter seam에는 네트워크나 I/O가 없다. 이 seam은 두 adapter 계열이 실제로 채운다 — 한 viewer instance에 전달되는 consumer adapter, package가 제공하는 built-in adapter. 클립보드 쓰기는 renderer 쪽 side effect로, value-presentation 모듈이 만든 텍스트를 소비할 뿐 adapter seam의 일부가 아니다.

## interface 형태

공개 interface는 trivial한 default 호출과 단계형(staged) adapter builder를 결합한다.

```tsx
<Inspecta value={documentValue} />
```

```ts
const moneyAdapter = valueAdapter('money')
  .when((value): value is Money => value instanceof Money)
  .scalar((money) => ({
    kind: 'money',
    typeLabel: 'Money',
    summary: `${money.currency} ${money.amount}`,
    tone: 'number',
  }))
  .edit({
    format: (money) => money.amount.toString(),
    parse: (input) =>
      /^-?\d+$/.test(input)
        ? { ok: true, value: new Money(BigInt(input), 'KRW') }
        : { ok: false, message: '정수를 입력하세요.' },
  })
  .build();
```

builder는 불투명한 adapter를 만든다. 호출자는 순회, reference, path, 외부 접근성 semantic, 복사 재귀를 직접 구현할 수 없다.

## 공개 타입

```ts
import type { ReactNode } from 'react';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type DocumentPath = readonly DocumentPathSegment[];

export type DocumentPathSegment =
  | { readonly kind: 'property'; readonly key: string; readonly label: string }
  | { readonly kind: 'symbol'; readonly id: string; readonly label: string }
  | { readonly kind: 'index'; readonly index: number; readonly label: string }
  | {
      readonly kind: 'entry';
      readonly adapterId: string;
      readonly id: string;
      readonly label: string;
    };

export type ParentKind = 'scalar' | 'collection' | 'opaque' | 'invalid' | null;

export interface MatchContext {
  readonly path: DocumentPath;
  readonly parentKind: ParentKind;
}

export interface PresentContext extends MatchContext {
  readonly snapshotId: symbol;
}

export interface SemanticPresentation {
  readonly status: 'ready' | 'opaque' | 'invalid';
  readonly shape: 'scalar' | 'collection';
  readonly kind: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly detail?: string;
  readonly tone?:
    | 'neutral'
    | 'string'
    | 'number'
    | 'boolean'
    | 'null'
    | 'muted'
    | 'warning'
    | 'error';
}

export interface ReferencePresentation {
  readonly status: 'reference';
  readonly referenceKind: 'circular' | 'shared';
  readonly target: DocumentPath;
  readonly summary: string;
}

export interface SemanticRendererProps {
  readonly presentation: SemanticPresentation;
  readonly path: DocumentPath;
}

export interface ChildReplacement<Parent> {
  readonly replace: (nextChild: unknown) => Parent;
}

export interface DocumentChild<Parent> {
  readonly segment: DocumentPathSegment;
  readonly value: unknown;
  readonly replacement?: ChildReplacement<Parent>;
}

export interface ChildFactory<Parent> {
  property(
    key: string,
    value: unknown,
    options?: {
      readonly label?: string;
      readonly replace?: (next: unknown) => Parent;
    },
  ): DocumentChild<Parent>;
  symbol(
    key: symbol,
    value: unknown,
    options?: {
      readonly label?: string;
      readonly replace?: (next: unknown) => Parent;
    },
  ): DocumentChild<Parent>;
  index(
    index: number,
    value: unknown,
    options?: {
      readonly label?: string;
      readonly replace?: (next: unknown) => Parent;
    },
  ): DocumentChild<Parent>;
  entry(
    token: unknown,
    label: string,
    value: unknown,
    options?: { readonly replace?: (next: unknown) => Parent },
  ): DocumentChild<Parent>;
}

export type DecodeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

export interface EditCodec<T> {
  readonly format: (value: T) => string;
  readonly parse: (input: string) => DecodeResult<T>;
}

export interface PresentationInput {
  readonly kind: string;
  readonly typeLabel: string;
  readonly summary: string;
  readonly detail?: string;
  readonly tone?: SemanticPresentation['tone'];
}

export interface CollectionPresentationInput extends PresentationInput {
  readonly delimiters?: readonly [open: string, close: string];
}

declare const adapterBrand: unique symbol;

export interface ValueAdapter<T = unknown, Id extends string = string> {
  readonly id: Id;
  readonly [adapterBrand]: T;
}

export interface MatchStage<Id extends string> {
  when<T>(guard: (value: unknown, context: MatchContext) => value is T): ShapeStage<Id, T>;
  forClass<T>(ctor: abstract new (...args: any[]) => T): ShapeStage<Id, T>;
}

export interface ShapeStage<Id extends string, T> {
  scalar(
    present: (value: T, context: PresentContext) => PresentationInput,
  ): ScalarAdapterBuilder<Id, T>;
  collection(
    present: (value: T, context: PresentContext) => CollectionPresentationInput,
    children: (value: T, child: ChildFactory<T>) => Iterable<DocumentChild<T>>,
  ): CollectionAdapterBuilder<Id, T>;
  opaque(
    present: (value: T, context: PresentContext) => PresentationInput,
  ): TerminalAdapterBuilder<Id, T>;
}

export interface TerminalAdapterBuilder<Id extends string, T> {
  strictJson(project: (value: T) => JsonValue): TerminalAdapterBuilder<Id, T>;
  hideRawSelection(): TerminalAdapterBuilder<Id, T>;
  renderer(render: (props: SemanticRendererProps) => ReactNode): TerminalAdapterBuilder<Id, T>;
  build(): ValueAdapter<T, Id>;
}

export interface ScalarAdapterBuilder<Id extends string, T> extends TerminalAdapterBuilder<Id, T> {
  strictJson(project: (value: T) => JsonValue): ScalarAdapterBuilder<Id, T>;
  hideRawSelection(): ScalarAdapterBuilder<Id, T>;
  renderer(render: (props: SemanticRendererProps) => ReactNode): ScalarAdapterBuilder<Id, T>;
  edit(codec: EditCodec<T>): ScalarAdapterBuilder<Id, T>;
}

export interface CollectionAdapterBuilder<Id extends string, T> extends TerminalAdapterBuilder<
  Id,
  T
> {
  strictJson(project: (value: T) => JsonValue): CollectionAdapterBuilder<Id, T>;
  hideRawSelection(): CollectionAdapterBuilder<Id, T>;
  renderer(render: (props: SemanticRendererProps) => ReactNode): CollectionAdapterBuilder<Id, T>;
}

export function valueAdapter<const Id extends string>(id: Id): MatchStage<Id>;
```

`ValueAdapter`는 package 밖에서 불투명하다. 단계형 builder는 collection 레벨 edit codec을 막고, shape를 반드시 요구하며, 좁혀진 값 타입을 유지한다.

## resolution과 safety invariant

1. 루트 Document Path는 `[]`다. 루트 표시 이름은 presentation 전용이다.
2. consumer adapter ID는 viewer마다 비어있지 않고 고유해야 하며 예약된 `inspecta.` prefix를 쓸 수 없다. 설정 위반은 순회 전에 실패한다.
3. resolution 순서는 선언 순서의 consumer adapter → built-in adapter → Opaque Value fallback이다. 첫 매치가 이긴다.
4. match 함수는 동기·순수해야 한다. consumer match가 throw하거나 Promise-like 값을 반환하면 그 occurrence에서 fail-closed 처리한다. built-in adapter로 넘어가지 않는다 — 그렇게 하면 redaction 대상 값이 노출될 수 있기 때문이다.
5. 한 번 선택된 adapter는 presentation·child·copy·edit·renderer 실패 이후에도 다른 adapter로 교체되지 않는다.
6. 선택된 adapter의 실패는 그 occurrence를 Opaque Value로 만들고 진단을 1건 발생시킨다. 인식됐지만 읽을 수 없는 built-in 값은 Invalid Value가 된다.
7. consumer adapter는 값, Document Path, parent kind만 받는다. 순회·reference·테마·클립보드·focus 제어는 받지 않는다.
8. custom renderer는 semantic 필드와 Document Path만 받고 raw Document Value는 받지 않는다. 바깥 tree item, focus target, label, action control은 core가 소유한다.
9. child 열거는 lazy다. core는 확장, readable 복사, 그 외 명시적 순회가 필요할 때만 호출한다.
10. 형제 Document Path segment는 고유해야 한다. 중복되면 그 collection occurrence가 무효화된다.
11. plain object는 own enumerable string/symbol data property만 노출한다. accessor와 non-enumerable property는 호출·표시하지 않는다. Proxy trap은 격리해서 처리한다.
12. core는 entry ID를 `(snapshot, adapter ID, owner identity, token identity)`로 만든다. 표시 label은 identity에 관여하지 않는다.

## snapshot과 reference 규칙

- `value` identity와 `adapters` 배열 identity가 하나의 presentation snapshot을 정의한다.
- 둘 중 하나라도 identity가 바뀌면 presentation 캐시, entry ID, reference index를 버린다.
- `value` reference가 그대로인 상태에서의 mutation은 이 계약 밖이다.
- reference 가능한 object/function identity는 snapshot-local `WeakMap`에 lazy하게 색인된다.
- 처음 실제로 방문한 Document Path가 그 identity의 target이 되고 해당 snapshot 동안 고정된다.
- 조상을 가리키는 path는 circular, 이미 방문한 다른 path를 가리키면 shared다.
- Reference를 선택하면 target의 조상을 펼치고 focus를 target으로 옮긴다.
- raw selection이 꺼진 redaction occurrence는 Reference를 통해 다른 occurrence를 드러내지 않는다.

## built-in adapter

built-in resolution은 모든 consumer adapter 이후에 일어난다.

| 값                                                | shape      | 기본 표시            | children                | 편집                     | strict JSON                     |
| ------------------------------------------------- | ---------- | -------------------- | ----------------------- | ------------------------ | ------------------------------- |
| `null`, boolean, string, finite number            | scalar     | 결정적 리터럴        | 없음                    | 가능                     | 가능                            |
| Array                                             | collection | 길이                 | index                   | descendant 편집          | 모든 descendant가 만족하면 가능 |
| plain Object                                      | collection | property 개수        | 안전한 data property    | descendant 편집          | 모든 descendant가 만족하면 가능 |
| `undefined`, `NaN`, `±Infinity`, Symbol           | scalar     | 태그된 리터럴        | 없음                    | 불가                     | 불가                            |
| `BigInt`                                          | scalar     | 10진수 + `n`         | 없음                    | 가능                     | 불가                            |
| valid Date                                        | scalar     | ISO 문자열           | 선택적 detail           | 가능                     | 불가                            |
| RegExp                                            | scalar     | source와 flag        | 없음                    | 가능                     | 불가                            |
| Function                                          | scalar     | 이름과 매개변수 요약 | opt-in 확장 source      | 불가                     | 불가                            |
| Map                                               | collection | size                 | key label 포함 entry 값 | collection mutation 불가 | 불가                            |
| Set                                               | collection | size                 | entry 값                | collection mutation 불가 | 불가                            |
| Error                                             | scalar     | 이름과 메시지        | opt-in stack detail     | 불가                     | 불가                            |
| URL                                               | scalar     | 직렬화된 URL         | 없음                    | 불가                     | 불가                            |
| ArrayBuffer, DataView, typed array                | collection | 타입과 byte 길이     | 숫자 값                 | 불가                     | 불가                            |
| Promise, WeakMap, WeakSet, DOM node, 미지원 class | opaque     | 생성자와 안전한 요약 | 없음                    | 불가                     | 불가                            |

Invalid Date, detached binary storage 등 인식은 되지만 읽을 수 없는 값은 Invalid Value presentation과 진단을 내고 복사·편집 기능을 갖지 않는다.

## 복사

- `strict-json`은 선택된 하위 트리 전체가 JSON semantic을 보존할 때만 성공한다. 쓰기 전에 core를 거쳐 lazy child를 순회한다.
- `BigInt`, 특수 숫자, `undefined`, Symbol, Map, Set, binary 값, Reference는 자동 변환하지 않는다.
- consumer adapter의 명시적 `strictJson()`은 의도된 투영이며, 의도된 redaction 투영도 포함한다.
- 실패 시 클립보드에 아무것도 쓰지 않고 실패 사유와 readable 대안을 반환한다.
- `readable`은 결정적이고 로케일에 무관하며 type tag와 Reference의 Document Path target을 포함한다.
- Function body, Error stack, 확장 detail은 명시적으로 요청하지 않으면 제외된다.
- child 재귀는 항상 core로 돌아온다. adapter는 Reference나 redaction 처리를 우회할 수 없다.

## 편집

- 편집은 `onChange`가 존재하고, 선택된 scalar adapter에 edit codec이 있고, 모든 조상 child가 replacement 함수를 가질 때만 가능하다.
- built-in edit codec은 JSON scalar, `BigInt`, valid Date, RegExp에 존재한다.
- 기존 insert/remove 동작은 built-in JSON Object/Array 값에서 계속 가능하며 동일한 `onChange` interface로 나간다.
- Function, Error, binary 값, Map, Set, custom collection, Opaque Value, Invalid Value는 기본적으로 collection 레벨에서 read-only다.
- parse 실패는 editor 내부에 남고 `onChange`를 호출하지 않는다.
- parse 성공 시 루트를 불변으로 재구성하고 `ChangeEvent`를 1건 발생시킨다.
- `false` 반환은 local commit을 거부한다. Promise-like 콜백 결과는 지원하지 않으며 진단과 함께 거부된다.
- pending 상태, 취소, remote 실패 이후 rollback, persistence는 [async-change-transaction](./async-change-transaction.md)이 다룬다.

## 오류 처리

- 중복되거나 예약된 adapter ID는 인스턴스 설정 오류로 순회 전에 실패한다.
- consumer match 실패는 redaction 유출을 막기 위해 fail-closed로 처리한다.
- presentation·child·copy·edit·custom renderer 예외는 그 occurrence에만 영향을 준다.
- 진단은 `(snapshot, path, adapter, phase, code)` 기준으로 중복 제거되고 렌더 이후 전달된다.
- 진단 콜백이 throw해도 viewer는 계속 사용 가능하며 콜백 실패는 `console.error`로 보고한다.
- 복사 실패는 예외가 아니라 결과값이다.
- 편집 parse 실패도 예외가 아니라 결과값이다.

## module 책임

대표 파일이며 전체 목록은 아니다.

- `valueAdapters/types.ts`: 공개 path·presentation·event·진단·adapter 타입
- `valueAdapters/builder.ts`: 단계형 builder와 adapter 컴파일
- `valueAdapters/builtins.ts`: built-in adapter 등록 순서
- `valueAdapters/snapshot.ts`: adapter resolution, presentation 캐시, entry ID, lazy reference index
- `valueAdapters/traversal.ts`: 안전한 child 열거와 불변 조상 replacement
- `valueAdapters/edit.ts`: 편집 제안(replace/insert/remove) 생성과 편집 경로 해석
- `valueAdapters/copy.ts`: strict JSON 검증과 readable 인코딩
- `valueAdapters/contractTest.ts`: consumer adapter contract 검증
- `components/DocumentNode.tsx`: semantic presentation 렌더링과 scalar/collection 분기
- `components/DocumentValueEditor.tsx`: codec 기반 scalar 편집
- `components/CopyToClipboard.tsx`: 클립보드 side effect와 포맷 선택
