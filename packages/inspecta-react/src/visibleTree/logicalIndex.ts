import type { ResolvedNode } from "../valueAdapters/internalTypes.js";
import {
  arrayGroupId,
  availableSteps,
  childAt,
  collectionExpanded,
  createArrayGroupRow,
  createCollectionContext,
  createDocumentRow,
  documentId,
  ESTIMATE,
  exactCount,
  itemIdKey,
  iterateChildren,
  rootLabel,
  sameItemId,
  spendStep,
  visibleSlotCount,
  weakestGrade,
  type CollectionContext,
} from "./rowMath.js";
import type {
  ChildAccess,
  ItemId,
  PerformanceGrade,
  ProjectedDocumentRow,
  ProjectedRow,
  ProjectionInputs,
  VirtualLayoutRow,
  WorkBudget,
} from "./types.js";

const LOGICAL_CACHE_LIMIT = 256;

interface LogicalContinuation {
  continue(budget: WorkBudget): LogicalRowRead;
  cancel(): void;
}

type LogicalRowRead =
  | { readonly status: "complete"; readonly row: ProjectedRow }
  | { readonly status: "terminal" }
  | { readonly status: "pending"; readonly continuation: LogicalContinuation };

interface LogicalIndex {
  readonly rowCount: number;
  readonly performanceGrade: PerformanceGrade;
  read(index: number, budget: WorkBudget): LogicalRowRead;
  locate(id: ItemId, budget: WorkBudget): LogicalLocateResult;
  cached(index: number): ProjectedRow | undefined;
  indexOf(id: ItemId): number | undefined;
  isIncluded(itemKey: string): boolean;
  setRetained(indices: readonly number[]): void;
}

type LogicalLocateResult =
  | { readonly status: "complete"; readonly index: number | undefined }
  | { readonly status: "pending"; readonly continuation: LocateContinuation };

interface LocateContinuation {
  continue(budget: WorkBudget): LogicalLocateResult;
  cancel(): void;
}

interface PreparedDocument {
  readonly row: ProjectedDocumentRow;
  readonly children: CollectionContext | null;
}

class FlatIndexedLogicalIndex implements LogicalIndex {
  readonly performanceGrade: PerformanceGrade;
  #rowCount: number;
  #root: ProjectedDocumentRow;
  readonly #access: ChildAccess;
  readonly #resolveRoot: () => ProjectedDocumentRow;
  readonly #cache = new Map<number, ProjectedRow>();
  readonly #order: number[] = [];
  readonly #retained = new Set<number>();

  constructor(
    root: ProjectedDocumentRow,
    access: ChildAccess,
    expanded: boolean,
    resolveRoot: () => ProjectedDocumentRow,
  ) {
    this.#root = root;
    this.#access = access;
    this.#resolveRoot = resolveRoot;
    this.#rowCount = expanded ? 1 + exactCount(access) : 1;
    this.performanceGrade = access.performanceGrade;
    this.#remember(0, root);
  }

  get rowCount(): number {
    return this.#rowCount;
  }

  read(index: number): LogicalRowRead {
    const cached = this.#cache.get(index);
    if (cached !== undefined) return { status: "complete", row: cached };
    // root row는 `#access`로 재구성할 수 없다. cache에서 밀려나도 직접 참조로 즉시
    // 복구해 `LazyDfsLogicalIndex.#restart()`와 같은 index 0 재구성 보장을 만든다.
    if (index === 0) {
      this.#remember(0, this.#root);
      return { status: "complete", row: this.#root };
    }
    if (!Number.isInteger(index) || index <= 0 || index >= this.rowCount) {
      return pendingForever();
    }
    const result = this.#access.request(
      { type: "range", start: index - 1, count: 1 },
      { maxSteps: 1 },
    );
    const child = result.children[0];
    if (child === undefined) {
      this.#root = this.#resolveRoot();
      this.#rowCount = 1;
      this.#cache.clear();
      this.#order.length = 0;
      this.#retained.clear();
      this.#remember(0, this.#root);
      return { status: "terminal" };
    }
    const row = createDocumentRow(child.node, {
      parent: this.#root.id,
      depth: 1,
      siblingIndex: index - 1,
      siblingCount: this.rowCount - 1,
      label: child.segment.label,
      expanded: undefined,
    });
    this.#remember(index, row);
    return { status: "complete", row };
  }

  locate(id: ItemId): LogicalLocateResult {
    const cached = this.indexOf(id);
    if (cached !== undefined) return { status: "complete", index: cached };
    const indexed = flatIndexedPosition(id);
    return {
      status: "complete",
      index:
        indexed !== undefined && indexed < this.rowCount ? indexed : undefined,
    };
  }

  cached(index: number): ProjectedRow | undefined {
    return this.#cache.get(index);
  }

  indexOf(id: ItemId): number | undefined {
    for (const [index, row] of this.#cache) {
      if (sameItemId(row.id, id)) return index;
    }
    return undefined;
  }

  isIncluded(itemKey: string): boolean {
    return [...this.#cache.values()].some((row) => itemIdKey(row.id) === itemKey);
  }

  setRetained(indices: readonly number[]): void {
    this.#retained.clear();
    for (const index of indices) this.#retained.add(index);
    this.#evict();
  }

  #remember(index: number, row: ProjectedRow): void {
    this.#cache.set(index, row);
    this.#order.push(index);
    this.#evict();
  }

  #evict(): void {
    let attempts = 0;
    while (
      this.#cache.size > LOGICAL_CACHE_LIMIT + this.#retained.size &&
      attempts <= this.#order.length
    ) {
      const candidate = this.#order.shift();
      if (candidate === undefined) return;
      // index 0(root)은 retained 여부와 무관하게 항상 보존한다. FIFO 순서상 가장 먼저
      // 버려지지만 `#access`로 되살릴 수 없는 유일한 row다.
      if (candidate === 0 || this.#retained.has(candidate)) {
        this.#order.push(candidate);
        attempts += 1;
      } else {
        this.#cache.delete(candidate);
        attempts = 0;
      }
    }
  }
}

class LazyDfsLogicalIndex implements LogicalIndex {
  readonly #inputs: ProjectionInputs;
  readonly #expansion: ReadonlyMap<string, boolean>;
  #rowCount = 1;
  #done = false;
  #nextIndex = 0;
  #iterator: Generator<ProjectedRow>;
  #cache = new Map<number, ProjectedRow>();
  #order: number[] = [];
  #retained = new Set<number>();
  #grades = new Set<PerformanceGrade>();
  #locateKey: string | null = null;
  #locateRestarted = false;

  constructor(
    inputs: ProjectionInputs,
    expansion: ReadonlyMap<string, boolean>,
  ) {
    this.#inputs = inputs;
    this.#expansion = expansion;
    this.#iterator = this.#createIterator();
  }

  get rowCount(): number {
    return this.#rowCount;
  }

  get performanceGrade(): PerformanceGrade {
    return weakestGrade(this.#grades);
  }

  read(index: number, budget: WorkBudget): LogicalRowRead {
    const cached = this.#cache.get(index);
    if (cached !== undefined) return { status: "complete", row: cached };
    if (!Number.isInteger(index) || index < 0) return pendingForever();
    if (index < this.#nextIndex) this.#restart();
    let cancelled = false;
    const steps = availableSteps(budget);
    for (let step = 0; step < steps; step += 1) {
      spendStep(budget);
      const next = this.#iterator.next();
      if (next.done) {
        this.#done = true;
        this.#rowCount = this.#nextIndex;
        break;
      }
      const rowIndex = this.#nextIndex;
      this.#nextIndex += 1;
      this.#remember(rowIndex, next.value);
      if (rowIndex === index) return { status: "complete", row: next.value };
    }
    const settled = this.#cache.get(index);
    if (settled !== undefined) return { status: "complete", row: settled };
    if (this.#done || index >= this.#rowCount) return pendingForever();
    return {
      status: "pending",
      continuation: Object.freeze({
        continue: (nextBudget: WorkBudget) =>
          cancelled ? pendingForever() : this.read(index, nextBudget),
        cancel: () => {
          cancelled = true;
        },
      }),
    };
  }

  locate(id: ItemId, budget: WorkBudget): LogicalLocateResult {
    const key = itemIdKey(id);
    if (this.#locateKey !== key) {
      this.#locateKey = key;
      this.#locateRestarted = false;
    }
    return this.#locate(id, budget);
  }

  cached(index: number): ProjectedRow | undefined {
    return this.#cache.get(index);
  }

  indexOf(id: ItemId): number | undefined {
    for (const [index, row] of this.#cache) {
      if (sameItemId(row.id, id)) return index;
    }
    return undefined;
  }

  isIncluded(itemKey: string): boolean {
    return [...this.#cache.values()].some((row) => itemIdKey(row.id) === itemKey);
  }

  setRetained(indices: readonly number[]): void {
    this.#retained = new Set(indices);
    this.#evict();
  }

  #createIterator(): Generator<ProjectedRow> {
    this.#rowCount = 1;
    const snapshot = this.#inputs.snapshot;
    const root = snapshot.resolve(snapshot.rootValue, [], null);
    const prepared = this.#prepareDocument(root, {
      parent: null,
      depth: 0,
      siblingIndex: 0,
      siblingCount: 1,
      label: rootLabel(this.#inputs.appearance),
    });
    return this.#walkDocument(prepared);
  }

  #restart(): void {
    this.#done = false;
    this.#nextIndex = 0;
    this.#cache = new Map();
    this.#order = [];
    this.#iterator = this.#createIterator();
  }

  #locate(
    id: ItemId,
    budget: WorkBudget,
  ): LogicalLocateResult {
    const cached = this.indexOf(id);
    if (cached !== undefined) {
      this.#locateKey = null;
      return { status: "complete", index: cached };
    }
    if (this.#done) {
      if (this.#locateRestarted) {
        this.#locateKey = null;
        return { status: "complete", index: undefined };
      }
      this.#restart();
      this.#locateRestarted = true;
    }
    let cancelled = false;
    const steps = availableSteps(budget);
    for (let step = 0; step < steps; step += 1) {
      spendStep(budget);
      const next = this.#iterator.next();
      if (next.done) {
        this.#done = true;
        this.#rowCount = this.#nextIndex;
        if (this.#locateRestarted) {
          this.#locateKey = null;
          return { status: "complete", index: undefined };
        }
        this.#restart();
        this.#locateRestarted = true;
        return this.#locate(id, budget);
      }
      const rowIndex = this.#nextIndex;
      this.#nextIndex += 1;
      this.#remember(rowIndex, next.value);
      if (sameItemId(next.value.id, id)) {
        this.#locateKey = null;
        return { status: "complete", index: rowIndex };
      }
    }
    return {
      status: "pending",
      continuation: Object.freeze({
        continue: (nextBudget: WorkBudget) =>
          cancelled
            ? pendingLocateForever()
            : this.#locate(id, nextBudget),
        cancel: () => {
          cancelled = true;
        },
      }),
    };
  }

  #prepareDocument(
    node: ResolvedNode,
    fields: {
      readonly parent: ItemId | null;
      readonly depth: number;
      readonly siblingIndex: number;
      readonly siblingCount: number;
      readonly label: string;
    },
  ): PreparedDocument {
    const id = documentId(node.path);
    const expanded = collectionExpanded(
      node,
      fields.depth,
      this.#inputs.appearance,
      this.#expansion.get(itemIdKey(id)),
    );
    const row = createDocumentRow(node, {
      ...fields,
      expanded: node.documentKind === "collection" ? expanded : undefined,
    });
    if (!expanded) return { row, children: null };
    const children = createCollectionContext(
      this.#inputs.snapshot,
      row,
      this.#inputs.appearance,
    );
    this.#grades.add(children.grade);
    this.#rowCount += visibleSlotCount(children);
    return { row, children };
  }

  *#walkDocument(prepared: PreparedDocument): Generator<ProjectedRow> {
    yield prepared.row;
    if (prepared.children === null) return;
    if (prepared.children.grouped) {
      yield* this.#walkGroups(prepared.children);
      return;
    }
    let siblingIndex = 0;
    for (const child of iterateChildren(prepared.children)) {
      const childPrepared = this.#prepareDocument(child.node, {
        parent: prepared.row.id,
        depth: prepared.row.depth + 1,
        siblingIndex,
        siblingCount: prepared.children.count,
        label: child.segment.label,
      });
      siblingIndex += 1;
      yield* this.#walkDocument(childPrepared);
    }
  }

  *#walkGroups(context: CollectionContext): Generator<ProjectedRow> {
    const groupCount = Math.ceil(context.count / context.groupSize);
    for (let ordinal = 0; ordinal < groupCount; ordinal += 1) {
      const start = ordinal * context.groupSize;
      const end = Math.min(context.count, start + context.groupSize) - 1;
      const id = arrayGroupId(context.owner.id, context.groupSize, ordinal);
      const expanded = this.#expansion.get(itemIdKey(id)) ?? false;
      if (expanded) this.#rowCount += end - start + 1;
      const group = createArrayGroupRow(context.owner, {
        id,
        ordinal,
        groupCount,
        start,
        end,
        expanded,
      });
      yield group;
      if (!expanded) continue;
      for (let index = start; index <= end; index += 1) {
        const child = childAt(context, index);
        if (child === undefined) continue;
        const childPrepared = this.#prepareDocument(child.node, {
          parent: group.id,
          depth: group.depth + 1,
          siblingIndex: index - start,
          siblingCount: end - start + 1,
          label: child.segment.label,
        });
        yield* this.#walkDocument(childPrepared);
      }
    }
  }

  #remember(index: number, row: ProjectedRow): void {
    this.#cache.set(index, row);
    this.#order.push(index);
    this.#evict();
  }

  #evict(): void {
    let attempts = 0;
    while (
      this.#cache.size > LOGICAL_CACHE_LIMIT + this.#retained.size &&
      attempts <= this.#order.length
    ) {
      const candidate = this.#order.shift();
      if (candidate === undefined) return;
      if (this.#retained.has(candidate)) {
        this.#order.push(candidate);
        attempts += 1;
      } else {
        this.#cache.delete(candidate);
        attempts = 0;
      }
    }
  }
}

export function createLogicalIndex(
  inputs: ProjectionInputs,
  expansion: ReadonlyMap<string, boolean>,
): LogicalIndex {
  const root = inputs.snapshot.resolve(inputs.snapshot.rootValue, [], null);
  const rootId = documentId([]);
  const expanded = collectionExpanded(
    root,
    0,
    inputs.appearance,
    expansion.get(itemIdKey(rootId)),
  );
  if (
    expanded &&
    root.documentKind === "collection" &&
    root.compiledAdapter?.builtIn?.collection === "indexed" &&
    inputs.appearance.sortKeys !== true &&
    inputs.snapshot.childAccess !== undefined
  ) {
    const access = inputs.snapshot.childAccess(root, { sortKeys: false });
    const rootRow = createDocumentRow(root, {
      parent: null,
      depth: 0,
      siblingIndex: 0,
      siblingCount: 1,
      label: rootLabel(inputs.appearance),
      expanded: true,
    });
    return new FlatIndexedLogicalIndex(rootRow, access, true, () => {
      const refreshedRoot = inputs.snapshot.resolve(
        inputs.snapshot.rootValue,
        [],
        null,
      );
      return createDocumentRow(refreshedRoot, {
        parent: null,
        depth: 0,
        siblingIndex: 0,
        siblingCount: 1,
        label: rootLabel(inputs.appearance),
        expanded:
          refreshedRoot.documentKind === "collection" ? true : undefined,
      });
    });
  }
  return new LazyDfsLogicalIndex(inputs, expansion);
}

export function createLayoutSource(logicalIndex: LogicalIndex) {
  return Object.freeze({
    get rowCount() {
      return logicalIndex.rowCount;
    },
    rowAt(index: number): VirtualLayoutRow {
      const row = logicalIndex.cached(index);
      if (row === undefined) {
        throw new Error("layout requested an unresolved row");
      }
      return Object.freeze({
        index,
        id: row.id,
        estimatedHeight: ESTIMATE,
      });
    },
  });
}

function flatIndexedPosition(id: ItemId): number | undefined {
  if (id.kind !== "document" || !id.rawId.startsWith("document:")) {
    return undefined;
  }
  const identity = id.rawId.slice("document:".length);
  if (identity === "") return 0;
  if (identity.includes("/")) return undefined;
  try {
    const segment = JSON.parse(identity) as unknown;
    if (
      Array.isArray(segment) &&
      segment.length === 2 &&
      segment[0] === "index" &&
      Number.isSafeInteger(segment[1]) &&
      (segment[1] as number) >= 0
    ) {
      return (segment[1] as number) + 1;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function pendingForever(): LogicalRowRead {
  return {
    status: "pending",
    continuation: Object.freeze({
      continue: () => pendingForever(),
      cancel: () => undefined,
    }),
  };
}

function pendingLocateForever(): LogicalLocateResult {
  return {
    status: "pending",
    continuation: Object.freeze({
      continue: () => pendingLocateForever(),
      cancel: () => undefined,
    }),
  };
}
