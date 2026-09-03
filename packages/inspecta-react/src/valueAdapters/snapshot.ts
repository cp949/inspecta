import {
  compiledAdapterSymbol,
  type CompiledCollectionShape,
  type CompiledShape,
  type CompiledValueAdapter,
  type ChildAccessValueSnapshot,
  type InternalValueAdapter,
  type ResolvedChild,
  type ResolvedCollectionStructure,
  type ResolvedNode,
  type SpeculativeExploration,
} from "./internalTypes.js";
import {
  type AdapterChildCollectionResult,
  type BuiltInChildCollectionResult,
  collectAdapterChildren as materializeAdapterChildren,
  collectBuiltInAdapterChildren as materializeBuiltInAdapterChildren,
  collectBuiltInChildren as materializeBuiltInChildren,
  createIndexedChildReader,
  createSequentialChildReader,
  createTraversalTables,
  inspectBuiltInValue,
  type InternedPath,
  type MaterializedChild,
  type TraversalTables,
} from "./traversal.js";
import {
  createEagerChildAccess,
  createIndexedChildAccess,
  createSequentialChildAccess,
} from "../visibleTree/childAccess.js";
import type { ChildAccess } from "../visibleTree/types.js";
import { builtInValueAdapters } from "./builtins.js";
import { copyDenseOwnDataArray } from "./denseArray.js";
import { inspectSynchronousResult } from "./syncResult.js";
import {
  InvalidSemanticPresentationError,
  materializePresentationInput as materializeSemanticPresentationInput,
} from "./semanticValidation.js";
import { orderResolvedChildren } from "./orderChildren.js";
import type {
  AdapterDiagnostic,
  DocumentPath,
  ParentKind,
  ReferencePresentation,
  SemanticPresentation,
  ValueAdapter,
} from "./types.js";

const EMPTY_CHILDREN = Object.freeze([]) as readonly ResolvedChild[];
const INVALID_SUMMARY = "Unreadable";
const OPAQUE_SUMMARY = "Unavailable";
const RESERVED_ADAPTER_ID_PREFIX = "inspecta.";
type ResolvedDocumentKind = Exclude<ResolvedNode["documentKind"], "reference">;

function drainChildAccess(access: ChildAccess): readonly ResolvedChild[] {
  let result = access.request(
    {
      type: "range",
      start: 0,
      count: access.exactCount ?? Number.MAX_SAFE_INTEGER,
    },
    { maxSteps: 256 },
  );
  const children = [...result.children];
  while (result.status === "pending") {
    result = result.continuation.continue({ maxSteps: 256 });
    children.push(...result.children);
  }
  return Object.freeze(children) as readonly ResolvedChild[];
}

function collectionPresentationShape(cell: OccurrenceCell): SemanticPresentation["shape"] {
  return cell.state.presentation.status === "reference"
    ? "collection"
    : cell.state.presentation.shape;
}

interface SemanticNodeState {
  readonly documentKind: ResolvedDocumentKind;
  readonly presentation: SemanticPresentation;
  readonly delimiters?: readonly [open: string, close: string];
}

interface ReferenceNodeState {
  readonly documentKind: "reference";
  readonly presentation: ReferencePresentation;
}

type NodeState = SemanticNodeState | ReferenceNodeState;

interface OccurrenceCell {
  readonly pathInfo: InternedPath;
  readonly parentKind: ParentKind;
  readonly value: unknown;
  readonly node: ResolvedNode;
  adapterId: string | null;
  isBuiltIn: boolean;
  compiledAdapter?: CompiledValueAdapter<unknown>;
  adapterFailure?: ResolvedNode["adapterFailure"];
  state: NodeState;
  children?: readonly ResolvedChild[];
}

/** review fix(Important-1): `exploreWithoutCommitting`가 롤백을 위해 복원하는 필드 부분집합. */
type MutableCellFields = Pick<
  OccurrenceCell,
  "adapterId" | "isBuiltIn" | "compiledAdapter" | "adapterFailure" | "state" | "children"
>;

interface ExplorationTransaction {
  readonly newCacheKeys: Set<string>;
  readonly mutatedPreExistingCells: Map<OccurrenceCell, MutableCellFields>;
  readonly addedReferenceIdentities: object[];
  outcome: "active" | "committed" | "rolled-back";
}

type MatchResult =
  | { readonly ok: true; readonly matched: boolean }
  | {
      readonly ok: false;
      readonly code: "ADAPTER_THROW" | "ASYNC_RESULT" | "INVALID_RESULT";
      readonly cause?: unknown;
    };

type PresentationResult =
  | {
      readonly ok: true;
      readonly presentation: SemanticPresentation;
      readonly delimiters?: readonly [open: string, close: string];
      readonly documentKind: ResolvedDocumentKind;
    }
  | {
      readonly ok: false;
      readonly code: "ADAPTER_THROW" | "ASYNC_RESULT" | "INVALID_RESULT";
      readonly cause?: unknown;
    };

type BuiltInStateResult =
  | {
      readonly ok: true;
      readonly state: SemanticNodeState;
      readonly adapterId: string | null;
      readonly compiledAdapter?: CompiledValueAdapter<unknown>;
    }
  | {
      readonly ok: false;
      readonly code: "UNREADABLE_VALUE";
      readonly cause?: unknown;
      readonly shape: SemanticPresentation["shape"];
    };

class SnapshotImpl<Root> implements ChildAccessValueSnapshot<Root> {
  readonly id = Symbol("value-snapshot");
  readonly rootValue: Root;

  private readonly consumerAdapters: readonly CompiledValueAdapter<unknown>[];
  private readonly traversal: TraversalTables;
  private readonly diagnostics: AdapterDiagnostic[] = [];
  private readonly diagnosticKeys = new Set<string>();
  private readonly failureState = { revision: 0 };
  private readonly occurrences = new Map<string, OccurrenceCell>();
  private readonly referenceTargets = new WeakMap<object, DocumentPath>();
  // review fix(Important-1, 3차 재검토로 speculativelyExplore로 일반화): speculativelyExplore()
  // 호출이 진행되는 동안(explore() 콜백이 실행되는 짧은 동기 구간) 발생하는 occurrence
  // 캐시/canonical 배정 변화를 기록해 두는 스택. 스택인 이유는 중첩 호출(현재 실제
  // 호출자는 없지만 방어적으로 지원)에서도 각 트랜잭션이 "자신이 일으킨 변화"만 정확히
  // 롤백하도록 하기 위함이다 — 항목은 항상 가장 안쪽(top) 트랜잭션 하나에만 기록된다.
  // explore() 콜백이 끝나면 즉시 스택에서 pop되지만(기록 창은 여기서 닫힌다), 실제
  // 커밋/롤백 여부는 호출자가 반환된 핸들로 나중에 결정할 수 있다.
  //
  // 두 종류를 구분해서 기록한다.
  // - newCacheKeys: 이 트랜잭션 안에서 `occurrences`에 처음 생긴 항목 — 롤백 시 항목
  //   자체를 삭제한다.
  // - mutatedPreExistingCells: 트랜잭션 시작 전부터 있던 cell인데 `children()`가 그
  //   `.children`(과 실패 시 `.state`/`.adapterId`/`.adapterFailure`)을 처음으로
  //   채운 경우 — cell 객체 자체는 다른 이미 계산된 occurrence(예: 아직 한 번도
  //   펼쳐지지 않은 조상)의 children 배열이 이 cell을 직접 참조하고 있을 수 있으므로
  //   `occurrences`에서 통째로 지우면 안 되고(그 배열이 가리키는 대상이 사라져 이후
  //   실제 렌더가 영구히 빈 children을 보게 된다), 변경 전 필드 값을 복원해야 한다.
  private readonly explorationStack: ExplorationTransaction[] = [];
  private readonly hiddenAdapterPaths = new Map<
    string,
    WeakMap<object, DocumentPath[]>
  >();
  private readonly onDiagnostic?: (diagnostic: AdapterDiagnostic) => void;

  constructor(
    rootValue: Root,
    adapters: readonly ValueAdapter[],
    onDiagnostic?: (diagnostic: AdapterDiagnostic) => void,
  ) {
    this.rootValue = rootValue;
    this.consumerAdapters = compileConsumerAdapters(adapters);
    this.traversal = createTraversalTables();
    this.onDiagnostic = onDiagnostic;
  }

  resolve(
    value: unknown,
    path: DocumentPath,
    parentKind: ParentKind,
  ): ResolvedNode {
    const pathInfo = this.traversal.internPath(path);
    return this.resolveOccurrence(value, pathInfo, parentKind).node;
  }

  resolvePath(path: DocumentPath): ResolvedNode | undefined {
    let node = this.resolve(this.rootValue, [], null);
    for (const segment of path) {
      if (node.documentKind !== "collection") {
        return undefined;
      }
      const identityKey = this.traversal.segmentIdentityKey(segment);
      const child = this.children(node).find(
        (candidate) =>
          this.traversal.segmentIdentityKey(candidate.segment) === identityKey,
      );
      if (child === undefined) {
        return undefined;
      }
      node = child.node;
    }
    return node;
  }

  children(node: ResolvedNode): readonly ResolvedChild[] {
    const pathInfo = this.traversal.internPath(node.path);
    const cacheKey = createOccurrenceCacheKey(pathInfo, node.parentKind);
    const cell = this.occurrences.get(cacheKey);
    if (cell === undefined || cell.state.documentKind !== "collection") {
      return EMPTY_CHILDREN;
    }
    if (cell.children !== undefined) {
      return cell.children;
    }
    this.captureCellIfPreExisting(cacheKey, cell);
    const access = this.childAccess(node, { sortKeys: false });
    const resolved = drainChildAccess(access);
    cell.children = Object.freeze(resolved) as readonly ResolvedChild[];
    return cell.children;
  }

  childAccess(
    node: ResolvedNode,
    options: { readonly sortKeys: boolean },
  ): ChildAccess {
    const pathInfo = this.traversal.internPath(node.path);
    const cacheKey = createOccurrenceCacheKey(pathInfo, node.parentKind);
    const cell = this.occurrences.get(cacheKey);
    if (cell === undefined || cell.state.documentKind !== "collection") {
      return createEagerChildAccess(EMPTY_CHILDREN);
    }
    const transaction = this.explorationStack[this.explorationStack.length - 1];
    this.captureCellIfPreExisting(cacheKey, cell);

    if (options.sortKeys) {
      return createEagerChildAccess(
        orderResolvedChildren(
          this.materializeChildren(cell, cacheKey),
          true,
          cell.state.presentation.kind,
        ),
      );
    }

    const collection = cell.compiledAdapter?.builtIn?.collection;
    if (cell.isBuiltIn && collection === "indexed") {
      try {
        const reader = createIndexedChildReader(
          cell.value,
          cell.adapterId ?? "inspecta.unknown",
          this.traversal,
        );
        return createIndexedChildAccess({
          exactCount: reader.exactCount,
          read: (index) =>
            this.resolveChildWithinExploration(transaction, cell, reader.read(index)),
          fail: (cause) =>
            this.failChildAccess(
              transaction,
              cacheKey,
              cell,
              cause,
            ),
        });
      } catch (cause) {
        return createEagerChildAccess(
          this.failChildAccess(transaction, cacheKey, cell, cause),
        );
      }
    }

    if (cell.isBuiltIn && (collection === "map" || collection === "set")) {
      try {
        const reader = createSequentialChildReader(
          cell.value,
          cell.adapterId ?? "inspecta.unknown",
          this.traversal,
        );
        return createSequentialChildAccess({
          exactCount: reader.exactCount,
          createCursor: () => {
            if (transaction?.outcome === "rolled-back") {
              return { next: () => undefined };
            }
            const cursor = reader.createCursor();
            return {
              next: () => {
                const child = cursor.next();
                return child === undefined
                  ? undefined
                  : this.resolveChildWithinExploration(transaction, cell, child);
              },
            };
          },
          fail: (cause) =>
            this.failChildAccess(
              transaction,
              cacheKey,
              cell,
              cause,
            ),
        });
      } catch (cause) {
        return createEagerChildAccess(
          this.failChildAccess(transaction, cacheKey, cell, cause),
        );
      }
    }

    return createEagerChildAccess(this.materializeChildren(cell, cacheKey));
  }

  private resolveChildWithinExploration(
    transaction: ExplorationTransaction | undefined,
    cell: OccurrenceCell,
    child: MaterializedChild,
  ): ResolvedChild | undefined {
    if (transaction?.outcome === "rolled-back") {
      return undefined;
    }
    return this.withExplorationTransaction(transaction, () =>
      this.resolveChild(cell, child),
    );
  }

  private failChildAccess(
    transaction: ExplorationTransaction | undefined,
    cacheKey: string,
    cell: OccurrenceCell,
    cause: unknown,
  ): readonly ResolvedChild[] {
    if (transaction?.outcome === "rolled-back") {
      return EMPTY_CHILDREN;
    }
    return this.withExplorationTransaction(transaction, () => {
      this.captureCellIfPreExisting(cacheKey, cell);
      return this.failOccurrence(
        cell,
        {
          adapterId: null,
          phase: "children",
          path: cell.pathInfo.path,
          code: "UNREADABLE_VALUE",
          cause,
        },
        "invalid",
        collectionPresentationShape(cell),
      );
    });
  }

  private withExplorationTransaction<T>(
    transaction: ExplorationTransaction | undefined,
    action: () => T,
  ): T {
    if (transaction === undefined || transaction.outcome !== "active") {
      return action();
    }
    this.explorationStack.push(transaction);
    try {
      return action();
    } finally {
      this.explorationStack.pop();
    }
  }

  private materializeChildren(
    cell: OccurrenceCell,
    cacheKey: string,
  ): readonly ResolvedChild[] {
    if (cell.children !== undefined) {
      return cell.children;
    }
    // review fix(Important-1): 이 cell이 활성 트랜잭션 시작 전부터 있던 것이면(=이번
    // 트랜잭션이 만든 게 아니면), 지금부터 이 함수가 채우는 `.children`(과 실패 시
    // `.state`/`.adapterId`/`.adapterFailure`)이 처음 겪는 변경이다 — 롤백을 위해
    // 변경 전 값을 스냅샷해 둔다.
    this.captureCellIfPreExisting(cacheKey, cell);

    if (
      cell.compiledAdapter !== undefined &&
      cell.compiledAdapter.shape.kind === "collection"
    ) {
      const children = cell.isBuiltIn
        ? materializeBuiltInAdapterChildren(
            cell.value,
            cell.adapterId ?? "inspecta.unknown",
            cell.compiledAdapter.shape.children,
            this.traversal,
          )
        : this.collectConsumerChildren(cell, cell.compiledAdapter.shape);
      if (!children.ok) {
        return this.failOccurrence(
          cell,
          {
            adapterId: cell.isBuiltIn ? null : cell.adapterId,
            phase: "children",
            path: cell.pathInfo.path,
            code: children.code,
            cause: children.cause,
          },
          cell.isBuiltIn ? "invalid" : "opaque",
          collectionPresentationShape(cell),
        );
      }
      cell.children = this.resolveChildren(cell, children.children);
      return cell.children;
    }

    const children = this.collectBuiltInChildren(cell);
    if (!children.ok) {
      return this.failOccurrence(
        cell,
        {
          adapterId: null,
          phase: "children",
          path: cell.pathInfo.path,
          code: children.code,
          cause: children.cause,
        },
        "invalid",
        collectionPresentationShape(cell),
      );
    }
    cell.children = this.resolveChildren(cell, children.children);
    return cell.children;
  }

  collectionStructure(node: ResolvedNode): ResolvedCollectionStructure {
    const pathInfo = this.traversal.internPath(node.path);
    const cell = this.occurrences.get(
      createOccurrenceCacheKey(pathInfo, node.parentKind),
    );
    if (
      cell === undefined ||
      cell.state.documentKind !== "collection" ||
      !cell.isBuiltIn
    ) {
      return Object.freeze({ kind: "other" });
    }

    if (cell.adapterId === "inspecta.array") {
      try {
        const length = Reflect.get(cell.value as object, "length");
        return Number.isInteger(length) && (length as number) >= 0
          ? Object.freeze({ kind: "array", length: length as number })
          : Object.freeze({
              kind: "unreadable",
              cause: new Error("array length must be a non-negative integer"),
            });
      } catch (cause) {
        return Object.freeze({ kind: "unreadable", cause });
      }
    }

    if (cell.adapterId !== "inspecta.object") {
      return Object.freeze({ kind: "other" });
    }

    try {
      const factory = this.traversal.createChildFactory<object>(
        "inspecta.object",
        cell.value,
      );
      const slots: Extract<
        ResolvedCollectionStructure,
        { readonly kind: "object" }
      >["slots"][number][] = [];
      for (const key of Reflect.ownKeys(cell.value as object)) {
        const descriptor = Object.getOwnPropertyDescriptor(cell.value, key);
        if (descriptor === undefined) {
          throw new Error("missing own property descriptor");
        }
        if (!descriptor.enumerable) {
          continue;
        }
        if ("value" in descriptor) {
          slots.push(Object.freeze({ kind: "child" }));
          continue;
        }
        const segment =
          typeof key === "string"
            ? factory.property(key, undefined).segment
            : factory.symbol(key, undefined).segment;
        slots.push(
          Object.freeze({
            kind: "omitted",
            path: this.traversal.appendPath(cell.pathInfo, segment).path,
          }),
        );
      }
      return Object.freeze({
        kind: "object",
        slots: Object.freeze(slots),
      });
    } catch (cause) {
      return Object.freeze({ kind: "unreadable", cause });
    }
  }

  drainDiagnostics(): readonly AdapterDiagnostic[] {
    const drained = Object.freeze([
      ...this.diagnostics,
    ]) as readonly AdapterDiagnostic[];
    this.diagnostics.length = 0;
    return drained;
  }

  speculativelyExplore<T>(explore: () => T): SpeculativeExploration<T> {
    const transaction: ExplorationTransaction = {
      newCacheKeys: new Set<string>(),
      mutatedPreExistingCells: new Map<OccurrenceCell, MutableCellFields>(),
      addedReferenceIdentities: [] as object[],
      outcome: "active",
    };
    this.explorationStack.push(transaction);
    let result: T;
    try {
      result = explore();
    } finally {
      // "기록 창"은 여기서 끝난다 — explore()가 동기적으로만 실행되고 이 try 블록을
      // 벗어나지 않는 한 다른 트랜잭션이 끼어들 수 없다. 스택에서 즉시 pop하지만,
      // 이 트랜잭션이 만든 변화 자체를 되돌릴지 확정할지는 호출자가 나중에
      // commit()/rollback()으로 결정한다(즉시 롤백하지 않는다).
      this.explorationStack.pop();
    }
    return {
      result,
      commit: () => {
        // 아무 것도 되돌리지 않는다 — 변화는 이미 실제 occurrences/referenceTargets에
        // 반영돼 있으므로 "확정"은 그저 이후 rollback() 호출을 막는 것뿐이다.
        if (transaction.outcome === "active") {
          transaction.outcome = "committed";
        }
      },
      rollback: () => {
        if (transaction.outcome !== "active") {
          return;
        }
        transaction.outcome = "rolled-back";
        for (const cacheKey of transaction.newCacheKeys) {
          this.occurrences.delete(cacheKey);
        }
        for (const [cell, original] of transaction.mutatedPreExistingCells) {
          Object.assign(cell, original);
        }
        for (const identity of transaction.addedReferenceIdentities) {
          this.referenceTargets.delete(identity);
        }
      },
    };
  }

  exploreWithoutCommitting<T>(explore: () => T): T {
    const exploration = this.speculativelyExplore(explore);
    exploration.rollback();
    return exploration.result;
  }

  /**
   * review fix(Important-1): `cell`이 활성 트랜잭션이 새로 만든 게 아니라면(=트랜잭션
   * 시작 전부터 `occurrences`에 있었다면), 지금부터 가해질 변경 전 필드 값을 트랜잭션당
   * 최초 1회만 스냅샷한다. 이미 이 트랜잭션이 만든 cell이면(롤백 시 항목째로 삭제되므로)
   * 아무 것도 하지 않는다.
   */
  private captureCellIfPreExisting(cacheKey: string, cell: OccurrenceCell): void {
    const transaction = this.explorationStack[this.explorationStack.length - 1];
    if (transaction === undefined) {
      return;
    }
    if (transaction.newCacheKeys.has(cacheKey)) {
      return;
    }
    if (transaction.mutatedPreExistingCells.has(cell)) {
      return;
    }
    transaction.mutatedPreExistingCells.set(cell, {
      adapterId: cell.adapterId,
      isBuiltIn: cell.isBuiltIn,
      compiledAdapter: cell.compiledAdapter,
      adapterFailure: cell.adapterFailure,
      state: cell.state,
      children: cell.children,
    });
  }

  reportCopyDiagnostic(
    node: ResolvedNode,
    code: AdapterDiagnostic["code"],
    cause?: unknown,
  ): void {
    this.reportAdapterFailure(node, "copy", code, cause);
  }

  reportAdapterFailure(
    node: ResolvedNode,
    phase: AdapterDiagnostic["phase"],
    code: AdapterDiagnostic["code"],
    cause?: unknown,
  ): void {
    const pathInfo = this.traversal.internPath(node.path);
    const cell = this.occurrences.get(
      createOccurrenceCacheKey(pathInfo, node.parentKind),
    );
    if (cell === undefined || cell.state.documentKind === "reference") {
      return;
    }
    this.applyFailure(
      cell,
      cell.adapterId,
      code,
      cause,
      phase,
      cell.isBuiltIn ? "invalid" : "opaque",
      cell.state.presentation.shape,
    );
  }

  reportRenderFailure(node: ResolvedNode, cause: unknown): void {
    this.reportAdapterFailure(node, "render", "ADAPTER_THROW", cause);
  }

  getFailureRevision(): number {
    return this.failureState.revision;
  }

  private resolveOccurrence(
    value: unknown,
    pathInfo: InternedPath,
    parentKind: ParentKind,
  ): OccurrenceCell {
    const cacheKey = createOccurrenceCacheKey(pathInfo, parentKind);
    const cached = this.occurrences.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const cell = createOccurrenceCell(value, pathInfo, parentKind);
    this.occurrences.set(cacheKey, cell);
    this.explorationStack[this.explorationStack.length - 1]?.newCacheKeys.add(cacheKey);

    for (const adapter of this.consumerAdapters) {
      const matched = matchAdapter(adapter, value, pathInfo.path, parentKind);
      if (!matched.ok) {
        cell.adapterId = adapter.id;
        cell.compiledAdapter = adapter;
        this.applyFailure(
          cell,
          adapter.id,
          matched.code,
          matched.cause,
          "match",
          "opaque",
          shapeForAdapter(adapter),
        );
        return cell;
      }
      if (!matched.matched) {
        continue;
      }

      cell.adapterId = adapter.id;
      cell.compiledAdapter = adapter;
      if (adapter.exposeRaw) {
        if (this.applyReference(cell)) {
          return cell;
        }
      } else if (this.detectHiddenSemanticCycle(adapter.id, value, pathInfo)) {
        // hidden-raw occurrence는 공유 reference index에 참여하지 않으므로, 같은
        // adapter가 조상 경로의 동일 값에 재진입하면 semantic cycle로 fail-closed한다.
        // Reference로 표현하면 redaction된 값의 identity가 노출되기 때문이다.
        this.applyFailure(
          cell,
          adapter.id,
          "INVALID_RESULT",
          undefined,
          "children",
          "opaque",
          shapeForAdapter(adapter),
        );
        return cell;
      }
      const presented = materializePresentation(
        adapter.shape,
        value,
        pathInfo.path,
        parentKind,
        this.id,
      );
      if (!presented.ok) {
        this.applyFailure(
          cell,
          adapter.id,
          presented.code,
          presented.cause,
          "present",
          "opaque",
          shapeForAdapter(adapter),
        );
        return cell;
      }

      cell.state = {
        documentKind: presented.documentKind,
        presentation: presented.presentation,
        delimiters: presented.delimiters,
      };
      return cell;
    }

    if (this.applyReference(cell)) {
      return cell;
    }

    const builtIn = materializeBuiltInState(
      value,
      pathInfo.path,
      parentKind,
      this.id,
    );
    if (!builtIn.ok) {
      this.applyFailure(
        cell,
        null,
        builtIn.code,
        builtIn.cause,
        "present",
        "invalid",
        builtIn.shape,
      );
      return cell;
    }

    cell.adapterId = builtIn.adapterId;
    cell.isBuiltIn = true;
    cell.compiledAdapter = builtIn.compiledAdapter;
    cell.state = builtIn.state;
    return cell;
  }

  private detectHiddenSemanticCycle(
    adapterId: string,
    value: unknown,
    pathInfo: InternedPath,
  ): boolean {
    if (!isReferenceable(value)) {
      return false;
    }
    let pathsByValue = this.hiddenAdapterPaths.get(adapterId);
    if (pathsByValue === undefined) {
      pathsByValue = new WeakMap();
      this.hiddenAdapterPaths.set(adapterId, pathsByValue);
    }
    const visitedPaths = pathsByValue.get(value);
    if (visitedPaths === undefined) {
      pathsByValue.set(value, [pathInfo.path]);
      return false;
    }
    // 조상 경로의 동일 (adapter, value) occurrence만 cycle이다. 형제 중복은
    // 유한하므로 각각 redaction 표현을 유지한다.
    const isCycle = visitedPaths.some(
      (stored) =>
        stored.length < pathInfo.path.length &&
        isPathPrefix(stored, pathInfo.path, this.traversal),
    );
    if (!isCycle) {
      visitedPaths.push(pathInfo.path);
    }
    return isCycle;
  }

  private applyReference(cell: OccurrenceCell): boolean {
    if (!isReferenceable(cell.value)) {
      return false;
    }

    const identity = cell.value as object;
    const target = this.referenceTargets.get(identity);
    if (target === undefined) {
      this.referenceTargets.set(identity, cell.pathInfo.path);
      this.explorationStack[this.explorationStack.length - 1]?.addedReferenceIdentities.push(identity);
      return false;
    }

    const referenceKind = isPathPrefix(
      target,
      cell.pathInfo.path,
      this.traversal,
    )
      ? "circular"
      : "shared";
    cell.compiledAdapter = undefined;
    cell.adapterFailure = undefined;
    cell.state = createReferenceState(referenceKind, target);
    cell.children = EMPTY_CHILDREN;
    return true;
  }

  private collectConsumerChildren(
    cell: OccurrenceCell,
    shape: CompiledCollectionShape<unknown>,
  ): AdapterChildCollectionResult {
    const factory = this.traversal.createChildFactory<unknown>(
      cell.adapterId ?? "unknown",
      cell.value,
    );
    try {
      return materializeAdapterChildren(
        shape.children(cell.value, factory),
        this.traversal,
      );
    } catch (cause) {
      return {
        ok: false,
        code: "ADAPTER_THROW" as const,
        cause,
      };
    }
  }

  private collectBuiltInChildren(
    cell: OccurrenceCell,
  ): BuiltInChildCollectionResult {
    const inspection = inspectBuiltInValue(cell.value);
    if (!inspection.ok) {
      return {
        ok: false,
        code: "UNREADABLE_VALUE" as const,
        cause: inspection.cause,
      };
    }
    return materializeBuiltInChildren(cell.value, this.traversal, inspection);
  }

  private resolveChildren(
    cell: OccurrenceCell,
    children: readonly MaterializedChild[],
  ): readonly ResolvedChild[] {
    const resolved = children.map((child) => {
      const childPathInfo = this.traversal.appendPath(
        cell.pathInfo,
        child.segment,
      );
      return this.resolveChild(cell, child, childPathInfo);
    });
    return Object.freeze(resolved);
  }

  private resolveChild(
    cell: OccurrenceCell,
    child: MaterializedChild,
    pathInfo = this.traversal.appendPath(cell.pathInfo, child.segment),
  ): ResolvedChild {
    return Object.freeze({
      segment: pathInfo.path[pathInfo.path.length - 1]!,
      path: pathInfo.path,
      replacement: child.replacement,
      node: this.resolveOccurrence(child.value, pathInfo, "collection").node,
    }) as ResolvedChild;
  }

  private failOccurrence(
    cell: OccurrenceCell,
    diagnostic: AdapterDiagnostic,
    failureKind: "opaque" | "invalid",
    shape: SemanticPresentation["shape"],
  ): readonly ResolvedChild[] {
    this.applyFailure(
      cell,
      diagnostic.adapterId,
      diagnostic.code,
      diagnostic.cause,
      diagnostic.phase,
      failureKind,
      shape,
    );
    cell.children = EMPTY_CHILDREN;
    return cell.children;
  }

  private applyFailure(
    cell: OccurrenceCell,
    adapterId: string | null,
    code: AdapterDiagnostic["code"],
    cause: unknown,
    phase: AdapterDiagnostic["phase"],
    failureKind: "opaque" | "invalid",
    shape: SemanticPresentation["shape"],
  ): void {
    const alreadyApplied =
      cell.adapterId === adapterId &&
      cell.adapterFailure?.phase === phase &&
      cell.adapterFailure.code === code &&
      cell.state.documentKind === failureKind &&
      cell.state.presentation.shape === shape;
    if (!alreadyApplied) {
      cell.adapterId = adapterId;
      cell.state =
        failureKind === "invalid"
          ? createInvalidState(shape)
          : createOpaqueState("Opaque", OPAQUE_SUMMARY, shape);
      cell.children = EMPTY_CHILDREN;
      cell.adapterFailure = Object.freeze({ phase, code });
      this.failureState.revision += 1;
    }
    this.emitDiagnostic({
      adapterId,
      phase,
      path: cell.pathInfo.path,
      code,
      cause,
    });
  }

  private emitDiagnostic(diagnostic: AdapterDiagnostic): void {
    const pathInfo = this.traversal.internPath(diagnostic.path);
    const key = JSON.stringify({
      adapterId: diagnostic.adapterId,
      hasAdapterId: diagnostic.adapterId !== null,
      phase: diagnostic.phase,
      code: diagnostic.code,
      path: pathInfo.identityKey,
    });
    if (this.diagnosticKeys.has(key)) {
      return;
    }

    const frozen = Object.freeze({
      ...diagnostic,
      path: pathInfo.path,
    }) as AdapterDiagnostic;
    this.diagnosticKeys.add(key);
    this.diagnostics.push(frozen);

    if (this.onDiagnostic !== undefined) {
      try {
        this.onDiagnostic(frozen);
      } catch (cause) {
        console.error(cause);
      }
    }
  }
}

function compileConsumerAdapters(
  adapters: readonly ValueAdapter[],
): readonly CompiledValueAdapter<unknown>[] {
  const copiedAdapters = copyDenseOwnDataArray(adapters, "consumer adapters");
  const seen = new Set<string>();
  const compiledAdapters = new Array<CompiledValueAdapter<unknown>>(
    copiedAdapters.length,
  );
  for (let index = 0; index < copiedAdapters.length; index += 1) {
    const adapter = copiedAdapters[index]!;
    validateAdapterId(adapter.id);
    if (seen.has(adapter.id)) {
      throw new Error(`duplicate adapter ID: ${adapter.id}`);
    }
    seen.add(adapter.id);

    const compiled = (adapter as InternalValueAdapter<unknown>)[
      compiledAdapterSymbol
    ];
    if (compiled === undefined) {
      throw new Error(
        `adapter "${adapter.id}" is not a compiled value adapter`,
      );
    }
    compiledAdapters[index] = compiled;
  }
  return Object.freeze(compiledAdapters);
}

function validateAdapterId(id: string): void {
  if (id.trim().length === 0) {
    throw new Error("adapter ID must be non-empty");
  }
  if (id.startsWith(RESERVED_ADAPTER_ID_PREFIX)) {
    throw new Error(
      `adapter ID must not use the reserved "${RESERVED_ADAPTER_ID_PREFIX}" prefix`,
    );
  }
}

function createOccurrenceCacheKey(
  pathInfo: InternedPath,
  parentKind: ParentKind,
): string {
  return JSON.stringify({
    parentKind,
    path: pathInfo.presentationKey,
  });
}

function createOccurrenceCell(
  value: unknown,
  pathInfo: InternedPath,
  parentKind: ParentKind,
): OccurrenceCell {
  const cell = {
    value,
    pathInfo,
    parentKind,
    adapterId: null,
    isBuiltIn: false,
    state: createOpaqueState("Opaque", OPAQUE_SUMMARY),
    node: undefined,
  } as Omit<OccurrenceCell, "node"> & { node?: ResolvedNode };
  cell.node = createResolvedNode(cell as OccurrenceCell);
  return cell as OccurrenceCell;
}

function createResolvedNode(cell: OccurrenceCell): ResolvedNode {
  const node = {};
  Object.defineProperties(node, {
    path: {
      enumerable: true,
      get() {
        return cell.pathInfo.path;
      },
    },
    value: {
      enumerable: true,
      get() {
        return cell.value;
      },
    },
    parentKind: {
      enumerable: true,
      get() {
        return cell.parentKind;
      },
    },
    adapterId: {
      enumerable: true,
      get() {
        return cell.adapterId;
      },
    },
    isBuiltIn: {
      enumerable: true,
      get() {
        return cell.isBuiltIn;
      },
    },
    documentKind: {
      enumerable: true,
      get() {
        return cell.state.documentKind;
      },
    },
    presentation: {
      enumerable: true,
      get() {
        return cell.state.presentation;
      },
    },
    delimiters: {
      enumerable: true,
      get() {
        return cell.state.documentKind === "reference"
          ? undefined
          : cell.state.delimiters;
      },
    },
    compiledAdapter: {
      enumerable: true,
      get() {
        return cell.compiledAdapter;
      },
    },
    adapterFailure: {
      enumerable: true,
      get() {
        return cell.adapterFailure;
      },
    },
  });
  return Object.freeze(node) as ResolvedNode;
}

function matchAdapter(
  adapter: CompiledValueAdapter<unknown>,
  value: unknown,
  path: DocumentPath,
  parentKind: ParentKind,
): MatchResult {
  try {
    const result = adapter.match(value, {
      path,
      parentKind,
    });
    const sync = inspectSynchronousResult(result);
    if (!sync.ok) {
      return {
        ok: false,
        code: "ADAPTER_THROW",
        cause: sync.cause,
      };
    }
    if (sync.isPromiseLike) {
      return {
        ok: false,
        code: "ASYNC_RESULT",
      };
    }
    if (result !== true && result !== false) {
      return {
        ok: false,
        code: "INVALID_RESULT",
      };
    }
    return {
      ok: true,
      matched: result,
    };
  } catch (cause) {
    return {
      ok: false,
      code: "ADAPTER_THROW",
      cause,
    };
  }
}

function materializePresentation(
  shape: CompiledShape<unknown>,
  value: unknown,
  path: DocumentPath,
  parentKind: ParentKind,
  snapshotId: symbol,
): PresentationResult {
  try {
    const raw = shape.present(value, {
      path,
      parentKind,
      snapshotId,
    });
    const sync = inspectSynchronousResult(raw);
    if (!sync.ok) {
      return {
        ok: false,
        code: "ADAPTER_THROW",
        cause: sync.cause,
      };
    }
    if (sync.isPromiseLike) {
      return {
        ok: false,
        code: "ASYNC_RESULT",
      };
    }
    const materialized = materializeSemanticPresentationInput(
      raw,
      shape.kind === "collection",
    );

    return {
      ok: true,
      presentation: Object.freeze({
        status: shape.kind === "opaque" ? "opaque" : "ready",
        shape: shape.kind === "collection" ? "collection" : "scalar",
        kind: materialized.kind,
        typeLabel: materialized.typeLabel,
        summary: materialized.summary,
        detail: materialized.detail,
        tone: materialized.tone,
      }),
      delimiters: materialized.delimiters,
      documentKind:
        shape.kind === "collection"
          ? "collection"
          : shape.kind === "opaque"
            ? "opaque"
            : "scalar",
    };
  } catch (cause) {
    if (cause instanceof InvalidSemanticPresentationError) {
      return {
        ok: false,
        code: "INVALID_RESULT",
        cause,
      };
    }
    return {
      ok: false,
      code: "ADAPTER_THROW",
      cause,
    };
  }
}

function materializeBuiltInState(
  value: unknown,
  path: DocumentPath,
  parentKind: ParentKind,
  snapshotId: symbol,
): BuiltInStateResult {
  for (const adapter of builtInValueAdapters) {
    const matched = matchAdapter(adapter, value, path, parentKind);
    if (!matched.ok) {
      return {
        ok: false,
        code: "UNREADABLE_VALUE",
        cause: matched.cause,
        shape: shapeForAdapter(adapter),
      };
    }
    if (!matched.matched) {
      continue;
    }

    const presented = materializePresentation(
      adapter.shape,
      value,
      path,
      parentKind,
      snapshotId,
    );
    if (!presented.ok) {
      return {
        ok: false,
        code: "UNREADABLE_VALUE",
        cause: presented.cause,
        shape: shapeForAdapter(adapter),
      };
    }
    return {
      ok: true,
      adapterId: adapter.id,
      compiledAdapter: adapter,
      state: {
        documentKind: presented.documentKind,
        presentation: presented.presentation,
        delimiters: presented.delimiters,
      },
    };
  }

  const inspection = inspectBuiltInValue(value);
  if (!inspection.ok) {
    return {
      ok: false,
      code: "UNREADABLE_VALUE",
      cause: inspection.cause,
      shape: inspection.recognizedShape,
    };
  }
  if (inspection.kind === "array") {
    return {
      ok: true,
      adapterId: null,
      state: createReadyState(
        "collection",
        "array",
        "Array",
        `${inspection.length}`,
      ),
    };
  }
  if (inspection.kind === "plain-object") {
    return {
      ok: true,
      adapterId: null,
      state: createReadyState("collection", "object", "Object", "Object"),
    };
  }

  try {
    const typeLabel = readOpaqueTypeLabel(value);
    return {
      ok: true,
      adapterId: null,
      state: createOpaqueState(typeLabel, `[${typeLabel}]`, "scalar"),
    };
  } catch (cause) {
    return {
      ok: false,
      code: "UNREADABLE_VALUE",
      cause,
      shape: "scalar",
    };
  }
}

function createReadyState(
  shape: SemanticPresentation["shape"],
  kind: string,
  typeLabel: string,
  summary: string,
  tone?: SemanticPresentation["tone"],
): SemanticNodeState {
  return {
    documentKind: shape === "collection" ? "collection" : "scalar",
    presentation: Object.freeze({
      status: "ready",
      shape,
      kind,
      typeLabel,
      summary,
      tone,
    }),
  };
}

function createOpaqueState(
  typeLabel: string,
  summary: string,
  shape: SemanticPresentation["shape"] = "scalar",
): SemanticNodeState {
  return {
    documentKind: "opaque",
    presentation: Object.freeze({
      status: "opaque",
      shape,
      kind: "opaque",
      typeLabel,
      summary,
      tone: "warning",
    }),
  };
}

function createInvalidState(
  shape: SemanticPresentation["shape"] = "scalar",
): SemanticNodeState {
  return {
    documentKind: "invalid",
    presentation: Object.freeze({
      status: "invalid",
      shape,
      kind: "invalid",
      typeLabel: "Invalid",
      summary: INVALID_SUMMARY,
      tone: "error",
    }),
  };
}

function createReferenceState(
  referenceKind: ReferencePresentation["referenceKind"],
  target: DocumentPath,
): ReferenceNodeState {
  return {
    documentKind: "reference",
    presentation: Object.freeze({
      status: "reference",
      referenceKind,
      target,
      summary:
        referenceKind === "circular"
          ? "Circular Reference"
          : "Shared Reference",
    }),
  };
}

function isReferenceable(value: unknown): value is object {
  return (
    value !== null && (typeof value === "object" || typeof value === "function")
  );
}

function isPathPrefix(
  prefix: DocumentPath,
  path: DocumentPath,
  traversal: TraversalTables,
): boolean {
  if (prefix.length > path.length) {
    return false;
  }
  return prefix.every(
    (segment, index) =>
      traversal.segmentIdentityKey(segment) ===
      traversal.segmentIdentityKey(path[index]!),
  );
}

function shapeForAdapter(
  adapter: CompiledValueAdapter<unknown>,
): SemanticPresentation["shape"] {
  return adapter.shape.kind === "collection" ? "collection" : "scalar";
}

function readOpaqueTypeLabel(value: unknown): string {
  if (typeof value === "function") {
    return "Function";
  }
  if (value === null || typeof value !== "object") {
    return typeof value;
  }

  const ctor = Reflect.get(value, "constructor");
  if (ctor !== null && typeof ctor === "object") {
    const name = Reflect.get(ctor, "name");
    if (typeof name === "string" && name.length > 0) {
      return name;
    }
  }
  if (typeof ctor === "function") {
    const name = Reflect.get(ctor, "name");
    if (typeof name === "string" && name.length > 0) {
      return name;
    }
  }
  return "Object";
}

export function createValueSnapshot<Root>(
  rootValue: Root,
  adapters: readonly ValueAdapter[] = [],
  onDiagnostic?: (diagnostic: AdapterDiagnostic) => void,
): ChildAccessValueSnapshot<Root> {
  return Object.freeze(new SnapshotImpl(rootValue, adapters, onDiagnostic));
}
