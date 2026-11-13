# 비동기 Change Transaction 사양

이 문서는 살아있는 기술 참조 문서다 — 구현이 바뀌면 이 문서도 함께 갱신한다. 이 계약을 두기로 한 결정과 근거는 [ADR-003](../decisions/ADR-003-async-change-transaction-contract.md)에 있다. 정확한 타입은 항상 `packages/inspecta-react/src/types.ts`가 최종 근거이며, 아래 코드는 그 구조를 보여주기 위한 참고용이다.

## 범위

이 사양은 다음을 다룬다.

- 하나의 공개 interface를 통한 동기·비동기 `onChange` 결정
- viewer 전체에서 동시에 하나만 허용되는 in-flight mutation
- 현재 controlled `value` 위에 얹히는 pessimistic pending UI
- `AbortSignal` 전달과 local 취소
- generation 기반의 late-result 격리
- controlled-value·adapter·capability·unmount에 의한 supersession
- replace/insert/remove 각각의 path-local pending·실패 표시
- 거부·예기치 못한 실패 이후의 draft 보존
- settlement 동안의 키보드·focus·접근성 동작

자동 재시도, timeout, offline persistence, undo, server 보정, path-parallel mutation, rebasing, merging, mutation queue, package 소유 HTTP/storage/protocol adapter, remote side effect의 보장된 취소, server idempotency key나 공개 transaction 식별자, 내부 optimistic document나 uncontrolled mode는 이 사양의 범위 밖이다.

transaction 조율은 in-process지만 persistence는 원격이거나 완전히 외부일 수 있다. 그래서 `onChange` seam에 port를 두고 consumer 함수를 그 adapter로 주입한다. 이 seam은 실제로 두 계열이 채운다 — 자기 상태와 I/O를 갖는 production persistence adapter, 결정적으로 accept/reject/fail/abort를 관찰할 수 있는 test용 deferred in-memory adapter. package는 transport 구현을 제공하지 않고 seam 이쪽의 transaction lifecycle만 소유한다.

`onChange`는 [value-adapter 사양](./value-adapter.md)이 정의한 value adapter의 동기 판단(match/presentation/child/renderer/copy/codec)에는 영향을 주지 않는다.

## 용어

- **change proposal**: 동기적으로 만들어지는 immutable `ChangeEvent`. `previousRoot`와 `nextRoot`를 포함한다.
- **change transaction**: 하나의 proposal과 그 pending·취소·settlement·stale-result·error·focus lifecycle.
- **persistence adapter**: 비동기 seam에 있는 consumer 제공 `onChange` 함수.
- **accepted**: adapter가 검증과 persistence 작업이 성공했다고 보고한 상태. accept 자체는 viewer의 `value`를 바꾸지 않는다.
- **rejected**: `false` 또는 구조화된 rejected decision으로 표현되는 예상된 비즈니스 거부.
- **failed**: 예기치 못한 throw, rejected Promise, 비정상 thenable, 형식에 맞지 않는 결과.
- **cancelled**: viewer가 local transaction을 포기하고 signal을 abort한 상태.
- **superseded**: 더 새로운 외부 권위가 pending transaction을 무의미하게 만든 상태.
- **rollback**: local draft·pending·error·focus 상태의 복원. viewer가 canonical document를 소유하지 않으므로 문서 자체를 되돌린다는 뜻은 아니다.

## 공개 interface

```ts
export type ChangeDecision =
  | void
  | false
  | { readonly status: 'accepted' }
  | {
      readonly status: 'rejected';
      readonly message?: string;
    };

export interface ChangeTransactionContext {
  readonly signal: AbortSignal;
}

export type ChangeHandler<Root> = (
  event: ChangeEvent<Root>,
  context: ChangeTransactionContext,
) => ChangeDecision | PromiseLike<ChangeDecision>;

export interface InspectaProps<Root = unknown> {
  readonly value: Root;
  readonly onChange?: ChangeHandler<Root>;
  // adapters, copy, selection, 진단, appearance 관련 prop은 그대로 유지된다.
}
```

기존의 유효한 1-argument 동기 함수는 계속 그대로 assignable하다. `void`와 `false`의 의미도 그대로다. 구조화된 decision은 단순 controlled-state 케이스에 강제하지 않으면서 비동기 성공과 예상된 거부를 명시적으로 표현한다.

유효한 반환은 다음뿐이다.

| 결과                                                                 | 의미                                                       |
| -------------------------------------------------------------------- | ---------------------------------------------------------- |
| `undefined`                                                          | accepted                                                   |
| `false`                                                              | `validationMessage`로 rejected                             |
| `{ status: "accepted" }`                                             | accepted                                                   |
| `{ status: "rejected", message? }`                                   | 안전한 consumer 메시지 또는 `validationMessage`로 rejected |
| 유효한 결과의 fulfilled Promise-like                                 | pending 이후 해당 decision                                 |
| throw, rejected Promise-like, throw하는 `then` 접근, 그 외 모든 결과 | fail-closed                                                |

`true`, 임의 객체 등 과거라면 타입 오류였을 런타임 결과는 우연히 accept되는 대신 명시적으로 실패 처리된다.

## controlled document 계약

`value`가 유일한 canonical document다. transaction 모듈은 metadata와 form draft만 저장하고 speculative root는 저장하지 않는다.

persistence adapter는 다음 순서를 따라야 한다.

1. immutable proposal과 `AbortSignal`을 받는다.
2. 검증과 persistence를 수행한다.
3. controlled state를 publish하기 전에 `signal.aborted`가 여전히 false인지 확인한다.
4. consumer의 state owner를 통해 accepted root를 publish한다.
5. accepted decision을 반환하거나 그 decision으로 fulfill한다.

```tsx
<Inspecta
  value={value}
  onChange={async (event, { signal }) => {
    await saveDocument(event.nextRoot, { signal });
    if (signal.aborted) return false;
    setValue(event.nextRoot);
    return { status: 'accepted' };
  }}
/>
```

adapter는 optimistic root를 먼저 publish하고 나중에 reject해서는 안 된다. 그렇게 하면 외부에 이미 publish된 `value`가 authoritative로 남고 viewer는 이를 되돌릴 수 없다. server-canonical 데이터가 필요한 adapter는 그 데이터를 다음 controlled `value`로 publish할 수 있으며, 이 외부 교체는 proposal identity를 supersede하고 이후의 settlement는 무시된다.

accept는 pending UI를 끝내지만 일치하는 `value` echo를 무한정 기다리지 않는다. adapter가 새 `value`를 publish하지 않고 accept만 하면 이전 문서가 계속 보인다. `value` identity가 그대로인 상태의 mutation은 이 계약 밖이다.

## transaction 상태 머신

```text
idle
  -> pending
  -> accepted | cancelled | superseded -> idle
  -> rejected | failed
  -> pending | idle
```

`pending`, `rejected`, `failed`는 지속적으로 관찰 가능한 상태다. accepted, cancelled, superseded는 UI 전환을 수행하고 `idle`로 돌아가는 terminal 결과다. rejected나 failed 상태는 재시도 시 `pending`으로, dismiss·명시적 취소·다른 mutation 제출로 대체·외부 snapshot/capability 변경으로 무효화될 때 `idle`로 돌아간다.

모든 제출은 다음을 함께 기록한다.

- 내부적으로 단조 증가하는 generation
- 성공한 `ChangeProposal`과 origin `DocumentPath`
- `previousRoot`와 `nextRoot` identity
- 제출 시점의 snapshot/adapters identity
- 제출 시점의 change-capability 상태
- 제출 시점에 선택된 `onChange` 함수
- 하나의 `AbortController`

settle 콜백은 자신의 generation이 여전히 pending slot을 소유할 때만 상태를 바꿀 수 있다. 이 확인은 모든 상태 갱신과 모든 focus 요청 전에 이루어진다. 취소되거나 superseded된 generation의 늦은 콜백은 눈에 보이는 효과나 unhandled rejection 없이 소비된다.

## 동시성

한 viewer당 동시에 하나의 in-flight mutation만 허용한다.

- 동기적으로 성공하는 decision은 같은 제출 turn 안에서 spinner 없이 pending에 들어갔다 나올 수 있다.
- 비동기 decision이 pending인 동안 모든 replace/insert/remove control은 비활성화된다.
- 복사, 선택, 확장, 이동, 검색은 계속 사용할 수 있다.
- 반복된 클릭, Enter, Ctrl+Enter, Cmd+Enter 제출은 adapter를 다시 호출하지 않는다.
- 어떤 작업도 큐에 쌓이지 않는다 — 호출자는 현재 transaction이 끝난 뒤 재시도해야 한다.

전역 single-flight는 의도된 설계다. 모든 proposal은 하나의 snapshot에서 만든 완전한 `nextRoot`를 담고 있어서, path-parallel accept를 허용하려면 이 계약 범위 밖의 충돌 감지·rebase·순서 규칙이 필요하다.

## 취소와 supersession

다음 상황에서 viewer는 pending transaction을 abort하고 local하게 포기한다.

- 사용자가 pending 작업의 취소 control을 누른다.
- viewer가 unmount된다.
- `onChange`가 사라진다.
- snapshot의 adapters identity가 바뀐다.
- `value`가 proposal의 `previousRoot`나 예상된 `nextRoot`가 아닌 다른 identity로 바뀐다.

`onChange` 함수 identity만 바뀌는 것은 transaction을 취소하지 않는다. React consumer가 인라인 콜백을 매번 새로 만드는 것은 흔한 패턴이며, transaction은 제출 시점에 캡처한 함수로 계속 진행된다.

`Object.is(value, nextRoot)`인 갱신은 예상된 controlled echo이며, adapter가 settle하는 동안 generation을 무효화하지 않는다. 그 외의 root identity는 authoritative한 외부 교체이며 transaction을 supersede한다.

취소는 다음을 의미한다.

- `AbortController.abort()`를 정확히 한 번 호출한다.
- viewer 전체의 mutation lock을 즉시 해제한다.
- 사용자가 직접 취소한 경우 origin draft를 닫는다.
- 그 generation의 이후 모든 결과를 무시한다.
- 원격 작업이 취소된다고 주장하지 않는다.

adapter가 signal을 무시하고 나중에 controlled state를 publish하면 그 외부 상태가 그대로 이긴다. viewer는 자신의 seam 밖에서 일어난 side effect를 막을 수 없다.

자동 timeout은 없다. settle하지 않는 adapter는 명시적 취소, supersession, unmount 전까지 계속 pending 상태로 남는다.

## proposal 실패

value adapter의 format/parse는 계속 동기다. parse 실패는 열린 편집 form 안에 머물고 transaction을 시작하지 않는다.

`READ_ONLY`, `INVALID_INPUT`, `UNWRITABLE_ANCESTOR`, `STALE_SNAPSHOT` proposal 실패도 `onChange`를 호출하지 않는다. replace/insert form은 draft를 보존하고 origin form에 proposal 메시지를 표시한다. remove와 즉시 실행되는 array-insert 실패는 origin node에 메시지를 표시한다.

## pending·실패 UI

transaction 모듈은 하나의 path-local observable 상태를 소유하고, `DocumentNode`는 그 origin에서만 이를 렌더링한다.

pending 동안:

- origin 편집/object-add input은 mount된 채로 read-only가 된다.
- 그 submit 버튼은 비활성화되고 saving으로 표시된다.
- 취소 control은 계속 조작할 수 있다.
- delete와 즉시 실행되는 array-insert는 origin node에 pending 상태를 표시한다.
- 다른 모든 mutation control은 계속 렌더링되지만 비활성화되어 action toolbar 모양이 바뀌지 않는다.
- tree는 `aria-busy="true"`를 갖고 origin은 polite status message를 노출한다.

거부·실패 시:

- 편집/object-add draft는 그대로 남고 다시 편집 가능해진다.
- focus는 보존된 input으로 돌아간다.
- delete와 즉시 실행되는 array-insert는 origin tree item이나 action control에 focus를 유지한다.
- 안전한 구조화된 rejection 메시지가 있으면 그것을, 없으면 `validationMessage`를 표시한다.
- path-local 메시지는 alert semantic과 명시적 dismiss control을 갖는다.
- viewer 어디서든 새 mutation 제출이 시작되면 그 전의 settled error는 시작 전에 지워진다.

accept 시:

- origin form이 닫힌다.
- 소유 tree item이 아직 존재하면 focus가 그리로 돌아간다.
- remove는 항목이 사라졌을 때 기존 tree-interaction fallback을 쓴다.
- 그 origin의 transaction error가 지워진다.

사용자 취소 시:

- form이 닫히고 draft를 버린다(기존 명시적 취소 동작과 동일).
- validation error는 표시하지 않는다.
- focus 복구는 동기 취소와 같은 규칙을 따른다.

외부 snapshot 교체는 기존 규칙을 그대로 따른다 — stale한 열린 form과 그 transaction 메시지는 버려지고, 다른 active control의 focus는 뺏지 않는다.

## 오류 처리

예상된 거부는 예외가 아니라 데이터다. 구조화된 rejected 메시지는 표시해도 안전하다고 간주한다. 예외 메시지와 Promise rejection 사유는 직접 렌더링하지 않는다.

예기치 못한 실패는 다음과 같이 처리한다.

- 동기 throw를 catch한다.
- Promise-like 결과(throw하는 `then` 접근 포함)를 안전하게 검사·흡수한다.
- unhandled rejection이 새지 않도록 거부된 결과를 소비한다.
- 원인을 `console.error`로 보고한다.
- origin path에 `validationMessage`를 표시한다.
- 수동 재시도를 위해 draft를 보존한다.

transaction 실패는 `onAdapterDiagnostic`을 쓰지 않는다 — 그 interface는 value adapter phase를 설명하며, consumer persistence 실패를 `edit-parse` 실패로 잘못 표기해서는 안 된다. 새 공개 진단 콜백도 두지 않는다 — persistence adapter가 이미 자기 도메인 로깅을 소유하고, 예기치 못한 uncaught 실패는 package의 `console.error` 처리를 그대로 따른다.

취소와 supersession은 오류가 아니며 alert를 띄우지 않는다.

## module 책임

대표 파일이며 전체 목록은 아니다.

- `changeTransactions/`: decision 정규화, 비동기 흡수, generation 소유권, `AbortController` lifecycle, single-flight 상태, 취소, terminal 결과
- `types.ts`: 공개 `ChangeDecision`, `ChangeTransactionContext`, `ChangeHandler` 타입
- `context/JsonViewProviders.tsx`: 현재 adapter/snapshot identity를 주입하고 transaction 모듈 interface를 document tree에 노출
- `components/DocumentNode.tsx`: 편집/add draft를 유지하고 origin별 pending/error control을 렌더링
- `Inspecta.tsx`: 현재 controlled identity, root busy semantic, unmount cleanup 제공
- `interaction/treeInteractionModel.ts`: focus fallback 소유를 유지하며, transaction 코드는 DOM focus를 직접 조작하지 않고 이 interface를 통해 결과를 요청한다
