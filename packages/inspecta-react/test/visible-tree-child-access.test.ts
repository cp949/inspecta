import { describe, expect, it } from 'vitest';
import { valueAdapter } from '../src/valueAdapters/builder.js';
import { createValueSnapshot } from '../src/valueAdapters/snapshot.js';
import type { ChildAccess } from '../src/visibleTree/types.js';
import { createIndexedChildFixture, readRootAccess } from './support/virtualization.js';

/**
 * 실제 `ChildAccess`를 mock하지 않고 그대로 감싸 요청된 half-open
 * range를 resolved index 집합으로 평탄화하는 delegating counter다. `request()` 자체는
 * 무상태 primitive라 반복 호출을 dedupe하지 않는다 — 반복 호출의 dedupe는
 * `VisibleTreeProjection`의 `FlatIndexedLogicalIndex` cache가 책임진다
 * (`visible-tree-projection.test.ts` 참고).
 */
function createCountingChildAccess(access: ChildAccess): {
  readonly access: ChildAccess;
  readonly snapshot: () => readonly number[];
  readonly reset: () => void;
} {
  let resolved: number[] = [];
  return {
    access: Object.freeze({
      performanceGrade: access.performanceGrade,
      exactCount: access.exactCount,
      request(request, budget) {
        const result = access.request(request, budget);
        if (request.type === 'range') {
          for (let offset = 0; offset < result.children.length; offset += 1) {
            resolved.push(request.start + offset);
          }
        }
        return result;
      },
    } satisfies ChildAccess),
    snapshot: () => Object.freeze([...resolved]),
    reset: () => {
      resolved = [];
    },
  };
}

describe('visible tree child access', () => {
  it('indexed fixture는 요청 range만 실제 source에서 읽는다', () => {
    const fixture = createIndexedChildFixture(new Uint32Array(100_000));
    try {
      const access = fixture.snapshot.childAccess(fixture.node, {
        sortKeys: false,
      });

      expect(access.performanceGrade).toBe('bounded-random');
      expect(
        access.request({ type: 'range', start: 40, count: 8 }, { maxSteps: 16 }).children,
      ).toHaveLength(8);
      expect(fixture.readCount()).toBe(8);
    } finally {
      fixture.restore();
    }
  });

  it.each([
    ['plain-object', { a: 1 }],
    ['sparse-array', Object.assign(new Array(100), { 99: true })],
  ])('%s는 eager-fallback을 정직하게 보고한다', (_label, value) => {
    expect(readRootAccess(value).performanceGrade).toBe('eager-fallback');
  });

  it('Map/Set cursor는 budget별로 이어지고 cancel 뒤에는 재개하지 않는다', () => {
    const mapSnapshot = createValueSnapshot(
      new Map([
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ]),
    );
    const map = mapSnapshot.resolve(mapSnapshot.rootValue, [], null);
    const mapAccess = mapSnapshot.childAccess(map, { sortKeys: false });
    const first = mapAccess.request({ type: 'range', start: 0, count: 3 }, { maxSteps: 1 });

    expect(mapAccess.performanceGrade).toBe('bounded-sequential');
    expect(first).toMatchObject({ status: 'pending' });
    expect(first.children).toHaveLength(1);
    if (first.status !== 'pending') {
      throw new Error('Map cursor가 continuation을 반환해야 한다.');
    }
    const second = first.continuation.continue({ maxSteps: 1 });
    expect(second).toMatchObject({ status: 'pending' });
    expect(second.children).toHaveLength(1);
    if (second.status !== 'pending') {
      throw new Error('두 번째 Map cursor step도 continuation을 반환해야 한다.');
    }
    expect(second.continuation.continue({ maxSteps: 1 })).toMatchObject({
      status: 'complete',
      children: [expect.any(Object)],
    });

    const cancelled = mapAccess.request({ type: 'range', start: 0, count: 3 }, { maxSteps: 1 });
    if (cancelled.status !== 'pending') {
      throw new Error('cancel 검증용 Map cursor가 continuation을 반환해야 한다.');
    }
    cancelled.continuation.cancel();
    expect(cancelled.continuation.continue({ maxSteps: 1 })).toEqual({
      status: 'complete',
      children: [],
    });

    const setSnapshot = createValueSnapshot(new Set([1, 2]));
    const set = setSnapshot.resolve(setSnapshot.rootValue, [], null);
    expect(setSnapshot.childAccess(set, { sortKeys: false }).performanceGrade).toBe(
      'bounded-sequential',
    );
  });

  it('locate와 intrinsic indexed source는 요청한 occurrence만 반환한다', () => {
    const buffer = new ArrayBuffer(4);
    new Uint8Array(buffer).set([10, 20, 30, 40]);
    const arrayBufferSnapshot = createValueSnapshot(buffer);
    const arrayBuffer = arrayBufferSnapshot.resolve(buffer, [], null);
    const arrayBufferAccess = arrayBufferSnapshot.childAccess(arrayBuffer, { sortKeys: false });

    expect(arrayBufferAccess.performanceGrade).toBe('bounded-random');
    expect(
      arrayBufferAccess
        .request(
          { type: 'locate', segment: { kind: 'index', index: 2, label: '2' } },
          { maxSteps: 1 },
        )
        .children.map((child) => child.node.value),
    ).toEqual([30]);

    const viewSnapshot = createValueSnapshot(new DataView(buffer));
    const view = viewSnapshot.resolve(viewSnapshot.rootValue, [], null);
    expect(viewSnapshot.childAccess(view, { sortKeys: false }).performanceGrade).toBe(
      'bounded-random',
    );
  });

  it('sortKeys와 consumer Iterable은 eager-fallback을 보고한다', () => {
    expect(readRootAccess({ b: 1, a: 2 }).performanceGrade).toBe('eager-fallback');
    const sortedSnapshot = createValueSnapshot({ b: 1, a: 2 });
    const sortedRoot = sortedSnapshot.resolve(sortedSnapshot.rootValue, [], null);
    expect(sortedSnapshot.childAccess(sortedRoot, { sortKeys: true }).performanceGrade).toBe(
      'eager-fallback',
    );

    const iterable = valueAdapter('iterable')
      .when(
        (value): value is { readonly values: readonly number[] } =>
          value !== null && typeof value === 'object' && 'values' in value,
      )
      .collection(
        () => ({ kind: 'iterable', typeLabel: 'Iterable', summary: 'iterable' }),
        (value, child) => value.values.map((item, index) => child.index(index, item)),
      )
      .build();
    const consumerSnapshot = createValueSnapshot({ values: [1] }, [iterable]);
    const consumerRoot = consumerSnapshot.resolve(consumerSnapshot.rootValue, [], null);
    expect(consumerSnapshot.childAccess(consumerRoot, { sortKeys: false }).performanceGrade).toBe(
      'eager-fallback',
    );
  });

  it('100,000-row indexed fixture의 초기 64-row window 요청은 요청한 index 집합과 정확히 일치하는 read만 남긴다', () => {
    const fixture = createIndexedChildFixture(new Uint32Array(100_000));
    try {
      const access = fixture.snapshot.childAccess(fixture.node, {
        sortKeys: false,
      });
      const counting = createCountingChildAccess(access);

      const result = counting.access.request(
        { type: 'range', start: 0, count: 64 },
        { maxSteps: 64 },
      );

      expect(result.children).toHaveLength(64);
      expect(counting.snapshot()).toEqual(Array.from({ length: 64 }, (_, index) => index));
      expect(fixture.readCount()).toBeLessThanOrEqual(64);
    } finally {
      fixture.restore();
    }
  });

  it('0이 아닌 offset의 half-open range 요청도 시작 index를 포함해 정확히 평탄화된다', () => {
    const fixture = createIndexedChildFixture(new Uint32Array(100_000));
    try {
      const access = fixture.snapshot.childAccess(fixture.node, {
        sortKeys: false,
      });
      const counting = createCountingChildAccess(access);

      const result = counting.access.request(
        { type: 'range', start: 1, count: 64 },
        { maxSteps: 64 },
      );

      expect(result.children).toHaveLength(64);
      // `ChildAccess.request`는 무상태 primitive라 매 호출이 요청 range 전체를
      // 그대로 다시 resolve한다 — steady scroll에서 "새로 진입한 index만" 다시
      // resolve하는 dedupe는 `VisibleTreeProjection`의 `FlatIndexedLogicalIndex`
      // cache 책임이며 `visible-tree-projection.test.ts`가 검증한다.
      counting.reset();
      const rereadResult = counting.access.request(
        { type: 'range', start: 1, count: 64 },
        { maxSteps: 64 },
      );
      expect(rereadResult.children).toHaveLength(64);
      expect(counting.snapshot()).toEqual(Array.from({ length: 64 }, (_, index) => index + 1));
    } finally {
      fixture.restore();
    }
  });

  it('100,000-key eager object 결과는 eager-fallback으로 분리 라벨링하고 bounded threshold와 비교하지 않는다', () => {
    const value = Object.fromEntries(
      Array.from({ length: 100_000 }, (_, index) => [`key-${index}`, index]),
    );

    const access = readRootAccess(value);

    expect(access.performanceGrade).toBe('eager-fallback');
    // eager-fallback은 bounded-random/bounded-sequential 임계값(<=64)과 절대
    // 비교하지 않는다 — exactCount가 이미 그 임계값을 넘는다는 사실만으로
    // "eager-fallback으로 분리 라벨링됐다"는 계약을 증명한다.
    expect(access.exactCount).toBe(100_000);
    expect(access.exactCount).toBeGreaterThan(64);
  });
});
