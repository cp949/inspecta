import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeterministicVirtualLayout } from "../src/visibleTree/layout.js";
import { createVisibleTreeProjection } from "../src/visibleTree/projection.js";
import { valueAdapter } from "../src/valueAdapters/builder.js";
import type {
  ProjectedRow,
  VirtualLayout,
  VirtualLayoutSource,
} from "../src/visibleTree/types.js";
import {
  createIndexedChildFixture,
  createIndexedProjection,
  createProjectionFor,
  createProjectionInputs,
  createSequentialProjection,
  itemIdKey,
  logicalIndexOf,
  projectIndexedRows,
  wrapVirtualLayout,
} from "./support/virtualization.js";

afterEach(() => {
  vi.useRealTimers();
});

/**
 * 실제 layout source를 mock하지 않고 그대로 감싸 요청된 index를
 * 기록하는 delegating counter다. `rowAt`이 위임하는 row identity/value는 그대로다.
 */
function createCountingLayoutSource(source: VirtualLayoutSource): {
  readonly source: VirtualLayoutSource;
  readonly snapshot: () => readonly number[];
  readonly reset: () => void;
} {
  let reads: number[] = [];
  return {
    source: {
      get rowCount() {
        return source.rowCount;
      },
      rowAt(index: number) {
        reads.push(index);
        return source.rowAt(index);
      },
    } satisfies VirtualLayoutSource,
    snapshot: () => Object.freeze([...reads]),
    reset: () => {
      reads = [];
    },
  };
}

/** 이전 phase에 없던, 새로 요청된 index만 남긴다. */
function setDifference(
  next: readonly number[],
  previous: readonly number[],
): readonly number[] {
  const seen = new Set(previous);
  return next.filter((index) => !seen.has(index));
}

/**
 * `VisibleTreeProjection`이 실제로 소모한 work를 phase 단위로 관측하는 immutable
 * snapshot이다. `mountedTreeItems`는 jsdom 환경에서 실제 DOM을 볼 수 없으므로
 * `frame.rows.length`(실제로 mount될 logical row 수)로 근사한다 — 실제 browser DOM
 * count는 `browser-test/virtualization-performance.spec.ts`가 별도로 검증한다.
 */
interface VirtualWorkCounters {
  readonly resolvedChildren: number;
  readonly layoutRowReads: number;
  readonly retainedLayoutRows: number;
  readonly mountedTreeItems: number;
  readonly pathIdentityDuplicates: number;
  readonly diagnosticDuplicates: number;
}

function countDuplicateIds(rows: readonly ProjectedRow[]): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const row of rows) {
    const key = itemIdKey(row.id);
    if (seen.has(key)) duplicates += 1;
    else seen.add(key);
  }
  return duplicates;
}

function countDuplicateDiagnostics(
  diagnostics: readonly {
    readonly phase: string;
    readonly code: string;
    readonly path: readonly unknown[];
  }[],
): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.phase}:${diagnostic.code}:${JSON.stringify(diagnostic.path)}`;
    if (seen.has(key)) duplicates += 1;
    else seen.add(key);
  }
  return duplicates;
}

/**
 * `replaceSource`로 전달되는 실제 layoutSource에 counting wrapper를 심어
 * `VirtualLayoutSource.rowAt` 호출을 계측한다. 같은 source가 여러 번 `replaceSource`로
 * 재전달돼도(순수 scroll 등) 항상 같은 wrapper를 재사용해, 실제 layout의 identity 비교
 * (`source === nextSource`) no-op 경로를 그대로 보존한다 — PIT-005: 소비자별 snapshot을
 * 분리하되, 같은 실제 source에는 같은 wrapper 인스턴스를 재사용해야 하위 no-op 판정이
 * 깨지지 않는다.
 */
function createCountingVirtualLayout(real: VirtualLayout): VirtualLayout & {
  readonly rowAtReads: () => readonly number[];
  readonly resetRowAtReads: () => void;
} {
  const bySource = new WeakMap<
    VirtualLayoutSource,
    ReturnType<typeof createCountingLayoutSource>
  >();
  let current: ReturnType<typeof createCountingLayoutSource> | null = null;
  return {
    plan: (operation) => real.plan(operation),
    replaceSource: (revision, source, pinnedIndices) => {
      let counting = bySource.get(source);
      if (counting === undefined) {
        counting = createCountingLayoutSource(source);
        bySource.set(source, counting);
      }
      current = counting;
      real.replaceSource(revision, counting.source, pinnedIndices);
    },
    setViewport: (viewport) => real.setViewport(viewport),
    measure: (revision, rows) => real.measure(revision, rows),
    scrollToIndex: (index) => real.scrollToIndex(index),
    read: () => real.read(),
    rowAtReads: () => current?.snapshot() ?? Object.freeze([]),
    resetRowAtReads: () => current?.reset(),
  };
}

/**
 * 100,000-row indexed fixture 위에서 실제 child read/layout row read를 계측하는
 * harness다. `resetCounters()`는 각 phase 시작 전에 호출해, "새로 진입한 index"가
 * 누적 총량이 아니라 이전 phase 이후의 순수 증가분이 되게 한다(PIT-005).
 */
function createInstrumentedIndexedHarness(options: {
  readonly count: number;
  readonly height?: number;
}) {
  const fixture = createIndexedChildFixture(new Uint32Array(options.count));
  const countingLayout = createCountingVirtualLayout(
    createDeterministicVirtualLayout({ estimate: 24 }),
  );
  const inputs = createProjectionInputs(fixture.snapshot.rootValue, {
    snapshot: fixture.snapshot,
    height: options.height ?? 480,
  });
  let resolvedChildrenBaseline = 0;
  const projection = createVisibleTreeProjection(inputs, countingLayout);
  projection.send({
    type: "viewport",
    scrollTop: 0,
    height: inputs.viewportHeight,
  });
  const resetCounters = (): void => {
    resolvedChildrenBaseline = fixture.readCount();
    countingLayout.resetRowAtReads();
    fixture.snapshot.drainDiagnostics();
  };
  const readCounters = (): VirtualWorkCounters => {
    const frame = projection.read();
    return Object.freeze({
      resolvedChildren: fixture.readCount() - resolvedChildrenBaseline,
      layoutRowReads: countingLayout.rowAtReads().length,
      retainedLayoutRows: countingLayout.read().rows.length,
      mountedTreeItems: frame.rows.length,
      pathIdentityDuplicates: countDuplicateIds(frame.rows),
      diagnosticDuplicates: countDuplicateDiagnostics(
        fixture.snapshot.drainDiagnostics(),
      ),
    });
  };
  return {
    fixture,
    projection,
    countingLayout,
    resetCounters,
    readCounters,
    requestedIndices: (): readonly number[] =>
      countingLayout.read().rows.map((row) => row.index),
  };
}

describe("visible tree projection", () => {
  it("mount event와 무관하게 logical order를 유지한다", () => {
    const projection = createProjectionFor({ a: { b: 1 }, c: 2 });
    const beforeFrame = projection.read();
    const before = beforeFrame.rows.map((row) => row.id.rawId);

    projection.send({
      type: "mounted",
      id: projection.read().rows[0]!.id,
      mounted: false,
    });

    expect(projection.read().rows.map((row) => row.id.rawId)).toEqual(before);
    expect(projection.read()).toBe(beforeFrame);
  });

  it("offscreen focus는 target이 포함된 frame을 publish한 뒤 actual scroll을 적용한다", () => {
    const order: string[] = [];
    const target = 90_000;
    const layout = createDeterministicVirtualLayout({
      estimate: 24,
      effects: {
        apply(effect) {
          if (effect.type === "set-scroll-top" && effect.value > 0) {
            order.push("scroll");
          }
        },
      },
    });
    const projection = createVisibleTreeProjection(
      createProjectionInputs(new Uint32Array(100_000)),
      layout,
    );
    projection.subscribe(() => {
      const frame = projection.read();
      if (
        frame.rows.some((row) => logicalIndexOf(row.id) === target) &&
        !order.includes("include")
      ) {
        order.push("include");
      }
    });

    projection.send({
      type: "intent",
      intent: { type: "focus-path", path: [{ kind: "index", index: target, label: String(target) }], activate: true },
    });

    expect(order).toEqual(["include", "scroll"]);
    const targetRow = projection.read().rows.find((row) => logicalIndexOf(row.id) === target);
    if (targetRow === undefined) throw new Error("target row가 publish된 frame에 포함돼야 한다.");
    const beforeMount = projection.read();
    projection.send({ type: "mounted", id: targetRow.id, mounted: true });
    expect(projection.read()).toBe(beforeMount);
  });

  it("viewport, 한 viewport overscan, pin을 중복 없이 합친다", () => {
    const frame = projectIndexedRows({
      count: 100_000,
      height: 480,
      rowHeight: 24,
      pin: 500,
    });

    expect(new Set(frame.rows.map((row) => itemIdKey(row.id))).size).toBe(
      frame.rows.length,
    );
    expect(frame.rows.some((row) => logicalIndexOf(row.id) === 500)).toBe(true);
    expect(frame.rows.length).toBeLessThanOrEqual(65);
  });

  it("document와 array-group identity를 logical DFS에 함께 둔다", () => {
    const projection = createProjectionFor(
      { list: Array.from({ length: 5 }, (_, index) => index) },
      { groupArraysAfterLength: 2 },
    );

    const rows = projection.read().rows;
    expect(rows.filter((row) => row.id.kind === "array-group")).toHaveLength(3);
    expect(rows.map((row) => row.id.kind)).toEqual([
      "document",
      "document",
      "array-group",
      "array-group",
      "array-group",
    ]);
  });

  it.each([
    [new Uint32Array(10), "bounded-random"],
    [new Map([["a", 1]]), "bounded-sequential"],
    [{ a: 1 }, "eager-fallback"],
  ] as const)("source 보장에 맞는 weakest grade %s를 보고한다", (value, grade) => {
    expect(createProjectionFor(value).read().performanceGrade).toBe(grade);
  });

  it("sortKeys는 complete catalog 순서와 eager-fallback을 사용한다", () => {
    const frame = createProjectionFor({ b: 1, a: 2 }, { sortKeys: true }).read();

    expect(frame.rows.map((row) => row.label)).toEqual(["root", "a", "b"]);
    expect(frame.performanceGrade).toBe("eager-fallback");
  });

  it("stale measurement는 frame을 변경하지 않는다", () => {
    const projection = createProjectionFor(new Uint32Array(100));
    const before = projection.read();

    projection.send({
      type: "measure",
      revision: before.revision - 1,
      rows: [{ id: before.rows[0]!.id, height: 48 }],
    });

    expect(projection.read()).toBe(before);
  });

  it("짧은 row fill 전에 필요한 logical identity를 실제로 resolve한다", () => {
    const projection = createProjectionFor(new Uint32Array(10_000));
    const frame = projection.read();

    expect(() =>
      projection.send({
        type: "measure",
        revision: frame.revision,
        rows: frame.rows.map(({ id }) => ({ id, height: 1 })),
      }),
    ).not.toThrow();
    expect(projection.read().rows.length).toBeGreaterThan(64);
  });

  it("100000 indexed End 전에 실제 layout interval identity를 모두 resolve한다", () => {
    const projection = createProjectionFor(new Uint32Array(100_000));

    expect(() =>
      projection.send({
        type: "intent",
        intent: { type: "move", direction: "end" },
      }),
    ).not.toThrow();

    expect(
      projection.read().rows.some(
        (row) => row.active && logicalIndexOf(row.id) === 99_999,
      ),
    ).toBe(true);
  });

  it.each([1, 2, 4])(
    "%dpx measurement 뒤 viewport 이동도 실제 layout interval을 선행 resolve한다",
    (height) => {
      const projection = createProjectionFor(new Uint32Array(10_000));
      const frame = projection.read();
      projection.send({
        type: "measure",
        revision: frame.revision,
        rows: frame.rows.map(({ id }) => ({ id, height })),
      });

      expect(() =>
        projection.send({ type: "viewport", scrollTop: 100, height: 480 }),
      ).not.toThrow();
      expect(projection.read().rows.length).toBeGreaterThan(64);
    },
  );

  it("short-row window를 떠나도 evict된 prefix geometry로 distant viewport를 resolve한다", () => {
    const projection = createProjectionFor(new Uint32Array(10_000));
    const measured = new Set<string>();
    let measuredMax = -1;

    for (let iteration = 0; iteration < 32; iteration += 1) {
      const frame = projection.read();
      const rows = frame.rows.filter(({ id }) => !measured.has(itemIdKey(id)));
      if (rows.length === 0) break;
      for (const { id } of rows) {
        measured.add(itemIdKey(id));
        const index = logicalIndexOf(id);
        if (index !== undefined && index >= 0) {
          measuredMax = Math.max(measuredMax, index);
        }
      }
      projection.send({
        type: "measure",
        revision: frame.revision,
        rows: rows.map(({ id }) => ({ id, height: 2 })),
      });
    }

    projection.send({ type: "viewport", scrollTop: 8_000, height: 480 });

    const distantIndices = projection
      .read()
      .rows.map(({ id }) => logicalIndexOf(id))
      .filter((index): index is number => index !== undefined && index >= 0);
    expect(Math.min(...distantIndices)).toBeGreaterThan(measuredMax);
    // layout.ts의 bounded tail-estimate lookahead 도입 전에는 evict 직후 tail row가
    // flat 24px로 추정돼 좁은 window(100행 미만)만 요청됐다 — 이는 ADR-004의 no-gap
    // 요구를 어기는 부산물이었다(짧은 row에서 실제 viewport를 덮지 못함). 이제 2px
    // 밀도에서 480px viewport의 overscan span(3×480=1440px)을 덮으려면 정확히
    // 720행이 필요하다(1440/2) — 아래 하한은 그 수정이 실제로 적용됐는지 확인하고,
    // 상한은 layout.ts의 TAIL_ESTIMATE_LOOKAHEAD(1024)를 넘는 무제한 성장이 없는지
    // 확인한다.
    expect(projection.read().rows.length).toBeGreaterThanOrEqual(700);
    expect(projection.read().rows.length).toBeLessThan(1_200);
  });

  it("distant viewport 진입 뒤 새 window row를 lookahead density와 같은 값으로 재측정해도 publish가 unresolved row를 던지지 않는다", () => {
    const projection = createProjectionFor(new Uint32Array(10_000));
    const measured = new Set<string>();

    for (let iteration = 0; iteration < 32; iteration += 1) {
      const frame = projection.read();
      const rows = frame.rows.filter(({ id }) => !measured.has(itemIdKey(id)));
      if (rows.length === 0) break;
      for (const { id } of rows) measured.add(itemIdKey(id));
      projection.send({
        type: "measure",
        revision: frame.revision,
        rows: rows.map(({ id }) => ({ id, height: 2 })),
      });
    }

    projection.send({ type: "viewport", scrollTop: 8_000, height: 480 });

    // 새 window row는 아직 한 번도 measure()되지 않았지만, layout.ts의 bounded
    // tail-estimate lookahead(compactedPrefix.density)가 이미 정확히 2px로 수렴해
    // 있다 — 실제 브라우저에서는 이 시점에 ResizeObserver가 새로 mount된 row의
    // 실측값(2px, 이미 baseHeightAt과 동일)을 곧바로 재보고한다. 이 measure는
    // layout.ts 입장에서 "값 변화 없음"(changed:false)이라 no-op이지만,
    // resolvePlanned가 이 no-op의 빈 planned indices를 그대로
    // logicalIndex.setRetained([])에 넘기면 LOGICAL_CACHE_LIMIT(256)를 넘는 실제
    // window(700+ 행)의 캐시가 evict돼, 뒤이은 publish가 evict된 index를 찾지
    // 못해 "layout requested an unresolved row"를 던진다.
    const distantFrame = projection.read();
    expect(() =>
      projection.send({
        type: "measure",
        revision: distantFrame.revision,
        rows: distantFrame.rows.map(({ id }) => ({ id, height: 2 })),
      }),
    ).not.toThrow();
    // 하한은 no-op measure가 캐시를 잘못 비우지 않았는지(budget 강제가 살아있는지)
    // 확인하고, 상한은 옆 "short-row window를 떠나도..." 테스트와 대칭으로
    // TAIL_ESTIMATE_LOOKAHEAD(1024)를 넘는 무제한 성장이 없는지 확인한다.
    expect(projection.read().rows.length).toBeGreaterThanOrEqual(700);
    expect(projection.read().rows.length).toBeLessThan(1_200);
  });

  it("2px short row를 반복 측정해 window가 확장돼도 publish 전에 모든 planned index를 resolve한다", () => {
    const projection = createProjectionFor(new Uint32Array(10_000));
    const measured = new Set<string>();

    for (let iteration = 0; iteration < 64; iteration += 1) {
      const frame = projection.read();
      const rows = frame.rows.filter(({ id }) => !measured.has(itemIdKey(id)));
      if (rows.length === 0) break;
      for (const { id } of rows) measured.add(itemIdKey(id));
      expect(() =>
        projection.send({
          type: "measure",
          revision: frame.revision,
          rows: rows.map(({ id }) => ({ id, height: 2 })),
        }),
      ).not.toThrow();
    }

    expect(() =>
      projection.send({ type: "viewport", scrollTop: 8_000, height: 480 }),
    ).not.toThrow();
    expect(projection.read().rows.length).toBeGreaterThan(0);
  });

  it("40 level을 넘는 기본-expanded tree도 pass cap 없이 현재 window를 resolve한다", () => {
    let value: unknown = 0;
    for (let depth = 0; depth < 48; depth += 1) value = { child: value };

    let projection: ReturnType<typeof createProjectionFor> | undefined;
    expect(() => {
      projection = createProjectionFor(value);
    }).not.toThrow();
    expect(projection?.read().rows).toHaveLength(40);
  });

  it("distant sequential viewport continuation을 budget timer로 완료한다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    const unsubscribe = projection.subscribe(() => undefined);
    const settled = projection.read();

    projection.send({ type: "viewport", scrollTop: 120_000, height: 480 });
    expect(projection.read().busy).toBe("indexing");
    expect(projection.read().rows).toBe(settled.rows);
    vi.runAllTimers();

    expect(projection.read().busy).toBe(false);
    expect(projection.read().rows[0]!.top).toBeGreaterThanOrEqual(119_520);
    unsubscribe();
  });

  it("pending viewport 중 effective expand no-op가 원래 continuation을 보존한다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    const unsubscribe = projection.subscribe(() => undefined);
    const revision = projection.read().revision;
    const root = projection.read().rows[0]!;

    projection.send({ type: "viewport", scrollTop: 120_000, height: 480 });
    const busy = projection.read();
    projection.send({
      type: "intent",
      intent: { type: "expand", id: root.id, expanded: true },
    });

    expect(projection.read()).toBe(busy);
    vi.runAllTimers();
    expect(projection.read().busy).toBe(false);
    expect(projection.read().revision).toBe(revision);
    expect(projection.read().rows[0]!.top).toBeGreaterThanOrEqual(119_520);
    unsubscribe();
  });

  it("pending viewport 중 actual collapse가 기존 work를 supersede하고 한 번 적용된다", () => {
    vi.useFakeTimers();
    const compactLayout = wrapVirtualLayout(
      createDeterministicVirtualLayout({ estimate: 24 }),
      () => undefined,
      (plan) =>
        plan.indices.some((index) => index >= 1_000)
          ? Object.freeze({
              ...plan,
              indices: Object.freeze(
                plan.indices.filter((index) => index >= 1_000),
              ),
            })
          : plan,
    );
    const projection = createSequentialProjection(10_000, compactLayout);
    const unsubscribe = projection.subscribe(() => undefined);
    const revision = projection.read().revision;
    const root = projection.read().rows[0]!;

    projection.send({ type: "viewport", scrollTop: 120_000, height: 480 });
    vi.advanceTimersToNextTimer();
    expect(projection.read().busy).toBe("indexing");
    projection.send({
      type: "intent",
      intent: { type: "expand", id: root.id, expanded: false },
    });
    vi.runAllTimers();

    expect(projection.read().busy).toBe(false);
    expect(projection.read().revision).toBe(revision + 1);
    projection.send({ type: "viewport", scrollTop: 0, height: 480 });
    vi.runAllTimers();
    expect(projection.read().rows[0]?.expanded).toBe(false);
    unsubscribe();
  });

  it("pending viewport 중 stale expand no-op가 원래 continuation을 보존한다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    const unsubscribe = projection.subscribe(() => undefined);
    const revision = projection.read().revision;

    projection.send({ type: "viewport", scrollTop: 120_000, height: 480 });
    const busy = projection.read();
    projection.send({
      type: "intent",
      intent: {
        type: "expand",
        id: { kind: "document", rawId: "document:stale" },
        expanded: false,
      },
    });

    expect(projection.read()).toBe(busy);
    vi.runAllTimers();
    expect(projection.read().busy).toBe(false);
    expect(projection.read().revision).toBe(revision);
    expect(projection.read().rows[0]!.top).toBeGreaterThanOrEqual(119_520);
    unsubscribe();
  });

  it("pending source replacement 중 이전 input의 expand가 새 work를 취소하지 않는다", () => {
    vi.useFakeTimers();
    const projection = createProjectionFor({ old: { leaf: 1 } });
    const unsubscribe = projection.subscribe(() => undefined);
    const settled = projection.read();
    const oldExpandable = settled.rows.find((row) => row.label === "old")!;
    const replacement = new Map<number, number>();
    for (let index = 0; index < 600; index += 1) {
      replacement.set(index, index);
    }
    const replacementInputs = createProjectionInputs(replacement, {
      height: 12_000,
    });

    projection.send({ type: "replace-inputs", inputs: replacementInputs });
    const busy = projection.read();
    expect(busy.busy).toBe("indexing");
    expect(busy.rows).toBe(settled.rows);
    expect(busy.revision).toBe(settled.revision + 1);
    projection.send({ type: "viewport", scrollTop: 0, height: 12_000 });
    const scheduledTimerCount = vi.getTimerCount();
    expect(scheduledTimerCount).toBe(1);

    projection.send({
      type: "intent",
      intent: { type: "expand", id: oldExpandable.id, expanded: false },
    });

    expect(projection.read()).toBe(busy);
    expect(vi.getTimerCount()).toBe(scheduledTimerCount);
    vi.runAllTimers();
    expect(projection.read().busy).toBe(false);
    expect(projection.read().revision).toBe(busy.revision);
    expect(projection.read().performanceGrade).toBe("bounded-sequential");
    expect(projection.read().rows.some((row) => row.label === "old")).toBe(
      false,
    );
    unsubscribe();
  });

  it("pending source replacement 중 같은 ItemId의 이전 root collapse를 거부한다", () => {
    vi.useFakeTimers();
    const projection = createProjectionFor({ old: 1 });
    const unsubscribe = projection.subscribe(() => undefined);
    const settled = projection.read();
    const oldRoot = settled.rows[0]!;
    const replacement = new Map<number, number>();
    for (let index = 0; index < 600; index += 1) {
      replacement.set(index, index);
    }
    const replacementInputs = createProjectionInputs(replacement, {
      height: 12_000,
    });

    expect(oldRoot.expanded).toBe(true);
    projection.send({ type: "replace-inputs", inputs: replacementInputs });
    const busy = projection.read();
    expect(busy.busy).toBe("indexing");
    expect(busy.rows).toBe(settled.rows);
    expect(busy.revision).toBe(settled.revision + 1);
    projection.send({ type: "viewport", scrollTop: 0, height: 12_000 });
    const scheduledTimerCount = vi.getTimerCount();
    expect(scheduledTimerCount).toBe(1);

    projection.send({
      type: "intent",
      intent: { type: "expand", id: oldRoot.id, expanded: false },
    });

    expect(projection.read()).toBe(busy);
    expect(vi.getTimerCount()).toBe(scheduledTimerCount);
    vi.runAllTimers();
    const completed = projection.read();
    expect(completed.busy).toBe(false);
    expect(completed.revision).toBe(busy.revision);
    expect(completed.performanceGrade).toBe("bounded-sequential");
    expect(completed.rows[0]?.id).toEqual(oldRoot.id);
    expect(completed.rows[0]?.expanded).toBe(true);
    expect(completed.rows.length).toBeGreaterThan(settled.rows.length);
    unsubscribe();
  });

  it("pending source replacement 중 colliding ItemId의 이전 measurement를 거부한다", () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const layout = wrapVirtualLayout(
      createDeterministicVirtualLayout({ estimate: 24 }),
      (entry) => calls.push(entry),
    );
    const initialInputs = createProjectionInputs({ old: 1 });
    const projection = createVisibleTreeProjection(initialInputs, layout);
    projection.send({ type: "viewport", scrollTop: 0, height: 480 });
    const unsubscribe = projection.subscribe(() => undefined);
    const settled = projection.read();
    const oldRoot = settled.rows[0]!;
    const replacement = new Map<number, number>();
    for (let index = 0; index < 600; index += 1) {
      replacement.set(index, index);
    }
    const replacementInputs = createProjectionInputs(replacement, {
      height: 12_000,
    });

    projection.send({ type: "replace-inputs", inputs: replacementInputs });
    const busy = projection.read();
    projection.send({ type: "viewport", scrollTop: 0, height: 12_000 });
    const scheduledTimerCount = vi.getTimerCount();
    expect(scheduledTimerCount).toBe(1);
    calls.length = 0;

    projection.send({
      type: "measure",
      revision: busy.revision,
      rows: [{ id: oldRoot.id, height: 60 }],
    });

    expect(projection.read()).toBe(busy);
    expect(projection.read().revision).toBe(busy.revision);
    expect(vi.getTimerCount()).toBe(scheduledTimerCount);
    expect(calls).toEqual([]);
    vi.runAllTimers();
    expect(projection.read().busy).toBe(false);
    expect(projection.read().revision).toBe(busy.revision);
    expect(projection.read().performanceGrade).toBe("bounded-sequential");
    expect(projection.read().rows.some((row) => row.label === "old")).toBe(
      false,
    );
    unsubscribe();
  });

  it.each([
    [
      "detached",
      () => {
        const value = new ArrayBuffer(4_096);
        return {
          value,
          invalidate: () => structuredClone(value, { transfer: [value] }),
        };
      },
    ],
    [
      "resized",
      () => {
        const ResizableArrayBuffer = ArrayBuffer as unknown as new (
          byteLength: number,
          options: { readonly maxByteLength: number },
        ) => ArrayBuffer & { resize(byteLength: number): void };
        const value = new ResizableArrayBuffer(4_096, {
          maxByteLength: 8_192,
        });
        return { value, invalidate: () => value.resize(0) };
      },
    ],
  ] as const)(
    "%s indexed source의 offscreen End 실패를 Invalid frame으로 종료한다",
    (_label, createCase) => {
      vi.useFakeTimers();
      const { value, invalidate } = createCase();
      const inputs = createProjectionInputs(value);
      const projection = createVisibleTreeProjection(
        inputs,
        createDeterministicVirtualLayout({ estimate: 24 }),
      );
      projection.send({ type: "viewport", scrollTop: 0, height: 480 });
      const unsubscribe = projection.subscribe(() => undefined);
      invalidate();

      projection.send({
        type: "intent",
        intent: { type: "move", direction: "end" },
      });

      try {
        const completed = projection.read();
        expect(completed.busy).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        expect(completed.rows).toHaveLength(1);
        const root = completed.rows[0];
        if (root?.kind !== "document") {
          throw new Error("terminal frame root가 document row여야 한다.");
        }
        expect(root.node.documentKind).toBe("invalid");
        expect(inputs.snapshot.drainDiagnostics()).toEqual([
          expect.objectContaining({
            path: [],
            phase: "children",
            code: "UNREADABLE_VALUE",
          }),
        ]);
        vi.runAllTimers();
        expect(projection.read()).toBe(completed);
      } finally {
        unsubscribe();
      }
    },
  );

  it("명시적 VirtualLayout wrapper가 batch plan 뒤 mutation을 같은 순서로 실행한다", () => {
    const calls: string[] = [];
    const layout = wrapVirtualLayout(
      createDeterministicVirtualLayout({ estimate: 24 }),
      (entry) => calls.push(entry),
    );

    let projection: ReturnType<typeof createVisibleTreeProjection> | undefined;
    expect(() => {
      projection = createVisibleTreeProjection(
        createProjectionInputs(new Uint32Array(100)),
        layout,
      );
    }).not.toThrow();
    expect(projection?.read().rows.length).toBeGreaterThan(0);
    expect(calls.slice(-3)).toEqual([
      "plan:batch:replace-source,set-viewport",
      "mutation:replace-source",
      "mutation:set-viewport",
    ]);
  });

  it("construction과 read는 pending sequential work에도 timer를 만들지 않는다", () => {
    vi.useFakeTimers();
    const value = new Map<number, number>();
    for (let index = 0; index < 10_000; index += 1) value.set(index, index);
    const projection = createVisibleTreeProjection(
      createProjectionInputs(value, { height: 120_000 }),
      createDeterministicVirtualLayout({ estimate: 24 }),
    );

    expect(projection.read().busy).toBe("indexing");
    expect(vi.getTimerCount()).toBe(0);
    projection.read();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [true, ["root"]],
    [false, ["root", "child", "leaf"]],
  ] as const)(
    "shouldCollapse=%s는 legacy expansion 의미를 유지한다",
    (shouldCollapse, labels) => {
      const projection = createProjectionFor(
        { child: { leaf: 1 } },
        { shouldCollapse: () => shouldCollapse },
      );

      expect(projection.read().rows.map((row) => row.label)).toEqual(labels);
    },
  );

  it("consumer-adapted Array도 shouldCollapse type을 array로 전달한다", () => {
    const observedTypes: string[] = [];
    const consumerArray = valueAdapter("consumer-array")
      .when(Array.isArray)
      .collection(
        () => ({ kind: "consumer-array", typeLabel: "Array", summary: "array" }),
        (value, child) => value.map((item, index) => child.index(index, item)),
      )
      .build();

    createProjectionFor([1, 2], {
      adapters: [consumerArray],
      shouldCollapse: ({ type }) => {
        observedTypes.push(type);
        return true;
      },
    });

    expect(observedTypes.length).toBeGreaterThan(0);
    expect(new Set(observedTypes)).toEqual(new Set(["array"]));
  });

  it("effective expansion과 stale ID expand는 frame identity를 바꾸지 않는다", () => {
    const projection = createProjectionFor({ child: 1 });
    const frame = projection.read();
    const root = frame.rows[0]!;

    projection.send({
      type: "intent",
      intent: { type: "expand", id: root.id, expanded: true },
    });
    expect(projection.read()).toBe(frame);

    projection.send({
      type: "intent",
      intent: {
        type: "expand",
        id: { kind: "document", rawId: "document:stale" },
        expanded: false,
      },
    });
    expect(projection.read()).toBe(frame);
  });

  it("non-flat offscreen deep transaction path를 budget locate해 pin한다", () => {
    const value = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`before-${index}`, index]),
    ) as Record<string, unknown>;
    value.target = { deep: 1 };
    const path = [
      { kind: "property" as const, key: "target", label: "target" },
      { kind: "property" as const, key: "deep", label: "deep" },
    ];
    const projection = createProjectionFor(value, {
      transaction: {
        status: "rejected",
        generation: 1,
        kind: "replace",
        origin: "form",
        path,
        pathKey: "target/deep",
      },
    });

    expect(
      projection.read().rows.some(
        (row) => row.kind === "document" && row.path.length === 2,
      ),
    ).toBe(true);
  });

  it("restart 뒤에도 이미 발견한 open eager descendant의 weakest grade를 보존한다", () => {
    vi.useFakeTimers();
    const value = new Map<number, unknown>();
    for (let index = 0; index < 600; index += 1) {
      value.set(index, index === 300 ? { eager: true } : index);
    }
    const projection = createProjectionFor(value);
    const unsubscribe = projection.subscribe(() => undefined);

    projection.send({ type: "viewport", scrollTop: 7_200, height: 480 });
    vi.runAllTimers();
    expect(projection.read().performanceGrade).toBe("eager-fallback");
    projection.send({ type: "viewport", scrollTop: 0, height: 480 });
    vi.runAllTimers();

    expect(projection.read().performanceGrade).toBe("eager-fallback");
    unsubscribe();
  });

  it.each([-1_000_000, Number.NaN, Number.POSITIVE_INFINITY])(
    "invalid measurement %s는 scratch resolution 전에 무시한다",
    (height) => {
      const fixture = createIndexedChildFixture(new Uint32Array(10_000));
      try {
        const inputs = createProjectionInputs(fixture.snapshot.rootValue, {
          snapshot: fixture.snapshot,
        });
        const projection = createVisibleTreeProjection(
          inputs,
          createDeterministicVirtualLayout({ estimate: 24 }),
        );
        const frame = projection.read();
        const reads = fixture.readCount();

        projection.send({
          type: "measure",
          revision: frame.revision,
          rows: frame.rows.map(({ id }) => ({ id, height })),
        });

        expect(projection.read()).toBe(frame);
        expect(fixture.readCount()).toBe(reads);
      } finally {
        fixture.restore();
      }
    },
  );

  it("replace-inputs 뒤 stale continuation은 새 frame을 덮어쓰지 않는다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "end" },
    });
    const staleRevision = projection.read().revision;

    projection.send({
      type: "replace-inputs",
      inputs: createProjectionInputs({ replacement: true }),
    });
    const replacement = projection.read();
    vi.runAllTimers();

    expect(replacement.revision).toBeGreaterThan(staleRevision);
    expect(projection.read()).toBe(replacement);
  });

  it("sequential End를 budget continuation으로 완료한 뒤 logical target을 active로 만든다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(600);
    const unsubscribe = projection.subscribe(() => undefined);

    projection.send({
      type: "intent",
      intent: { type: "move", direction: "end" },
    });
    expect(projection.read().busy).toBe("seeking");
    vi.runAllTimers();

    expect(projection.read().busy).toBe(false);
    expect(projection.read().rows.filter((row) => row.active)).toHaveLength(1);
    expect(projection.read().rows.some((row) => row.active)).toBe(true);
    unsubscribe();
  });

  it("last unsubscribe 뒤 stale continuation은 frame을 publish하지 않는다", () => {
    vi.useFakeTimers();
    const projection = createSequentialProjection(10_000);
    const listener = vi.fn();
    const unsubscribe = projection.subscribe(listener);
    const settledFrame = projection.read();
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "end" },
    });
    const busyFrame = projection.read();
    expect(busyFrame.rows).toBe(settledFrame.rows);
    listener.mockClear();

    unsubscribe();
    vi.runAllTimers();

    expect(listener).not.toHaveBeenCalled();
    expect(projection.read()).toBe(busyFrame);
  });

  it("동일 viewport event에는 immutable frame identity를 재사용한다", () => {
    const inputs = createProjectionInputs({ a: 1 });
    const projection = createVisibleTreeProjection(
      inputs,
      createDeterministicVirtualLayout({ estimate: 24 }),
    );
    projection.send({ type: "viewport", scrollTop: 0, height: 480 });
    const before = projection.read();

    projection.send({ type: "viewport", scrollTop: 0, height: 480 });

    expect(projection.read()).toBe(before);
    projection.send({ type: "replace-inputs", inputs });
    expect(projection.read()).toBe(before);
    expect(Object.isFrozen(before)).toBe(true);
    expect(Object.isFrozen(before.rows)).toBe(true);
    expect(before.rows.every(Object.isFrozen)).toBe(true);
  });

  it("동일 snapshot의 입력 교체는 active와 expansion을 보존한다", () => {
    const inputs = createProjectionInputs({ branch: { leaf: 1 }, sibling: 2 });
    const projection = createVisibleTreeProjection(
      inputs,
      createDeterministicVirtualLayout({ estimate: 24 }),
    );
    projection.send({ type: "viewport", scrollTop: 0, height: 480 });
    projection.send({
      type: "intent",
      intent: { type: "move", direction: "down" },
    });
    const branch = projection.read().rows.find((row) => row.label === "branch")!;
    projection.send({
      type: "intent",
      intent: { type: "expand", id: branch.id, expanded: false },
    });

    projection.send({
      type: "replace-inputs",
      inputs: createProjectionInputs(null, {
        snapshot: inputs.snapshot,
        transaction: {
          status: "pending",
          generation: 1,
          kind: "replace",
          origin: "form",
          path: Object.freeze([
            { kind: "property", key: "branch", label: "branch" },
          ]),
          pathKey: "property:branch",
          expectedNextRoot: inputs.snapshot.rootValue,
        },
      }),
    });

    const after = projection.read().rows.find((row) => row.label === "branch")!;
    expect(after.active).toBe(true);
    expect(after.expanded).toBe(false);
  });

  describe("가상 트리 성능 gate", () => {
    it("100,000-row indexed fixture 초기 렌더는 child read/layout row read/retained row/mounted 후보를 64 이하로 제한한다", () => {
      const harness = createInstrumentedIndexedHarness({ count: 100_000 });
      try {
        const initial = harness.readCounters();

        expect(initial.resolvedChildren).toBeLessThanOrEqual(64);
        expect(initial.layoutRowReads).toBeLessThanOrEqual(64);
        expect(initial.retainedLayoutRows).toBeLessThanOrEqual(64);
        expect(initial.mountedTreeItems).toBeLessThanOrEqual(64);
        expect(initial.pathIdentityDuplicates).toBe(0);
        expect(initial.diagnosticDuplicates).toBe(0);
      } finally {
        harness.fixture.restore();
      }
    });

    it("row array/cache는 100,000 rowCount에 비례해 커지지 않는다", () => {
      const harness = createInstrumentedIndexedHarness({ count: 100_000 });
      try {
        harness.readCounters();

        expect(harness.countingLayout.read().rows.length).toBeLessThan(100);
        expect(harness.requestedIndices().length).toBeLessThan(100);
      } finally {
        harness.fixture.restore();
      }
    });

    it("전진 steady scroll은 새로 window에 진입한 index만 layout에서 다시 resolve한다", () => {
      const harness = createInstrumentedIndexedHarness({ count: 100_000 });
      try {
        harness.readCounters();
        const before = harness.requestedIndices();
        harness.resetCounters();

        harness.projection.send({ type: "viewport", scrollTop: 240, height: 480 });

        const after = harness.requestedIndices();
        const counters = harness.readCounters();
        const expectedNewIndices = setDifference(after, before);
        expect(
          [...harness.countingLayout.rowAtReads()].sort((left, right) => left - right),
        ).toEqual([...expectedNewIndices].sort((left, right) => left - right));
        expect(counters.pathIdentityDuplicates).toBe(0);
        expect(counters.diagnosticDuplicates).toBe(0);
      } finally {
        harness.fixture.restore();
      }
    });

    it("가까운 backward scroll은 여전히 retained 상태인 index를 다시 resolve하지 않는다", () => {
      const harness = createInstrumentedIndexedHarness({ count: 100_000 });
      try {
        harness.readCounters();
        harness.projection.send({ type: "viewport", scrollTop: 240, height: 480 });
        const before = harness.requestedIndices();
        harness.resetCounters();

        harness.projection.send({ type: "viewport", scrollTop: 120, height: 480 });

        const after = harness.requestedIndices();
        const expectedNewIndices = setDifference(after, before);
        expect(
          [...harness.countingLayout.rowAtReads()].sort((left, right) => left - right),
        ).toEqual([...expectedNewIndices].sort((left, right) => left - right));
      } finally {
        harness.fixture.restore();
      }
    });

    it("동일 viewport를 반복 전송해도 layout read와 child read를 중복하지 않는다", () => {
      const harness = createInstrumentedIndexedHarness({ count: 100_000 });
      try {
        harness.readCounters();
        harness.projection.send({ type: "viewport", scrollTop: 240, height: 480 });
        harness.resetCounters();

        harness.projection.send({ type: "viewport", scrollTop: 240, height: 480 });

        const repeated = harness.readCounters();
        expect(harness.countingLayout.rowAtReads()).toEqual([]);
        expect(repeated.resolvedChildren).toBe(0);
        expect(repeated.pathIdentityDuplicates).toBe(0);
        expect(repeated.diagnosticDuplicates).toBe(0);
      } finally {
        harness.fixture.restore();
      }
    });

    it("offscreen navigation은 path identity와 diagnostics를 중복하지 않고 64 이하 window로 도착한다", () => {
      const harness = createInstrumentedIndexedHarness({ count: 100_000 });
      try {
        harness.readCounters();
        harness.resetCounters();

        harness.projection.send({
          type: "intent",
          intent: { type: "move", direction: "end" },
        });

        const navigation = harness.readCounters();
        expect(navigation.pathIdentityDuplicates).toBe(0);
        expect(navigation.diagnosticDuplicates).toBe(0);
        expect(navigation.retainedLayoutRows).toBeLessThanOrEqual(64);
        expect(navigation.mountedTreeItems).toBeLessThanOrEqual(64);
        expect(
          harness.projection
            .read()
            .rows.some((row) => row.active && logicalIndexOf(row.id) === 99_999),
        ).toBe(true);
      } finally {
        harness.fixture.restore();
      }
    });

    it("pinned row가 있는 초기 렌더는 64 + pin count 이하로 제한된다", () => {
      const fixture = createIndexedChildFixture(new Uint32Array(100_000));
      try {
        const countingLayout = createCountingVirtualLayout(
          createDeterministicVirtualLayout({ estimate: 24 }),
        );
        const pinIndex = 50_000;
        const pinCount = 1;
        const inputs = createProjectionInputs(fixture.snapshot.rootValue, {
          snapshot: fixture.snapshot,
          height: 480,
          transaction: {
            status: "pending",
            generation: 1,
            kind: "replace",
            origin: "form",
            path: [{ kind: "index", index: pinIndex, label: String(pinIndex) }],
            pathKey: `index:${pinIndex}`,
            expectedNextRoot: fixture.snapshot.rootValue,
          },
        });

        const projection = createVisibleTreeProjection(inputs, countingLayout);
        const frame = projection.read();

        expect(fixture.readCount()).toBeLessThanOrEqual(64 + pinCount);
        expect(countingLayout.rowAtReads().length).toBeLessThanOrEqual(64 + pinCount);
        expect(countingLayout.read().rows.length).toBeLessThanOrEqual(64 + pinCount);
        expect(frame.rows.length).toBeLessThanOrEqual(64 + pinCount);
        expect(countDuplicateIds(frame.rows)).toBe(0);
        expect(frame.rows.some((row) => logicalIndexOf(row.id) === pinIndex)).toBe(
          true,
        );
      } finally {
        fixture.restore();
      }
    });
  });

  describe("review 통합 리뷰 correction", () => {
    /**
     * indexed logical cache(`LOGICAL_CACHE_LIMIT` 256)를 확실히 넘기도록 window를
     * 앞으로 민다. 480px viewport / 24px row 기준 한 step은 20행이다.
     */
    function scrollPastLogicalCacheLimit(projection: {
      send: (event: {
        readonly type: "viewport";
        readonly scrollTop: number;
        readonly height: number;
      }) => void;
    }): void {
      for (let step = 1; step <= 25; step += 1) {
        projection.send({ type: "viewport", scrollTop: step * 480, height: 480 });
        vi.advanceTimersByTime(1);
      }
    }

    /** 무한 setTimeout(0) 재무장을 test hang 없이 관측하도록 진행 횟수를 제한한다. */
    function advanceBoundedTimers(ticks = 20): void {
      for (let tick = 0; tick < ticks; tick += 1) vi.advanceTimersToNextTimer();
    }

    it("logical cache 한도를 넘긴 indexed scroll 뒤에도 Home 이동을 완료한다", () => {
      vi.useFakeTimers();
      const projection = createIndexedProjection(100_000);
      const unsubscribe = projection.subscribe(() => undefined);
      scrollPastLogicalCacheLimit(projection);
      expect(projection.read().busy).toBe(false);

      projection.send({
        type: "intent",
        intent: { type: "move", direction: "home" },
      });
      advanceBoundedTimers();

      expect(projection.read().busy).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(
        projection.read().rows.some((row) => row.active && row.depth === 0),
      ).toBe(true);
      unsubscribe();
    });

    it("logical cache 한도를 넘긴 indexed scroll 뒤에도 root focus-path 이동을 완료한다", () => {
      vi.useFakeTimers();
      const projection = createIndexedProjection(100_000);
      const unsubscribe = projection.subscribe(() => undefined);
      scrollPastLogicalCacheLimit(projection);

      projection.send({
        type: "intent",
        intent: { type: "focus-path", path: [], activate: false },
      });
      advanceBoundedTimers();

      expect(projection.read().busy).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(
        projection.read().rows.some((row) => row.active && row.depth === 0),
      ).toBe(true);
      unsubscribe();
    });

    it("logical cache 한도를 넘긴 indexed scroll 뒤에도 root pin을 완료한다", () => {
      vi.useFakeTimers();
      const projection = createIndexedProjection(100_000);
      const unsubscribe = projection.subscribe(() => undefined);
      scrollPastLogicalCacheLimit(projection);

      projection.send({
        type: "pin",
        id: { kind: "document", rawId: "document:" },
        reason: "form",
        pinned: true,
      });
      advanceBoundedTimers();

      expect(projection.read().busy).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(projection.read().rows.some((row) => row.depth === 0)).toBe(true);
      unsubscribe();
    });

    it("short-row distant window에서 이미 적용된 pin을 재선언해도(commitLayout no-op) publish가 unresolved row를 던지지 않는다", () => {
      // scrollPastLogicalCacheLimit(24px 균일 row, 480px viewport)의 각 창은 수십
      // 행뿐이라 이 재현에는 window 자체가 너무 작다 — LOGICAL_CACHE_LIMIT(256)을
      // 실제로 넘는 단일 창을 만들려면(짧은 row + distant viewport 조합, 위
      // "distant viewport 진입..." 테스트와 동일한 패턴) 2px row를 써야 한다.
      const projection = createProjectionFor(new Uint32Array(10_000));
      const measured = new Set<string>();

      for (let iteration = 0; iteration < 32; iteration += 1) {
        const frame = projection.read();
        const rows = frame.rows.filter(({ id }) => !measured.has(itemIdKey(id)));
        if (rows.length === 0) break;
        for (const { id } of rows) measured.add(itemIdKey(id));
        projection.send({
          type: "measure",
          revision: frame.revision,
          rows: rows.map(({ id }) => ({ id, height: 2 })),
        });
      }
      projection.send({ type: "viewport", scrollTop: 8_000, height: 480 });
      expect(projection.read().rows.length).toBeGreaterThanOrEqual(700);

      // pin 대상은 반드시 현재 window 안의(=evict된 compactedPrefix.end 이후) row여야
      // 한다 — root(index 0)처럼 compactedPrefix.end보다 앞선 index를 pin하면
      // layout.ts의 replace-source 분기가 compactedPrefix를 null로 리셋해버려(evict된
      // prefix 앞쪽을 다시 정확히 봐야 하므로) tail-estimate lookahead가 사라지고
      // window 자체가 훨씬 작아진다 — 그러면 이 테스트가 재현하려는 "큰 window +
      // no-op pin" 조건 자체가 깨진다.
      const pinEvent = {
        type: "pin" as const,
        id: projection.read().rows[0]!.id,
        reason: "form" as const,
        pinned: true,
      };
      projection.send(pinEvent);

      // 같은 pin을 다시 선언한다 — pins/pinnedIds는 이미 이 id를 갖고 있으므로
      // setPin은 no-op이고, 뒤이은 commitLayout()의 batch dry-run(replace-source +
      // set-viewport)도 revision/source/pinnedIndices/viewport가 전혀 안 바뀌어
      // changed:false다. resolvePlanned가 이 no-op의 빈 planned indices로
      // setRetained([])를 호출해 큰 window(256 초과)의 logical 캐시를 비우면,
      // 뒤이은 publish가 "layout requested an unresolved row"를 던진다.
      expect(() => projection.send(pinEvent)).not.toThrow();
      expect(projection.read().rows.length).toBeGreaterThanOrEqual(700);
    });

    it("마지막 unsubscribe 뒤 재구독은 미완료 initialize work를 재개한다", () => {
      vi.useFakeTimers();
      const value = new Map<number, number>();
      for (let index = 0; index < 10_000; index += 1) value.set(index, index);
      const inputs = createProjectionInputs(value, { height: 120_000 });
      const projection = createVisibleTreeProjection(
        inputs,
        createDeterministicVirtualLayout({ estimate: 24 }),
      );
      expect(projection.read().busy).toBe("indexing");
      expect(projection.read().rows).toHaveLength(0);

      // React StrictMode의 subscribe → unsubscribe → subscribe.
      projection.subscribe(() => undefined)();
      const unsubscribe = projection.subscribe(() => undefined);
      projection.send({ type: "viewport", scrollTop: 0, height: 120_000 });
      vi.runAllTimers();

      expect(projection.read().busy).toBe(false);
      expect(projection.read().rows.length).toBeGreaterThan(0);
      unsubscribe();
    });
  });
});
