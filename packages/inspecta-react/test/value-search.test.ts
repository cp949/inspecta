import { describe, expect, it, vi } from 'vitest';
import { valueAdapter } from '../src/valueAdapters/builder.js';
import { createValueSnapshot } from '../src/valueAdapters/snapshot.js';
import { searchDocumentMatches } from '../src/valueAdapters/search.js';
import type { AdapterDiagnostic } from '../src/valueAdapters/types.js';

describe('searchDocumentMatches', () => {
  it('object key와 value 각각의 substring을 대소문자 무시로 매칭한다', () => {
    const snapshot = createValueSnapshot({ Alpha: { beta: 'GAMMA value' } });

    expect(searchDocumentMatches(snapshot, 'alp')).toEqual([
      {
        path: [{ kind: 'property', key: 'Alpha', label: 'Alpha' }],
        matchedKey: true,
        matchedValue: false,
      },
    ]);

    expect(searchDocumentMatches(snapshot, 'gamma')).toEqual([
      {
        path: [
          { kind: 'property', key: 'Alpha', label: 'Alpha' },
          { kind: 'property', key: 'beta', label: 'beta' },
        ],
        matchedKey: false,
        matchedValue: true,
      },
    ]);
  });

  it('빈 query는 빈 배열을 반환한다', () => {
    const snapshot = createValueSnapshot({ alpha: 'beta' });

    expect(searchDocumentMatches(snapshot, '')).toEqual([]);
  });

  it('배열 index segment는 key 매칭 대상이 아니다', () => {
    // 회귀 대상: query "1"이 배열 index 1과 우연히 같은 숫자 문자열이어도
    // index segment는 kind가 'property'가 아니므로 key 매칭에서 제외돼야 한다.
    // 트리의 모든 node summary가 "1"을 우연히 포함하지 않도록 구성한다
    // (plain object summary는 "N item(s)" 형식이라 property 개수가 1이면
    // "1 item"이 되어 오염되므로 2개로 맞춘다).
    const value = { items: ['a', 'b', 'c'], tag: 'zz' };
    const snapshot = createValueSnapshot(value);

    expect(searchDocumentMatches(snapshot, '1')).toEqual([]);
  });

  it('Map/Set/BigInt 값이 화면에 보이는 summary로 매칭된다', () => {
    const mapSnapshot = createValueSnapshot(
      new Map<string, bigint>([['count', 42n]]),
    );
    expect(searchDocumentMatches(mapSnapshot, '42n')).toEqual([
      {
        path: [
          {
            kind: 'entry',
            adapterId: 'inspecta.map',
            id: 'entry-1',
            label: 'count',
          },
        ],
        matchedKey: false,
        matchedValue: true,
      },
    ]);

    const setSnapshot = createValueSnapshot(new Set(['needle-in-set']));
    expect(searchDocumentMatches(setSnapshot, 'needle-in-set')).toEqual([
      {
        path: [
          {
            kind: 'entry',
            adapterId: 'inspecta.set',
            id: 'entry-1',
            label: 'needle-in-set',
          },
        ],
        matchedKey: false,
        matchedValue: true,
      },
    ]);
  });

  it('consumer adapter 값이 presentation summary로 매칭된다', () => {
    class Money {
      constructor(readonly amount: bigint) {}
    }
    const money = valueAdapter('money')
      .forClass(Money)
      .scalar((value) => ({
        kind: 'money',
        typeLabel: 'Money',
        summary: `${value.amount} KRW`,
      }))
      .build();
    const snapshot = createValueSnapshot({ price: new Money(1200n) }, [money]);

    expect(searchDocumentMatches(snapshot, '1200 krw')).toEqual([
      {
        path: [{ kind: 'property', key: 'price', label: 'price' }],
        matchedKey: false,
        matchedValue: true,
      },
    ]);
  });

  it('adapter present 예외 시 onAdapterDiagnostic을 호출하고 해당 노드를 value 매칭에서 제외한다', () => {
    class Boom {}
    const boom = valueAdapter('boom-adapter')
      .forClass(Boom)
      .scalar(() => {
        throw new Error('boom');
      })
      .build();
    const onDiagnostic = vi.fn<(diagnostic: AdapterDiagnostic) => void>();
    const snapshot = createValueSnapshot({ widget: new Boom() }, [boom], onDiagnostic);

    // core는 present 실패 시 summary를 placeholder 문자열 "Unavailable"로 채운다.
    // 이 placeholder 텍스트에 매칭되면 안 된다 — adapterFailure가 있는 노드는
    // value 매칭에서 완전히 제외돼야 한다.
    expect(searchDocumentMatches(snapshot, 'unavailable')).toEqual([]);
    expect(onDiagnostic).toHaveBeenCalledTimes(1);
    expect(onDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'boom-adapter',
        phase: 'present',
        code: 'ADAPTER_THROW',
        path: [{ kind: 'property', key: 'widget', label: 'widget' }],
      }),
    );
  });

  it('collection summary(자동 생성된 개수 문자열)는 value 매칭에서 제외된다', () => {
    // 회귀 대상(Important-2): "3 items"처럼 built-in collection이 합성한 개수
    // 요약 문자열은 사용자 데이터가 아니다. query "item"이 list의 summary("3
    // items")에 우연히 포함돼도 매칭되면 안 된다. tag 값("x")에는 "item"이
    // 없으므로 전체 결과가 빈 배열이어야 한다.
    const snapshot = createValueSnapshot({ list: [1, 2, 3], tag: 'x' });

    expect(searchDocumentMatches(snapshot, 'item')).toEqual([]);
  });

  it('Shared/Circular Reference placeholder는 value 매칭에서 제외된다', () => {
    // 회귀 대상(Important-2): reference node의 summary는 "Shared Reference"/
    // "Circular Reference" 합성 문자열이지 사용자 데이터가 아니다.
    const shared = { value: 1 };
    const sharedSnapshot = createValueSnapshot({ one: shared, two: shared });
    expect(searchDocumentMatches(sharedSnapshot, 'shared')).toEqual([]);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const circularSnapshot = createValueSnapshot({ wrapper: circular });
    expect(searchDocumentMatches(circularSnapshot, 'circular')).toEqual([]);
  });

  it('consumer collection adapter의 summary(실제 데이터 텍스트)는 value 매칭 대상이다', () => {
    // 회귀 대상(Important-2 잔여): documentKind==='collection'만으로 배제하면
    // core가 합성한 개수 placeholder("3 items" 등)뿐 아니라 consumer의
    // `.collection(present, children)` adapter가 summary에 직접 넣은 실제 데이터
    // 텍스트까지 지워버린다 — project plan 공통 결정("value 매칭 텍스트는 built-in +
    // consumer adapter 포함")과 implementation 완료 조건 2 위반. summary에 들어간 데이터
    // 텍스트는 매칭돼야 한다. query는 "bag of "처럼 collection summary에만 나타나고
    // 어떤 자식 leaf 값/키에도 우연히 포함되지 않는 문자열을 골라, 이 테스트가
    // (자식 leaf의 정상 매칭이 아니라) collection summary 매칭 자체를 검증하게 한다.
    class Bag {
      constructor(readonly items: readonly string[]) {}
    }
    const bag = valueAdapter('bag')
      .forClass(Bag)
      .collection(
        (value) => ({
          kind: 'bag',
          typeLabel: 'Bag',
          summary: `bag of ${value.items.join('-')}`,
        }),
        (value, child) => value.items.map((item, index) => child.index(index, item)),
      )
      .build();
    const snapshot = createValueSnapshot({ inventory: new Bag(['apple', 'banana']) }, [bag]);

    expect(searchDocumentMatches(snapshot, 'bag of')).toEqual([
      {
        path: [{ kind: 'property', key: 'inventory', label: 'inventory' }],
        matchedKey: false,
        matchedValue: true,
      },
    ]);
  });

  it('consumer collection의 children 해석이 실패하면 먼저 일치한 summary도 value 매치에서 제외한다', () => {
    class BrokenBag {}
    const brokenBag = valueAdapter('broken-bag')
      .forClass(BrokenBag)
      .collection(
        () => ({ kind: 'broken-bag', typeLabel: 'BrokenBag', summary: 'needle summary' }),
        () => {
          throw new Error('children boom');
        },
      )
      .build();
    const onDiagnostic = vi.fn<(diagnostic: AdapterDiagnostic) => void>();
    const snapshot = createValueSnapshot(
      { inventory: new BrokenBag() },
      [brokenBag],
      onDiagnostic,
    );

    expect(searchDocumentMatches(snapshot, 'needle')).toEqual([]);
    expect(onDiagnostic).toHaveBeenCalledTimes(1);
    expect(onDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        adapterId: 'broken-bag',
        phase: 'children',
        code: 'ADAPTER_THROW',
        path: [{ kind: 'property', key: 'inventory', label: 'inventory' }],
      }),
    );
  });

  it('중첩된 여러 매치를 DFS pre-order(부모 먼저, 형제는 원래 순서)로 반환한다', () => {
    const value = {
      alpha: {
        needle: 1,
        nested: {
          needle: 2,
          deeper: { other: 'x' },
        },
      },
      beta: {
        needle: 3,
      },
    };
    const snapshot = createValueSnapshot(value);

    expect(searchDocumentMatches(snapshot, 'needle')).toEqual([
      {
        path: [
          { kind: 'property', key: 'alpha', label: 'alpha' },
          { kind: 'property', key: 'needle', label: 'needle' },
        ],
        matchedKey: true,
        matchedValue: false,
      },
      {
        path: [
          { kind: 'property', key: 'alpha', label: 'alpha' },
          { kind: 'property', key: 'nested', label: 'nested' },
          { kind: 'property', key: 'needle', label: 'needle' },
        ],
        matchedKey: true,
        matchedValue: false,
      },
      {
        path: [
          { kind: 'property', key: 'beta', label: 'beta' },
          { kind: 'property', key: 'needle', label: 'needle' },
        ],
        matchedKey: true,
        matchedValue: false,
      },
    ]);
  });
});
