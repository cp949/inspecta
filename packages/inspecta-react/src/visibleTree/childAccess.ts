import type { DocumentPathSegment } from "../valueAdapters/types.js";
import type { ResolvedChild } from "../valueAdapters/internalTypes.js";
import type {
  ChildAccess,
  ChildAccessContinuation,
  ChildAccessRequest,
  ChildAccessResult,
  ChildAccessWorkBudget,
  PerformanceGrade,
} from "./types.js";

export interface IndexedChildSource {
  readonly exactCount: number;
  read(index: number): ResolvedChild | undefined;
  fail(cause: unknown): void;
}

export interface SequentialChildCursor {
  next(): ResolvedChild | undefined;
}

export interface SequentialChildSource {
  readonly exactCount: number;
  createCursor(): SequentialChildCursor;
  fail(cause: unknown): void;
}

export function createEagerChildAccess(
  children: readonly ResolvedChild[],
  performanceGrade: PerformanceGrade = "eager-fallback",
): ChildAccess {
  const frozen = Object.freeze([...children]) as readonly ResolvedChild[];
  return Object.freeze({
    performanceGrade,
    exactCount: frozen.length,
    request(request: ChildAccessRequest) {
      if (request.type === "range") {
        return complete(
          frozen.slice(
            normalizeStart(request.start),
            rangeEnd(request, frozen.length),
          ),
        );
      }
      const child = frozen.find((candidate) =>
        sameSegment(candidate.segment, request.segment),
      );
      return complete(child === undefined ? [] : [child]);
    },
  });
}

export function createIndexedChildAccess(
  source: IndexedChildSource,
): ChildAccess {
  return Object.freeze({
    performanceGrade: "bounded-random" as const,
    exactCount: source.exactCount,
    request(request: ChildAccessRequest) {
      if (request.type === "locate") {
        const index = numericSegment(request.segment);
        if (index === undefined || index >= source.exactCount) {
          return complete([]);
        }
        return readIndexed(source, index);
      }
      const start = normalizeStart(request.start);
      const end = rangeEnd(request, source.exactCount);
      const children: ResolvedChild[] = [];
      for (let index = start; index < end; index += 1) {
        const child = readIndexed(source, index);
        if (child.status === "complete" && child.children.length === 0) {
          return child;
        }
        children.push(child.children[0]!);
      }
      return complete(children);
    },
  });
}

export function createSequentialChildAccess(
  source: SequentialChildSource,
): ChildAccess {
  return Object.freeze({
    performanceGrade: "bounded-sequential" as const,
    exactCount: source.exactCount,
    request(request: ChildAccessRequest, budget: ChildAccessWorkBudget) {
      if (
        request.type === "range" &&
        (rangeEnd(request, source.exactCount) <=
          normalizeStart(request.start) ||
          normalizeStart(request.start) >= source.exactCount)
      ) {
        return complete([]);
      }
      try {
        return continueCursor(source, source.createCursor(), request, 0, budget);
      } catch (cause) {
        source.fail(cause);
        return complete([]);
      }
    },
  });
}

function continueCursor(
  source: SequentialChildSource,
  cursor: SequentialChildCursor,
  request: ChildAccessRequest,
  nextIndex: number,
  budget: ChildAccessWorkBudget,
): ChildAccessResult {
  let settled = false;
  const children: ResolvedChild[] = [];
  const limit = normalizeBudget(budget);
  for (let step = 0; step < limit; step += 1) {
    let child: ResolvedChild | undefined;
    try {
      child = cursor.next();
    } catch (cause) {
      source.fail(cause);
      return complete([]);
    }
    if (child === undefined) {
      return complete(children);
    }
    const matched =
      request.type === "range"
        ? nextIndex >= normalizeStart(request.start) &&
          nextIndex < rangeEnd(request)
        : sameSegment(child.segment, request.segment);
    nextIndex += 1;
    if (matched) {
      children.push(child);
      if (request.type === "locate" || nextIndex >= rangeEnd(request)) {
        return complete(children);
      }
    }
  }
  return {
    status: "pending",
    children: Object.freeze(children),
    continuation: Object.freeze({
      continue(nextBudget) {
        if (settled) {
          return complete([]);
        }
        settled = true;
        return continueCursor(source, cursor, request, nextIndex, nextBudget);
      },
      cancel() {
        settled = true;
      },
    } satisfies ChildAccessContinuation),
  };
}

function readIndexed(source: IndexedChildSource, index: number): ChildAccessResult {
  try {
    const child = source.read(index);
    return complete(child === undefined ? [] : [child]);
  } catch (cause) {
    source.fail(cause);
    return complete([]);
  }
}

function complete(children: readonly ResolvedChild[]): ChildAccessResult {
  return Object.freeze({
    status: "complete" as const,
    children: Object.freeze([...children]) as readonly ResolvedChild[],
  });
}

function normalizeStart(start: number): number {
  return Number.isInteger(start) && start > 0 ? start : 0;
}

function rangeEnd(
  request: Extract<ChildAccessRequest, { readonly type: "range" }>,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!Number.isInteger(request.count) || request.count <= 0) {
    return normalizeStart(request.start);
  }
  return Math.min(max, normalizeStart(request.start) + request.count);
}

function normalizeBudget(budget: ChildAccessWorkBudget): number {
  return Number.isInteger(budget.maxSteps) && budget.maxSteps > 0
    ? budget.maxSteps
    : 0;
}

function numericSegment(segment: DocumentPathSegment): number | undefined {
  return segment.kind === "index" &&
    Number.isInteger(segment.index) &&
    segment.index >= 0
    ? segment.index
    : undefined;
}

function sameSegment(
  left: DocumentPathSegment,
  right: DocumentPathSegment,
): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  switch (left.kind) {
    case "property":
      return right.kind === "property" && left.key === right.key;
    case "symbol":
      return right.kind === "symbol" && left.id === right.id;
    case "index":
      return right.kind === "index" && left.index === right.index;
    case "entry":
      return (
        right.kind === "entry" &&
        left.adapterId === right.adapterId &&
        left.id === right.id
      );
  }
}
