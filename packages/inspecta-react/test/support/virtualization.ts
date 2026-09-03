import { vi } from "vitest";
import { createDeterministicVirtualLayout } from "../../src/visibleTree/layout.js";
import { createVisibleTreeProjection } from "../../src/visibleTree/projection.js";
import type { InspectaAppearanceProps } from "../../src/types.js";
import type {
  ItemId,
  PinReason,
  ProjectionFrame,
  ProjectionInputs,
  VirtualLayout,
  VirtualLayoutOperation,
  VirtualLayoutPlan,
  VirtualLayoutEffect,
  VirtualLayoutSnapshot,
  VirtualLayoutSource,
} from "../../src/visibleTree/types.js";
import type { ValueAdapter } from "../../src/valueAdapters/types.js";
import type { DocumentPath } from "../../src/valueAdapters/types.js";
import { formatDocumentPathIdentity } from "../../src/valueAdapters/documentPath.js";
import { createValueSnapshot } from "../../src/valueAdapters/snapshot.js";

type IndexedSnapshot = ReturnType<typeof createValueSnapshot<Uint32Array>>;

export function createIndexedChildFixture(value: Uint32Array): {
  readonly snapshot: IndexedSnapshot;
  readonly node: ReturnType<IndexedSnapshot["resolve"]>;
  readonly readCount: () => number;
  restore(): void;
} {
  const base = createValueSnapshot(value);
  let reads = 0;
  const reflectGet = Reflect.get;
  const reflectGetSpy = vi.spyOn(Reflect, "get").mockImplementation(
    (target, propertyKey, receiver) => {
      if (
        target === value &&
        typeof propertyKey === "string" &&
        /^(?:0|[1-9]\d*)$/.test(propertyKey)
      ) {
        reads += 1;
      }
      return receiver === undefined
        ? reflectGet(target, propertyKey)
        : reflectGet(target, propertyKey, receiver);
    },
  );
  return {
    snapshot: base,
    node: base.resolve(base.rootValue, [], null),
    readCount: () => reads,
    restore: () => reflectGetSpy.mockRestore(),
  };
}

export function readRootAccess(value: unknown) {
  const snapshot = createValueSnapshot(value);
  const node = snapshot.resolve(snapshot.rootValue, [], null);
  return snapshot.childAccess(node, { sortKeys: false });
}

export function makeId(index: number): ItemId {
  return Object.freeze({ kind: "document", rawId: `document:${index}` });
}

export function createLazyLayoutSource(count: number): VirtualLayoutSource & {
  readCount(): number;
} {
  let reads = 0;
  return {
    rowCount: count,
    rowAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= count) {
        throw new RangeError("layout row index");
      }
      reads += 1;
      return { index, id: makeId(index), estimatedHeight: 24 };
    },
    readCount: () => reads,
  };
}

export function createLayoutEffectRecorder(): {
  readonly apply: (effect: VirtualLayoutEffect) => void;
  readonly last: () => VirtualLayoutEffect | undefined;
  readonly all: () => readonly VirtualLayoutEffect[];
} {
  const effects: VirtualLayoutEffect[] = [];
  return {
    apply: (effect) => effects.push(effect),
    last: () => effects.at(-1),
    all: () => Object.freeze([...effects]),
  };
}

/** 명시 interface forwarding과 계획 기록·변환을 제공하는 test adapter다. */
export function wrapVirtualLayout(
  layout: VirtualLayout,
  record: (entry: string) => void = () => undefined,
  transformPlan: (plan: VirtualLayoutPlan) => VirtualLayoutPlan = (plan) => plan,
): VirtualLayout {
  return {
    plan: (operation: VirtualLayoutOperation) => {
      record(
        operation.type === "batch"
          ? `plan:batch:${operation.operations.map(({ type }) => type).join(",")}`
          : `plan:${operation.type}`,
      );
      return transformPlan(layout.plan(operation));
    },
    replaceSource: (revision, source, pinnedIndices) => {
      record("mutation:replace-source");
      layout.replaceSource(revision, source, pinnedIndices);
    },
    setViewport: (viewport) => {
      record("mutation:set-viewport");
      layout.setViewport(viewport);
    },
    measure: (revision, rows) => {
      record("mutation:measure");
      layout.measure(revision, rows);
    },
    scrollToIndex: (index) => {
      record("mutation:scroll-to-index");
      layout.scrollToIndex(index);
    },
    read: () => layout.read(),
  } satisfies VirtualLayout;
}

export function coveredPixelRange(snapshot: VirtualLayoutSnapshot): {
  readonly start: number;
  readonly end: number;
} {
  const rows = [...snapshot.rows].sort((left, right) => left.top - right.top);
  if (rows.length === 0) return { start: 0, end: 0 };
  let end = rows[0]!.top + rows[0]!.height;
  for (const row of rows.slice(1)) {
    if (row.top > end) throw new Error(`layout gap: ${end}..${row.top}`);
    end = Math.max(end, row.top + row.height);
  }
  return { start: rows[0]!.top, end };
}

export function createProjectionInputs(
  value: unknown,
  options: {
    readonly height?: number;
    readonly sortKeys?: boolean;
    readonly groupArraysAfterLength?: number;
    readonly shouldCollapse?: InspectaAppearanceProps["shouldCollapse"];
    readonly adapters?: readonly ValueAdapter[];
    readonly snapshot?: ProjectionInputs["snapshot"];
    readonly transaction?: ProjectionInputs["transaction"];
  } = {},
): ProjectionInputs {
  return {
    snapshot: options.snapshot ?? createValueSnapshot(value, options.adapters),
    appearance: {
      name: "root",
      collapsed: false,
      sortKeys: options.sortKeys ?? false,
      groupArraysAfterLength: options.groupArraysAfterLength ?? 100,
      shouldCollapse: options.shouldCollapse ?? false,
    },
    viewportHeight: options.height ?? 480,
    transaction: options.transaction ?? { status: "idle" },
  };
}

export function createProjectionFor(
  value: unknown,
  options: Parameters<typeof createProjectionInputs>[1] = {},
) {
  const inputs = createProjectionInputs(value, options);
  const layout = createDeterministicVirtualLayout({ estimate: 24 });
  const projection = createVisibleTreeProjection(inputs, layout);
  projection.send({
    type: "viewport",
    scrollTop: 0,
    height: inputs.viewportHeight,
  });
  return projection;
}

/** mounted DOM 대신 실제 indexed logical row를 가진 projection을 만든다. */
export function createIndexedProjection(count: number) {
  return createProjectionFor(new Uint32Array(count));
}

/** indexed source의 snapshot-local path를 만든다. */
export function pathAt(index: number): DocumentPath {
  return Object.freeze([
    Object.freeze({ kind: "index" as const, index, label: String(index) }),
  ]);
}

/** projection의 단일 intent channel로 path navigation을 보낸다. */
export function focusPathEvent(path: DocumentPath, activate: boolean) {
  return {
    type: "intent" as const,
    intent: { type: "focus-path" as const, path, activate },
  };
}

/** timer continuation을 실제 projection scheduler 끝까지 진행한다. */
export function completeSequentialSeek(): void {
  vi.runAllTimers();
}

export function projectIndexedRows(options: {
  readonly count: number;
  readonly height: number;
  readonly rowHeight: 24;
  readonly pin: number;
}): ProjectionFrame {
  const value = new Uint32Array(options.count);
  return createProjectionFor(value, {
    height: options.height,
    transaction: {
      status: "pending",
      generation: 1,
      kind: "replace",
      origin: "form",
      path: [{ kind: "index", index: options.pin, label: String(options.pin) }],
      pathKey: `index:${options.pin}`,
      expectedNextRoot: value,
    },
  }).read();
}

export function itemIdKey(id: ItemId): string {
  return `${id.kind}:${id.rawId}`;
}

export function logicalIndexOf(id: ItemId): number | undefined {
  const direct = /^document:(\d+)$/.exec(id.rawId);
  if (direct !== null) return Number(direct[1]);
  const pathIndex = /\["index",(\d+)\]$/.exec(id.rawId);
  return pathIndex === null ? undefined : Number(pathIndex[1]);
}

export function createSequentialProjection(
  count: number,
  layout: VirtualLayout = createDeterministicVirtualLayout({ estimate: 24 }),
) {
  const value = new Map<number, number>();
  for (let index = 0; index < count; index += 1) {
    value.set(index, index);
  }
  const inputs = createProjectionInputs(value);
  const projection = createVisibleTreeProjection(inputs, layout);
  projection.send({
    type: "viewport",
    scrollTop: 0,
    height: inputs.viewportHeight,
  });
  return projection;
}

function createNestedValue(depth: number): unknown {
  let value: unknown = { leaf: 1 };
  for (let index = depth - 1; index >= 0; index -= 1) {
    value = { [`level-${index}`]: value };
  }
  return value;
}

/** 실제 projection을 구동하며 test 쪽에서 보낸 reason과 cache 생존을 함께 관찰한다. */
export function createPinnedProjectionHarness(options: {
  readonly depth: number;
  readonly viewportRows?: number;
}) {
  const padding = Object.fromEntries(
    Array.from({ length: 70 }, (_, index) => [`padding-${index}`, index]),
  );
  const projection = createProjectionFor(
    { ...padding, owner: createNestedValue(options.depth) },
    { height: (options.viewportRows ?? 64) * 12 },
  );
  const ownerPath: DocumentPath = Object.freeze([
    Object.freeze({ kind: "property" as const, key: "owner", label: "owner" }),
  ]);
  const owner: ItemId = Object.freeze({
    kind: "document",
    rawId: `document:${formatDocumentPathIdentity(ownerPath)}`,
  });
  const leafPath: DocumentPath = Object.freeze([
    Object.freeze({ kind: "property" as const, key: "owner", label: "owner" }),
    ...Array.from({ length: options.depth }, (_, index) =>
      Object.freeze({
        kind: "property" as const,
        key: `level-${index}`,
        label: `level-${index}`,
      }),
    ),
    Object.freeze({ kind: "property" as const, key: "leaf", label: "leaf" }),
  ]);
  const leaf: ItemId = Object.freeze({
    kind: "document",
    rawId: `document:${formatDocumentPathIdentity(leafPath)}`,
  });
  const setLeafPin = (reason: PinReason, pinned: boolean): void => {
    projection.send({ type: "pin", id: leaf, reason, pinned });
  };
  return {
    projection,
    leaf,
    leafPath,
    pinLeaf: (reason: PinReason) => setLeafPin(reason, true),
    releaseLeaf: (reason: PinReason) => setLeafPin(reason, false),
    collapseRootOwner: () =>
      projection.send({
        type: "intent",
        intent: { type: "expand", id: owner, expanded: false },
      }),
    isLeaf: (row: ProjectionFrame["rows"][number]) => sameItemId(row.id, leaf),
  };
}

function sameItemId(left: ItemId, right: ItemId): boolean {
  return left.kind === right.kind && left.rawId === right.rawId;
}
