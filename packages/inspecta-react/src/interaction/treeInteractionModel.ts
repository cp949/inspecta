import type { ItemId } from '../visibleTree/types.js';

/**
 * Tree interaction model — React/DOM을 알지 못하는 순수 TypeScript 상태 머신.
 *
 * JsonViewer/DocumentNode가 렌더링하는 트리 항목들의 identity, parent/child 관계,
 * "현재 등록된" 항목만으로 결정되는 visible order, 정확히 하나의 active item,
 * 키보드 이동(Up/Down/Home/End), 순환 type-ahead를 관리한다.
 *
 * 이 모듈은 React/DOM 관련 타입을 일절 import하지 않는다. 호출자(implementation 작업 C의
 * React adapter가 될 예정)는 opaque한 문자열 id(`rawId`)와 `kind` 구분자만 넘겨준다.
 * `DocumentPath` <-> id 변환은 이 모듈의 책임이 아니다.
 *
 * expand/collapse 상태(collection/synthetic array-group의 펼침 여부)도 이 model이
 * 유일한 source다(implementation의 비범위였던 "expansion source 이전"을 follow-up implementation가 수행함).
 * 호출자(React adapter)는 평상시 collection이 접히면 자식을 mount하지 않아 lazy
 * enumeration을 유지한다. 단, pending form/origin 보존처럼 이미 mount된 자식을 잠시
 * 숨겨야 하는 lifecycle에서는 등록 상태를 유지할 수 있다. model은 이 경우 접힌 조상
 * 아래의 등록 item을 visible order에서 제외해 DOM mount와 keyboard visibility를 분리한다.
 */

export interface RegisterItemInput extends ItemId {
  /** 부모 item의 identity. 최상위(root) item은 `null`. */
  readonly parent: ItemId | null;
  /**
   * 같은 parent를 공유하는 형제들 사이의 순서.
   * React effect 실행 순서는 형제 간 정렬을 보장하지 않으므로, 호출자가 명시적으로 전달한다.
   */
  readonly siblingIndex: number;
  /** type-ahead 매칭에 쓰이는 표시 라벨(정규화 전 원문). */
  readonly label: string;
}

export type ActiveChangeListener = (isActive: boolean) => void;
export type ExpansionChangeListener = (isExpanded: boolean) => void;
export type VisibilityChangeListener = () => void;
export type Unsubscribe = () => void;

export interface SetExpandedOptions {
  /**
   * true(기본값)면 사용자/키보드가 명시적으로 선택한 값으로 기록되어(toggle 클릭,
   * ArrowRight/Left, collection Enter, reference 강제 펼침 등), 이후 "입력 변경에 따른
   * 재계산"에서 계산된 기본값보다 우선한다({@link TreeInteractionModel.getExplicitExpansion}).
   * false는 호출자가 "입력 변경 재계산" 결과를 live 값에만 반영하고 싶을 때 쓴다 —
   * explicit 기록은 건드리지 않는다.
   */
  readonly explicit?: boolean;
}

export interface TreeInteractionModel {
  /**
   * item을 등록한다. 이미 등록된 (kind, rawId) 조합이면 parent/siblingIndex/label을 갱신한다.
   *
   * @returns 이 호출이 "직전 unregister로 active에서 밀려났던 이 item의 active 상태를
   * 복구"했으면 `true`(PIT-004 재발 방지 — `docs/pitfalls/PIT-004-...md` 참고), 그 외
   * (평범한 신규 등록/필드 갱신)는 `false`. 호출자(React adapter)는 `true`일 때만 실제
   * DOM focus도 이 item으로 되돌려야 한다 — model 자신은 DOM을 몰라 active 상태만
   * 복구할 뿐 focus는 옮기지 않는다.
   */
  register(input: RegisterItemInput): boolean;
  /**
   * item 등록을 해제한다. 해제된 item이 active item이었다면, 조상 체인을 따라 올라가며
   * 아직 등록된 가장 가까운 조상으로 active를 복구한다. 등록된 조상이 전혀 없으면
   * 남아있는 항목 중 visible order상 첫 항목(root)으로, 그마저도 없으면 active 없음(`null`)으로 만든다.
   *
   * 주의(메모리): unregister는 내부 저장소에서 item을 완전히 삭제하지 않는 soft-delete다.
   * 조상 체인 복구(위 문단)에 필요한 parent 연결 정보를 보존하기 위해 `registered` 플래그만
   * 내리고 노드 자체는 유지한다. 따라서 register/unregister를 반복하는 장기 세션에서는, 정리를
   * 하지 않으면 내부 저장소가 "현재 visible한 개수"가 아니라 "그 세션에서 한 번이라도 등록된
   * 적이 있는 전체 id 개수"에 비례해 계속 쌓인다. 실제로 메모리를 회수하려면 호출자가
   * {@link TreeInteractionModel.pruneUnregistered}를 명시적으로 호출해야 한다 — model은
   * 스스로 타이머나 GC 정책을 갖지 않으므로 이 호출을 자동으로 하지 않는다.
   */
  unregister(item: ItemId): void;

  /**
   * `item`부터 시작해 조상 체인을 따라 올라가며, "unregister된 상태이고 등록된(registered)
   * 자손이 하나도 없는" 노드만 내부 저장소에서 완전히 제거한다(연결된 subscription도 함께 정리).
   * 등록된 상태인 노드나, 등록된 자손이 하나라도 남아있는 노드를 만나면 그 즉시 멈추고 더 이상
   * 올라가지 않는다 — 즉 조상 체인 복구에 필요한 정보를 아직 필요로 하는 노드는 절대 지우지 않는다.
   *
   * model은 이 API를 스스로 호출하지 않는다. 언제 정리할지는 호출자(예: React adapter의
   * unmount effect)가 결정한다 — 완전한 GC 정책(예: 자동 주기적 정리)은 이 model의 책임이 아니다.
   *
   * @returns 실제로 제거된 item 수(제거 대상이 없으면 0).
   */
  pruneUnregistered(item: ItemId): number;

  /** 현재 active item. 등록된 항목이 하나도 없으면 `null`. */
  getActiveItem(): ItemId | null;
  /** 주어진 item이 현재 active인지 확인한다. */
  isActiveItem(item: ItemId): boolean;
  /** active item을 명시적으로 지정한다. 등록되지 않은 item이면 아무 일도 하지 않고 `false`를 반환한다. */
  setActiveItem(item: ItemId): boolean;

  /** 현재 visible DFS 순서에서 다음 item으로 active를 옮긴다. 마지막 item이면 그대로 유지한다(clamp). */
  moveDown(): ItemId | null;
  /** 현재 visible DFS 순서에서 이전 item으로 active를 옮긴다. 첫 item이면 그대로 유지한다(clamp). */
  moveUp(): ItemId | null;
  /** 첫 item(visible DFS 순서상 root)으로 active를 옮긴다. */
  moveHome(): ItemId | null;
  /** 마지막 item(visible DFS 순서상 마지막)으로 active를 옮긴다. */
  moveEnd(): ItemId | null;

  /**
   * type-ahead 문자 하나를 내부 buffer에 누적하고, 정규화된 label이 정규화된 buffer로
   * prefix 매칭되는 다음 후보(현재 active item 다음부터 순환, 끝에 닿으면 처음으로 wrap)로 active를 옮긴다.
   * 후보가 하나도 없으면 active를 바꾸지 않는다.
   *
   * buffer는 model이 스스로 타이머로 리셋하지 않는다(모델은 DOM/타이머를 모른다) —
   * 호출자가 필요할 때 {@link resetTypeAheadBuffer}를 호출해야 한다. 리셋 없이 같은 문자를
   * 반복 입력하면(예: 'a','a','a') "동일 문자 반복"으로 인식되어 매번 단일 문자 패턴으로 취급되고,
   * 표준 `<select>` type-ahead처럼 다음 후보로 순환한다.
   */
  typeAhead(char: string): ItemId | null;
  /** 누적된 type-ahead buffer를 비운다. */
  resetTypeAheadBuffer(): void;

  /** 현재 등록됐고 접힌 조상 아래 있지 않은 항목들의 DFS(pre-order) 순서. */
  getVisibleOrder(): readonly ItemId[];
  /** mounted 여부와 별개로, 등록된 item이 접힌 조상 아래 가려지지 않았는지 확인한다. */
  isItemVisible(item: ItemId): boolean;
  /** 등록/해제/실제 펼침 전이로 visible ownership이 바뀔 때 쓰는 viewer 단위 구독. */
  subscribeVisibility(listener: VisibilityChangeListener): Unsubscribe;
  /** useSyncExternalStore가 읽는 안정적인 visibility revision. */
  getVisibilityRevision(): number;

  /**
   * item-scoped 구독. listener는 해당 item의 active 여부가 실제로 바뀔 때만 호출된다.
   * 전체 tree를 재계산하거나 관련 없는 item까지 통지하지 않는다. 반환값은 구독 해제 함수.
   */
  subscribeItem(item: ItemId, listener: ActiveChangeListener): Unsubscribe;

  /**
   * item의 현재 펼침 상태(live value)를 읽는다. 렌더와 키보드 탐색(Right로 첫 자식 이동
   * 여부 판단 등)이 참조하는 "현재" 값이다. 한 번도 {@link setExpanded}가 호출된 적
   * 없으면 `undefined`.
   */
  getExpanded(item: ItemId): boolean | undefined;

  /**
   * item에 대해 사용자/키보드가 "명시적으로" 선택한 펼침 상태만 읽는다(toggle 클릭,
   * ArrowRight/Left, collection Enter, reference 강제 펼침 등 — `setExpanded`가
   * `{ explicit: false }` 없이 호출된 경우). "입력 변경에 따른 재계산"으로만 반영된
   * 값은 여기 포함되지 않는다. 한 번도 명시적으로 설정된 적 없으면 `undefined`.
   */
  getExplicitExpansion(item: ItemId): boolean | undefined;

  /**
   * item의 펼침 상태(live value)를 갱신한다. 실제로 값이 바뀐 경우에만 구독자에게
   * 통지한다. `options.explicit`(기본 true)이 true면 {@link getExplicitExpansion}이
   * 돌려주는 값도 함께 갱신한다.
   */
  setExpanded(item: ItemId, expanded: boolean, options?: SetExpandedOptions): void;

  /**
   * item-scoped 펼침 상태 구독. listener는 live 값이 실제로 바뀔 때만 호출된다.
   * 반환값은 구독 해제 함수.
   */
  subscribeExpansion(item: ItemId, listener: ExpansionChangeListener): Unsubscribe;

  /**
   * item의 parent identity. 직계 parent가 unregister된 상태(soft-delete)이면 조상
   * 체인을 계속 따라 올라가 가장 가까운 등록된 조상을 반환한다. 등록된 조상이 전혀
   * 없거나 item 자신이 root/미등록이면 `null`.
   */
  getParent(item: ItemId): ItemId | null;

  /**
   * item의 현재 등록된 자식 중 형제 순서가 가장 앞선 것의 identity(Right 키로 펼친
   * collection의 "첫 자식으로 이동"에 쓰인다). 등록된 자식이 하나도 없으면 `null`.
   */
  getFirstChild(item: ItemId): ItemId | null;
}

/** bucket(kind)에 저장되는 내부 노드. unregister되어도 조상 체인 복구를 위해 객체 자체는 유지하고 `registered` 플래그만 내린다. */
interface InternalNode extends ItemId {
  parentRef: ItemId | null;
  siblingIndex: number;
  label: string;
  registered: boolean;
  /** 현재 펼침 상태(live value). 한 번도 setExpanded가 호출된 적 없으면 undefined. */
  expanded: boolean | undefined;
  /** 사용자/키보드가 명시적으로 선택한 펼침 상태만 담는다. getExpanded와 별개로 유지된다. */
  explicitExpanded: boolean | undefined;
}

/** label/buffer를 NFKC 정규화 후 소문자로 변환한다(대소문자 무시 비교용). */
function normalizeForMatch(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

/** buffer가 하나의 문자만 반복해서 이뤄져 있는지 확인한다(연속 동일 문자 입력 감지용). */
function isPureRepeat(buffer: string): boolean {
  if (buffer.length === 0) return false;
  const first = buffer[0]!;
  for (const ch of buffer) {
    if (ch !== first) return false;
  }
  return true;
}

export function createTreeInteractionModel(): TreeInteractionModel {
  // kind별로 별도 Map을 사용해 document/array-group이 같은 rawId를 쓰더라도 절대 충돌하지 않게 한다.
  const documentItems = new Map<string, InternalNode>();
  const arrayGroupItems = new Map<string, InternalNode>();

  let activeNode: InternalNode | null = null;
  let typeAheadBuffer = '';
  const subscriptions = new Map<InternalNode, Set<ActiveChangeListener>>();
  const expansionSubscriptions = new Map<InternalNode, Set<ExpansionChangeListener>>();
  const visibilitySubscriptions = new Set<VisibilityChangeListener>();
  let visibilityRevision = 0;
  /**
   * review 8차 재검토 fix(Critical): `pendingActiveRestoration`의 유효 범위를 좁히는
   * 카운터. `setActiveItem`/`moveDown`/`moveUp`/`moveHome`/`moveEnd`/`typeAhead`(active를
   * 바꿀 수 있는 명시적 이동·선택 연산 — 실제로 activeNode가 바뀌었는지와 무관하게 "이런
   * 연산이 호출됐다"는 사실 자체로 증가한다)와 `setExpanded`(펼침 상태를 실제로 바꿀 때만
   * 증가 — 값이 그대로인 redundant 호출은 셈에 넣지 않는다)가 호출될 때마다 증가한다.
   * `unregister`가 `pendingActiveRestoration`을 기록할 때 "그 시점의" 값을 함께 저장해
   * 두고, `register`는 저장된 값과 현재 값이 여전히 같을 때만(=그 사이 이런 연산이 하나도
   * 없었을 때만) 복구를 허용한다.
   *
   * 7차 재검토 당시의 전제("activeNode가 다른 값으로 바뀌면 비교가 자연히 거짓이 되어
   * 복구 대상에서 제외된다")는 틀렸다 — activeNode는 다른 값으로 갔다가 우연히(또는
   * 사용자가 위/아래로 이동하다가) 다시 `recoveredTo`로 돌아올 수 있다(8차 재검토가
   * model 단위로 반증: unregister(d) → moveDown() → moveUp() → activeNode가 다시
   * `recoveredTo`와 같아진 상태에서 register(d)가 잘못 복구를 발동했다). activeNode
   * 동일성 검사만으로는 "그 사이 아무 일도 없었다"를 보장하지 못하므로 이 epoch을
   * 추가한다.
   */
  let restorationEpoch = 0;
  /**
   * PIT-004 재발 방지(review 7차 재검토, 8차 재검토로 epoch 검증 추가): `unregister`가
   * active item을 다른 곳으로 옮긴 직후의 상태를 기록해 둔다. `displaced`는 밀려난
   * item, `recoveredTo`는 그 결과 `activeNode`가 된 값(조상/root/`null`), `epoch`은
   * 그 시점의 `restorationEpoch`다. `register`가 같은 item을 다시 등록할 때
   * `activeNode`가 그 사이 `recoveredTo`에서 바뀌지 않았고 **동시에** `restorationEpoch`도
   * 그 사이 바뀌지 않았어야만(=위 목록의 명시적 연산이 하나도 없었을 때만) 원래 active를
   * 복구한다 — 두 조건 중 하나만으로는 불충분하다(위 `restorationEpoch` docstring의
   * model 단위 반증 참고).
   *
   * "진짜 unmount가 아닌 제거 후 즉시 재등록"은 형제 재정렬(follow-up implementation가 effect를 identity/
   * field-sync로 분리해 이 트리거 자체를 이미 차단)뿐 아니라, React StrictMode의 dev
   * 이중 mount(setup→cleanup→setup)처럼 model 계층에서는 구분할 수 없는 트리거로도
   * 발생한다 — 이 필드는 트리거를 특정하지 않고 "unregister 직후 곧바로(다른 명시적
   * 연산 없이) 같은 item이 재등록되면 복구한다"는 PIT-004의 일반 권고를 model 자체가
   * 지키게 한다. 슬롯 하나로 충분한 이유: activeNode는 항상 정확히 하나이므로 "지금 막
   * active에서 밀려난 item"도 동시에 최대 하나만 존재한다.
   *
   * (React 어댑터 계층에도 별도 방어선이 있다 — `DocumentNode.tsx`는 이 model이 `true`를
   * 반환해 복구가 일어났다고 알려도, 지금 실제 DOM focus가 여전히 "밀려났던" 조상 위에
   * 있을 때만 focus를 되돌린다. 그래야 트리 밖으로 이미 focus가 옮겨간 경우(예: 검색
   * input에 타이핑 중) 그 focus를 강탈하지 않는다 — model은 DOM/focus를 모르므로 이
   * 판단은 여기서 할 수 없다.)
   */
  let pendingActiveRestoration: {
    readonly displaced: InternalNode;
    readonly recoveredTo: InternalNode | null;
    readonly epoch: number;
  } | null = null;

  function bucket(kind: ItemId['kind']): Map<string, InternalNode> {
    return kind === 'document' ? documentItems : arrayGroupItems;
  }

  function lookup(id: ItemId): InternalNode | undefined {
    return bucket(id.kind).get(id.rawId);
  }

  function sameItem(a: ItemId, b: ItemId): boolean {
    return a.kind === b.kind && a.rawId === b.rawId;
  }

  function sameOptionalItem(a: ItemId | null, b: ItemId | null): boolean {
    return a === null || b === null ? a === b : sameItem(a, b);
  }

  function ensureNode(id: ItemId): InternalNode {
    const existing = lookup(id);
    if (existing) return existing;
    const created: InternalNode = {
      kind: id.kind,
      rawId: id.rawId,
      parentRef: null,
      siblingIndex: 0,
      label: '',
      registered: false,
      expanded: undefined,
      explicitExpanded: undefined,
    };
    bucket(id.kind).set(id.rawId, created);
    return created;
  }

  function toItemId(node: InternalNode): ItemId {
    return { kind: node.kind, rawId: node.rawId };
  }

  function notifyVisibility(): void {
    visibilityRevision += 1;
    for (const listener of visibilitySubscriptions) listener();
  }

  function isDescendantOf(node: InternalNode, ancestor: InternalNode): boolean {
    let ref = node.parentRef;
    while (ref !== null) {
      const parent = lookup(ref);
      if (parent === undefined) return false;
      if (parent === ancestor) return true;
      ref = parent.parentRef;
    }
    return false;
  }

  /** 현재 등록된 항목만 형제 순서 -> DFS pre-order로 정렬한 내부 노드 목록을 계산한다. */
  function getVisibleOrderNodes(): InternalNode[] {
    const childrenByParent = new Map<InternalNode | null, InternalNode[]>();
    const allNodes = [...documentItems.values(), ...arrayGroupItems.values()].filter(
      (node) => node.registered,
    );
    for (const node of allNodes) {
      const parentNode = node.parentRef ? lookup(node.parentRef) : undefined;
      // 부모가 등록돼 있지 않으면(아직 register되지 않았거나 unregister됐으면) 최상위로 취급한다.
      const parentKey = parentNode && parentNode.registered ? parentNode : null;
      const siblings = childrenByParent.get(parentKey);
      if (siblings) siblings.push(node);
      else childrenByParent.set(parentKey, [node]);
    }
    for (const siblings of childrenByParent.values()) {
      siblings.sort((a, b) => a.siblingIndex - b.siblingIndex);
    }
    const order: InternalNode[] = [];
    function visit(parent: InternalNode | null): void {
      const siblings = childrenByParent.get(parent) ?? [];
      for (const node of siblings) {
        order.push(node);
        if (node.expanded !== false) visit(node);
      }
    }
    visit(null);
    return order;
  }

  /** target이 등록된(registered) 자손을 하나라도 갖고 있는지 확인한다(prune 안전조건 검사용). */
  function hasRegisteredDescendant(target: InternalNode): boolean {
    const allNodes = [...documentItems.values(), ...arrayGroupItems.values()];
    for (const node of allNodes) {
      if (!node.registered) continue;
      let ref = node.parentRef;
      while (ref) {
        const candidate = lookup(ref);
        if (!candidate) break;
        if (candidate === target) return true;
        ref = candidate.parentRef;
      }
    }
    return false;
  }

  function notify(node: InternalNode, isActive: boolean): void {
    const listeners = subscriptions.get(node);
    if (!listeners) return;
    for (const listener of listeners) listener(isActive);
  }

  /** active item을 바꾸고, 실제로 바뀐 경우에만 이전/이후 item의 구독자에게 통지한다. */
  function applyActive(next: InternalNode | null): void {
    if (activeNode === next) return;
    const prev = activeNode;
    activeNode = next;
    if (prev) notify(prev, false);
    if (next) notify(next, true);
  }

  function moveBy(step: 1 | -1): ItemId | null {
    restorationEpoch += 1;
    const order = getVisibleOrderNodes();
    if (order.length === 0) {
      applyActive(null);
      return null;
    }
    const currentIndex = activeNode ? order.indexOf(activeNode) : -1;
    const nextIndex =
      currentIndex === -1 ? 0 : Math.min(Math.max(currentIndex + step, 0), order.length - 1);
    const next = order[nextIndex]!;
    applyActive(next);
    return toItemId(next);
  }

  return {
    register(input) {
      const node = ensureNode(input);
      const parentChanged = !sameOptionalItem(node.parentRef, input.parent);
      node.parentRef = input.parent;
      node.siblingIndex = input.siblingIndex;
      node.label = input.label;
      const becameRegistered = !node.registered;
      node.registered = true;
      if (becameRegistered || parentChanged) notifyVisibility();
      // PIT-004 재발 방지(8차 재검토: epoch 검증 추가): 이 item이 방금(직전 unregister로)
      // active에서 밀려났고, 그 사이 activeNode가 다른 값으로 바뀌지 않았으며(1차 방어선)
      // 동시에 restorationEpoch도 그 사이 바뀌지 않았다면(2차 방어선 — 위
      // restorationEpoch/pendingActiveRestoration docstring의 model 단위 반증 참고: 1차
      // 방어선만으로는 activeNode가 다른 곳에 갔다가 우연히 recoveredTo로 되돌아온 경우를
      // 못 잡는다) 원래 active를 복구한다 — "제거 후 즉시 재등록"(StrictMode 이중 mount
      // 등)이 조상으로 active를 새게 하지 않는다. 이 분기가 적용되면 아래
      // "activeNode === null" 분기보다 먼저 처리되고 끝난다.
      //
      // 일치하지 않으면(다른 item의 register거나, activeNode/epoch가 이미 바뀌었으면)
      // `pendingActiveRestoration`을 여기서 강제로 지우지 않는다 — 두 조건 모두 그 자체로
      // 자연히 무효화되는 조건이라, 무관한 register 호출(StrictMode 이중 mount 동안 다른
      // 형제/조상 item들이 먼저 register될 수 있다 — register 자체는 epoch을 증가시키지
      // 않는다)이 아직 도착하지 않은 진짜 대상의 복구 기회를 먼저 지워버리면 안 된다.
      if (
        pendingActiveRestoration !== null &&
        pendingActiveRestoration.displaced === node &&
        activeNode === pendingActiveRestoration.recoveredTo &&
        pendingActiveRestoration.epoch === restorationEpoch
      ) {
        pendingActiveRestoration = null;
        applyActive(node);
        return true;
      }
      // "활성 item은 항상 정확히 하나"(ruling 5) 불변식: 현재 active item이 없으면
      // (root/non-root 여부와 무관하게) 지금 등록되는 item을 즉시 active로 삼는다.
      // React effect는 자식 mount effect가 부모보다 먼저 실행될 수 있어, root가 아닌 item이
      // 먼저 register될 수 있다 — "root가 등록될 때까지 activeNode가 null로 남는" gap을 만들지 않는다.
      if (activeNode === null) {
        applyActive(node);
      }
      return false;
    },

    unregister(item) {
      const node = lookup(item);
      if (!node || !node.registered) return;
      node.registered = false;
      notifyVisibility();
      if (activeNode !== node) return;

      // 조상 체인을 따라 올라가며 아직 등록된 가장 가까운 조상을 찾는다.
      // 중간 조상이 이미 unregister됐더라도(soft-delete로 parentRef가 남아있으므로) 계속 올라간다.
      // 이 복구 정책(가장 가까운 살아있는 조상, 없으면 첫 항목)은 visibleTree/projection.ts의
      // recoverActive와 의도적으로 동일하다 — 정책을 바꾸면 양쪽 다 바꿀 것
      // (docs/guide/G-STT-active-item-recovery-policy.md 참고, 통합하지 않는 이유 포함).
      let ref = node.parentRef;
      let recovered: InternalNode | null = null;
      while (ref) {
        const candidate = lookup(ref);
        if (candidate && candidate.registered) {
          recovered = candidate;
          break;
        }
        ref = candidate ? candidate.parentRef : null;
      }
      if (recovered) {
        pendingActiveRestoration = {
          displaced: node,
          recoveredTo: recovered,
          epoch: restorationEpoch,
        };
        applyActive(recovered);
        return;
      }
      // 등록된 조상이 없으면 남아있는 root(visible order의 첫 항목)로, 그마저 없으면 active 없음으로.
      const order = getVisibleOrderNodes();
      const fallback = order.length > 0 ? order[0]! : null;
      pendingActiveRestoration = {
        displaced: node,
        recoveredTo: fallback,
        epoch: restorationEpoch,
      };
      applyActive(fallback);
    },

    pruneUnregistered(item) {
      let node = lookup(item);
      let removed = 0;
      while (node) {
        // 등록된 노드이거나 등록된 자손이 남아있으면 여기서 멈춘다(조상 체인 정보 보존).
        if (node.registered || hasRegisteredDescendant(node)) break;
        const parentRef = node.parentRef;
        bucket(node.kind).delete(node.rawId);
        subscriptions.delete(node);
        expansionSubscriptions.delete(node);
        removed++;
        node = parentRef ? lookup(parentRef) : undefined;
      }
      return removed;
    },

    getActiveItem() {
      return activeNode ? toItemId(activeNode) : null;
    },

    isActiveItem(item) {
      return activeNode !== null && sameItem(activeNode, item);
    },

    setActiveItem(item) {
      // review 8차 재검토 fix(Critical): 명시적 active 지정 — pendingActiveRestoration의
      // 유효 범위를 좁힌다(위 restorationEpoch docstring 참고).
      restorationEpoch += 1;
      const node = lookup(item);
      if (!node || !node.registered) return false;
      applyActive(node);
      return true;
    },

    moveDown() {
      return moveBy(1);
    },

    moveUp() {
      return moveBy(-1);
    },

    moveHome() {
      // review 8차 재검토 fix(Critical): moveBy와 동일한 이유.
      restorationEpoch += 1;
      const order = getVisibleOrderNodes();
      if (order.length === 0) {
        applyActive(null);
        return null;
      }
      const first = order[0]!;
      applyActive(first);
      return toItemId(first);
    },

    moveEnd() {
      // review 8차 재검토 fix(Critical): moveBy와 동일한 이유.
      restorationEpoch += 1;
      const order = getVisibleOrderNodes();
      if (order.length === 0) {
        applyActive(null);
        return null;
      }
      const last = order[order.length - 1]!;
      applyActive(last);
      return toItemId(last);
    },

    typeAhead(char) {
      // review 8차 재검토 fix(Critical): moveBy와 동일한 이유.
      restorationEpoch += 1;
      typeAheadBuffer += char;
      // 동일 문자만 반복 입력됐다면 단일 문자 패턴으로 취급해 "다음 후보로 순환"하는
      // 표준 select type-ahead 동작을 만든다. 그 외에는 누적된 buffer 전체를 prefix로 쓴다.
      const pattern = isPureRepeat(typeAheadBuffer)
        ? normalizeForMatch(typeAheadBuffer[0]!)
        : normalizeForMatch(typeAheadBuffer);

      const order = getVisibleOrderNodes();
      const currentActiveId = activeNode ? toItemId(activeNode) : null;
      if (order.length === 0 || pattern.length === 0) return currentActiveId;

      const activeIndex = activeNode ? order.indexOf(activeNode) : -1;
      // 현재 active item 바로 다음부터 순서대로 찾고, 전체를 한 바퀴 돌아 wrap한다.
      for (let step = 1; step <= order.length; step++) {
        const idx = (activeIndex + step) % order.length;
        const candidate = order[idx]!;
        if (normalizeForMatch(candidate.label).startsWith(pattern)) {
          applyActive(candidate);
          return toItemId(candidate);
        }
      }
      // 후보가 하나도 없으면 active item을 바꾸지 않는다.
      return currentActiveId;
    },

    resetTypeAheadBuffer() {
      typeAheadBuffer = '';
    },

    getVisibleOrder() {
      return getVisibleOrderNodes().map(toItemId);
    },

    isItemVisible(item) {
      const node = lookup(item);
      if (node === undefined || !node.registered) return false;
      let ref = node.parentRef;
      while (ref !== null) {
        const parent = lookup(ref);
        // effect 순서상 아직 등록되지 않은 parent의 child는 기존 visible-order 계약대로
        // 임시 root로 취급한다.
        if (parent === undefined || !parent.registered) return true;
        if (parent.expanded === false) return false;
        ref = parent.parentRef;
      }
      return true;
    },

    subscribeVisibility(listener) {
      visibilitySubscriptions.add(listener);
      return () => visibilitySubscriptions.delete(listener);
    },

    getVisibilityRevision() {
      return visibilityRevision;
    },

    subscribeItem(item, listener) {
      const node = ensureNode(item);
      const listeners = subscriptions.get(node) ?? new Set<ActiveChangeListener>();
      if (!subscriptions.has(node)) subscriptions.set(node, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) subscriptions.delete(node);
      };
    },

    getExpanded(item) {
      return lookup(item)?.expanded;
    },

    getExplicitExpansion(item) {
      return lookup(item)?.explicitExpanded;
    },

    setExpanded(item, expanded, options) {
      const node = ensureNode(item);
      if (options?.explicit ?? true) {
        node.explicitExpanded = expanded;
      }
      if (node.expanded === expanded) return;
      node.expanded = expanded;
      // review 8차 재검토 fix(Critical): 펼침 상태가 실제로 바뀔 때만 증가시킨다(값이
      // 그대로인 redundant 호출 — 예: React StrictMode가 같은 값으로 두 번 호출하는
      // 경우 — 은 "명시적 조작"으로 세지 않는다). ArrowRight/toggle 클릭으로 접힌 조상을
      // 펼쳐 자식이 다시 register될 때, 그 사이 이 펼침 자체가 실제 상태 전이였다면
      // pendingActiveRestoration을 무효화해야 한다(재검토 R5 — 데이터 변경으로 조상이
      // 접히며 active였던 자식이 조상으로 복구된 뒤, 사용자가 단순히 그 조상을 펼치기만
      // 해도 자식으로 focus가 튀면 안 된다).
      restorationEpoch += 1;
      if (!expanded && activeNode !== null && isDescendantOf(activeNode, node) && node.registered) {
        applyActive(node);
      }
      // 최초 render의 initial seed처럼 아직 등록되지 않은 item은 visible ownership을
      // 실제로 바꾸지 않는다. 등록된 item의 effective 전이만 viewer에 통지한다.
      if (node.registered) notifyVisibility();
      const listeners = expansionSubscriptions.get(node);
      if (!listeners) return;
      for (const listener of listeners) listener(expanded);
    },

    subscribeExpansion(item, listener) {
      const node = ensureNode(item);
      const listeners = expansionSubscriptions.get(node) ?? new Set<ExpansionChangeListener>();
      if (!expansionSubscriptions.has(node)) expansionSubscriptions.set(node, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) expansionSubscriptions.delete(node);
      };
    },

    getParent(item) {
      const node = lookup(item);
      let ref = node ? node.parentRef : null;
      while (ref) {
        const candidate = lookup(ref);
        if (candidate && candidate.registered) return toItemId(candidate);
        ref = candidate ? candidate.parentRef : null;
      }
      return null;
    },

    getFirstChild(item) {
      if (lookup(item)?.expanded === false) return null;
      const allNodes = [...documentItems.values(), ...arrayGroupItems.values()];
      const children = allNodes.filter(
        (candidate) =>
          candidate.registered &&
          candidate.parentRef !== null &&
          sameItem(candidate.parentRef, item),
      );
      if (children.length === 0) return null;
      children.sort((a, b) => a.siblingIndex - b.siblingIndex);
      return toItemId(children[0]!);
    },
  };
}
