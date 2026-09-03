import type { InspectaAppearanceProps } from "../types.js";
import { formatDocumentPathIdentity } from "../valueAdapters/documentPath.js";
import type {
  ResolvedChild,
  ResolvedNode,
  ValueSnapshot,
} from "../valueAdapters/internalTypes.js";
import { orderResolvedChildren } from "../valueAdapters/orderChildren.js";
import type { DocumentPath } from "../valueAdapters/types.js";
import type {
  ChildAccess,
  ChildAccessResult,
  FocusRequest,
  ItemId,
  PerformanceGrade,
  ProjectedArrayGroupRow,
  ProjectedDocumentRow,
  ProjectedRow,
  ProjectionFrame,
  ProjectionInputs,
  WorkBudget,
} from "./types.js";

export const ESTIMATE = 24;
export const CONTINUATION_STEPS = 256;

const gradeRank = {
  "bounded-random": 0,
  "bounded-sequential": 1,
  "eager-fallback": 2,
} as const;

interface SharedWorkBudget extends WorkBudget {
  remainingSteps: number;
}

export interface CollectionContext {
  readonly node: ResolvedNode;
  readonly owner: ProjectedDocumentRow;
  readonly access: ChildAccess | null;
  readonly catalog: readonly ResolvedChild[] | null;
  readonly count: number;
  readonly grade: PerformanceGrade;
  readonly grouped: boolean;
  readonly groupSize: number;
}

export function createCollectionContext(
  snapshot: ValueSnapshot<unknown>,
  owner: ProjectedDocumentRow,
  appearance: InspectaAppearanceProps,
): CollectionContext {
  const node = owner.node;
  let access: ChildAccess | null = null;
  let catalog: readonly ResolvedChild[] | null = null;
  let grade: PerformanceGrade = "eager-fallback";
  if (snapshot.childAccess === undefined) {
    catalog = snapshot.children(node);
  } else if (appearance.sortKeys === true) {
    access = snapshot.childAccess(node, { sortKeys: true });
    catalog = orderResolvedChildren(
      drainAccess(access),
      true,
      semanticKind(node),
    );
  } else {
    access = snapshot.childAccess(node, { sortKeys: false });
    grade = access.performanceGrade;
  }
  const count = catalog?.length ?? exactCount(access);
  const groupSize = normalizeGroupSize(appearance.groupArraysAfterLength);
  return {
    node,
    owner,
    access,
    catalog,
    count,
    grade: catalog === null ? grade : "eager-fallback",
    grouped:
      node.compiledAdapter?.builtIn?.collection === "array" &&
      groupSize > 0 &&
      count > groupSize,
    groupSize,
  };
}

export function* iterateChildren(
  context: CollectionContext,
): Generator<ResolvedChild> {
  if (context.catalog !== null) {
    yield* context.catalog;
    return;
  }
  if (context.access === null) return;
  if (context.access.performanceGrade !== "bounded-sequential") {
    for (let index = 0; index < context.count; index += 1) {
      const child = childAt(context, index);
      if (child !== undefined) yield child;
    }
    return;
  }
  let result: ChildAccessResult = context.access.request(
    { type: "range", start: 0, count: context.count },
    { maxSteps: 1 },
  );
  while (true) {
    yield* result.children;
    if (result.status === "complete") return;
    result = result.continuation.continue({ maxSteps: 1 });
  }
}

export function childAt(
  context: CollectionContext,
  index: number,
): ResolvedChild | undefined {
  if (context.catalog !== null) return context.catalog[index];
  return context.access?.request(
    { type: "range", start: index, count: 1 },
    { maxSteps: Math.max(1, index + 1) },
  ).children[0];
}

export function drainAccess(access: ChildAccess): readonly ResolvedChild[] {
  const count = exactCount(access);
  let result = access.request(
    { type: "range", start: 0, count },
    { maxSteps: CONTINUATION_STEPS },
  );
  const children = [...result.children];
  while (result.status === "pending") {
    result = result.continuation.continue({ maxSteps: CONTINUATION_STEPS });
    children.push(...result.children);
  }
  return Object.freeze(children);
}

export function visibleSlotCount(context: CollectionContext): number {
  return context.grouped
    ? Math.ceil(context.count / context.groupSize)
    : context.count;
}

export function createDocumentRow(
  node: ResolvedNode,
  fields: {
    readonly parent: ItemId | null;
    readonly depth: number;
    readonly siblingIndex: number;
    readonly siblingCount: number;
    readonly label: string;
    readonly expanded?: boolean;
  },
): ProjectedDocumentRow {
  return Object.freeze({
    kind: "document",
    id: documentId(node.path),
    parent: fields.parent,
    depth: fields.depth,
    siblingIndex: fields.siblingIndex,
    label: fields.label,
    top: 0,
    estimatedHeight: ESTIMATE,
    active: false,
    expanded: fields.expanded,
    ariaPosInSet: fields.siblingIndex + 1,
    ariaSetSize: fields.siblingCount,
    detached: false,
    path: node.path,
    node,
  });
}

export function createArrayGroupRow(
  owner: ProjectedDocumentRow,
  fields: {
    readonly id: ItemId;
    readonly ordinal: number;
    readonly groupCount: number;
    readonly start: number;
    readonly end: number;
    readonly expanded: boolean;
  },
): ProjectedArrayGroupRow {
  return Object.freeze({
    kind: "array-group",
    id: fields.id,
    parent: owner.id,
    depth: owner.depth + 1,
    siblingIndex: fields.ordinal,
    label: `[${fields.start}-${fields.end}]`,
    top: 0,
    estimatedHeight: ESTIMATE,
    active: false,
    expanded: fields.expanded,
    ariaPosInSet: fields.ordinal + 1,
    ariaSetSize: fields.groupCount,
    detached: false,
    ownerPath: owner.path,
    start: fields.start,
    end: fields.end,
  });
}

export function projectLayoutRow(
  row: ProjectedRow,
  layoutRow: {
    readonly top: number;
    readonly height: number;
  },
  activeId: ItemId,
): ProjectedRow {
  return Object.freeze({
    ...row,
    top: layoutRow.top,
    estimatedHeight: layoutRow.height,
    active: sameItemId(row.id, activeId),
  });
}

// 이 복구 정책(가장 가까운 살아있는 조상, 없으면 root)은 interaction/treeInteractionModel.ts의
// unregister 복구와 의도적으로 동일하다 — 정책을 바꾸면 양쪽 다 바꿀 것
// (docs/guide/G-STT-active-item-recovery-policy.md 참고, 통합하지 않는 이유 포함).
export function createActiveRecoveryCandidates(
  row: ProjectedRow,
): readonly ItemId[] {
  const candidates: ItemId[] = [];
  const seen = new Set<string>();
  const add = (id: ItemId | null): void => {
    if (id === null) return;
    const key = itemIdKey(id);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(id);
  };
  add(row.id);
  add(row.parent);
  const ancestorPath = row.kind === "document"
    ? row.path.slice(0, -1)
    : row.ownerPath;
  for (let length = ancestorPath.length; length >= 0; length -= 1) {
    add(documentId(ancestorPath.slice(0, length)));
  }
  return Object.freeze(candidates);
}

export function collectionExpanded(
  node: ResolvedNode,
  depth: number,
  appearance: InspectaAppearanceProps,
  explicit: boolean | undefined,
): boolean {
  if (node.documentKind !== "collection") return false;
  if (explicit !== undefined) return explicit;
  if (appearance.collapsed === true) return false;
  if (typeof appearance.collapsed === "number" && appearance.collapsed <= depth) {
    return false;
  }
  if (appearance.shouldCollapse !== false && appearance.shouldCollapse !== undefined) {
    if (node.value === null || typeof node.value !== "object") return true;
    try {
      let type: "array" | "object" =
        node.compiledAdapter?.builtIn?.collection === "array"
          ? "array"
          : "object";
      if (node.compiledAdapter?.builtIn === undefined) {
        try {
          type = Array.isArray(node.value) ? "array" : "object";
        } catch {
          // Revoked Proxy도 기존 callback의 object fallback을 유지한다.
          type = "object";
        }
      }
      return (
        appearance.shouldCollapse({
          name: node.path.at(-1)?.label ?? rootLabel(appearance),
          src: node.value,
          type,
          namespace: [
            appearance.name === false || appearance.name === null
              ? null
              : String(appearance.name ?? "root"),
            ...node.path.map((segment) => segment.label),
          ],
        }) === false
      );
    } catch {
      return true;
    }
  }
  return true;
}

export function emptyFrame(
  revision: number,
  inputGeneration: number,
  performanceGrade: PerformanceGrade,
): ProjectionFrame {
  return Object.freeze({
    revision,
    inputGeneration,
    rows: Object.freeze([]),
    totalHeight: 0,
    extent: "exact",
    busy: false,
    performanceGrade,
    focusRequest: null,
  });
}

export function sameProjectionFrame(left: ProjectionFrame, right: ProjectionFrame): boolean {
  return (
    left.revision === right.revision &&
    left.inputGeneration === right.inputGeneration &&
    left.totalHeight === right.totalHeight &&
    left.extent === right.extent &&
    left.busy === right.busy &&
    left.performanceGrade === right.performanceGrade &&
    sameFocusRequest(left.focusRequest, right.focusRequest) &&
    sameRows(left.rows, right.rows)
  );
}

function sameRows(left: readonly ProjectedRow[], right: readonly ProjectedRow[]): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        row.kind === other.kind &&
        sameItemId(row.id, other.id) &&
        row.top === other.top &&
        row.estimatedHeight === other.estimatedHeight &&
        row.active === other.active &&
        row.expanded === other.expanded &&
        row.parent?.rawId === other.parent?.rawId &&
        row.parent?.kind === other.parent?.kind &&
        row.detached === other.detached &&
        row.ariaPosInSet === other.ariaPosInSet &&
        row.ariaSetSize === other.ariaSetSize
      );
    })
  );
}

function sameFocusRequest(
  left: FocusRequest | null,
  right: FocusRequest | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.generation === right.generation &&
    left.activate === right.activate &&
    left.target === right.target &&
    sameItemId(left.id, right.id)
  );
}

export function weakestGrade(grades: ReadonlySet<PerformanceGrade>): PerformanceGrade {
  let weakest: PerformanceGrade = "bounded-random";
  for (const grade of grades) {
    weakest = gradeRank[weakest] >= gradeRank[grade] ? weakest : grade;
  }
  return weakest;
}

export function exactCount(access: ChildAccess | null): number {
  const count = access?.exactCount;
  return Number.isSafeInteger(count) && (count ?? -1) >= 0 ? count! : 0;
}

function semanticKind(node: ResolvedNode): string | undefined {
  return node.presentation.status === "ready" ? node.presentation.kind : undefined;
}

export function normalizeForTypeAhead(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

export function hasSameVisibleTreeLogicalShape(
  left: ProjectionInputs,
  right: ProjectionInputs,
): boolean {
  return (
    left.snapshot === right.snapshot &&
    left.appearance.collapsed === right.appearance.collapsed &&
    left.appearance.shouldCollapse === right.appearance.shouldCollapse &&
    left.appearance.groupArraysAfterLength ===
      right.appearance.groupArraysAfterLength &&
    left.appearance.sortKeys === right.appearance.sortKeys
  );
}

export function isPureRepeat(value: string): boolean {
  if (value.length === 0) return false;
  const first = value[0]!;
  for (const character of value) {
    if (character !== first) return false;
  }
  return true;
}

export function normalizeGroupSize(value: number | undefined): number {
  return Number.isInteger(value) && (value ?? 0) > 0 ? value! : 0;
}

function normalizeSteps(value: number): number {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export function createSharedWorkBudget(): WorkBudget {
  const budget: SharedWorkBudget = {
    maxSteps: CONTINUATION_STEPS,
    remainingSteps: CONTINUATION_STEPS,
  };
  return budget;
}

export function availableSteps(budget: WorkBudget): number {
  return "remainingSteps" in budget
    ? normalizeSteps((budget as SharedWorkBudget).remainingSteps)
    : normalizeSteps(budget.maxSteps);
}

export function spendStep(budget: WorkBudget): void {
  if ("remainingSteps" in budget) {
    (budget as SharedWorkBudget).remainingSteps -= 1;
  }
}

export function normalizePixel(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function rootLabel(appearance: InspectaAppearanceProps): string {
  return appearance.name === false || appearance.name === null
    ? ""
    : String(appearance.name ?? "root");
}

export function documentId(path: DocumentPath): ItemId {
  return Object.freeze({
    kind: "document",
    rawId: `document:${formatDocumentPathIdentity(path)}`,
  });
}

export function arrayGroupId(owner: ItemId, groupSize: number, ordinal: number): ItemId {
  return Object.freeze({
    kind: "array-group",
    rawId: `${owner.rawId}#group:${groupSize}:${ordinal}`,
  });
}

export function itemIdKey(id: ItemId): string {
  return `${id.kind}:${id.rawId}`;
}

export function sameItemId(left: ItemId, right: ItemId): boolean {
  return left.kind === right.kind && left.rawId === right.rawId;
}

export function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}
