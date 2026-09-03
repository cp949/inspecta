import type {
  ItemId,
  VirtualLayout,
  VirtualLayoutEffectSink,
  VirtualLayoutMutation,
  VirtualLayoutOperation,
  VirtualLayoutPlan,
  VirtualLayoutSnapshot,
  VirtualLayoutSource,
} from "./types.js";

const EMPTY_SOURCE: VirtualLayoutSource = Object.freeze({
  rowCount: 0,
  rowAt() {
    throw new RangeError("layout row index");
  },
});

const EMPTY_SNAPSHOT: VirtualLayoutSnapshot = Object.freeze({
  rows: Object.freeze([]),
  totalHeight: 0,
  extent: "exact",
  anchor: null,
});

interface Measurement {
  readonly index: number;
  readonly id: ItemId;
  readonly height: number;
}

/**
 * 현재 viewport보다 앞에서 evict된 measurement를 한 개의 prefix 합계로 압축한다.
 * 개별 identity/height는 보존하지 않고 누적 delta를 prefix 전체의 균등 estimate로
 * 사용한다. 사용자가 명시적으로 이 prefix 안으로 돌아오면 합계를 버리고 기본
 * estimate로 복귀하므로 traversal history와 무관하게 layout working state가 일정하다.
 */
interface CompactedPrefix {
  readonly end: number;
  readonly delta: number;
  /**
   * 이 prefix가 evict될 당시 가장 최근에 실제 측정된 row의 height. lookahead 구간
   * (TAIL_ESTIMATE_LOOKAHEAD)의 tail row 밀도 추정에 쓴다. compaction 시점에만
   * 스냅샷으로 고정한다 — measure() 호출마다 바뀌는 값이면, compaction 없이 같은
   * height를 반복 재측정하기만 해도 이미 estimate에 반영된 lookahead 전체 구간의
   * baseline이 매번 다시 흔들려 totalHeight()가 실제 변경 폭보다 과도하게 출렁인다.
   */
  readonly density: number;
}

/**
 * `applyMutation`(내부 함수)의 결과다. `plan()`(dry-run)과 실제 mutation 메서드가
 * 이 결과를 공유해, "무엇이 바뀌는가"를 계산하는 코드를 두 번 쓰지 않게 한다.
 * `scrollTop`(scroll-to-index의 절대 목표값)과 `scrollCorrection`(measure로 인한
 * anchor-앞 높이 보정 delta)은 서로 다른 mutation 타입에서만 채워지며, `plan()`은
 * `scrollCorrection`을 공개 `VirtualLayoutPlan`에 담지 않는다(기존 계약 유지).
 */
type MutationOutcome =
  | { readonly changed: false }
  | {
      readonly changed: true;
      readonly indices: readonly number[];
      readonly scrollTop?: number;
      readonly scrollCorrection?: number;
    };

/**
 * evict된 prefix(compactedPrefix.end) 바로 다음 최소 이 개수만큼의 tail row는 flat
 * 기본 estimate 대신 evict 당시 스냅샷해둔 밀도(compactedPrefix.density — evict
 * 직전 가장 최근에 실제 측정된 row의 height)를 쓴다. compactedPrefix.end **이전**
 * (이미 압축된) 구간은 이 상수와 무관하게 항상 정확한 compactedPrefix.delta 원장
 * 값을 그대로 쓴다 — end 이전까지 이 상수로 다시 근사해버리면(초기 구현의 버그),
 * end 이전의 정확한 누적값이 근사값으로 바뀌어 density가 살짝만 흔들려도(예: 이후
 * measure() 도중의 부수적인 재-eviction) 이미 확정된 구간 전체가 다시 출렁인다.
 *
 * 값을 무제한으로 두면 한 번의 estimate 완화가 유발하는 requestedIndices() 증가폭에
 * 상한이 없어져 projection의 plan/resolve 라운드가 수렴하지 못할 수 있다 — 반드시
 * 상수 bound를 유지한다.
 *
 * 값 근거: "evict 직후 먼 viewport로 즉시 점프"(예: `visible-tree-layout.test.ts`의
 * "evict된 short-row prefix 뒤 distant viewport" 케이스, viewport 0 -> 8000px 점프)를
 * 한 번의 settle 라운드에서 gap 없이 덮으려면, evict 경계(compactedPrefix.end)와
 * 점프 목표 지점 사이 row 수만큼 lookahead가 필요하다. 애초 후보였던 64/256
 * (projection.ts의 CONTINUATION_STEPS와 동일 자릿수)은 이 케이스의 실측 필요치
 * (약 700~720행)에 못 미쳐 실패했다(자세한 경과는 task-1-report.md 참고) — 여유를
 * 두고 1024로 정한다.
 */
const TAIL_ESTIMATE_LOOKAHEAD = 1024;

export function createDeterministicVirtualLayout(options: {
  readonly estimate: 24;
  readonly effects?: VirtualLayoutEffectSink;
}): VirtualLayout {
  const estimate = options.estimate;
  let revision = 0;
  let source = EMPTY_SOURCE;
  let pinnedIndices: readonly number[] = Object.freeze([]);
  let viewport = { scrollTop: 0, height: 0 };
  let measurements = new Map<number, Measurement>();
  let materializedRows = new Map<number, ItemId>();
  let compactedPrefix: CompactedPrefix | null = null;
  // 가장 최근에 실제로 measure()된 row의 height. compactMeasurementsBefore()가 새
  // CompactedPrefix를 만들 때 이 값을 그 시점의 density로 스냅샷한다(CompactedPrefix
  // 참고) — compaction 사이에는 바뀌지 않게 하기 위해서다.
  let lastMeasuredHeight: number = estimate;
  let current = EMPTY_SNAPSHOT;
  let forcedCoverage: { readonly start: number; readonly end: number } | null =
    null;

  const rowCount = (): number => normalizeRowCount(source.rowCount);
  // compactedPrefix.end 이전(이미 압축된) 구간을 대표하는 평균 밀도. index < end인
  // 중간 지점을 조회할 때(예: evict된 영역으로 되돌아가는 backward scroll)만 쓰는
  // 보간용 값이다 — end 이상 구간은 정확한 compactedPrefix.delta 원장을 그대로 쓴다.
  const compactedEstimate = (): number => {
    if (compactedPrefix === null || compactedPrefix.end === 0) return estimate;
    return (
      (compactedPrefix.end * estimate + compactedPrefix.delta) /
      compactedPrefix.end
    );
  };
  const baseHeightAt = (index: number): number => {
    if (compactedPrefix === null) return estimate;
    if (index < compactedPrefix.end) return compactedEstimate();
    if (index < compactedPrefix.end + TAIL_ESTIMATE_LOOKAHEAD)
      return compactedPrefix.density;
    return estimate;
  };
  const heightAt = (index: number): number =>
    measurements.get(index)?.height ?? baseHeightAt(index);
  // index >= compactedPrefix.end 구간의 delta는 "정확한 원장(compactedPrefix.delta) +
  // lookahead 확장분만 density로 추정"으로 계산한다. Math.min(index,lookaheadEnd)처럼
  // end 이전 구간까지 density로 다시 곱해버리면(이전 버전의 버그), end 이전의 정확한
  // 누적값이 근사값으로 대체되어 density가 살짝만 바뀌어도(예: measure 도중의 부수적인
  // 재-eviction) lookahead 전체 폭만큼 totalHeight가 흔들린다 — end 이전은 반드시
  // 원장 값을 그대로 보존해야 한다.
  const lookaheadRowsBeyondEnd = (index: number): number =>
    compactedPrefix === null
      ? 0
      : Math.min(Math.max(0, index - compactedPrefix.end), TAIL_ESTIMATE_LOOKAHEAD);
  const deltaBefore = (index: number): number => {
    let delta: number;
    if (compactedPrefix === null) {
      delta = 0;
    } else if (index >= compactedPrefix.end) {
      delta =
        compactedPrefix.delta +
        lookaheadRowsBeyondEnd(index) * (compactedPrefix.density - estimate);
    } else {
      delta = index * (compactedEstimate() - estimate);
    }
    for (const measurement of measurements.values()) {
      if (measurement.index < index) {
        delta += measurement.height - baseHeightAt(measurement.index);
      }
    }
    return delta;
  };
  const topAt = (index: number): number =>
    index * estimate + deltaBefore(index);
  const totalHeight = (): number => {
    let total = rowCount() * estimate;
    if (compactedPrefix !== null) {
      total +=
        compactedPrefix.delta +
        lookaheadRowsBeyondEnd(rowCount()) * (compactedPrefix.density - estimate);
    }
    for (const measurement of measurements.values()) {
      total += measurement.height - baseHeightAt(measurement.index);
    }
    return Math.max(0, total);
  };

  const compactedPrefixHeight = (): number => {
    if (compactedPrefix === null) return 0;
    return topAt(compactedPrefix.end);
  };

  const firstRowEndingAfter = (offset: number): number => {
    const count = rowCount();
    let low =
      compactedPrefix !== null && offset >= compactedPrefixHeight()
        ? Math.min(compactedPrefix.end, count)
        : 0;
    let high = count;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (topAt(middle) + heightAt(middle) > offset) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    return low;
  };

  const firstRowStartingAtOrAfter = (offset: number): number => {
    const count = rowCount();
    let low =
      compactedPrefix !== null && offset >= compactedPrefixHeight()
        ? Math.min(compactedPrefix.end, count)
        : 0;
    let high = count;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (topAt(middle) >= offset) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    return low;
  };

  const overscanStart = (): number =>
    Math.max(0, viewport.scrollTop - viewport.height);

  const windowStartIndex = (): number => firstRowEndingAfter(overscanStart());

  // `refreshDensity`: true면 이 호출을 "viewport가 실제로 전진해 새 영역을
  // 마주쳤다"로 간주해 compactedPrefix.density를 현재 lastMeasuredHeight로 갱신한다.
  // false면(캐시 용량 압박으로 evict될 뿐인 measurement를 원장에 접어 넣는 경우)
  // end/delta(정확한 원장)는 갱신하되 density는 건드리지 않는다 — density는
  // [end, end+LOOKAHEAD) 전체(최대 TAIL_ESTIMATE_LOOKAHEAD행)에 균일하게 곱해지는
  // 값이라, "새로 관찰된 밀도"가 아닌 단순 캐시 정리성 evict마다 갱신하면 그 evict와
  // 무관한 수천 개의 phantom row 추정치까지 매번 다시 흔들려 totalHeight()가 실제
  // 변경 폭보다 훨씬 크게 출렁인다("긴 scroll history..." 회귀 테스트로 발견).
  const compactMeasurementsBefore = (
    end: number,
    retained: ReadonlySet<number>,
    refreshDensity = true,
  ): void => {
    let firstRetained = Number.POSITIVE_INFINITY;
    for (const index of retained) firstRetained = Math.min(firstRetained, index);
    const boundary = Math.min(end, firstRetained);
    if (boundary <= 0) return;
    if (compactedPrefix !== null && boundary <= compactedPrefix.end) return;
    // 압축 전 boundary의 정확한 geometry(topAt)를 먼저 스냅샷해 delta를 역산한다.
    // 개별 measurement의 (height - baseHeightAt(index))를 누적하는 방식은, baseHeightAt이
    // lookahead 구간에서 더 이상 flat estimate를 반환하지 않게 된 뒤로는 부정확하다 —
    // evict되는 row가 이미 [oldEnd, boundary) lookahead 구간에 있으면 baseHeightAt이
    // estimate 대신 density를 반환해 델타가 과소산정된다. topAt(boundary)는 이 함수가
    // 실행되는 시점의 실제 geometry(측정값 + lookahead 추정 전부 반영)이므로 이 방식은
    // 항상 정확하다.
    const boundaryTop = topAt(boundary);
    for (const [index] of measurements) {
      if (index >= boundary || retained.has(index)) continue;
      measurements.delete(index);
    }
    const delta = boundaryTop - boundary * estimate;
    const nextEnd = Math.max(compactedPrefix?.end ?? 0, boundary);
    const nextDensity = refreshDensity
      ? Math.min(lastMeasuredHeight, estimate)
      : (compactedPrefix?.density ?? Math.min(lastMeasuredHeight, estimate));
    compactedPrefix =
      delta === 0
        ? null
        : Object.freeze({
            end: nextEnd,
            delta,
            density: nextDensity,
          });
  };

  const requestedIndices = (): readonly number[] => {
    const count = rowCount();
    if (count === 0) return Object.freeze([]);
    const overscanStart = Math.min(
      Math.max(0, viewport.scrollTop - viewport.height),
      forcedCoverage?.start ?? Number.POSITIVE_INFINITY,
    );
    const overscanEnd = Math.min(
      totalHeight(),
      Math.max(
        viewport.scrollTop + viewport.height * 2,
        forcedCoverage?.end ?? 0,
      ),
    );
    const start = firstRowEndingAfter(overscanStart);
    const end = firstRowStartingAtOrAfter(overscanEnd);
    const requested = new Set<number>();
    for (let index = start; index < end; index += 1) {
      requested.add(index);
    }
    const anchorIndex = firstRowEndingAfter(viewport.scrollTop);
    if (anchorIndex < count) requested.add(anchorIndex);
    for (const index of pinnedIndices) {
      if (Number.isInteger(index) && index >= 0 && index < count) {
        requested.add(index);
      }
    }
    return Object.freeze([...requested].sort((left, right) => left - right));
  };

  const evictMeasurements = (requested: readonly number[]): void => {
    const maximumRetained = requested.length + pinnedIndices.length + 1;
    if (measurements.size <= maximumRetained) return;
    const retained = new Set(requested);
    const anchorIndex = firstRowEndingAfter(viewport.scrollTop);
    if (anchorIndex < rowCount()) retained.add(anchorIndex);
    compactMeasurementsBefore(windowStartIndex(), retained, false);
    if (measurements.size <= maximumRetained) return;
    // windowStartIndex()까지 압축해도 여전히 예산을 초과하면(예: viewport 이동 없이
    // pinnedIndices가 줄어드는 등 measure() 없이 window만 좁아진 경우), 남는
    // non-retained measurement를 직접 Map에서 지운다. compactMeasurementsBefore로
    // 압축을 시도하면 boundary가 항상 firstRetained 이하로 클램프되어(retained
    // 이후에 흩어진 straggler는 boundary 밖이라) 구조적으로 no-op이 되어 예산을
    // 전혀 강제하지 못한다(evictOutsideViewport도 실제 viewport 이동 시 같은
    // 방식으로 non-retained를 직접 지운다 — 대칭적인 동작).
    // budget을 만족하는 즉시 멈춘다 — evictOutsideViewport(실제 viewport 이동)의
    // 무조건 전체 삭제와 달리, 여기서는 예산 초과분만 최소한으로 지운다. 나머지
    // non-retained straggler는 다음 실제 viewport 이동에서 evictOutsideViewport가
    // 마저 정리한다(self-heal) — 캐시 압박성 evict마다 매번 전부 지우면 재측정
    // 빈도만 늘어날 뿐 얻는 게 없다.
    for (const index of measurements.keys()) {
      if (!retained.has(index)) measurements.delete(index);
      if (measurements.size <= maximumRetained) break;
    }
  };

  const evictMaterializedRows = (requested: readonly number[]): void => {
    const retained = new Set([...requested, ...measurements.keys()]);
    for (const index of materializedRows.keys()) {
      if (!retained.has(index)) materializedRows.delete(index);
    }
  };

  const evictOutsideViewport = (): void => {
    const retained = new Set(requestedIndices());
    compactMeasurementsBefore(windowStartIndex(), retained);
    for (const index of measurements.keys()) {
      if (!retained.has(index)) measurements.delete(index);
    }
    evictMaterializedRows([...retained]);
  };

  const validateMeasurements = (
    rows: readonly Measurement[],
  ): readonly Measurement[] => {
    return rows.filter((row) => {
      if (
        !Number.isInteger(row.index) ||
        row.index < 0 ||
        row.index >= rowCount() ||
        !Number.isFinite(row.height) ||
        row.height <= 0
      ) {
        return false;
      }
      const materializedId = materializedRows.get(row.index);
      return materializedId !== undefined && sameItemId(materializedId, row.id);
    });
  };

  // requested index를 계산하고 그에 맞춰 measurement/materialized row 캐시를 evict한다.
  // `commitCurrent`(실제 실행)와 `applyMutation`(dry-run 포함) 양쪽이 공유한다.
  const settle = (): readonly number[] => {
    const count = rowCount();
    for (const index of measurements.keys()) {
      if (index >= count) measurements.delete(index);
    }
    let requested = requestedIndices();
    evictMeasurements(requested);
    requested = requestedIndices();
    evictMaterializedRows(requested);
    return requested;
  };

  // `settle()`이 계산한 requested index로부터 실제 `current` 스냅샷을 만든다.
  // dry-run(`plan`)은 이 단계를 거치지 않는다 — indices/scrollTop만 필요하다.
  const commitCurrent = (requested: readonly number[]): void => {
    const count = rowCount();
    // 이미 materialize된 index는 identity가 안정적이라 가정하고(같은 source+revision
    // 동안 rowAt(index)는 pure) source.rowAt를 다시 부르지 않는다 — 이 재사용이 없으면
    // window가 그대로여도 매번 전체 window를 다시 읽어 "새로 진입한 index만 읽는다"는
    // 계약을 어긴다. index가 evict된 뒤 재진입하면 materializedRows에 없으므로 정상적으로
    // 다시 읽는다.
    const rows = requested.map((index) => {
      const knownId = materializedRows.get(index);
      let id: ItemId;
      if (knownId !== undefined) {
        id = knownId;
      } else {
        const sourceRow = source.rowAt(index);
        if (sourceRow.index !== index) {
          throw new Error("layout source returned a mismatched row index");
        }
        id = sourceRow.id;
        materializedRows.set(index, id);
      }
      const measured = measurements.get(index);
      if (measured !== undefined && !sameItemId(measured.id, id)) {
        measurements.delete(index);
      }
      return Object.freeze({
        index,
        id,
        top: topAt(index),
        height: heightAt(index),
      });
    });
    const anchorIndex = firstRowEndingAfter(viewport.scrollTop);
    const anchorRow = rows.find(({ index }) => index === anchorIndex);
    const anchor =
      anchorRow === undefined
        ? null
        : Object.freeze({
            index: anchorIndex,
            id: anchorRow.id,
            offset: viewport.scrollTop - topAt(anchorIndex),
          });
    current = Object.freeze({
      rows: Object.freeze(rows),
      totalHeight: totalHeight(),
      extent:
        count === 0 || measurements.size === count ? "exact" : "estimated",
      anchor,
    });
    forcedCoverage = null;
  };

  // 하나의 mutation이 상태를 어떻게 바꾸는지 계산·적용한다. `plan()`은 이 함수를
  // measurements/materializedRows의 clone 위에서 호출한 뒤 finally에서 전부
  // 되돌리고(dry-run), 실제 메서드(replaceSource 등)는 진짜 상태 위에서 호출한 뒤
  // 결과로 `commitCurrent`/effect를 수행한다 — "무엇이 바뀌는가"를 계산하는 코드는
  // 여기 한 곳에만 있다.
  const applyMutation = (mutation: VirtualLayoutMutation): MutationOutcome => {
    if (mutation.type === "replace-source") {
      const pins = normalizePins(
        mutation.pinnedIndices,
        mutation.source.rowCount,
      );
      if (
        revision === mutation.revision &&
        source === mutation.source &&
        sameNumbers(pinnedIndices, pins)
      ) {
        return { changed: false };
      }
      if (revision !== mutation.revision || source !== mutation.source) {
        measurements = new Map();
        materializedRows = new Map();
        compactedPrefix = null;
      }
      revision = mutation.revision;
      source = mutation.source;
      pinnedIndices = pins;
      const prefixEnd = compactedPrefix?.end;
      if (prefixEnd !== undefined && pins.some((index) => index < prefixEnd)) {
        compactedPrefix = null;
      }
      return { changed: true, indices: settle() };
    }
    if (mutation.type === "set-viewport") {
      const next = {
        scrollTop: normalizePixel(mutation.viewport.scrollTop),
        height: normalizePixel(mutation.viewport.height),
      };
      if (
        next.scrollTop === viewport.scrollTop &&
        next.height === viewport.height
      ) {
        return { changed: false };
      }
      if (
        compactedPrefix !== null &&
        Math.max(0, next.scrollTop - next.height) < compactedPrefixHeight()
      ) {
        compactedPrefix = null;
      }
      viewport = next;
      evictOutsideViewport();
      return { changed: true, indices: settle() };
    }
    if (mutation.type === "scroll-to-index") {
      const count = rowCount();
      if (
        !Number.isInteger(mutation.index) ||
        mutation.index < 0 ||
        mutation.index >= count
      ) {
        return { changed: false };
      }
      if (compactedPrefix !== null && mutation.index < compactedPrefix.end) {
        compactedPrefix = null;
      }
      const scrollTop = topAt(mutation.index);
      viewport = { ...viewport, scrollTop };
      evictOutsideViewport();
      return { changed: true, indices: settle(), scrollTop };
    }
    if (mutation.revision !== revision || mutation.rows.length === 0) {
      return { changed: false };
    }
    const validRows = validateMeasurements(mutation.rows);
    if (validRows.length === 0) {
      return { changed: false };
    }
    const anchor = current.anchor;
    let correction = 0;
    let changed = false;
    // lastMeasuredHeight는 이 배치가 끝난 뒤 한 번만 반영한다. 루프 도중 즉시
    // 갱신하면 baseHeightAt()이 곧바로 새 값을 반영해버려, 아직 처리 안 한 뒤쪽
    // row의 previousHeight(=heightAt)가 이미 이번에 측정할 값과 같아져 "변경 없음"으로
    // 오판되고(measurements.set이 스킵되어) 배치 전체가 no-op(changed:false) 처리될 수
    // 있다 — previousHeight 비교는 항상 배치 시작 시점의 lastMeasuredHeight를 기준으로
    // 해야 한다.
    let nextLastMeasuredHeight = lastMeasuredHeight;
    for (const row of validRows) {
      const previousHeight = heightAt(row.index);
      nextLastMeasuredHeight = row.height;
      if (previousHeight === row.height) continue;
      measurements.set(row.index, row);
      if (anchor !== null && row.index < anchor.index) {
        correction += row.height - previousHeight;
      }
      changed = true;
    }
    lastMeasuredHeight = nextLastMeasuredHeight;
    if (!changed) {
      return { changed: false };
    }
    forcedCoverage = {
      start: Math.max(0, viewport.scrollTop - viewport.height),
      end: viewport.scrollTop + viewport.height * 2,
    };
    if (correction !== 0) {
      viewport = {
        ...viewport,
        scrollTop: Math.max(0, viewport.scrollTop + correction),
      };
    }
    return {
      changed: true,
      indices: settle(),
      scrollCorrection: correction !== 0 ? correction : undefined,
    };
  };

  const plan = (operation: VirtualLayoutOperation): VirtualLayoutPlan => {
    const savedRevision = revision;
    const savedSource = source;
    const savedPinnedIndices = pinnedIndices;
    const savedViewport = viewport;
    const savedMeasurements = measurements;
    const savedMaterializedRows = materializedRows;
    const savedCompactedPrefix = compactedPrefix;
    const savedForcedCoverage = forcedCoverage;
    const savedLastMeasuredHeight = lastMeasuredHeight;
    measurements = new Map(measurements);
    materializedRows = new Map(materializedRows);
    try {
      const mutations =
        operation.type === "batch" ? operation.operations : [operation];
      let indices: readonly number[] = Object.freeze([]);
      let scrollTop: number | undefined;
      for (const mutation of mutations) {
        const outcome = applyMutation(mutation);
        if (!outcome.changed) continue;
        indices = unionNumbers(indices, outcome.indices);
        if (outcome.scrollTop !== undefined) {
          scrollTop = outcome.scrollTop;
        }
      }
      return Object.freeze(
        scrollTop === undefined ? { indices } : { indices, scrollTop },
      );
    } finally {
      revision = savedRevision;
      source = savedSource;
      pinnedIndices = savedPinnedIndices;
      viewport = savedViewport;
      measurements = savedMeasurements;
      materializedRows = savedMaterializedRows;
      compactedPrefix = savedCompactedPrefix;
      forcedCoverage = savedForcedCoverage;
      lastMeasuredHeight = savedLastMeasuredHeight;
    }
  };

  const layout = Object.freeze({
    plan,
    replaceSource(nextRevision, nextSource, nextPinnedIndices) {
      const outcome = applyMutation({
        type: "replace-source",
        revision: nextRevision,
        source: nextSource,
        pinnedIndices: nextPinnedIndices,
      });
      if (!outcome.changed) return;
      commitCurrent(outcome.indices);
    },
    setViewport(nextViewport) {
      const outcome = applyMutation({
        type: "set-viewport",
        viewport: nextViewport,
      });
      if (!outcome.changed) return;
      commitCurrent(outcome.indices);
    },
    measure(measurementRevision, rows) {
      const outcome = applyMutation({
        type: "measure",
        revision: measurementRevision,
        rows,
      });
      if (!outcome.changed) return;
      commitCurrent(outcome.indices);
      if (outcome.scrollCorrection !== undefined) {
        options.effects?.apply({
          type: "adjust-scroll-top",
          delta: outcome.scrollCorrection,
        });
      }
    },
    scrollToIndex(index) {
      const outcome = applyMutation({ type: "scroll-to-index", index });
      if (!outcome.changed) return;
      // MutationOutcome은 4개 mutation 타입이 공유하는 하나의 shape이라 scrollTop이
      // 타입상 optional이지만, applyMutation의 scroll-to-index 분기는 changed:true를
      // 반환하는 모든 경로에서 scrollTop을 함께 채운다 — 이 불변식이 깨지면(예: 그
      // 분기에 changed:true만 반환하는 새 early-return이 추가되면) 여기서
      // `value: undefined`가 조용히 전달될 수 있으니, 그 분기를 수정할 때 반드시
      // scrollTop도 함께 채우는지 확인할 것.
      options.effects?.apply({
        type: "set-scroll-top",
        value: outcome.scrollTop!,
      });
      commitCurrent(outcome.indices);
    },
    read() {
      return current;
    },
  } satisfies VirtualLayout);
  return layout;
}

function normalizeRowCount(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function normalizePixel(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizePins(
  pins: readonly number[],
  rowCount: number,
): readonly number[] {
  const normalized = new Set<number>();
  for (const index of pins) {
    if (Number.isInteger(index) && index >= 0 && index < rowCount) {
      normalized.add(index);
    }
  }
  return Object.freeze([...normalized].sort((left, right) => left - right));
}

function sameNumbers(
  left: readonly number[],
  right: readonly number[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function unionNumbers(
  left: readonly number[],
  right: readonly number[],
): readonly number[] {
  return Object.freeze([...new Set([...left, ...right])].sort((a, b) => a - b));
}

function sameItemId(left: ItemId, right: ItemId): boolean {
  return left.kind === right.kind && left.rawId === right.rawId;
}
