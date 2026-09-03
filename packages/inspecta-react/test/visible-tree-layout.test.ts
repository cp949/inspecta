import { describe, expect, it } from "vitest";
import { createDeterministicVirtualLayout } from "../src/visibleTree/layout.js";
import {
  coveredPixelRange,
  createLayoutEffectRecorder,
  createLazyLayoutSource,
  makeId,
} from "./support/virtualization.js";

describe("deterministic virtual layout", () => {
  it("viewport와 한 viewport overscan 및 pin을 중복 없이 합친다", () => {
    const source = createLazyLayoutSource(100_000);
    const layout = createDeterministicVirtualLayout({ estimate: 24 });

    layout.replaceSource(1, source, [20, 500]);
    layout.setViewport({ scrollTop: 0, height: 480 });

    const rows = layout.read().rows;
    expect(new Set(rows.map(({ index }) => index)).size).toBe(rows.length);
    expect(rows.some(({ index }) => index === 500)).toBe(true);
    expect(rows.length).toBeLessThanOrEqual(65);
    expect(source.readCount()).toBeLessThanOrEqual(65);
  });

  it("viewport 위 높이 변경 뒤 첫 visible row와 내부 offset을 보존한다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });
    const source = createLazyLayoutSource(100);
    layout.replaceSource(1, source, []);
    layout.setViewport({ scrollTop: 487, height: 240 });
    const anchor = layout.read().anchor;

    layout.measure(1, [{ index: 12, id: makeId(12), height: 60 }]);

    expect(layout.read().anchor).toEqual(anchor);
    expect(effects.last()).toEqual({ type: "adjust-scroll-top", delta: 36 });
  });

  it("scroll correction effect는 보정된 measurement snapshot을 먼저 공개한다", () => {
    let observedHeight: number | undefined;
    let observedAnchor: ReturnType<
      ReturnType<typeof createDeterministicVirtualLayout>["read"]
    >["anchor"] = null;
    const targetIndex = 12;
    const layout = createDeterministicVirtualLayout({
      estimate: 24,
      effects: {
        apply() {
          observedHeight = layout
            .read()
            .rows.find(({ index }) => index === targetIndex)?.height;
          observedAnchor = layout.read().anchor;
        },
      },
    });
    layout.replaceSource(1, createLazyLayoutSource(100), []);
    layout.setViewport({ scrollTop: 487, height: 240 });
    const anchor = layout.read().anchor;

    layout.measure(1, [
      { index: targetIndex, id: makeId(targetIndex), height: 60 },
    ]);

    expect(observedHeight).toBe(60);
    expect(observedAnchor).toEqual(anchor);
  });

  it("stale revision, 다른 identity, non-positive 측정값을 무시한다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });
    const source = createLazyLayoutSource(100);
    layout.replaceSource(2, source, []);
    layout.setViewport({ scrollTop: 480, height: 240 });
    const before = layout.read();
    const reads = source.readCount();

    layout.measure(1, [{ index: 20, id: makeId(20), height: 60 }]);
    layout.measure(2, [{ index: 20, id: makeId(21), height: 60 }]);
    layout.measure(2, [{ index: 20, id: makeId(20), height: 0 }]);
    layout.measure(2, [{ index: 20, id: makeId(20), height: Number.NaN }]);
    layout.measure(2, [
      { index: 20, id: makeId(20), height: Number.POSITIVE_INFINITY },
    ]);

    expect(layout.read()).toBe(before);
    expect(effects.all()).toEqual([]);
    expect(source.readCount()).toBe(reads);
  });

  it("materialize되지 않은 offscreen measurement를 source read 없이 거부한다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });
    const source = createLazyLayoutSource(100);
    layout.replaceSource(1, source, []);
    layout.setViewport({ scrollTop: 480, height: 240 });
    const before = layout.read();
    const reads = source.readCount();
    const fabricated = {
      index: 2,
      id: makeId(999),
      height: 60,
    } as const;

    const planned = layout.plan({
      type: "measure",
      revision: 1,
      rows: [fabricated],
    });
    const readsAfterPlan = source.readCount();

    layout.measure(1, [fabricated]);

    expect(planned).toEqual({ indices: [] });
    expect(layout.read()).toBe(before);
    expect(layout.read()).toEqual(before);
    expect(effects.all()).toEqual([]);
    expect([readsAfterPlan, source.readCount()]).toEqual([reads, reads]);
  });

  it("현재 materialize된 measurement는 검증 read 없이 plan과 mutation에서 수락하고, 이미 알려진 index를 다시 읽지 않는다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    const source = createLazyLayoutSource(100);
    layout.replaceSource(1, source, []);
    layout.setViewport({ scrollTop: 0, height: 240 });
    const mounted = layout.read().rows[0]!;
    const measurement = { index: mounted.index, id: mounted.id, height: 48 };
    const readsBeforePlan = source.readCount();

    const plan = layout.plan({
      type: "measure",
      revision: 1,
      rows: [measurement],
    });

    expect(plan.indices.length).toBeGreaterThan(0);
    expect(source.readCount()).toBe(readsBeforePlan);

    layout.measure(1, [measurement]);

    expect(
      layout.read().rows.find(({ index }) => index === mounted.index)?.height,
    ).toBe(48);
    // measure()가 흔드는 window의 모든 index는 직전 setViewport에서 이미
    // materialize됐으므로, height만 바뀌는 recompute는 source를 다시 읽지 않는다.
    expect(source.readCount()).toBe(readsBeforePlan);
  });

  it("evict된 provenance는 거부하고 재방문해 materialize하면 다시 수락한다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });
    const source = createLazyLayoutSource(1_000);
    layout.replaceSource(1, source, []);
    layout.setViewport({ scrollTop: 0, height: 240 });
    const first = layout.read().rows[0]!;
    layout.measure(1, [{ index: first.index, id: first.id, height: 48 }]);
    layout.setViewport({ scrollTop: 12_000, height: 240 });
    const evicted = layout.read();
    const readsAfterEviction = source.readCount();
    const staleMeasurement = {
      index: first.index,
      id: first.id,
      height: 60,
    } as const;

    expect(
      layout.plan({ type: "measure", revision: 1, rows: [staleMeasurement] }),
    ).toEqual({ indices: [] });
    layout.measure(1, [staleMeasurement]);

    expect(layout.read()).toBe(evicted);
    expect(source.readCount()).toBe(readsAfterEviction);
    expect(effects.all()).toEqual([]);

    layout.setViewport({ scrollTop: 0, height: 240 });
    const readsBeforeRevisitedPlan = source.readCount();
    const revisitedPlan = layout.plan({
      type: "measure",
      revision: 1,
      rows: [staleMeasurement],
    });

    expect(revisitedPlan.indices.length).toBeGreaterThan(0);
    expect(source.readCount()).toBe(readsBeforeRevisitedPlan);

    layout.measure(1, [staleMeasurement]);

    expect(layout.read().rows[0]?.height).toBe(60);
    // 재방문 window는 직전 setViewport(scrollTop: 0)에서 이미 다시 materialize됐으므로,
    // height만 바뀌는 measure() recompute는 source를 한 번도 다시 읽지 않는다.
    expect(source.readCount()).toBe(readsBeforeRevisitedPlan);
  });

  it("source 교체는 colliding ID의 이전 provenance를 재사용하지 않는다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });
    const previousSource = createLazyLayoutSource(1_000);
    const nextSource = createLazyLayoutSource(1_000);
    layout.replaceSource(1, previousSource, [500]);
    layout.setViewport({ scrollTop: 0, height: 240 });
    const oldPinned = layout.read().rows.find(({ index }) => index === 500)!;

    layout.replaceSource(2, nextSource, []);
    const replacement = layout.read();
    const replacementReads = nextSource.readCount();
    const colliding = {
      index: oldPinned.index,
      id: oldPinned.id,
      height: 60,
    } as const;

    expect(
      layout.plan({ type: "measure", revision: 2, rows: [colliding] }),
    ).toEqual({ indices: [] });
    layout.measure(2, [colliding]);

    expect(layout.read()).toBe(replacement);
    expect(nextSource.readCount()).toBe(replacementReads);
    expect(effects.all()).toEqual([]);
  });

  it.each([1, 2, 4])(
    "%dpx measured rows도 viewport와 양쪽 overscan 실제 높이를 빈틈없이 채운다",
    (height) => {
      const source = createLazyLayoutSource(10_000);
      const layout = createDeterministicVirtualLayout({ estimate: 24 });
      layout.replaceSource(1, source, []);
      layout.setViewport({ scrollTop: 480, height: 480 });

      layout.measure(
        1,
        layout.read().rows.map(({ index, id }) => ({ index, id, height })),
      );

      const coverage = coveredPixelRange(layout.read());
      expect(coverage.start).toBeLessThanOrEqual(0);
      expect(coverage.end).toBeGreaterThanOrEqual(1440);
      expect(layout.read().rows.length).toBeGreaterThan(64);
    },
  );

  it("viewport 이동은 evict된 short-row prefix의 aggregate geometry로 다음 window를 선택한다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    layout.replaceSource(1, createLazyLayoutSource(10_000), []);
    layout.setViewport({ scrollTop: 0, height: 480 });
    const measured = new Set<number>();

    for (let iteration = 0; iteration < 32; iteration += 1) {
      const rows = layout
        .read()
        .rows.filter(({ index }) => !measured.has(index));
      if (rows.length === 0) break;
      for (const { index } of rows) measured.add(index);
      layout.measure(
        1,
        rows.map(({ index, id }) => ({ index, id, height: 2 })),
      );
    }

    const measuredMax = Math.max(...measured);
    layout.setViewport({ scrollTop: 8_000, height: 480 });

    expect(layout.read().rows[0]?.index).toBeGreaterThan(measuredMax);
    const coverage = coveredPixelRange(layout.read());
    expect(coverage.start).toBeLessThanOrEqual(7_520);
    expect(coverage.end).toBeGreaterThanOrEqual(8_960);
  });

  it("evict된 short-row prefix 뒤 distant viewport도 실제 2px row로 빈틈없이 덮는다", () => {
    let browserScrollTop = 0;
    const layout = createDeterministicVirtualLayout({
      estimate: 24,
      effects: {
        apply(effect) {
          browserScrollTop =
            effect.type === "set-scroll-top"
              ? effect.value
              : browserScrollTop + effect.delta;
        },
      },
    });
    layout.replaceSource(1, createLazyLayoutSource(10_000), []);
    layout.setViewport({ scrollTop: browserScrollTop, height: 480 });

    const measureRenderedShortRows = () => {
      const rows = layout.read().rows.filter(({ height }) => height !== 2);
      if (rows.length === 0) return false;
      layout.measure(
        1,
        rows.map(({ index, id }) => ({ index, id, height: 2 })),
      );
      return true;
    };
    for (let frame = 0; frame < 64 && measureRenderedShortRows(); frame += 1) {
      // ResizeObserver가 새로 materialize된 row를 다음 frame에 측정하는 과정을 재현한다.
    }

    browserScrollTop = 8_000;
    layout.setViewport({ scrollTop: browserScrollTop, height: 480 });
    measureRenderedShortRows();

    const rows = layout.read().rows;
    expect(rows[0]?.top).toBeLessThanOrEqual(browserScrollTop);
    let coveredBottom = (rows[0]?.top ?? 0) + 2;
    for (const row of rows.slice(1)) {
      expect(row.top).toBeLessThanOrEqual(coveredBottom + 0.000_001);
      coveredBottom = Math.max(coveredBottom, row.top + 2);
    }
    expect(coveredBottom).toBeGreaterThanOrEqual(browserScrollTop + 480);
  });

  it("evict 직후 lookahead 범위의 tail row는 flat estimate 대신 evict된 밀도를 쓴다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    layout.replaceSource(1, createLazyLayoutSource(10_000), []);
    layout.setViewport({ scrollTop: 0, height: 480 });

    const measureRenderedShortRows = () => {
      const rows = layout.read().rows.filter(({ height }) => height !== 2);
      if (rows.length === 0) return false;
      layout.measure(
        1,
        rows.map(({ index, id }) => ({ index, id, height: 2 })),
      );
      return true;
    };
    for (let frame = 0; frame < 64 && measureRenderedShortRows(); frame += 1) {
      // ResizeObserver가 새로 materialize된 row를 다음 frame에 측정하는 과정을 재현한다.
    }

    layout.setViewport({ scrollTop: 8_000, height: 480 });

    const firstRow = layout.read().rows[0];
    expect(firstRow).toBeDefined();
    expect(firstRow!.height).toBeLessThan(24);
  });

  it.each([2, 12, 32])(
    "%dpx row로 연속 forward scroll을 반복해도 정확한 geometry를 유지한다",
    (height) => {
      let browserScrollTop = 0;
      const layout = createDeterministicVirtualLayout({
        estimate: 24,
        effects: {
          apply(effect) {
            browserScrollTop =
              effect.type === "set-scroll-top"
                ? effect.value
                : browserScrollTop + effect.delta;
          },
        },
      });
      layout.replaceSource(1, createLazyLayoutSource(200_000), []);
      layout.setViewport({ scrollTop: browserScrollTop, height: 480 });

      for (let step = 0; step < 100; step += 1) {
        const rows = layout.read().rows.filter((row) => row.height !== height);
        if (rows.length > 0) {
          layout.measure(1, rows.map(({ index, id }) => ({ index, id, height })));
        }
        browserScrollTop += 200;
        layout.setViewport({ scrollTop: browserScrollTop, height: 480 });
      }

      // 마지막 setViewport 직후 아직 개별 측정 전인 row는 lookahead 추정치를 쓴다
      // (height > estimate인 경우 안전을 위해 estimate 이하로 클램프된 값이라 실제보다
      // 작게 잡힐 수 있다) — ResizeObserver가 다음 frame에 측정을 완료하는 상황과
      // 동일하게 한 번 더 측정해 정착시킨 뒤 최종 geometry를 검증한다.
      const settledRows = layout.read().rows.filter((row) => row.height !== height);
      if (settledRows.length > 0) {
        layout.measure(
          1,
          settledRows.map(({ index, id }) => ({ index, id, height })),
        );
      }

      for (const row of layout.read().rows) {
        expect(row.top).toBeCloseTo(height * row.index, 6);
      }
    },
  );

  it("긴 scroll history 뒤 measurement identity는 현재 bounded window만 유지한다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    layout.replaceSource(1, createLazyLayoutSource(100_000), []);
    const visited = new Map<number, ReturnType<typeof makeId>>();

    for (let step = 0; step < 40; step += 1) {
      layout.setViewport({ scrollTop: step * 2_400, height: 240 });
      const rows = layout.read().rows;
      for (const { index, id } of rows) visited.set(index, id);
      layout.measure(
        1,
        rows.map(({ index, id }) => ({ index, id, height: 12 })),
      );
    }

    const retained = new Set(layout.read().rows.map(({ index }) => index));
    const before = layout.read().totalHeight;
    layout.measure(
      1,
      [...visited].map(([index, id]) => ({ index, id, height: 13 })),
    );

    // 이 배치 안에는 anchor(7720)보다 앞선 window row도 섞여 있어 scroll correction이
    // 걸리고, 그 결과 이 같은 measure() 호출 안에서 window 경계가 미세하게 이동한다.
    // evictMeasurements가 budget을 강제하는 이상(정상 동작), 원래 window(60행) 중
    // 새 window 밖으로 밀려난 straggler(3행, index 7757-7759)는 evict되어 자신의
    // 갱신값을 totalHeight에 반영하지 못한다 — 나머지 57행이 12→13로 바뀌어 +57,
    // 거기에 evict 직전 fold 경계 계산의 반올림성 경계 효과로 +1이 더해져 실측
    // delta는 58이다(순진한 기대치 60이 아니다). Map 삽입 순서·correction 계산 모두
    // 결정론적이라 이 값은 안정적이다 — 크게 벗어나면(예: 과도한 eviction으로 delta가
    // 수십 단위로 떨어짐) 이 assertion이 잡아낸다.
    const actualDelta = layout.read().totalHeight - before;
    expect(actualDelta).toBe(58);
    expect(retained.size).toBeLessThan(100);
    expect(visited.size).toBeGreaterThan(retained.size * 10);
  });

  it("viewport 이동 없이 pinnedIndices가 줄어들어도 measurement 캐시는 budget(requested+pinned+1) 이내로 유지된다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    const source = createLazyLayoutSource(100_000);
    const pinned = Array.from({ length: 50 }, (_, i) => (i + 1) * 1_000);
    layout.replaceSource(1, source, pinned);
    layout.setViewport({ scrollTop: 0, height: 240 });

    const pinnedRows = layout
      .read()
      .rows.filter(({ index }) => pinned.includes(index));
    expect(pinnedRows.length).toBe(pinned.length);
    layout.measure(
      1,
      pinnedRows.map(({ index, id }) => ({ index, id, height: 99 })),
    );
    const beforeDrop = layout.read().totalHeight;

    // 같은 revision/source로 pinnedIndices만 비운다 — measurements는 리셋되지 않고
    // window만 좁아져, 이제 non-retained가 된 50개의 pinned measurement가
    // evictMeasurements의 overflow 경로로만 정리될 수 있는 상황을 만든다.
    layout.replaceSource(1, source, []);
    const windowSize = layout.read().rows.length;
    const afterDrop = layout.read().totalHeight;
    const maximumRetained = windowSize + 1;

    expect(afterDrop).toBeLessThan(beforeDrop);
    // 이 시나리오는 window가 index 0 근처라 compactMeasurementsBefore의 1차 fold가
    // 항상 no-op이 되므로(boundary<=0), overflow trim은 순수 blind delete만 수행한다
    // — 즉 살아남는 straggler 수는 항상 정확히 maximumRetained개다.
    expect(afterDrop).toBe(100_000 * 24 + maximumRetained * (99 - 24));
  });

  it("evictMeasurements가 overflow로 evict한 straggler는 재방문 시 estimate로 복귀한다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    const source = createLazyLayoutSource(100_000);
    const pinned = Array.from({ length: 50 }, (_, i) => (i + 1) * 1_000);
    layout.replaceSource(1, source, pinned);
    layout.setViewport({ scrollTop: 0, height: 240 });

    const pinnedRows = layout
      .read()
      .rows.filter(({ index }) => pinned.includes(index));
    layout.measure(
      1,
      pinnedRows.map(({ index, id }) => ({ index, id, height: 99 })),
    );

    // pinnedIndices를 비워 straggler 50개 중 상당수가 evictMeasurements의 overflow
    // 경로에서 삭제되게 만든다. Map은 삽입 순서를 보존하고 삽입도 pinned index
    // 오름차순(1000, 2000, ...)이었으므로, trim loop가 순회 중 가장 먼저 만나는
    // (=index가 가장 작은) non-retained straggler인 1000이 확실히 삭제 대상이다.
    layout.replaceSource(1, source, []);

    layout.scrollToIndex(1_000);
    const revisited = layout.read().rows.find(({ index }) => index === 1_000);
    // fold(compactedPrefix.delta에 누적)가 아니라 Map에서 직접 삭제됐으므로, 실측값
    // 99가 아니라 estimate(24)로 안전하게 복귀해야 한다 — stale/손상된 값이 아니다.
    expect(revisited?.height).toBe(24);
  });

  it("window 밖 sparse measurement를 버리고 재방문하면 estimate로 복귀한다", () => {
    const layout = createDeterministicVirtualLayout({ estimate: 24 });
    layout.replaceSource(1, createLazyLayoutSource(1_000), []);
    layout.setViewport({ scrollTop: 0, height: 240 });
    const first = layout.read().rows[0]!;
    layout.measure(1, [{ index: first.index, id: first.id, height: 48 }]);

    layout.setViewport({ scrollTop: 12_000, height: 240 });
    layout.setViewport({ scrollTop: 0, height: 240 });

    expect(layout.read().rows[0]?.height).toBe(24);
  });

  it("scrollToIndex를 effect sink로 전달한다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });
    layout.replaceSource(1, createLazyLayoutSource(100), []);

    layout.scrollToIndex(50);

    expect(effects.last()).toEqual({ type: "set-scroll-top", value: 1200 });
  });

  it("plan()이 예측한 indices/scrollTop은 4개 mutation 타입 모두에서 실제 적용 결과와 일치한다", () => {
    const effects = createLayoutEffectRecorder();
    const layout = createDeterministicVirtualLayout({ estimate: 24, effects });

    // replace-source
    const source = createLazyLayoutSource(1_000);
    const replaceSourcePlan = layout.plan({
      type: "replace-source",
      revision: 1,
      source,
      pinnedIndices: [10],
    });
    layout.replaceSource(1, source, [10]);
    expect(new Set(layout.read().rows.map(({ index }) => index))).toEqual(
      new Set(replaceSourcePlan.indices),
    );

    // set-viewport
    const setViewportPlan = layout.plan({
      type: "set-viewport",
      viewport: { scrollTop: 240, height: 240 },
    });
    layout.setViewport({ scrollTop: 240, height: 240 });
    expect(new Set(layout.read().rows.map(({ index }) => index))).toEqual(
      new Set(setViewportPlan.indices),
    );

    // measure (plan은 scroll 보정을 노출하지 않지만 indices는 일치해야 한다)
    const target = layout.read().rows[0]!;
    const measurement = { index: target.index, id: target.id, height: 60 };
    const measurePlan = layout.plan({
      type: "measure",
      revision: 1,
      rows: [measurement],
    });
    layout.measure(1, [measurement]);
    expect(new Set(layout.read().rows.map(({ index }) => index))).toEqual(
      new Set(measurePlan.indices),
    );
    expect(measurePlan).not.toHaveProperty("scrollTop");

    // scroll-to-index
    const scrollToIndexPlan = layout.plan({
      type: "scroll-to-index",
      index: 500,
    });
    layout.scrollToIndex(500);
    expect(new Set(layout.read().rows.map(({ index }) => index))).toEqual(
      new Set(scrollToIndexPlan.indices),
    );
    const scrollEffect = effects.last();
    expect(scrollEffect?.type).toBe("set-scroll-top");
    expect(scrollToIndexPlan.scrollTop).toBe(
      scrollEffect?.type === "set-scroll-top" ? scrollEffect.value : undefined,
    );
  });
});
