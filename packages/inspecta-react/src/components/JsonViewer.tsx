import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent as ReactFocusEvent,
  type ForwardedRef,
} from "react";
import Theme from "../themes/getStyle.js";
import { formatDocumentPath } from "../context/nodeAttributes.js";
import { useDocumentActions } from "../context/JsonViewProviders.js";
import { createTreeInteractionModel } from "../interaction/treeInteractionModel.js";
import type {
  InspectaAppearanceProps,
  InspectaHandle,
  VirtualizationOptions,
} from "../types.js";
import { createDeterministicVirtualLayout } from "../visibleTree/layout.js";
import {
  createVisibleTreeProjection,
  hasSameVisibleTreeLogicalShape,
} from "../visibleTree/projection.js";
import type {
  ChildAccessContinuation,
  FocusRequest,
  ItemId,
  PinReason,
  ProjectionInputs,
  TreeIntent,
  VirtualLayoutEffect,
  VisibleTreeProjection,
} from "../visibleTree/types.js";
import { documentPathSegmentIdentityKey } from "../valueAdapters/documentPath.js";
import type {
  ResolvedChild,
  ResolvedNode,
  SpeculativeExploration,
  ValueSnapshot,
} from "../valueAdapters/internalTypes.js";
import type { DocumentPath } from "../valueAdapters/types.js";
import DocumentNode, {
  getEnabledActionButtons,
  isReference,
  ProjectedDocumentRow,
  toTerminalTransactionStatus,
  type ProjectedRowElementTarget,
} from "./DocumentNode.js";
import { Close } from "./icons.js";
import { resolveLabels, resolveMessage } from "../labels.js";

export interface JsonViewerProps {
  readonly snapshot: ValueSnapshot<unknown>;
  readonly rootName: string | number | null | false;
  readonly appearance: InspectaAppearanceProps;
  readonly virtualization?: false | VirtualizationOptions;
}

/** type-ahead buffer를 리셋하기까지 대기하는 시간(ms). 브라우저 `<select>` type-ahead 관례를 따른다. */
const TYPE_AHEAD_RESET_DELAY_MS = 500;

function toDocumentItemId(rawId: string): ItemId {
  return { kind: "document", rawId };
}

/**
 * viewer가 속한 root의 local active element에서 시작해 open nested shadow root를
 * 끝까지 내려간다. immediate root가 closed shadow여도 `container.getRootNode()`로 그
 * root의 activeElement를 직접 읽을 수 있다. local active가 없을 때만 ownerDocument로
 * fallback해 shadow 밖 실제 focus를 보호한다.
 */
function getDeepActiveElement(container: HTMLElement): Element | null {
  const localRoot = container.getRootNode() as Document | ShadowRoot;
  let active: Element | null = localRoot.activeElement;
  if (active === null && localRoot !== container.ownerDocument) {
    active = container.ownerDocument.activeElement;
  }
  while (
    active !== null &&
    active.shadowRoot !== null &&
    active.shadowRoot.activeElement !== null
  ) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function sameItem(left: ItemId | null, right: ItemId | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.kind === right.kind &&
    left.rawId === right.rawId
  );
}

/** JsonViewer 내부에서만 쓰는 DOM/model focus 복구 조정 계약이다. */
export interface FocusRecovery {
  canRecoverFocusNow(): boolean;
  /** form settlement가 viewer가 가진 focus를 path-local control로 옮겨도 되는지 확인한다. */
  viewerOwnsFocus(): boolean;
  /** collapse로 곧 가려질 subtree가 실제 focus를 가지면 생존 owner로 옮긴다. */
  focusOwnerIfFocusWithin(
    subtree: HTMLElement | null,
    owner: HTMLElement | null,
  ): void;
  recordDisplacement(displacedItem: ItemId, recoveredTo: ItemId | null): void;
  restoreDisplacedItem(
    displacedItem: ItemId,
    activeBeforeRegister: ItemId | null,
    survivingAncestorBeforeRegister: ItemId | null,
    target: HTMLElement | null,
  ): void;
}

interface FocusDisplacementAuthorization {
  readonly displacedItem: ItemId;
  readonly recoveredTo: ItemId;
  readonly focusTransitionEpoch: number;
}

/**
 * review 6차 재검토 fix: `useLayoutEffect`는 브라우저에서만 쓰고 서버(SSR, `renderToString`)
 * 에서는 `useEffect`로 대체하는 표준 패턴이다(react-redux 등 다수 라이브러리가 쓰는 동일
 * 패턴). 서버에는 layout 단계 자체가 없어 `useLayoutEffect`는 그 콜백을 영원히 실행하지
 * 않는 채로 "서버에서는 아무 일도 하지 않는다"는 개발 경고만 남긴다(`ssr-render.test.tsx`가
 * 검증하는 no-op SSR 성공 계약을 경고 없이 유지하기 위해 이 분기가 필요하다) — 어느 쪽을
 * 쓰든 서버에서 effect가 실행되지 않는다는 결과 자체는 같으므로 hydration mismatch 위험은
 * 없다(렌더 출력이 아니라 effect 실행 시점만 바뀐다).
 */
const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * `resolveNavigationTarget`이 성공하면 이 핸들을 함께 반환한다 — 이 탐색이 만든
 * occurrence 캐시/canonical 배정 변화를 언제 확정(commit)하거나 되돌릴지(rollback)는
 * 호출자(`navigateTo` 또는 아래 무효화 감지 effect)가 target의 실제 mount 여부(또는
 * snapshot 세대 교체)를 알게 되는 시점에 결정한다. 자세한 이유는 아래
 * `resolveNavigationTarget` docstring의 review 3차 재검토 fix 참고.
 */
interface NavigationResolution {
  readonly node: ResolvedNode;
  commit(): void;
  rollback(): void;
}

/**
 * 후보 1 grilling(2026-08-31) 정리: legacy(`resolveNavigationChild`)와
 * virtual(`continueNavigationResolution`)의 navigation 실행 모델은 동기 단일 pass 대
 * budget 기반 재개형 비동기로 근본적으로 달라 통합하지 않는다(candidate 3와 동일 패턴,
 * `docs/guide/G-STT-active-item-recovery-policy.md` 참고). 두 모델을 관통해 실제로
 * 동일했던 유일한 리터럴 중복(identityKey 매칭 predicate)만 이 함수로 뽑아 공유한다.
 */
function matchingNavigationChild(
  children: readonly ResolvedChild[],
  segment: DocumentPath[number],
) {
  const identityKey = documentPathSegmentIdentityKey(segment);
  return children.find(
    (candidate) =>
      documentPathSegmentIdentityKey(candidate.segment) === identityKey,
  );
}

function resolveNavigationChild(
  snapshot: ValueSnapshot<unknown>,
  node: ResolvedNode,
  segment: DocumentPath[number],
) {
  const access = snapshot.childAccess?.(node, { sortKeys: false });
  if (access === undefined) {
    return matchingNavigationChild(snapshot.children(node), segment);
  }
  let result = access.request({ type: "locate", segment }, { maxSteps: 256 });
  for (;;) {
    const child = matchingNavigationChild(result.children, segment);
    if (child !== undefined || result.status === "complete") return child;
    result = result.continuation.continue({ maxSteps: 256 });
  }
}

/**
 * review 5차 재검토 fix(Important-C): 진행 중인 navigation 요청 하나를 나타내는 단일
 * 객체 — 이전에는 `pendingFocus`/`pendingActivate`/`pendingTargetPath`/
 * `pendingExploration` 네 개의 개별 ref로 나뉘어 있었다. 개별 ref로 나뉘어 있으면 "네
 * 개를 항상 함께 갱신해야 한다"는 불변식이 타입 수준에서 강제되지 않는다 — 갱신 지점
 * (`navigateTo`/`registerNode`/무효화 감지 effect 세 곳)마다 하나씩 빠뜨리는 사고가
 * review 1~4차 재검토에서 각각 다른 지점에 반복됐다(Important-1 잔여, Important-A,
 * Important-B). `snapshot`은 이 pending이 어느 snapshot 인스턴스(=세대)에 대해
 * 계산됐는지 기록한다 — snapshot이 교체되면 이 pending은 "죽은 세대"에 속하게 되므로,
 * 무효화 감지 effect가 이 사실을 명시적으로 판별해 "여전히 유효한지 확인만 하고 끝"이
 * 아니라 "확인 후 (유효하면) 새 세대에 대해 재탐색"까지 할 수 있다(Important-C).
 */
interface PendingNavigation {
  readonly targetKey: string;
  readonly activate: boolean;
  readonly targetPath: DocumentPath;
  readonly snapshot: ValueSnapshot<unknown>;
  readonly exploration: NavigationResolution;
}

/**
 * follow-up implementation 통합 리뷰 Critical fix: `snapshot.resolvePath`는 "끝까지 내려가서 결과만 반환"하는
 * 구조라, 내려가는 도중 중간 segment가 reference로 판정되면 그 자리에서 즉시 `undefined`를
 * 반환한다(`snapshot.ts`의 `resolvePath` 참고) — target 자신이 아니라 target의 조상 중
 * 하나가 reference인 경우(검색이 반환한 공유 subtree "내부"의 leaf value 매치, 예:
 * `wrapper.dup.needle`)를 처리하지 못한다.
 *
 * 이 함수는 target을 segment 단위로 직접 소비하며 매 단계 진입 직후 현재 노드가
 * reference인지 검사한다. reference면 그 즉시 canonical(`presentation.target`)로 갈아타
 * 계속 내려간다 — `resolvePath`를 고치는 대신 `ValueSnapshot`의 공개 메서드(`resolve`/
 * `resolvePath`/`children`)만으로 직접 구현했다. segment identity 비교는
 * `documentPathSegmentIdentityKey`를 쓴다(`SnapshotImpl`이 내부적으로 쓰는
 * `traversal.segmentIdentityKey`와 동일 정의 — `traversal.ts`가 그대로 위임한다).
 *
 * 반환된 `NavigationResolution.node.path`는 호출자가 넘긴 target과 다를 수 있다(중간에
 * canonical로 갈아탔다면 canonical 위치의 실제 경로) — 호출자는 이후 로직에서 이 path를
 * 새 target으로 그대로 써야 한다.
 *
 * review fix(Important-1): 이 탐색은 target에 실제로 도달할지 미리 알 수 없는 상태로
 * `snapshot.children()`/`resolvePath()`를 조상 경로를 따라 eager하게 호출한다 —
 * `children()`은 호출 즉시 occurrence 캐시와 canonical/reference 배정(`snapshot.ts`의
 * `applyReference`, "먼저 resolve된 경로가 canonical을 선점")을 mutate하는 부수효과가
 * 있다. target이 끝내 존재하지 않으면(no-op 계약) 이 함수 자신이 즉시 `rollback()`한다.
 *
 * review 3차 재검토 fix(Important-1): target이 실제로 존재해 탐색이 성공해도, 그 결과를
 * 이 함수 안에서 즉시 확정(commit)하면 안 된다 — 실제 렌더는 이 탐색과 다른 순서로
 * canonical을 확정할 수 있다. 강제 펼침은 target의 "조상"만 eager하게 펼치지만, 실제
 * mount는 펼쳐지는 각 조상의 "모든 형제"를 resolve하며, 그중 `shouldCollapse` 등으로
 * 기본 펼침 상태인 형제는 forceExpanded effect(`DocumentNode.tsx`)보다 먼저(같은 commit의
 * 최초 렌더에서 동기적으로) mount된다 — 그 형제가 target과 같은 identity를 공유한다면
 * 탐색의 canonical 판정과 실제 렌더의 canonical 판정이 어긋나 target이 reference 뒤에
 * 숨어버리고(children이 비어 강제 펼침이 목적지에 영원히 도달하지 못함) 강제 펼침이
 * 고착된다. 그렇다고 탐색을 즉시 롤백해버리면(3차 재검토 이전 상태) 원래의 오염 문제(no-op
 * 위반, supersede 오염)가 되살아난다 — 그래서 이 함수는 성공 시 확정을 미룬 채
 * `NavigationResolution`(commit/rollback 핸들)을 반환하고, 호출자(`navigateTo`)가 target이
 * 실제로 mount됨을 확인하는 시점(`registerNode`)에만 `commit()`하며, 그 전에 superseded되거나
 * (다음 `navigateTo` 호출) 무효화되면(snapshot 교체) `rollback()`한다.
 */
function resolveNavigationTarget(
  snapshot: ValueSnapshot<unknown>,
  target: DocumentPath,
): NavigationResolution | undefined {
  const exploration = snapshot.speculativelyExplore<ResolvedNode | undefined>(
    () => {
      let node = snapshot.resolve(snapshot.rootValue, [], null);
      let consumed = 0;
      // canonical 노드는 정의상 reference가 될 수 없으므로(먼저 resolve된 경로가 canonical을
      // 선점) 갈아탄 직후 또 reference를 만나는 상황은 이론상 없다 — 방어적 상한만 둔다.
      let switches = 0;
      const maxSwitches = target.length + 8;

      for (;;) {
        if (isReference(node)) {
          switches += 1;
          if (switches > maxSwitches) {
            return undefined;
          }
          const canonical = snapshot.resolvePath(node.presentation.target);
          if (canonical === undefined) {
            return undefined;
          }
          node = canonical;
          continue;
        }
        if (consumed === target.length) {
          return node;
        }
        if (node.documentKind !== "collection") {
          return undefined;
        }
        const segment = target[consumed]!;
        const child = resolveNavigationChild(snapshot, node, segment);
        if (child === undefined) {
          return undefined;
        }
        node = child.node;
        consumed += 1;
      }
    },
  );
  if (exploration.result === undefined) {
    // 존재하지 않는 target — no-op 계약이므로 이 탐색이 만든 변화를 즉시 되돌린다.
    exploration.rollback();
    return undefined;
  }
  return {
    node: exploration.result,
    commit: exploration.commit,
    rollback: exploration.rollback,
  };
}

const NAVIGATION_RESOLUTION_STEPS_PER_TURN = 256;

interface ResumableNavigationCursor {
  node: ResolvedNode;
  path: DocumentPath;
  consumed: number;
  switches: number;
  readonly maxSwitches: number;
  continuation: ChildAccessContinuation | null;
  readonly referenceReturns: Array<{
    readonly path: DocumentPath;
    readonly consumed: number;
  }>;
}

type NavigationResolutionTurn =
  | { readonly status: "pending" }
  | { readonly status: "complete"; readonly node: ResolvedNode | undefined };

interface ScheduledNavigationResolution {
  readonly pending: boolean;
  cancel(): void;
}

function continueNavigationResolution(
  snapshot: ValueSnapshot<unknown>,
  cursor: ResumableNavigationCursor,
): NavigationResolutionTurn {
  let synchronousSteps = 0;
  while (synchronousSteps < NAVIGATION_RESOLUTION_STEPS_PER_TURN) {
    const segment = cursor.path[cursor.consumed];
    if (cursor.continuation !== null) {
      const result = cursor.continuation.continue({
        maxSteps: NAVIGATION_RESOLUTION_STEPS_PER_TURN,
      });
      cursor.continuation =
        result.status === "pending" ? result.continuation : null;
      if (segment === undefined) return { status: "complete", node: undefined };
      const child = matchingNavigationChild(result.children, segment);
      if (child === undefined) {
        return result.status === "pending"
          ? { status: "pending" }
          : { status: "complete", node: undefined };
      }
      cursor.node = child.node;
      cursor.consumed += 1;
      return cursor.consumed === cursor.path.length &&
        cursor.referenceReturns.length === 0
        ? { status: "complete", node: cursor.node }
        : { status: "pending" };
    }

    if (isReference(cursor.node)) {
      cursor.switches += 1;
      if (cursor.switches > cursor.maxSwitches) {
        return { status: "complete", node: undefined };
      }
      cursor.referenceReturns.push({
        path: cursor.path,
        consumed: cursor.consumed,
      });
      cursor.path = cursor.node.presentation.target;
      cursor.node = snapshot.resolve(snapshot.rootValue, [], null);
      cursor.consumed = 0;
      synchronousSteps += 1;
      continue;
    }
    if (cursor.consumed === cursor.path.length) {
      const referenceReturn = cursor.referenceReturns.pop();
      if (referenceReturn !== undefined) {
        cursor.path = referenceReturn.path;
        cursor.consumed = referenceReturn.consumed;
        synchronousSteps += 1;
        continue;
      }
      return { status: "complete", node: cursor.node };
    }
    if (cursor.node.documentKind !== "collection" || segment === undefined) {
      return { status: "complete", node: undefined };
    }
    const access = snapshot.childAccess?.(cursor.node, { sortKeys: false });
    if (access === undefined) {
      const child = matchingNavigationChild(
        snapshot.children(cursor.node),
        segment,
      );
      if (child === undefined) return { status: "complete", node: undefined };
      cursor.node = child.node;
      cursor.consumed += 1;
      synchronousSteps += 1;
      continue;
    }
    const result = access.request(
      { type: "locate", segment },
      { maxSteps: NAVIGATION_RESOLUTION_STEPS_PER_TURN },
    );
    const child = matchingNavigationChild(result.children, segment);
    if (child === undefined) {
      if (result.status === "complete")
        return { status: "complete", node: undefined };
      cursor.continuation = result.continuation;
      return { status: "pending" };
    }
    cursor.node = child.node;
    cursor.consumed += 1;
    if (
      access.performanceGrade === "bounded-sequential" &&
      cursor.consumed < cursor.path.length
    ) {
      return { status: "pending" };
    }
    synchronousSteps += 1;
  }
  return { status: "pending" };
}

/**
 * bounded-sequential child access를 event turn당 한 budget만 소비한다. 각 turn은
 * 독립 speculative transaction으로 기록하고, 성공 전에 취소되면 역순으로
 * rollback해 occurrence/canonical 예약을 남기지 않는다.
 */
function scheduleNavigationResolution(
  snapshot: ValueSnapshot<unknown>,
  target: DocumentPath,
  complete: (resolution: NavigationResolution | undefined) => void,
): ScheduledNavigationResolution {
  const cursor: ResumableNavigationCursor = {
    node: snapshot.resolve(snapshot.rootValue, [], null),
    path: target,
    consumed: 0,
    switches: 0,
    maxSwitches: target.length + 8,
    continuation: null,
    referenceReturns: [],
  };
  const explorations: SpeculativeExploration<NavigationResolutionTurn>[] = [];
  let scheduled: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  let explorationOutcome: "active" | "committed" | "rolled-back" = "active";

  const settleExplorations = (outcome: "committed" | "rolled-back"): void => {
    if (explorationOutcome !== "active") return;
    explorationOutcome = outcome;
    const ordered =
      outcome === "committed" ? explorations : [...explorations].reverse();
    for (const exploration of ordered) {
      if (outcome === "committed") exploration.commit();
      else exploration.rollback();
    }
  };
  const runTurn = (): void => {
    scheduled = null;
    if (settled) return;
    const exploration = snapshot.speculativelyExplore(() =>
      continueNavigationResolution(snapshot, cursor),
    );
    explorations.push(exploration);
    if (exploration.result.status === "pending") {
      scheduled = setTimeout(runTurn, 0);
      return;
    }
    settled = true;
    if (exploration.result.node === undefined) {
      settleExplorations("rolled-back");
      complete(undefined);
      return;
    }
    complete({
      node: exploration.result.node,
      commit: () => settleExplorations("committed"),
      rollback: () => settleExplorations("rolled-back"),
    });
  };

  runTurn();
  return {
    get pending() {
      return !settled;
    },
    cancel() {
      if (settled) return;
      settled = true;
      if (scheduled !== null) clearTimeout(scheduled);
      scheduled = null;
      cursor.continuation?.cancel();
      cursor.continuation = null;
      settleExplorations("rolled-back");
    },
  };
}

function LegacyRecursiveTree(
  { snapshot, rootName, appearance }: JsonViewerProps,
  ref: ForwardedRef<InspectaHandle>,
) {
  const actions = useDocumentActions();
  const labels = resolveLabels(appearance.labels);
  // registerNode/navigateTo는 DocumentNode의 identity effect(`[itemId, registerNode]`) dep으로
  // 쓰인다 — actions/snapshot을 이 콜백들의 useCallback dep에 직접 넣으면 두 값이 바뀔 때마다
  // (특히 actions는 onChange/onSelect 등이 바뀌는 매 렌더) 화면에 보이는 모든 노드의 register
  // effect가 불필요하게 재실행된다. 최신값만 ref로 담아 읽고, 콜백 identity는 model에만 의존하게 한다.
  const actionsRef = useRef(actions);
  const snapshotRef = useRef(snapshot);
  // review 6차 재검토 fix: DocumentNode의 registerNode 호출은 자식의 passive effect
  // (`useEffect`)다 — React는 같은 phase의 effect를 자식→부모 순서로 실행하므로, snapshot이
  // 교체된 commit과 target이 mount되는 commit이 겹치면 이 동기화가 passive effect일 때는
  // registerNode(자식)가 이 sync(부모)보다 먼저 실행돼 snapshotRef.current가 한 세대
  // 이전 snapshot을 가리킨 채로 읽힌다(registerNode의 activation이 죽은 세대 노드를
  // onSelect로 전달하는 회귀 — implementation 완료 조건 6 "target 도달 시 기존 onSelect가
  // keyboard/pointer 선택과 동일하게 발생한다" 위반). layout effect는 phase 전체(모든
  // 컴포넌트)가 passive effect phase보다 먼저 끝나므로, 이 sync를 layout effect로 옮기면
  // 트리 안의 순서와 무관하게 registerNode(passive)가 실행되는 시점엔 이미 항상 최신
  // snapshot으로 갱신돼 있다.
  useIsomorphicLayoutEffect(() => {
    actionsRef.current = actions;
    snapshotRef.current = snapshot;
  });
  const nodes = useRef(new Map<string, HTMLElement>());
  const fallbackCancelButtonRef = useRef<HTMLButtonElement>(null);
  const fallbackErrorDismissButtonRef = useRef<HTMLButtonElement>(null);
  const focusedFallbackErrorGenerationRef = useRef<number | null>(null);
  const fallbackCancelFocusGenerationRef = useRef<number | null>(null);
  const fallbackDismissFocusGenerationRef = useRef<number | null>(null);
  const [fallbackCancelFocusGeneration, setFallbackCancelFocusGeneration] =
    useState<number | null>(null);
  const [fallbackDismissFocusGeneration, setFallbackDismissFocusGeneration] =
    useState<number | null>(null);
  /**
   * review 5차 재검토 fix(Important-C): 진행 중인 navigation 요청 하나를 이 ref
   * 하나로 관리한다(위 `PendingNavigation` 참고) — `null`이면 pending 없음. 이 ref는
   * 오직 아래 `settlePending`/`commitResolution`을 통해서만 쓴다(직접 대입 금지) —
   * 그래야 pending을 바꿀 때마다 `requestedExpansionPathKeys` state가 항상 함께
   * 갱신된다는 불변식이 깨지지 않는다.
   */
  const pending = useRef<PendingNavigation | null>(null);
  const [model] = useState(() => createTreeInteractionModel());
  const visibilityRevision = useSyncExternalStore(
    model.subscribeVisibility,
    model.getVisibilityRevision,
    model.getVisibilityRevision,
  );
  const typeAheadResetTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  useEffect(() => {
    return () => {
      if (typeAheadResetTimer.current !== null) {
        clearTimeout(typeAheadResetTimer.current);
      }
    };
  }, []);
  const [requestedExpansionPathKeys, setRequestedExpansionPathKeys] = useState<
    readonly string[]
  >([]);
  const requestedExpansionPaths = useMemo(
    () => new Set(requestedExpansionPathKeys),
    [requestedExpansionPathKeys],
  );
  const requestedExpansionTargetKey =
    requestedExpansionPathKeys[requestedExpansionPathKeys.length - 1] ?? null;
  /**
   * 현재 pending을 확정(commit, 이미 실제 map에 반영된 변화를 그대로 확정)하거나
   * 되돌린다(rollback). 어느 쪽이든 pending 상태(트랜잭션 + `requestedExpansionPathKeys`)
   * 전체를 한 번에 비운다 — 이 함수를 거치지 않고 `pending.current`를 직접 건드리는
   * 코드가 없어야 "네 요소를 항상 함께 갱신한다"는 불변식이 깨지지 않는다.
   */
  const settlePending = useCallback((outcome: "commit" | "rollback") => {
    const current = pending.current;
    if (current === null) {
      return;
    }
    if (outcome === "commit") {
      current.exploration.commit();
    } else {
      current.exploration.rollback();
    }
    pending.current = null;
    setRequestedExpansionPathKeys([]);
  }, []);
  const completePendingAtVisibleTarget = useCallback(
    (rawId: string, element: HTMLElement): boolean => {
      const current = pending.current;
      if (
        current === null ||
        current.targetKey !== rawId ||
        current.snapshot !== snapshotRef.current ||
        !model.isItemVisible(toDocumentItemId(rawId))
      ) {
        return false;
      }
      element.focus();
      model.setActiveItem(toDocumentItemId(rawId));
      const activationNode =
        current.activate && actionsRef.current.canSelect
          ? snapshotRef.current.resolvePath(current.targetPath)
          : undefined;
      // select 콜백의 navigation 재진입이 새 pending을 지우지 않게 기존 요청을 먼저 확정한다.
      settlePending("commit");
      if (activationNode !== undefined)
        actionsRef.current.select(activationNode);
      return true;
    },
    [model, settlePending],
  );
  /**
   * `resolveNavigationTarget`이 성공했을 때(target을 찾았을 때) 공통으로 수행하는 후속
   * 처리 — target이 이미 mount되어 실제 visible이면 즉시 focus+activate하고, 아니면 pending으로
   * 등록해 강제 펼침을 요청한다. 호출 전에 이전 pending은 반드시 `settlePending`으로
   * 이미 정리돼 있어야 한다(이 함수 자신은 그 정리를 하지 않는다).
   *
   * review 5차 재검토 fix(Important-C): 사용자의 새 요청(`navigateTo`)과 snapshot 교체로
   * 인한 재탐색(아래 무효화 감지 effect) 양쪽에서 이 함수를 재사용한다 — 이전에는 두
   * 경로가 "target 도달 후속 처리"를 각자 다르게(또는 아예 누락) 구현해, 매 재검토마다
   * 한쪽에만 있는 버그가 반복됐다(무효화 감지 effect는 애초에 이 후속 처리 자체가 없어서
   * "유효성만 확인하고 끝"났다 — 그게 Important-C다).
   */
  const commitResolution = useCallback(
    (
      owningSnapshot: ValueSnapshot<unknown>,
      resolution: NavigationResolution,
      activate: boolean,
    ) => {
      const resolved = resolution.node;
      const targetPath = resolved.path;
      const targetKey = formatDocumentPath(targetPath);
      const existingTarget = nodes.current.get(targetKey);
      if (
        existingTarget !== undefined &&
        model.isItemVisible(toDocumentItemId(targetKey))
      ) {
        // target이 이미 mount돼 있다 — 도달 경로 전체가 이미 실제로 resolve된 상태였다는
        // 뜻이므로 이 탐색은 사실상 캐시 히트뿐이었을 것이다(commit은 안전하게 no-op에
        // 가깝다). 그래도 "이 결과를 그대로 쓴다"는 의미로 명시적으로 확정한다. 호출자가
        // 이미 이전 pending을 정리했으므로, 이 activate(select) 호출이 consumer의
        // onSelect를 통해 재진입(다시 expandAndFocusPath 호출)하더라도 재진입한 새
        // 요청과 뒤섞이지 않는다.
        resolution.commit();
        existingTarget.focus();
        model.setActiveItem(toDocumentItemId(targetKey));
        if (activate && actionsRef.current.canSelect) {
          actionsRef.current.select(resolved);
        }
        return;
      }
      pending.current = {
        targetKey,
        activate,
        targetPath,
        snapshot: owningSnapshot,
        exploration: resolution,
      };
      setRequestedExpansionPathKeys(
        Array.from({ length: targetPath.length + 1 }, (_, index) =>
          formatDocumentPath(targetPath.slice(0, index)),
        ),
      );
    },
    [model],
  );
  // snapshot이 바뀌면 이전 pending은 죽은(교체된) snapshot 인스턴스에 대한 것이 된다.
  //
  // review 5차 재검토 fix(Important-C): 1~4차까지는 이 effect가 "새 snapshot에서 target
  // 경로가 여전히 존재하는가"만 순수 조회(`resolvePath` + 즉시 롤백)로 확인하고, 존재하면
  // 그냥 "무효화 아님"으로 보고 종료했다 — 하지만 그 조회 자체가 롤백되므로 새 snapshot에는
  // canonical 예약이 하나도 남지 않은 채로 강제 펼침(requestedExpansionPathKeys)만 계속
  // 진행돼, 실제 렌더가 형제를 먼저 resolve하면 canonical을 선점해버리는 IMP-1과 동일한
  // 실패가 재현됐다 — "확인만 하고 끝"이 아니라 "확인 후 (유효하면) 새 snapshot에 대해
  // 재탐색"이 맞는 모델이다. 판정 기준도 `resolvePath`(참조를 따라가지 않음) 대신
  // `resolveNavigationTarget`(다단 참조 정규화)으로 통일한다 — 그러지 않으면 새 snapshot에서
  // pending path의 조상이 reference로 판정되는 경우 "존재하는데 무효화됐다"고 오판할 수
  // 있었다. `navigateTo`가 target 도달 성공 시 수행하는 것과 사실상 같은 일이므로
  // `commitResolution`을 그대로 재사용한다.
  useEffect(() => {
    const current = pending.current;
    if (current === null || current.snapshot === snapshot) {
      // pending이 없거나, 있어도 이미 현재 snapshot 세대에 대한 것이면(예: 같은 커밋
      // 안에서 navigateTo가 이미 새로 armed) 할 일이 없다.
      return;
    }
    const { activate, targetPath } = current;
    settlePending("rollback");
    const resolution = resolveNavigationTarget(snapshot, targetPath);
    if (resolution === undefined) {
      // 새 snapshot에서 target이 더 이상 존재하지 않는다 — 위에서 이미 정리했으므로
      // 강제 펼침 고착 없이 안전하게 종료된다(나중에 같은 path가 되살아나도 사용자 조작
      // 없이 focus/activation이 재발화되지 않는다).
      return;
    }
    commitResolution(snapshot, resolution, activate);
  }, [snapshot, settlePending, commitResolution]);
  const registerNode = useCallback(
    (rawId: string, element: HTMLElement | null) => {
      if (element === null) {
        nodes.current.delete(rawId);
        return;
      }
      nodes.current.set(rawId, element);
      completePendingAtVisibleTarget(rawId, element);
    },
    [completePendingAtVisibleTarget],
  );
  useIsomorphicLayoutEffect(() => {
    const current = pending.current;
    if (current === null) return;
    const element = nodes.current.get(current.targetKey);
    if (element !== undefined)
      completePendingAtVisibleTarget(current.targetKey, element);
  }, [completePendingAtVisibleTarget, visibilityRevision]);
  const navigateTo = useCallback(
    (target: DocumentPath, options: { readonly activate: boolean }) => {
      // review 4차 재검토 fix(Important-A): 이 호출은 target을 끝내 못 찾아 실패하더라도
      // "새 요청"이므로 이전 pending 요청 전체(탐색 트랜잭션 + requestedExpansionPathKeys
      // 포함)를 먼저 완전히 supersede한다. 이전에는 트랜잭션만 여기서 롤백하고 나머지
      // pending 상태는 실패 분기에서 손대지 않았다 — 그러면 강제 펼침 effect는 여전히
      // "이전" target을 향해 계속 진행되는데, 그 target의 canonical 선점(트랜잭션)만
      // 사라져 IMP-1이 그대로 재현됐다(강제 펼침 고착 + target이 reference 뒤에 숨음).
      //
      // 이 정리는 새 탐색(resolveNavigationTarget) 실행 **전에** 해야 한다 — 그러지
      // 않으면 새 탐색이 이전 탐색이 이미 만들어 둔(아직 커밋 안 된) occurrence cell을
      // 캐시 히트로 재사용할 수 있는데, 이후 이전 탐색을 rollback()하면 "자신이 새로
      // 만든 항목"이라 믿고 그 cell을 통째로 지워버려 새 탐색의 결과까지 함께
      // 무너뜨린다(3차 재검토에서 확인된 위험 — 실패/성공 분기 모두에 동일하게 적용된다).
      settlePending("rollback");
      const resolution = resolveNavigationTarget(snapshotRef.current, target);
      if (resolution === undefined) {
        // 존재하지 않는 path — 위에서 이미 이전 요청을 전부 정리했으므로 더 할 일이
        // 없다(무한 대기 방지).
        return;
      }
      commitResolution(snapshotRef.current, resolution, options.activate);
    },
    [settlePending, commitResolution],
  );
  const navigateReference = useCallback(
    (target: DocumentPath) => navigateTo(target, { activate: false }),
    [navigateTo],
  );
  const expandAndFocusPath = useCallback(
    (target: DocumentPath) => navigateTo(target, { activate: true }),
    [navigateTo],
  );
  useImperativeHandle(ref, () => ({ expandAndFocusPath }), [
    expandAndFocusPath,
  ]);
  /**
   * review 11차 재검토 fix(Critical): `canRecoverFocusNow`(13차 재검토 전 이름은
   * `treeOwnsFocus`)가 "지금 이 순간" 실제 focus 상태를
   * shadow-safe하게(`getRootNode().activeElement`) 재확인하려면 연결된(mounted) 앵커가
   * 필요하다 — item 자신의 DOM은 recovery 시점엔 이미 제거돼 있어 `getRootNode()`가
   * 원래 document/shadow root 대신 분리된 조각을 반환한다. tree container는 item 제거와
   * 무관하게 계속 mount돼 있으므로 앵커로 쓴다.
   */
  const containerRef = useRef<HTMLDivElement | null>(null);
  /**
   * review 10차 재검토 fix(Critical C-1/C-2 — 8~9차의 `document.activeElement` 사후
   * 스냅샷 추론 방식을 폐기): ArrowDown/Up/Home/End/ArrowRight/Left/type-ahead가
   * 전부 이 함수 하나로 실제 DOM focus를 옮긴다. 이 호출들은 전부 "지금 이 트리 안의
   * treeitem에서 발생한 keydown" 핸들러 안에서만 일어나므로(이벤트가 발생하려면 그
   * treeitem이 이미 focus돼 있어야 한다) 별도 소유권 판정이 필요 없다 — 8~9차처럼
   * `document.activeElement` 기반 가드를 여기 걸면(9차의 `treeContainerOwnsFocus`)
   * shadow DOM 안에서 전역 `document.activeElement`가 shadow host를 가리켜 containment
   * 판정이 항상 실패하고, 그 결과 keyboard 트리 내비게이션 자체가 완전히 죽는 회귀가
   * 났다(10차 재검토 C-1). PIT-004 복구 전용 경로(`focusRecoveredActiveItem`)만 별도로
   * `canRecoverFocusNow()`(아래, focusin/focusout 기반 명시적 추적)를 거친 뒤에 이 함수를
   * 부른다 — "복구해도 되는가"(사후 추론이 필요한 질문)와 "지금 트리 안에서 이동하는가"
   * (항상 참인 질문)를 명확히 분리한다.
   */
  const focusNode = useCallback((rawId: string) => {
    nodes.current.get(rawId)?.focus();
  }, []);
  /**
   * review 10차 재검토 fix(Critical C-1/C-2): 이 특정 JsonViewer 인스턴스가 "직전까지"
   * 실제로 DOM focus를 갖고 있었는지를 `document.activeElement`를 사후에 스냅샷으로
   * 훑어 추론하는 대신, focusin/focusout(React의 onFocus/onBlur는 React 17부터 이
   * 두 네이티브 이벤트에 대응해 버블링된다)으로 실시간 추적한다. 9차까지의 접근이 낸
   * 두 가지 근본 결함:
   * - (C-1) 전역 `document.activeElement`만 봐서, shadow DOM 안에 이 viewer를 렌더하면
   *   shadow host가 `document.activeElement`로 보여 tree container의 `.contains()`
   *   판정이 항상 실패한다. focusin/focusout은 리스너가 걸린 요소 기준 상대 좌표계로
   *   동작해 shadow 경계와 무관하다.
   * - (C-2) `activeElement === document.body`를 "이 트리의 item이 방금 제거된 무해한
   *   경우"로만 다뤘지만, 이 조건은 (b) 전혀 다른 viewer 인스턴스의 item이 제거된
   *   경우, (c) 애초에 아무 것도 focus되지 않은 경우에도 참이라 이 트리와 무관한
   *   상황에서 focus를 훔쳐온다. 인스턴스별로 독립된 이 ref는 "내가 실제로 focus를
   *   받은 적이 있는가"만 답하므로 다른 viewer/무-focus 상태와 섞이지 않는다.
   */
  const treeHasFocusRef = useRef(false);
  const focusTransitionEpochRef = useRef(0);
  const displacementAuthorizationRef =
    useRef<FocusDisplacementAuthorization | null>(null);
  const invalidateDisplacementAuthorization = useCallback(() => {
    focusTransitionEpochRef.current += 1;
    displacementAuthorizationRef.current = null;
  }, []);
  const handleTreeContainerFocus = useCallback(() => {
    invalidateDisplacementAuthorization();
    treeHasFocusRef.current = true;
  }, [invalidateDisplacementAuthorization]);
  /**
   * item 제거로 인해 브라우저가 focus를 강제로 되돌리는 blur(예: 활성 item이 데이터
   * 변경으로 실제 unmount될 때)는 흔히 `relatedTarget`이 `null`이거나(jsdom은 이
   * 경우 아예 focusout을 발생시키지 않는다 — 이 핸들러 자체가 호출되지 않아 ref가
   * 그대로 유지된다 — 실제 브라우저는 발생시키되 `relatedTarget`이 보통 `null`이다)
   * — 이런 "이 트리 밖 특정 요소로 확실히 옮겨갔다"는 신호가 없는 blur는 무시하고
   * 소유권을 유지한다. `relatedTarget`이 이 컨테이너 밖의 실제 요소일 때만(=진짜
   * 외부로 이동했다는 확실한 신호가 있을 때만) 소유권을 내려놓는다 — 그래야 item
   * 제거 뒤 조상으로의 정당한 focus 복구(예: R3의 비-StrictMode 케이스)가 이 blur
   * 자체 때문에 막히지 않는다.
   */
  const handleTreeContainerBlur = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      invalidateDisplacementAuthorization();
      const related = event.relatedTarget;
      if (related === null) {
        return;
      }
      if (related instanceof Node && event.currentTarget.contains(related)) {
        return;
      }
      treeHasFocusRef.current = false;
    },
    [invalidateDisplacementAuthorization],
  );
  /**
   * review 11차 재검토 fix(Critical): item 제거로 인한 blur(`relatedTarget === null`,
   * 정당한 복구 대상)와 "사용자가 트리 밖 비-focusable 영역을 클릭"으로 인한 blur(같은
   * 트리 안 item은 그대로 살아 있음, 복구 대상 아님)는 **브라우저 이벤트 수준에서 서로
   * 구분되지 않는다** — 둘 다 `relatedTarget=null, target.isConnected=true`로 동일하게
   * 관측된다(reviewer가 실제 Chromium에서 계측). blur 시점에 이 둘을 가르는 것은
   * 원리적으로 불가능하므로, `handleTreeContainerBlur`는 이 애매한 경우 판정을
   * 보류한다(`treeHasFocusRef`를 그대로 둔다) — 그 대신 "복구가 실제로 필요한 시점"인
   * 여기서 그 순간의 실제 DOM focus 상태를 다시 확인해 최종 판정한다.
   *
   * 애매한 blur 이후 이 트리 밖 다른 요소(예: 트리 밖 input)로 진짜 focus가 옮겨가면,
   * 그 전환은 이 트리 컨테이너를 거치지 않으므로(source도 target도 트리 밖) 이 트리의
   * onFocus/onBlur가 다시 호출될 기회가 없다 — 즉 이벤트 기반 추적만으로는 이 staleness를
   * 절대 바로잡을 수 없다(순수 이벤트 추적의 구조적 한계). 그래서 여기서 매번 "지금 이
   * 순간" 실제로 focus를 가진 요소가 누구인지 `getDeepActiveElement()`(shadow 경계를
   * 끝까지 따라 내려가 정확한 대상을 찾는다 — 12차 재검토 Critical, 위 헬퍼 참고)로
   * 재확인한다.
   *
   * review 13차 재검토 fix(Important): 이 함수는 **정확히 한 가지 질문**에만 답한다 —
   * "지금 이 순간 실제로 DOM focus를 이 트리 쪽으로 이동시켜도 되는가?" `treeHasFocusRef`를
   * 오염시킬지 말지는 이 반환값과 별개인 **내부 부수효과**다(아래 분기 3에서만 일어난다) —
   * 12차의 이름(`treeOwnsFocus`)과 docstring은 "소유권 유지(오염 방지)"와 "focus 이동
   * 승인"을 같은 `true`로 뭉뚱그렸는데, 호출자는 이 반환값을 오직
   * "지금 옮겨도 되는가"로만 해석한다 — 그래서 분기 2가 `true`를 반환하면 **트리 안
   * 다른 곳(예: 방금 사용자가 누른 펼침/접기 toggle 버튼)에 있던 정당한 focus를
   * 강제로 빼앗아 왔다**(13차 재검토 Important — reviewer가 실제 Chromium에서 확인:
   * toggle 버튼 클릭 → 무관한 데이터 변경으로 폼 강제 취소 → focus가 toggle 버튼에서
   * treeitem으로 튐). 그래서 반환값의 의미를 "이동 승인"으로 좁혔다 — 이름도
   * `canRecoverFocusNow`로 바꿔 "소유권 여부"가 아니라 "지금 옮겨도 되는가"라는 단일
   * 질문만 답한다는 것을 드러낸다.
   *
   * 3분기 판정:
   * 1. `null` 또는 `document.body` → 정말 아무 것도 focus 안 됐다(genuine 제거 직후이거나,
   *    애매한 blur 이후 다른 무엇도 진짜로 focus를 가져가지 않았다) — 이동을 승인한다
   *    (`true`).
   * 2. `container` 안(shadow 경계 고려한 `getDeepActiveElement()`이 이미 그 경계를
   *    풀어놨으므로 일반 `Node.contains()`로 충분하다) → 트리 안 다른 treeitem/toolbar/
   *    편집 폼 등에 **이미 진짜 focus가 있다**(예: StrictMode 이중 mount 직후, 또는 폼
   *    취소 직전에 트리 안 다른 곳으로 이미 focus가 옮겨간 경우) — 이동을 승인하지
   *    않는다(`false`, 12차까지는 여기서 `true`를 반환해 이 정당한 focus를 강제로
   *    빼앗았다). `treeHasFocusRef`는 건드리지 않는다(오염 방지는 그대로 유지 — 12차
   *    재검토 Important, 이 분기가 없으면 트리 안의 정당한 focus를 "소유권 상실"로
   *    오판해 이후 진짜 필요한 복구까지 막아버린다). 즉 "지금은 옮기지 마라, 하지만
   *    다음 기회를 위해 소유권 기록은 그대로 둬라"는 뜻이다.
   * 3. 그 외(진짜로 트리와 무관한 다른 무언가, 예: 트리 밖 input, 다른 viewer 인스턴스) →
   *    이동을 승인하지 않는다(`false`)ㅡ 소유권이 이미 넘어간 것이므로, 다음 호출을
   *    위해 `treeHasFocusRef`도 false로 바로잡는다(반복 재확인 비용을 줄이고
   *    staleness를 자기 교정한다).
   *
   * `handleTreeContainerBlur`의 `currentTarget.contains(related)`와 같은 containment
   * 기준을 쓴다(12차 재검토가 지적한 비대칭 — 그쪽엔 있고 여기엔 없던 검사를 맞춘다).
   *
   * `treeHasFocusRef`(첫 게이트)는 여전히 필요하다 — "지금 이 순간 아무 것도 focus 안
   * 되어 있다"는 것만으로는 (b) 다른 viewer의 item이 동시에 제거돼 그 viewer의 blur가
   * 방금 activeElement를 body로 만든 경우(10차 C-2 시나리오 A)와 "내가 진짜 focus를
   * 가졌었다가 잃은 경우"를 구분할 수 없다 — 이 인스턴스가 애초에 real focus를 받은
   * 적이 없다면(`treeHasFocusRef.current === false`) 그 우연의 일치를 자기 복구로
   * 오인하면 안 된다.
   */
  const canRecoverFocusNow = useCallback(() => {
    if (!treeHasFocusRef.current) {
      return false;
    }
    const container = containerRef.current;
    if (container === null) {
      return false;
    }
    const deepActive = getDeepActiveElement(container);
    if (deepActive === null || deepActive === container.ownerDocument.body) {
      return true;
    }
    if (container.contains(deepActive)) {
      // 트리 안 다른 곳에 이미 진짜 focus가 있다 — 그 focus를 빼앗지 않는다(이동 불허).
      // treeHasFocusRef는 건드리지 않는다 — 소유권 기록 자체는 그대로 유지한다(오염 방지).
      return false;
    }
    // 그 사이 이 트리와 무관한 다른 무언가가 진짜로 focus를 가져갔다 — staleness를
    // 자기 교정한다.
    treeHasFocusRef.current = false;
    return false;
  }, []);
  const viewerOwnsFocus = useCallback(() => {
    if (!treeHasFocusRef.current) return false;
    const container = containerRef.current;
    if (container === null) return false;
    const deepActive = getDeepActiveElement(container);
    if (deepActive === null || deepActive === container.ownerDocument.body)
      return true;
    if (container.contains(deepActive)) return true;
    treeHasFocusRef.current = false;
    return false;
  }, []);
  const focusRecovery = useMemo<FocusRecovery>(
    () => ({
      canRecoverFocusNow,
      viewerOwnsFocus,
      focusOwnerIfFocusWithin(subtree, owner) {
        const container = containerRef.current;
        if (container === null || subtree === null || owner === null) return;
        const deepActive = getDeepActiveElement(container);
        if (deepActive !== null && subtree.contains(deepActive)) owner.focus();
      },
      recordDisplacement(displacedItem, recoveredTo) {
        const container = containerRef.current;
        if (container === null || recoveredTo === null) {
          displacementAuthorizationRef.current = null;
          return;
        }
        const ancestorNode = nodes.current.get(recoveredTo.rawId);
        if (
          ancestorNode === undefined ||
          getDeepActiveElement(container) !== ancestorNode
        ) {
          displacementAuthorizationRef.current = null;
          return;
        }
        displacementAuthorizationRef.current = {
          displacedItem,
          recoveredTo,
          focusTransitionEpoch: focusTransitionEpochRef.current,
        };
      },
      restoreDisplacedItem(
        displacedItem,
        activeBeforeRegister,
        survivingAncestorBeforeRegister,
        target,
      ) {
        const authorization = displacementAuthorizationRef.current;
        displacementAuthorizationRef.current = null;
        const container = containerRef.current;
        if (container === null) {
          return;
        }
        const ancestorNode =
          activeBeforeRegister === null
            ? undefined
            : nodes.current.get(activeBeforeRegister.rawId);
        const ancestorStillFocused =
          ancestorNode !== undefined &&
          getDeepActiveElement(container) === ancestorNode;
        const authorized =
          authorization !== null &&
          authorization.focusTransitionEpoch ===
            focusTransitionEpochRef.current &&
          sameItem(authorization.displacedItem, displacedItem) &&
          sameItem(authorization.recoveredTo, activeBeforeRegister) &&
          sameItem(activeBeforeRegister, survivingAncestorBeforeRegister) &&
          sameItem(model.getActiveItem(), displacedItem) &&
          ancestorStillFocused;

        if (authorized && target !== null) {
          target.focus();
          if (getDeepActiveElement(container) === target) {
            return;
          }
        }
        // 사용자가 같은 조상으로 재진입한 경우 register가 복구한 model active도 그
        // 조상으로 되돌려 DOM focus와 roving tabIndex를 일치시킨다.
        if (
          ancestorStillFocused &&
          activeBeforeRegister !== null &&
          sameItem(activeBeforeRegister, survivingAncestorBeforeRegister)
        ) {
          model.setActiveItem(activeBeforeRegister);
        }
      },
    }),
    [canRecoverFocusNow, model, viewerOwnsFocus],
  );
  useEffect(() => {
    if (
      fallbackCancelFocusGenerationRef.current === null ||
      fallbackCancelFocusGenerationRef.current !==
        fallbackCancelFocusGeneration ||
      actions.transaction.status !== "idle"
    ) {
      return;
    }
    fallbackCancelFocusGenerationRef.current = null;
    // fallback button이 실제 focus를 가졌던 취소만 복구한다. commit 사이에 외부 focus가
    // 생겼으면 기존 canRecoverFocusNow 방어가 이동을 거부한다.
    if (!canRecoverFocusNow()) {
      return;
    }
    const active = model.getActiveItem();
    if (active !== null) {
      focusNode(active.rawId);
    }
  }, [
    actions.transaction.status,
    canRecoverFocusNow,
    fallbackCancelFocusGeneration,
    focusNode,
    model,
  ]);
  useEffect(() => {
    const generation = fallbackDismissFocusGenerationRef.current;
    if (generation === null || generation !== fallbackDismissFocusGeneration) {
      return;
    }
    if (actions.transaction.status !== "idle") {
      // dismiss handler 안에서 새 transaction이 재진입하면 이전 generation의
      // recovery 권한을 즉시 폐기해 나중 idle에서 focus하지 않는다.
      if (actions.transaction.generation !== generation) {
        fallbackDismissFocusGenerationRef.current = null;
      }
      return;
    }
    fallbackDismissFocusGenerationRef.current = null;
    if (!canRecoverFocusNow()) {
      return;
    }
    const active = model.getActiveItem();
    if (active !== null) {
      focusNode(active.rawId);
    }
  }, [
    actions.transaction,
    canRecoverFocusNow,
    fallbackDismissFocusGeneration,
    focusNode,
    model,
  ]);
  const onTypeAheadInput = useCallback(() => {
    if (typeAheadResetTimer.current !== null) {
      clearTimeout(typeAheadResetTimer.current);
    }
    typeAheadResetTimer.current = setTimeout(() => {
      model.resetTypeAheadBuffer();
      typeAheadResetTimer.current = null;
    }, TYPE_AHEAD_RESET_DELAY_MS);
  }, [model]);
  const root = snapshot.resolve(snapshot.rootValue, [], null);
  const ariaLabel =
    appearance.ariaLabel ??
    (rootName !== null && rootName !== false ? String(rootName) : "JSON tree");
  const pendingTransaction =
    actions.transaction.status === "pending" ? actions.transaction : null;
  const transactionOriginVisible =
    actions.transaction.status !== "idle" &&
    model.isItemVisible(
      toDocumentItemId(formatDocumentPath(actions.transaction.path)),
    );
  const fallbackPendingTransaction =
    pendingTransaction !== null &&
    (!transactionOriginVisible ||
      (pendingTransaction.kind === "remove" &&
        Object.is(snapshot.rootValue, pendingTransaction.expectedNextRoot)))
      ? pendingTransaction
      : null;
  const fallbackErrorTransaction =
    (actions.transaction.status === "rejected" ||
      actions.transaction.status === "failed") &&
    !transactionOriginVisible
      ? actions.transaction
      : null;
  useEffect(() => {
    if (fallbackErrorTransaction === null) {
      focusedFallbackErrorGenerationRef.current = null;
      return;
    }
    if (
      focusedFallbackErrorGenerationRef.current ===
      fallbackErrorTransaction.generation
    ) {
      return;
    }
    focusedFallbackErrorGenerationRef.current =
      fallbackErrorTransaction.generation;
    if (canRecoverFocusNow()) {
      fallbackErrorDismissButtonRef.current?.focus();
    }
  }, [canRecoverFocusNow, fallbackErrorTransaction]);
  const cancelFallbackTransaction = () => {
    if (fallbackPendingTransaction === null) {
      return;
    }
    const container = containerRef.current;
    if (
      container !== null &&
      fallbackCancelButtonRef.current !== null &&
      getDeepActiveElement(container) === fallbackCancelButtonRef.current
    ) {
      fallbackCancelFocusGenerationRef.current =
        fallbackPendingTransaction.generation;
      setFallbackCancelFocusGeneration(fallbackPendingTransaction.generation);
    }
    actions.cancelTransaction(fallbackPendingTransaction.generation);
  };
  const dismissFallbackError = () => {
    if (fallbackErrorTransaction === null) {
      return;
    }
    const container = containerRef.current;
    if (
      container !== null &&
      fallbackErrorDismissButtonRef.current !== null &&
      getDeepActiveElement(container) === fallbackErrorDismissButtonRef.current
    ) {
      fallbackDismissFocusGenerationRef.current =
        fallbackErrorTransaction.generation;
      setFallbackDismissFocusGeneration(fallbackErrorTransaction.generation);
    }
    actions.dismissTransaction(fallbackErrorTransaction.generation);
  };

  return (
    <div
      className="pretty-json-container object-container"
      onFocus={handleTreeContainerFocus}
      onBlur={handleTreeContainerBlur}
      ref={containerRef}
    >
      <div role="tree" aria-label={ariaLabel}>
        <div className="object-content">
          <DocumentNode
            node={root}
            snapshot={snapshot}
            depth={0}
            rootName={rootName}
            isRoot={true}
            siblingIndex={0}
            appearance={appearance}
            registerNode={registerNode}
            requestedExpansionPaths={requestedExpansionPaths}
            requestedExpansionTargetKey={requestedExpansionTargetKey}
            navigateReference={navigateReference}
            model={model}
            focusNode={focusNode}
            focusRecovery={focusRecovery}
            onTypeAheadInput={onTypeAheadInput}
          />
        </div>
      </div>
      {fallbackPendingTransaction === null ? null : (
        <span
          className="document-transaction-status document-transaction-fallback"
          role="status"
          aria-live="polite"
          {...Theme(appearance.theme, "transaction-status")}
        >
          {fallbackPendingTransaction.kind === "remove"
            ? labels.deleting
            : fallbackPendingTransaction.kind === "replace"
              ? labels.savingEdit
              : labels.savingItem}
          <button
            ref={fallbackCancelButtonRef}
            type="button"
            aria-label={labels.cancelChange}
            title={labels.cancelChange}
            onClick={cancelFallbackTransaction}
          >
            <Close />
          </button>
        </span>
      )}
      {fallbackErrorTransaction === null ? null : (
        <span
          className="document-transaction-error document-transaction-fallback"
          role="alert"
          {...Theme(appearance.theme, "transaction-error")}
        >
          <span {...Theme(appearance.theme, "transaction-error-label")}>
            {labels.transactionError(
              fallbackErrorTransaction.kind,
              toTerminalTransactionStatus(fallbackErrorTransaction.status),
            )}
            : {resolveMessage(fallbackErrorTransaction.message ?? '', labels)}
          </span>
          <button
            ref={fallbackErrorDismissButtonRef}
            type="button"
            aria-label={labels.dismissChangeError}
            title={labels.dismissChangeError}
            onClick={dismissFallbackError}
            {...Theme(appearance.theme, "transaction-error-dismiss")}
          >
            <Close />
          </button>
        </span>
      )}
    </div>
  );
}

interface MountedProjectedElements {
  readonly row: HTMLElement | null;
  readonly actions: HTMLElement | null;
}

interface NavigationAuthorization {
  readonly authorizationId: number;
  readonly focusOwnershipEpochAtIntent: number;
  readonly inputGenerationAtIntent: number;
  requestGeneration: number | null;
  readonly exploration: NavigationResolution | null;
}

interface PendingFocusDelivery {
  readonly authorizationId: number;
  readonly request: FocusRequest;
}

class VirtualLayoutEffectBridge {
  #handler: (effect: VirtualLayoutEffect) => void = () => undefined;

  apply = (effect: VirtualLayoutEffect): void => {
    this.#handler(effect);
  };

  setHandler(handler: (effect: VirtualLayoutEffect) => void): void {
    this.#handler = handler;
  }
}

function itemIdKey(id: ItemId): string {
  return `${id.kind}:${id.rawId}`;
}

function VirtualTree(
  { snapshot, rootName, appearance, virtualization }: JsonViewerProps,
  ref: ForwardedRef<InspectaHandle>,
) {
  if (virtualization === undefined || virtualization === false) {
    throw new Error("VirtualTree requires virtualization options");
  }
  const actions = useDocumentActions();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [layoutEffectBridge] = useState(() => new VirtualLayoutEffectBridge());
  const projectionAppearance = useMemo(
    () => ({
      name: appearance.name,
      collapsed: appearance.collapsed,
      shouldCollapse: appearance.shouldCollapse,
      groupArraysAfterLength: appearance.groupArraysAfterLength,
      sortKeys: appearance.sortKeys,
    }),
    [
      appearance.collapsed,
      appearance.groupArraysAfterLength,
      appearance.name,
      appearance.shouldCollapse,
      appearance.sortKeys,
    ],
  );
  const initialInputs = useMemo<ProjectionInputs>(
    () => ({
      snapshot,
      appearance: projectionAppearance,
      viewportHeight: virtualization.height,
      transaction: { status: "idle" },
      canChange: actions.canChange,
    }),
    [actions.canChange, projectionAppearance, snapshot, virtualization.height],
  );
  const projection = useMemo(() => {
    const layout = createDeterministicVirtualLayout({
      estimate: 24,
      effects: layoutEffectBridge,
    });
    return createVisibleTreeProjection(initialInputs, layout);
    // snapshot 교체는 새 logical generation이다. 나머지 입력은 replace-inputs event로 갱신한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot]);
  const frame = useSyncExternalStore(
    projection.subscribe,
    projection.read,
    projection.read,
  );
  // accessibility validation fix round 2(I3 잔여 2): navigation으로 발생한 diagnostic은
  // `SnapshotImpl`의 내부 버퍼(`drainDiagnostics()`)에 쌓이지만, virtualized
  // navigation은 위 `useSyncExternalStore`로 이 컴포넌트(`VirtualTree`)만
  // 재렌더시킬 뿐 조상인 `Inspecta`는 재렌더시키지 않는다.
  // `Inspecta.tsx`의 flush effect는 dependency 배열이 없어 "자신이
  // 재렌더될 때만" 실행되므로, virtual-tree 내부 상태 변화만으로 발생한
  // diagnostic은 그 effect에 절대 도달하지 못했다(구조적 gap, review/virtualization
  // 도입 이후 계속 있던 문제). `frame.revision`이 바뀔 때마다(=projection이 실제로
  // 작업했을 때마다) legacy 트리(`DocumentNode.tsx`)가 이미 쓰는 것과 같은
  // `actions.flushDiagnostics()`를 호출해 같은 콜백/failure-revision 채널로
  // 흘려보낸다. `drainDiagnostics()`는 호출 시 버퍼를 비우므로 `Inspecta.tsx`의
  // per-render flush와 동시에 있어도 자연히 중복 전달되지 않는다.
  useEffect(() => {
    actions.flushDiagnostics();
  }, [actions, frame.revision]);
  const viewerRootRef = useRef<HTMLDivElement>(null);
  const mountedElements = useRef(new Map<string, MountedProjectedElements>());
  const measuredElementIds = useRef(new Map<Element, ItemId>());
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const measurementFrameRef = useRef<number | null>(null);
  const viewportSyncFrameRef = useRef<number | null>(null);
  const pendingMeasurementsRef = useRef<{
    readonly revision: number;
    readonly rows: Map<
      string,
      { readonly id: ItemId; readonly height: number }
    >;
  } | null>(null);
  const authorizationIdRef = useRef(0);
  const focusOwnershipEpochRef = useRef(0);
  const authorizationRef = useRef<NavigationAuthorization | null>(null);
  const pendingFocusRef = useRef<PendingFocusDelivery | null>(null);
  const recoveryPinnedRef = useRef<{
    readonly id: ItemId;
    readonly generation: number;
  } | null>(null);
  const navigationResolutionGenerationRef = useRef(0);
  const navigationResolutionRef = useRef<ScheduledNavigationResolution | null>(
    null,
  );
  const typeAheadResetTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const activeItemRef = useRef<ItemId | null>(null);
  const focusedItemRef = useRef<ItemId | null>(null);
  const focusPinGenerationRef = useRef<{
    readonly projection: VisibleTreeProjection;
    readonly inputGeneration: number;
  } | null>(null);
  const committedProjectionGenerationRef = useRef({
    projection,
    inputGeneration: frame.inputGeneration,
  });
  const pendingFocusRepinProjectionRef = useRef<VisibleTreeProjection | null>(
    null,
  );
  const committedInputsRef = useRef(initialInputs);
  useIsomorphicLayoutEffect(() => {
    const projectedActive = frame.rows.find((row) => row.active);
    if (projectedActive !== undefined)
      activeItemRef.current = projectedActive.id;
  }, [frame.rows]);

  const invalidateFocusDelivery = useCallback(() => {
    navigationResolutionGenerationRef.current += 1;
    navigationResolutionRef.current?.cancel();
    navigationResolutionRef.current = null;
    authorizationRef.current?.exploration?.rollback();
    authorizationRef.current = null;
    pendingFocusRef.current = null;
    const pinned = recoveryPinnedRef.current;
    if (pinned !== null) {
      projection.send({
        type: "pin",
        id: pinned.id,
        reason: "focus-recovery",
        pinned: false,
      });
      recoveryPinnedRef.current = null;
    }
  }, [projection]);
  const revokeFocusDelivery = useCallback(() => {
    focusOwnershipEpochRef.current += 1;
    invalidateFocusDelivery();
  }, [invalidateFocusDelivery]);
  const authorizeNavigation = useCallback(
    (exploration: NavigationResolution | null): NavigationAuthorization => {
      invalidateFocusDelivery();
      const authorization: NavigationAuthorization = {
        authorizationId: ++authorizationIdRef.current,
        focusOwnershipEpochAtIntent: focusOwnershipEpochRef.current,
        inputGenerationAtIntent: projection.read().inputGeneration,
        requestGeneration: null,
        exploration,
      };
      authorizationRef.current = authorization;
      return authorization;
    },
    [invalidateFocusDelivery, projection],
  );

  useIsomorphicLayoutEffect(() => {
    const previousInputs = committedInputsRef.current;
    const root = viewerRootRef.current;
    const active = root === null ? null : getDeepActiveElement(root);
    const focusRecoveredActive =
      previousInputs.snapshot === initialInputs.snapshot &&
      !hasSameVisibleTreeLogicalShape(previousInputs, initialInputs) &&
      root !== null &&
      active !== null &&
      root.contains(active);
    if (
      previousInputs.snapshot !== initialInputs.snapshot ||
      previousInputs.canChange !== initialInputs.canChange ||
      !hasSameVisibleTreeLogicalShape(previousInputs, initialInputs)
    ) {
      pendingFocusRepinProjectionRef.current = projection;
    }
    revokeFocusDelivery();
    projection.send({
      type: "replace-inputs",
      inputs: initialInputs,
      focusRecoveredActive,
    });
    if (focusRecoveredActive) authorizeNavigation(null);
    committedInputsRef.current = initialInputs;
  }, [authorizeNavigation, initialInputs, projection, revokeFocusDelivery]);

  useIsomorphicLayoutEffect(() => {
    const committed = committedProjectionGenerationRef.current;
    if (pendingFocusRepinProjectionRef.current !== projection) {
      if (focusPinGenerationRef.current?.projection === projection) {
        focusPinGenerationRef.current = {
          projection,
          inputGeneration: frame.inputGeneration,
        };
      }
      committedProjectionGenerationRef.current = {
        projection,
        inputGeneration: frame.inputGeneration,
      };
      return;
    }
    if (frame.busy !== false) return;
    if (
      committed.projection === projection &&
      committed.inputGeneration === frame.inputGeneration
    ) {
      return;
    }
    const root = viewerRootRef.current;
    const active = root === null ? null : getDeepActiveElement(root);
    const focused = focusedItemRef.current;
    const focusedElements =
      focused === null
        ? undefined
        : mountedElements.current.get(itemIdKey(focused));
    const focusedProjected =
      focused !== null &&
      frame.rows.some((row) => !row.detached && sameItem(row.id, focused));
    const stillOwnsFocusedRow =
      focusedProjected &&
      root !== null &&
      active !== null &&
      root.contains(active) &&
      ((focusedElements?.row?.contains(active) ?? false) ||
        (focusedElements?.actions?.contains(active) ?? false));
    if (focused !== null && stillOwnsFocusedRow) {
      projection.send({
        type: "pin",
        id: focused,
        reason: "focus",
        pinned: true,
      });
      focusPinGenerationRef.current = {
        projection,
        inputGeneration: frame.inputGeneration,
      };
    } else if (focused !== null) {
      // shape-only replace-inputs는 pin을 비우지 않으므로(projection.ts의
      // `wipesPins`) 소유권을 잃은 focus pin은 여기서 명시적으로 해제한다.
      projection.send({
        type: "pin",
        id: focused,
        reason: "focus",
        pinned: false,
      });
      focusedItemRef.current = null;
      focusPinGenerationRef.current = null;
    }
    committedProjectionGenerationRef.current = {
      projection,
      inputGeneration: frame.inputGeneration,
    };
    pendingFocusRepinProjectionRef.current = null;
  }, [frame.busy, frame.inputGeneration, projection]);

  useIsomorphicLayoutEffect(() => {
    return actions.subscribeTransaction((transaction) => {
      projection.send({ type: "transaction", transaction });
    });
  }, [actions.subscribeTransaction, projection]);

  useIsomorphicLayoutEffect(() => {
    projection.send({
      type: "transaction",
      transaction: actions.transaction,
    });
  }, [actions.transaction, projection]);

  useIsomorphicLayoutEffect(
    () => () => {
      revokeFocusDelivery();
    },
    [revokeFocusDelivery],
  );

  useEffect(() => {
    return () => {
      if (typeAheadResetTimer.current !== null) {
        clearTimeout(typeAheadResetTimer.current);
        typeAheadResetTimer.current = null;
      }
    };
  }, [projection]);

  useIsomorphicLayoutEffect(() => {
    layoutEffectBridge.setHandler((effect) => {
      const viewport = viewportRef.current;
      if (viewport === null) return;
      const next =
        effect.type === "set-scroll-top"
          ? effect.value
          : viewport.scrollTop + effect.delta;
      if (viewport.scrollTop !== next) viewport.scrollTop = next;
      if (viewportSyncFrameRef.current !== null) {
        cancelAnimationFrame(viewportSyncFrameRef.current);
      }
      viewportSyncFrameRef.current = requestAnimationFrame(() => {
        viewportSyncFrameRef.current = null;
        const currentViewport = viewportRef.current;
        if (currentViewport === null) return;
        projection.send({
          type: "viewport",
          scrollTop: currentViewport.scrollTop,
          height: currentViewport.clientHeight || virtualization.height,
        });
      });
    });
    return () => {
      layoutEffectBridge.setHandler(() => undefined);
      if (viewportSyncFrameRef.current !== null) {
        cancelAnimationFrame(viewportSyncFrameRef.current);
        viewportSyncFrameRef.current = null;
      }
    };
  }, [layoutEffectBridge, projection, virtualization.height]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      const revision = frame.revision;
      let pending = pendingMeasurementsRef.current;
      if (pending === null || pending.revision !== revision) {
        pending = { revision, rows: new Map() };
        pendingMeasurementsRef.current = pending;
      }
      for (const entry of entries) {
        const id = measuredElementIds.current.get(entry.target);
        const height =
          entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        if (id !== undefined) pending.rows.set(itemIdKey(id), { id, height });
      }
      if (pending.rows.size !== 0 && measurementFrameRef.current === null) {
        measurementFrameRef.current = requestAnimationFrame(() => {
          measurementFrameRef.current = null;
          const current = pendingMeasurementsRef.current;
          pendingMeasurementsRef.current = null;
          if (current === null) return;
          projection.send({
            type: "measure",
            revision: current.revision,
            rows: [...current.rows.values()],
          });
        });
      }
    });
    resizeObserverRef.current = observer;
    for (const elements of mountedElements.current.values()) {
      if (elements.row !== null) observer.observe(elements.row);
    }
    return () => {
      resizeObserverRef.current = null;
      observer.disconnect();
      if (measurementFrameRef.current !== null) {
        cancelAnimationFrame(measurementFrameRef.current);
        measurementFrameRef.current = null;
      }
      pendingMeasurementsRef.current = null;
    };
  }, [frame.revision, projection]);

  const registerMountedElement = useCallback(
    (
      id: ItemId,
      target: ProjectedRowElementTarget,
      element: HTMLElement | null,
    ) => {
      const key = itemIdKey(id);
      const previous = mountedElements.current.get(key) ?? {
        row: null,
        actions: null,
      };
      const previousElement = previous[target];
      if (previousElement === element) return;
      if (target === "row" && previousElement !== null) {
        resizeObserverRef.current?.unobserve(previousElement);
        measuredElementIds.current.delete(previousElement);
      }
      const next = { ...previous, [target]: element };
      if (next.row === null && next.actions === null) {
        mountedElements.current.delete(key);
      } else {
        mountedElements.current.set(key, next);
      }
      if (target === "row") {
        projection.send({ type: "mounted", id, mounted: element !== null });
        if (element !== null) {
          measuredElementIds.current.set(element, id);
          resizeObserverRef.current?.observe(element);
        }
      }
    },
    [projection],
  );

  const viewerOwnsFocus = useCallback(
    (authorization: NavigationAuthorization): boolean => {
      const root = viewerRootRef.current;
      if (
        root === null ||
        authorizationRef.current?.authorizationId !==
          authorization.authorizationId ||
        authorization.focusOwnershipEpochAtIntent !==
          focusOwnershipEpochRef.current
      ) {
        return false;
      }
      const active = getDeepActiveElement(root);
      if (
        active === null ||
        active === root.ownerDocument.body ||
        root.contains(active)
      ) {
        return true;
      }
      // Viewer 밖에서 호출된 새 imperative/search 요청은 그 호출 자체가 새 focus 권한이다.
      // Viewer 안에서 시작한 요청 뒤 focus가 밖으로 이동하면 onBlur가 먼저 권한을 폐기한다.
      return (
        authorizationRef.current.authorizationId ===
        authorization.authorizationId
      );
    },
    [],
  );

  useIsomorphicLayoutEffect(() => {
    const request = frame.focusRequest;
    if (request === null) {
      pendingFocusRef.current = null;
      return;
    }
    const authorization = authorizationRef.current;
    if (authorization === null) return;
    if (
      authorization.focusOwnershipEpochAtIntent !==
      focusOwnershipEpochRef.current
    ) {
      invalidateFocusDelivery();
      return;
    }
    if (authorization.inputGenerationAtIntent !== frame.inputGeneration) return;
    if (authorization.requestGeneration === null) {
      authorization.requestGeneration = request.generation;
    }
    if (authorization.requestGeneration !== request.generation) return;
    pendingFocusRef.current = {
      authorizationId: authorization.authorizationId,
      request,
    };
    const recoveryPinned = recoveryPinnedRef.current;
    if (
      recoveryPinned === null ||
      recoveryPinned.generation !== request.generation ||
      !sameItem(recoveryPinned.id, request.id)
    ) {
      if (recoveryPinned !== null) {
        projection.send({
          type: "pin",
          id: recoveryPinned.id,
          reason: "focus-recovery",
          pinned: false,
        });
      }
      projection.send({
        type: "pin",
        id: request.id,
        reason: "focus-recovery",
        pinned: true,
      });
      recoveryPinnedRef.current = {
        id: request.id,
        generation: request.generation,
      };
    }
    if (!viewerOwnsFocus(authorization)) return;

    const mounted = mountedElements.current.get(itemIdKey(request.id));
    const target =
      request.target === "row"
        ? (mounted?.row ?? null)
        : (getEnabledActionButtons(mounted?.actions ?? null)[0] ?? null);
    if (target === null || !target.isConnected) return;
    const projectedRow = frame.rows.find((row) => sameItem(row.id, request.id));
    if (request.activate && projectedRow?.kind !== "document") return;

    // focus/select가 consumer callback으로 재진입해도 완료된 authorization을 지우지 않게
    // 먼저 one-shot으로 소비하고 speculative canonical 배정을 확정한다.
    authorizationRef.current = null;
    pendingFocusRef.current = null;
    authorization.exploration?.commit();
    target.focus();
    projection.send({
      type: "pin",
      id: request.id,
      reason: "focus-recovery",
      pinned: false,
    });
    recoveryPinnedRef.current = null;
    const root = viewerRootRef.current;
    if (
      request.activate &&
      projectedRow?.kind === "document" &&
      actions.canSelect &&
      root !== null &&
      getDeepActiveElement(root) === target
    ) {
      actions.select(projectedRow.node);
    }
  }, [
    actions,
    frame.focusRequest,
    frame.inputGeneration,
    frame.rows,
    invalidateFocusDelivery,
    viewerOwnsFocus,
  ]);

  const sendAuthorizedNavigation = useCallback(
    (intent: Exclude<TreeIntent, { readonly type: "focus-path" }>) => {
      authorizeNavigation(null);
      projection.send({ type: "intent", intent });
    },
    [authorizeNavigation, projection],
  );
  const sendAuthorizedPathNavigation = useCallback(
    (path: DocumentPath, activate: boolean) => {
      invalidateFocusDelivery();
      // normalization이 pending인 동안도 이전 projection focus generation은 즉시
      // 폐기한다. 현재 active를 그대로 set하면 expansion/frame은 변경하지 않는다.
      const active = activeItemRef.current;
      if (active !== null) {
        projection.send({
          type: "intent",
          intent: { type: "set-active", id: active },
        });
      }
      const resolutionGeneration = navigationResolutionGenerationRef.current;
      const task = scheduleNavigationResolution(
        snapshot,
        path,
        (resolution) => {
          // accessibility validation fix round 2(I3 잔여 2): target이 없어 terminal로 끝나는
          // 탐색(`resolution === undefined`, 예: enumeration이 throw하는 adapter
          // 자식을 찾으려던 시도)은 `projection.send(...)`를 전혀 호출하지 않는다 —
          // frame이 바뀌지 않으므로 `frame.revision`에 의존하는 flush effect가 이
          // 경로에서 생긴 diagnostic을 절대 잡지 못한다(`speculativelyExplore`가
          // rollback돼도 이미 emit된 diagnostic 자체는 버퍼에 남아 있다). stale
          // supersession/terminal/성공 세 branch 모두에서 이 exploration이 실제로
          // 만들었을 수 있는 diagnostic을 여기서 직접 flush해 조상 재렌더나 frame
          // 변화 여부와 무관하게 흘려보낸다. `drainDiagnostics()`는 호출 시 버퍼를
          // 비우므로 아래 `frame.revision` effect와 겹쳐도 중복 전달되지 않는다.
          actions.flushDiagnostics();
          if (
            resolutionGeneration !== navigationResolutionGenerationRef.current
          ) {
            resolution?.rollback();
            return;
          }
          navigationResolutionRef.current = null;
          if (resolution === undefined) {
            return;
          }
          authorizeNavigation(resolution);
          projection.send({
            type: "intent",
            intent: {
              type: "focus-path",
              path: resolution.node.path,
              activate,
            },
          });
        },
      );
      if (
        task.pending &&
        resolutionGeneration === navigationResolutionGenerationRef.current
      ) {
        navigationResolutionRef.current = task;
      } else if (
        resolutionGeneration !== navigationResolutionGenerationRef.current
      ) {
        task.cancel();
      }
    },
    [
      actions,
      authorizeNavigation,
      invalidateFocusDelivery,
      projection,
      snapshot,
    ],
  );
  const sendIntent = useCallback(
    (intent: TreeIntent) => {
      if (intent.type === "focus-path") {
        sendAuthorizedPathNavigation(intent.path, intent.activate);
        return;
      }
      if (
        intent.type === "move" ||
        intent.type === "type-ahead" ||
        intent.type === "activate" ||
        intent.type === "focus-actions"
      ) {
        if (intent.type === "type-ahead") {
          if (typeAheadResetTimer.current !== null) {
            clearTimeout(typeAheadResetTimer.current);
          }
          typeAheadResetTimer.current = setTimeout(() => {
            projection.send({
              type: "intent",
              intent: { type: "reset-type-ahead" },
            });
            typeAheadResetTimer.current = null;
          }, TYPE_AHEAD_RESET_DELAY_MS);
        }
        sendAuthorizedNavigation(intent);
        return;
      }
      if (intent.type === "set-active") invalidateFocusDelivery();
      projection.send({ type: "intent", intent });
    },
    [
      invalidateFocusDelivery,
      projection,
      sendAuthorizedNavigation,
      sendAuthorizedPathNavigation,
    ],
  );
  const setInteractionPin = useCallback(
    (id: ItemId, reason: PinReason, pinned: boolean) => {
      projection.send({ type: "pin", id, reason, pinned });
    },
    [projection],
  );
  const onFocusWithin = useCallback(
    (id: ItemId) => {
      const previous = focusedItemRef.current;
      const pinGeneration = focusPinGenerationRef.current;
      if (
        sameItem(previous, id) &&
        pinGeneration?.projection === projection &&
        pinGeneration.inputGeneration === frame.inputGeneration
      ) {
        return;
      }
      if (previous !== null) setInteractionPin(previous, "focus", false);
      setInteractionPin(id, "focus", true);
      focusedItemRef.current = id;
      focusPinGenerationRef.current = {
        projection,
        inputGeneration: frame.inputGeneration,
      };
    },
    [frame.inputGeneration, projection, setInteractionPin],
  );
  const focusOwnerBeforeCollapse = useCallback(
    (ownerId: ItemId) => {
      const root = viewerRootRef.current;
      const active = root === null ? null : getDeepActiveElement(root);
      if (active === null || !root?.contains(active)) return;
      const activeEntry = [...mountedElements.current.entries()].find(
        ([, elements]) =>
          elements.row !== null && elements.row.contains(active),
      );
      if (activeEntry === undefined) return;
      const rowByKey = new Map(
        frame.rows.map((row) => [itemIdKey(row.id), row] as const),
      );
      let current = rowByKey.get(activeEntry[0]);
      let insideOwner = false;
      while (current !== undefined && current.parent !== null) {
        if (sameItem(current.parent, ownerId)) {
          insideOwner = true;
          break;
        }
        current = rowByKey.get(itemIdKey(current.parent));
      }
      if (!insideOwner) return;
      projection.send({
        type: "intent",
        intent: { type: "set-active", id: ownerId },
      });
      mountedElements.current.get(itemIdKey(ownerId))?.row?.focus();
    },
    [frame.rows, projection],
  );
  const expandAndFocusPath = useCallback(
    (path: DocumentPath) => {
      sendAuthorizedPathNavigation(path, true);
    },
    [sendAuthorizedPathNavigation],
  );
  useImperativeHandle(ref, () => ({ expandAndFocusPath }), [
    expandAndFocusPath,
  ]);

  const observeViewport = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    projection.send({
      type: "viewport",
      scrollTop: viewport.scrollTop,
      height: viewport.clientHeight || virtualization.height,
    });
  }, [projection, virtualization.height]);
  useIsomorphicLayoutEffect(observeViewport, [observeViewport]);

  const ariaLabel =
    appearance.ariaLabel ??
    (rootName !== null && rootName !== false ? String(rootName) : "JSON tree");
  const handleFocusOut = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
        const focused = focusedItemRef.current;
        if (focused !== null) {
          setInteractionPin(focused, "focus", false);
          focusedItemRef.current = null;
          focusPinGenerationRef.current = null;
        }
        revokeFocusDelivery();
      }
    },
    [revokeFocusDelivery, setInteractionPin],
  );

  return (
    <div
      ref={viewerRootRef}
      className="pretty-json-container object-container"
      onBlur={handleFocusOut}
    >
      <div
        ref={viewportRef}
        data-inspecta-virtual-viewport
        style={{
          height: virtualization.height,
          overflowY: "auto",
          overflowAnchor: "none",
        }}
        onScroll={observeViewport}
      >
        <div
          role="tree"
          aria-label={ariaLabel}
          aria-busy={frame.busy === false ? undefined : true}
          data-inspecta-virtual-spacer
          style={{ position: "relative", height: frame.totalHeight }}
        >
          {frame.rows.map((row) => (
            <ProjectedDocumentRow
              key={itemIdKey(row.id)}
              row={row}
              snapshot={snapshot}
              rootName={rootName}
              appearance={appearance}
              sendIntent={sendIntent}
              registerMountedElement={registerMountedElement}
              setInteractionPin={setInteractionPin}
              onFocusWithin={onFocusWithin}
              focusOwnerBeforeCollapse={focusOwnerBeforeCollapse}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

const LegacyRecursiveTreeView = forwardRef(LegacyRecursiveTree);
const VirtualTreeView = forwardRef(VirtualTree);

function JsonViewerImpl(
  props: JsonViewerProps,
  ref: ForwardedRef<InspectaHandle>,
) {
  return props.virtualization === undefined ||
    props.virtualization === false ? (
    <LegacyRecursiveTreeView {...props} ref={ref} />
  ) : (
    <VirtualTreeView {...props} ref={ref} />
  );
}

const JsonViewer = forwardRef(JsonViewerImpl);

export default JsonViewer;
