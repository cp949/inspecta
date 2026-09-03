import type { ChangeTransactionState } from "../changeTransactions/useChangeTransaction.js";
import { sameDocumentPathSegmentIdentity } from "../valueAdapters/documentPath.js";
import type { DocumentPath } from "../valueAdapters/types.js";
import { createLayoutSource, createLogicalIndex } from "./logicalIndex.js";
import {
  arrayGroupId,
  availableSteps,
  CONTINUATION_STEPS,
  createActiveRecoveryCandidates,
  createSharedWorkBudget,
  documentId,
  drainAccess,
  emptyFrame,
  hasSameVisibleTreeLogicalShape,
  isPureRepeat,
  itemIdKey,
  normalizeForTypeAhead,
  normalizeGroupSize,
  normalizePixel,
  projectLayoutRow,
  sameItemId,
  sameNumbers,
  sameProjectionFrame,
  spendStep,
} from "./rowMath.js";
import type {
  FocusRequest,
  ItemId,
  PinReason,
  ProjectedRow,
  ProjectionEvent,
  ProjectionFrame,
  ProjectionInputs,
  VirtualLayout,
  VirtualLayoutPlan,
  VisibleTreeProjection,
  WorkBudget,
} from "./types.js";

export { hasSameVisibleTreeLogicalShape };

interface SeekResult {
  readonly status: "complete" | "pending";
  readonly index?: number;
}

type PlannedResolution =
  | { readonly status: "complete"; readonly plan: VirtualLayoutPlan }
  | { readonly status: "terminal" }
  | { readonly status: "pending" };

type PinResolution =
  | { readonly status: "complete"; readonly indices: readonly number[] }
  | { readonly status: "pending" };

export function createVisibleTreeProjection(
  initialInputs: ProjectionInputs,
  layout: VirtualLayout,
): VisibleTreeProjection {
  let inputs = initialInputs;
  // `replace-inputs`로 마지막에 선언된 입력이다. `inputs`는 `transaction` event가
  // 덮어쓸 수 있으므로 "선언 자체가 바뀌었는지" 판정에는 이 참조만 쓴다.
  let declaredInputs = initialInputs;
  let viewport = { scrollTop: 0, height: initialInputs.viewportHeight };
  let revision = 1;
  let generation = 0;
  let inputGeneration = 0;
  let frameRowsInputGeneration = inputGeneration;
  let focusGeneration = 0;
  let expansion = new Map<string, boolean>();
  let logicalIndex = createLogicalIndex(inputs, expansion);
  let layoutSource = createLayoutSource(logicalIndex);
  let activeId = documentId([]);
  let activeRecoveryCandidates: readonly ItemId[] = Object.freeze([activeId]);
  let typeAheadBuffer = "";
  let focusRequest: FocusRequest | null = null;
  let scheduled: ReturnType<typeof setTimeout> | null = null;
  let pendingWork: (() => boolean) | null = null;
  let currentFrame = emptyFrame(revision, inputGeneration, logicalIndex.performanceGrade);
  const pins = new Map<string, Set<PinReason>>();
  const pinnedIds = new Map<string, ItemId>();
  const projectedRowCache = new Map<string, ProjectedRow>();
  let transactionPin: {
    readonly id: ItemId;
    readonly reason: PinReason;
  } | null = null;
  const listeners = new Set<() => void>();

  const setPin = (id: ItemId, reason: PinReason, pinned: boolean): void => {
    const key = itemIdKey(id);
    const reasons = pins.get(key) ?? new Set<PinReason>();
    if (pinned) {
      reasons.add(reason);
      pinnedIds.set(key, id);
      const mounted = currentFrame.rows.find((row) => itemIdKey(row.id) === key);
      if (mounted !== undefined) projectedRowCache.set(key, mounted);
    } else {
      reasons.delete(reason);
    }
    if (reasons.size === 0) {
      pins.delete(key);
      pinnedIds.delete(key);
      projectedRowCache.delete(key);
    } else {
      pins.set(key, reasons);
    }
  };

  const replaceTransactionPin = (transaction: ChangeTransactionState): void => {
    const next =
      transaction.status === "idle" || transaction.status === "accepted"
        ? null
        : {
            id: documentId(transaction.path),
            reason:
              transaction.status === "pending"
                ? ("transaction" as const)
                : ("terminal-error" as const),
          };
    if (
      transactionPin !== null &&
      (next === null ||
        !sameItemId(transactionPin.id, next.id) ||
        transactionPin.reason !== next.reason)
    ) {
      const key = itemIdKey(transactionPin.id);
      const reasons = pins.get(key);
      reasons?.delete(transactionPin.reason);
      if (reasons?.size === 0 && next?.id.rawId !== transactionPin.id.rawId) {
        pins.delete(key);
        pinnedIds.delete(key);
        projectedRowCache.delete(key);
      }
    }
    if (next !== null) setPin(next.id, next.reason, true);
    if (transactionPin !== null) {
      const key = itemIdKey(transactionPin.id);
      const reasons = pins.get(key);
      if (reasons?.size === 0) {
        pins.delete(key);
        projectedRowCache.delete(key);
      }
    }
    transactionPin = next;
  };

  const clearPins = (): void => {
    pins.clear();
    pinnedIds.clear();
    projectedRowCache.clear();
    transactionPin = null;
  };

  /**
   * array-group ItemId는 `groupArraysAfterLength`/`sortKeys`에서 유도되므로 grouping이
   * 바뀌면 같은 rawId가 다른 child 범위를 가리키거나 아예 사라진다. document pin은
   * path 기반이라 같은 snapshot 안에서는 grouping과 무관하게 유효하다.
   */
  const dropShapeDerivedPins = (): void => {
    for (const [key, id] of [...pinnedIds]) {
      if (id.kind === "document") continue;
      pins.delete(key);
      pinnedIds.delete(key);
      projectedRowCache.delete(key);
    }
  };

  const rememberPinnedRows = (rows: readonly ProjectedRow[]): void => {
    for (const row of rows) {
      const key = itemIdKey(row.id);
      if (pins.has(key)) projectedRowCache.set(key, row);
    }
  };

  const assembleFrameRows = (
    layoutRows: readonly ProjectedRow[],
  ): readonly ProjectedRow[] => {
    rememberPinnedRows(layoutRows);
    const normalRows = layoutRows.map((row) =>
      row.detached ? { ...row, detached: false } : row,
    );
    const detachedRows = [...pins.keys()].flatMap((key) => {
      if (logicalIndex.isIncluded(key)) return [];
      const row = projectedRowCache.get(key);
      return row === undefined
        ? []
        : [
            Object.freeze({
              ...row,
              detached: true,
              active: false,
              ariaPosInSet: undefined,
              ariaSetSize: undefined,
            }),
          ];
    });
    const seen = new Set<string>();
    return Object.freeze(
      [...normalRows, ...detachedRows].filter((row) => {
        const key = itemIdKey(row.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
    );
  };

  const rememberActiveRow = (row: ProjectedRow): void => {
    activeId = row.id;
    activeRecoveryCandidates = createActiveRecoveryCandidates(row);
  };

  const resetActiveToRoot = (): void => {
    activeId = documentId([]);
    activeRecoveryCandidates = Object.freeze([activeId]);
  };

  const publish = (busy: ProjectionFrame["busy"]): void => {
    const snapshot = layout.read();
    const rows = snapshot.rows.map((layoutRow) => {
      const row = logicalIndex.cached(layoutRow.index);
      if (row === undefined) {
        throw new Error("layout requested an unresolved row");
      }
      return projectLayoutRow(row, layoutRow, activeId);
    });
    const nextRows = assembleFrameRows(rows);
    const next = Object.freeze({
      revision,
      inputGeneration,
      rows: nextRows,
      totalHeight: snapshot.totalHeight,
      extent: snapshot.extent,
      busy,
      performanceGrade: logicalIndex.performanceGrade,
      focusRequest,
    } satisfies ProjectionFrame);
    if (sameProjectionFrame(currentFrame, next)) return;
    currentFrame = next;
    frameRowsInputGeneration = inputGeneration;
    for (const listener of listeners) listener();
  };

  const publishBusy = (
    busy: Exclude<ProjectionFrame["busy"], false>,
  ): void => {
    const next = Object.freeze({
      ...currentFrame,
      revision,
      inputGeneration,
      busy,
      performanceGrade: logicalIndex.performanceGrade,
      focusRequest,
    } satisfies ProjectionFrame);
    if (sameProjectionFrame(currentFrame, next)) return;
    currentFrame = next;
    for (const listener of listeners) listener();
  };

  const resolvePins = (budget: WorkBudget): PinResolution => {
    const indices: number[] = [];
    for (const [key, id] of pinnedIds) {
      if (!pins.has(key)) continue;
      const result = logicalIndex.locate(id, budget);
      if (result.status === "pending") return { status: "pending" };
      if (result.index !== undefined) indices.push(result.index);
    }
    return {
      status: "complete",
      indices: Object.freeze([...new Set(indices)]),
    };
  };

  const transitionTerminalLogicalIndex = (): void => {
    revision += 1;
    layoutSource = createLayoutSource(logicalIndex);
    resetActiveToRoot();
    focusRequest = null;
  };

  const resolvePlanned = (
    createPlan: () => VirtualLayoutPlan,
    budget: WorkBudget,
  ): PlannedResolution => {
    for (let round = 0; round < CONTINUATION_STEPS; round += 1) {
      const plan = createPlan();
      // plan.indices가 빈 배열인 것은 "창이 비었다"가 아니라 "이 mutation이
      // no-op이다"라는 뜻일 수 있다(예: measure()가 baseHeightAt과 이미 일치하는
      // 값을 보고해 layout.ts의 applyMutation이 changed:false를 리턴하는 경우 —
      // outcome.indices는 실제 창과 무관하게 초기값인 빈 배열로 남는다). 이 경우
      // setRetained([])를 그대로 호출하면 이 mutation과 무관한, 이미 존재하던 실제
      // window(다른 mutation이 만든 것)의 retained 보호가 사라져 LOGICAL_CACHE_LIMIT을
      // 넘는 캐시가 evict되고, 뒤이은 publish가 evict된 index를 찾지 못해
      // "layout requested an unresolved row"를 던진다. no-op일 때는 retained를
      // 건드리지 않아 기존에 보호되고 있던 실제 창을 그대로 둔다.
      if (plan.indices.length > 0) logicalIndex.setRetained(plan.indices);
      for (const index of plan.indices) {
        const result = logicalIndex.read(index, budget);
        if (result.status === "terminal") {
          transitionTerminalLogicalIndex();
          return { status: "terminal" };
        }
        if (result.status === "pending") return { status: "pending" };
      }
      const confirmed = createPlan();
      if (sameNumbers(plan.indices, confirmed.indices)) {
        return { status: "complete", plan: confirmed };
      }
    }
    transitionTerminalLogicalIndex();
    return { status: "terminal" };
  };

  const commitLayout = (
    budget: WorkBudget = createSharedWorkBudget(),
  ): boolean => {
    const pins = resolvePins(budget);
    if (pins.status === "pending") return false;
    const resolved = resolvePlanned(
      () =>
        layout.plan({
          type: "batch",
          operations: [
            {
              type: "replace-source",
              revision,
              source: layoutSource,
              pinnedIndices: pins.indices,
            },
            { type: "set-viewport", viewport },
          ],
        }),
      budget,
    );
    if (resolved.status === "pending") return false;
    if (resolved.status === "terminal") return commitLayout(budget);
    layout.replaceSource(revision, layoutSource, pins.indices);
    layout.setViewport(viewport);
    logicalIndex.setRetained(layout.read().rows.map(({ index }) => index));
    publish(false);
    return true;
  };

  const initialize = (): void => {
    if (commitLayout()) return;
    pendingWork = commitLayout;
    publishBusy("indexing");
  };

  /**
   * 예약된 timer만 해제하고 미완료 `pendingWork`는 보존한다. StrictMode의
   * subscribe → unsubscribe → subscribe처럼 listener가 일시적으로 0이 되는 경우에도
   * 재구독 시 같은 work를 이어서 재개해야 한다.
   */
  const suspendScheduled = (): void => {
    if (scheduled !== null) clearTimeout(scheduled);
    scheduled = null;
    generation += 1;
  };

  const cancelScheduled = (): void => {
    suspendScheduled();
    pendingWork = null;
  };

  const scheduleWork = (work: () => boolean): void => {
    pendingWork = work;
    if (scheduled !== null) return;
    const scheduledGeneration = generation;
    scheduled = setTimeout(() => {
      scheduled = null;
      if (scheduledGeneration !== generation || pendingWork !== work) return;
      const complete = work();
      if (scheduledGeneration !== generation) return;
      if (!complete) {
        scheduleWork(work);
        return;
      }
      pendingWork = null;
    }, 0);
  };

  const startWork = (
    work: () => boolean,
    busy: Exclude<ProjectionFrame["busy"], false>,
  ): void => {
    cancelScheduled();
    if (work()) return;
    publishBusy(busy);
    scheduleWork(work);
  };

  const beginNavigation = (): void => {
    cancelScheduled();
    focusGeneration += 1;
    const hadFocusRequest = focusRequest !== null;
    focusRequest = null;
    if (hadFocusRequest) publish(false);
  };

  const seekEnd = (budget: WorkBudget): SeekResult => {
    while (true) {
      const target = Math.max(0, logicalIndex.rowCount - 1);
      const result = logicalIndex.read(target, budget);
      if (result.status === "pending") return { status: "pending" };
      if (result.status === "terminal") {
        transitionTerminalLogicalIndex();
        return { status: "complete" };
      }
      if (target === logicalIndex.rowCount - 1) {
        return { status: "complete", index: target };
      }
    }
  };

  const completeMove = (
    index: number,
    requestFocus: boolean,
    activate = false,
    budget: WorkBudget = createSharedWorkBudget(),
  ): boolean => {
    let row = logicalIndex.cached(index);
    if (row === undefined) {
      const resolved = logicalIndex.read(index, budget);
      if (resolved.status === "pending") return false;
      if (resolved.status === "terminal") {
        transitionTerminalLogicalIndex();
        return commitLayout(budget);
      }
      row = resolved.row;
    }
    const alreadyIncluded =
      frameRowsInputGeneration === inputGeneration &&
      layout.read().rows.some(({ index: rowIndex }) => rowIndex === index);
    let includedPins: readonly number[] = Object.freeze([]);
    if (!alreadyIncluded) {
      const pins = resolvePins(budget);
      if (pins.status === "pending") return false;
      includedPins = Object.freeze([...new Set([...pins.indices, index])]);
      const included = resolvePlanned(
        () =>
          layout.plan({
            type: "replace-source",
            revision,
            source: layoutSource,
            pinnedIndices: includedPins,
          }),
        budget,
      );
      if (included.status === "pending") return false;
      if (included.status === "terminal") return commitLayout(budget);
    }
    rememberActiveRow(row);
    if (!alreadyIncluded) {
      // offscreen target은 focus request 없는 포함 frame을 먼저 publish한다.
      // 그 뒤에만 actual scroll effect를 적용해 include → scroll 순서를 보장한다.
      layout.replaceSource(revision, layoutSource, includedPins);
      logicalIndex.setRetained(
        layout.read().rows.map(({ index: rowIndex }) => rowIndex),
      );
      publish(false);
    }
    const resolved = resolvePlanned(
      () =>
        layout.plan({
          type: "scroll-to-index",
          index,
        }),
      budget,
    );
    if (resolved.status === "pending") return false;
    if (resolved.status === "terminal") return commitLayout(budget);
    layout.scrollToIndex(index);
    viewport = {
      ...viewport,
      scrollTop: resolved.plan.scrollTop ?? viewport.scrollTop,
    };
    if (requestFocus) {
      focusRequest = Object.freeze({
        generation: focusGeneration,
        id: row.id,
        activate,
        target: "row",
      });
    }
    logicalIndex.setRetained(
      layout.read().rows.map(({ index: rowIndex }) => rowIndex),
    );
    publish(false);
    return true;
  };

  const expandPath = (path: DocumentPath): boolean => {
    let changed = false;
    for (let index = 0; index < path.length; index += 1) {
      const id = documentId(path.slice(0, index));
      if (expansion.get(itemIdKey(id)) !== true) {
        expansion.set(itemIdKey(id), true);
        changed = true;
      }
      const segment = path[index];
      if (segment?.kind !== "index") continue;
      const owner = inputs.snapshot.resolvePath(path.slice(0, index));
      const groupSize = normalizeGroupSize(inputs.appearance.groupArraysAfterLength);
      if (
        owner?.compiledAdapter?.builtIn?.collection !== "array" ||
        groupSize === 0
      ) {
        continue;
      }
      const access = inputs.snapshot.childAccess?.(owner, {
        sortKeys: inputs.appearance.sortKeys === true,
      });
      const children = access === undefined
        ? inputs.snapshot.children(owner)
        : drainAccess(access);
      const ordinal = children.findIndex(({ segment: childSegment }) =>
        sameDocumentPathSegmentIdentity(childSegment, segment),
      );
      if (children.length <= groupSize || ordinal < 0) continue;
      const group = arrayGroupId(id, groupSize, Math.floor(ordinal / groupSize));
      if (expansion.get(itemIdKey(group)) === true) continue;
      expansion.set(itemIdKey(group), true);
      changed = true;
    }
    if (!changed) return false;
    revision += 1;
    logicalIndex = createLogicalIndex(inputs, expansion);
    layoutSource = createLayoutSource(logicalIndex);
    return true;
  };

  const sendIntent = (event: Extract<ProjectionEvent, { type: "intent" }>): void => {
    const { intent } = event;
    if (intent.type === "reset-type-ahead") {
      typeAheadBuffer = "";
      return;
    }
    if (intent.type === "expand") {
      if (frameRowsInputGeneration !== inputGeneration) return;
      const cachedIndex = logicalIndex.indexOf(intent.id);
      const knownRow =
        (cachedIndex === undefined
          ? undefined
          : logicalIndex.cached(cachedIndex)) ??
        currentFrame.rows.find((row) => sameItemId(row.id, intent.id));
      if (knownRow !== undefined) {
        if (
          knownRow.expanded === undefined ||
          knownRow.expanded === intent.expanded
        ) {
          return;
        }
      } else if (pendingWork !== null) {
        // Busy frame에 없는 ID는 stale event로 보고 기존 work를 보존한다.
        return;
      }
      let applied = false;
      const work = (): boolean => {
        const budget = createSharedWorkBudget();
        if (!applied) {
          let row = knownRow;
          if (row === undefined) {
            const located = logicalIndex.locate(intent.id, budget);
            if (located.status === "pending") return false;
            if (located.index === undefined) return true;
            row = logicalIndex.cached(located.index);
          }
          if (
            row?.expanded === undefined ||
            row.expanded === intent.expanded
          ) {
            return true;
          }
          expansion.set(itemIdKey(intent.id), intent.expanded);
          revision += 1;
          logicalIndex = createLogicalIndex(inputs, expansion);
          layoutSource = createLayoutSource(logicalIndex);
          applied = true;
        }
        return commitLayout(budget);
      };
      startWork(work, "indexing");
      return;
    }
    if (intent.type === "move") {
      beginNavigation();
      if (intent.direction === "end") {
        const work = (): boolean => {
          const budget = createSharedWorkBudget();
          logicalIndex.setRetained(
            layout.read().rows.map(({ index }) => index),
          );
          const result = seekEnd(budget);
          if (result.status === "pending") return false;
          return result.index === undefined
            ? commitLayout(budget)
            : completeMove(result.index, true, false, budget);
        };
        startWork(work, "seeking");
        return;
      }
      let currentIndex: number | null = null;
      let targetIndex: number | null = null;
      let rightPhase: "select" | "commit" = "select";
      const work = (): boolean => {
        const budget = createSharedWorkBudget();
        if (currentIndex === null) {
          const located = logicalIndex.locate(activeId, budget);
          if (located.status === "pending") return false;
          currentIndex = located.index ?? 0;
        }
        const current = logicalIndex.read(currentIndex, budget);
        if (current.status === "pending") return false;
        if (current.status === "terminal") {
          transitionTerminalLogicalIndex();
          return commitLayout(budget);
        }
        if (intent.direction === "right") {
          if (rightPhase === "commit") return commitLayout(budget);
          if (current.row.expanded === false) {
            expansion.set(itemIdKey(current.row.id), true);
            revision += 1;
            logicalIndex = createLogicalIndex(inputs, expansion);
            layoutSource = createLayoutSource(logicalIndex);
            rightPhase = "commit";
            return commitLayout(budget);
          }
          if (current.row.expanded !== true) return true;
          targetIndex = currentIndex + 1;
          const child = logicalIndex.read(targetIndex, budget);
          if (child.status === "pending") return false;
          if (child.status === "terminal") return true;
          return sameItemId(child.row.parent ?? child.row.id, current.row.id)
            ? completeMove(targetIndex, true, false, budget)
            : true;
        }
        if (intent.direction === "left") {
          if (current.row.expanded === true) {
            expansion.set(itemIdKey(current.row.id), false);
            revision += 1;
            logicalIndex = createLogicalIndex(inputs, expansion);
            layoutSource = createLayoutSource(logicalIndex);
            return commitLayout(budget);
          }
          if (current.row.parent === null) return true;
          const parent = logicalIndex.locate(current.row.parent, budget);
          if (parent.status === "pending") return false;
          return parent.index === undefined
            ? true
            : completeMove(parent.index, true, false, budget);
        }
        if (targetIndex === null) {
          targetIndex =
            intent.direction === "home"
              ? 0
              : intent.direction === "up"
                ? Math.max(0, currentIndex - 1)
                : Math.min(logicalIndex.rowCount - 1, currentIndex + 1);
        }
        return completeMove(targetIndex, true, false, budget);
      };
      startWork(work, "seeking");
      return;
    }
    if (intent.type === "type-ahead") {
      typeAheadBuffer += intent.text;
      const text = normalizeForTypeAhead(
        intent.text.length === 1 && isPureRepeat(typeAheadBuffer)
          ? typeAheadBuffer[0]!
          : typeAheadBuffer,
      );
      if (text === "") return;
      beginNavigation();
      let cursor: number | null = null;
      let remaining = 0;
      const work = (): boolean => {
        const budget = createSharedWorkBudget();
        if (cursor === null) {
          const active = logicalIndex.locate(activeId, budget);
          if (active.status === "pending") return false;
          const count = logicalIndex.rowCount;
          if (count === 0) {
            publish(false);
            return true;
          }
          cursor = ((active.index ?? 0) + 1) % count;
          remaining = count;
        }
        if (cursor === null) return false;
        while (remaining > 0 && availableSteps(budget) > 0) {
          const index: number = cursor;
          const stepsBefore = availableSteps(budget);
          const result = logicalIndex.read(index, budget);
          if (availableSteps(budget) === stepsBefore) spendStep(budget);
          if (result.status === "pending") return false;
          if (result.status === "terminal") {
            transitionTerminalLogicalIndex();
            return commitLayout(budget);
          }
          cursor = (index + 1) % logicalIndex.rowCount;
          remaining -= 1;
          if (normalizeForTypeAhead(result.row.label).startsWith(text)) {
            return completeMove(index, true, false, budget);
          }
        }
        if (remaining === 0) {
          publish(false);
          return true;
        }
        return false;
      };
      startWork(work, "type-ahead");
      return;
    }
    if (intent.type === "focus-path") {
      beginNavigation();
      let path = intent.path;
      let target: ItemId | null = null;
      let remainingReferences = path.length + 1;
      const work = (): boolean => {
        const budget = createSharedWorkBudget();
        while (true) {
          if (target === null) {
            if (expandPath(path) && !commitLayout(budget)) return false;
            target = documentId(path);
          }
          const located = logicalIndex.locate(target, budget);
          if (located.status === "pending") return false;
          if (located.index === undefined) return true;
          const found = logicalIndex.read(located.index, budget);
          if (found.status === "pending") return false;
          if (found.status === "terminal") {
            transitionTerminalLogicalIndex();
            return commitLayout(budget);
          }
          if (
            found.row.kind === "document" &&
            found.row.node.presentation.status === "reference"
          ) {
            if (remainingReferences === 0) return true;
            path = found.row.node.presentation.target;
            target = null;
            remainingReferences -= 1;
            continue;
          }
          return completeMove(located.index, true, intent.activate, budget);
        }
      };
      startWork(work, "seeking");
      return;
    }
    if (intent.type === "set-active") {
      beginNavigation();
      const index = logicalIndex.indexOf(intent.id);
      const row = index === undefined ? undefined : logicalIndex.cached(index);
      if (row === undefined) {
        publish(false);
        return;
      }
      rememberActiveRow(row);
      publish(false);
      return;
    }
    if (intent.type === "activate" || intent.type === "focus-actions") {
      beginNavigation();
      const index = logicalIndex.indexOf(intent.id);
      if (index === undefined) {
        publish(false);
        return;
      }
      const row = logicalIndex.cached(index);
      if (row === undefined) {
        publish(false);
        return;
      }
      rememberActiveRow(row);
      focusRequest = Object.freeze({
        generation: focusGeneration,
        id: intent.id,
        activate: intent.type === "activate",
        target: intent.type === "focus-actions" ? "actions" : "row",
      });
      publish(false);
    }
  };

  const sendMeasurement = (
    event: Extract<ProjectionEvent, { type: "measure" }>,
  ): void => {
    if (
      frameRowsInputGeneration !== inputGeneration ||
      event.revision !== revision ||
      event.rows.length === 0
    ) {
      return;
    }
    const validRows = event.rows.filter(
      (row) => Number.isFinite(row.height) && row.height > 0,
    );
    if (validRows.length === 0) return;
    const indexById = new Map(
      layout
        .read()
        .rows.map((row) => [itemIdKey(row.id), row.index] as const),
    );
    const rows = validRows.flatMap((row) => {
      const index = indexById.get(itemIdKey(row.id));
      return index === undefined ? [] : [{ ...row, index }];
    });
    if (rows.length === 0) return;
    const work = (): boolean => {
      const resolved = resolvePlanned(
        () =>
          layout.plan({
            type: "measure",
            revision,
            rows,
          }),
        createSharedWorkBudget(),
      );
      if (resolved.status === "pending") return false;
      if (resolved.status === "terminal") return commitLayout();
      layout.measure(revision, rows);
      logicalIndex.setRetained(layout.read().rows.map(({ index }) => index));
      publish(false);
      return true;
    };
    startWork(work, "indexing");
  };

  replaceTransactionPin(inputs.transaction);
  initialize();

  return Object.freeze({
    read() {
      return currentFrame;
    },
    send(event) {
      switch (event.type) {
        case "replace-inputs": {
          if (event.inputs === declaredInputs) return;
          cancelScheduled();
          const sameSnapshot = event.inputs.snapshot === inputs.snapshot;
          const sameCapability = event.inputs.canChange === inputs.canChange;
          const sameLogicalShape = hasSameVisibleTreeLogicalShape(inputs, event.inputs);
          // grouping 입력만 ItemId와 cache된 row 내용을 무효화한다. collapsed/
          // shouldCollapse는 기본 펼침 여부만 바꾸므로 pin 대상을 바꾸지 않는다.
          const sameGrouping =
            inputs.appearance.groupArraysAfterLength ===
              event.inputs.appearance.groupArraysAfterLength &&
            inputs.appearance.sortKeys === event.inputs.appearance.sortKeys;
          // transaction 상태는 `transaction` event 채널이 소유한다. consumer가 이전과
          // 같은 transaction을 다시 선언하면(renderer는 항상 idle placeholder를 넣는다)
          // 그 채널이 확정한 현재 값을 유지해야 pending/terminal-error pin이 살아남는다.
          const redeclaredTransaction =
            event.inputs.transaction === declaredInputs.transaction ||
            (event.inputs.transaction.status === "idle" &&
              declaredInputs.transaction.status === "idle");
          const wipesPins = !sameSnapshot || !sameCapability;
          const recoveryCandidates = activeRecoveryCandidates;
          declaredInputs = event.inputs;
          inputs =
            !wipesPins && redeclaredTransaction
              ? { ...event.inputs, transaction: inputs.transaction }
              : event.inputs;
          inputGeneration += 1;
          viewport = {
            scrollTop: sameSnapshot ? viewport.scrollTop : 0,
            height: inputs.viewportHeight,
          };
          revision += 1;
          focusRequest = null;
          focusGeneration += 1;
          // snapshot 교체는 모든 row 내용을, canChange 교체는 draft record 전체를
          // (`nodeAttributes.tsx`의 `replaceGeneration`) 무효화하므로 pin을 전부 비운다.
          if (wipesPins) clearPins();
          else if (!sameGrouping) dropShapeDerivedPins();
          replaceTransactionPin(inputs.transaction);
          if (!sameSnapshot) {
            expansion = new Map();
            resetActiveToRoot();
            typeAheadBuffer = "";
          }
          logicalIndex = createLogicalIndex(inputs, expansion);
          layoutSource = createLayoutSource(logicalIndex);
          if (!sameSnapshot || sameLogicalShape) {
            initialize();
            return;
          }
          let candidateIndex = 0;
          const recoverActive = (): boolean => {
            const budget = createSharedWorkBudget();
            while (candidateIndex < recoveryCandidates.length) {
              const candidate = recoveryCandidates[candidateIndex]!;
              const located = logicalIndex.locate(candidate, budget);
              if (located.status === "pending") return false;
              if (located.index === undefined) {
                candidateIndex += 1;
                continue;
              }
              const row = logicalIndex.read(located.index, budget);
              if (row.status === "pending") return false;
              if (row.status === "terminal") {
                transitionTerminalLogicalIndex();
                return commitLayout(budget);
              }
              return completeMove(
                located.index,
                event.focusRecoveredActive === true,
                false,
                budget,
              );
            }
            resetActiveToRoot();
            return commitLayout(budget);
          };
          startWork(recoverActive, "indexing");
          return;
        }
        case "viewport": {
          const next = {
            scrollTop: normalizePixel(event.scrollTop),
            height: normalizePixel(event.height),
          };
          const sameViewport =
            next.scrollTop === viewport.scrollTop &&
            next.height === viewport.height;
          if (sameViewport && pendingWork !== null) {
            scheduleWork(pendingWork);
            return;
          }
          if (sameViewport) return;
          viewport = next;
          const work = (): boolean => commitLayout();
          startWork(work, "indexing");
          return;
        }
        case "measure":
          sendMeasurement(event);
          return;
        case "intent":
          sendIntent(event);
          return;
        case "mounted":
          return;
        case "pin": {
          setPin(event.id, event.reason, event.pinned);
          startWork(() => commitLayout(), "indexing");
          return;
        }
        case "transaction": {
          inputs = { ...inputs, transaction: event.transaction };
          replaceTransactionPin(event.transaction);
          startWork(() => commitLayout(), "indexing");
          return;
        }
      }
    },
    subscribe(listener) {
      // 마지막 unsubscribe는 timer만 해제하므로, 첫 listener가 붙는 시점에 남아 있는
      // 미완료 work를 재개한다. `initialize()`가 schedule 없이 남긴 pendingWork도
      // 같은 경로로 이어진다.
      const resumed =
        listeners.size === 0 && scheduled === null ? pendingWork : null;
      listeners.add(listener);
      if (resumed !== null) scheduleWork(resumed);
      return () => {
        listeners.delete(listener);
        if (listeners.size !== 0) return;
        suspendScheduled();
      };
    },
  } satisfies VisibleTreeProjection);
}
