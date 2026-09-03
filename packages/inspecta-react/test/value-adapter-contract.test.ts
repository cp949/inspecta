import { describe, expect, it, vi } from 'vitest';
import { testValueAdapter, type AdapterContractFixture } from '../src/adapter-test.js';
import { valueAdapter } from '../src/valueAdapters/builder.js';
import type {
  DecodeResult,
  JsonValue,
  PresentationInput,
  ValueAdapter,
} from '../src/valueAdapters/types.js';

class Money {
  constructor(readonly amount: bigint) {}
}

const moneyAdapter = valueAdapter('money-contract')
  .forClass(Money)
  .scalar((money) => ({
    kind: 'money',
    typeLabel: 'Money',
    summary: `${money.amount} KRW`,
  }))
  .edit({
    format: (money) => money.amount.toString(),
    parse: (input) =>
      /^-?\d+$/.test(input)
        ? { ok: true, value: new Money(BigInt(input)) }
        : { ok: false, message: '정수를 입력하세요.' },
  })
  .strictJson((money) => ({ amount: money.amount.toString(), currency: 'KRW' }))
  .build();

const scalarFixture = {
  value: new Money(10n),
  expectedKind: 'money',
} as const;

describe('adapter contract test', () => {
  it('결정적 scalar adapter와 수동 기대값 기반 codec/projection 왕복을 승인한다', () => {
    expect(() =>
      testValueAdapter(moneyAdapter, [
        {
          value: new Money(10n),
          expectedKind: 'money',
          expectedStrictJson: { amount: '10', currency: 'KRW' },
          editRoundTrip: ['20', new Money(20n)],
          expectedRawSelection: 'available',
        },
      ]),
    ).not.toThrow();
  });

  it('중복 child segment를 거부한다', () => {
    const duplicateChildAdapter = valueAdapter('duplicate-child-contract')
      .when(
        (value): value is { readonly first: number; readonly second: number } =>
          value !== null && typeof value === 'object',
      )
      .collection(
        () => ({ kind: 'pair', typeLabel: 'Pair', summary: '2 items' }),
        (value, child) => [
          child.property('value', value.first),
          child.property('value', value.second, { label: 'same identity' }),
        ],
      )
      .build();

    expect(() =>
      testValueAdapter(duplicateChildAdapter, [
        { value: { first: 1, second: 2 }, expectedKind: 'pair' },
      ]),
    ).toThrow('duplicate child segment');
  });

  it('같은 입력에서 달라지는 match와 presentation을 각각 거부한다', () => {
    let matched = false;
    const nondeterministicMatch = valueAdapter('nondeterministic-match-contract')
      .when((value): value is Money => {
        matched = !matched;
        return value instanceof Money && matched;
      })
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .build();

    let presentationCall = 0;
    const nondeterministicPresentation = valueAdapter(
      'nondeterministic-presentation-contract',
    )
      .forClass(Money)
      .scalar(() => ({
        kind: 'money',
        typeLabel: 'Money',
        summary: `${presentationCall++} KRW`,
      }))
      .build();

    expect(() => testValueAdapter(nondeterministicMatch, [scalarFixture])).toThrow(
      'match must be deterministic',
    );
    expect(() => testValueAdapter(nondeterministicPresentation, [scalarFixture])).toThrow(
      'presentation must be deterministic',
    );
  });

  it('adapter가 fixture에 match하지 않거나 기대 kind와 다르면 거부한다', () => {
    const other = valueAdapter('other-kind-contract')
      .when((value): value is string => typeof value === 'string')
      .scalar(() => ({ kind: 'actual', typeLabel: 'String', summary: 'value' }))
      .build();

    expect(() =>
      testValueAdapter(other as ValueAdapter<unknown>, [
        { value: 1, expectedKind: 'actual' },
      ]),
    ).toThrow('must match');
    expect(() =>
      testValueAdapter(other, [{ value: 'value', expectedKind: 'expected' }]),
    ).toThrow('expected presentation kind "expected"');
  });

  it('strict JSON이 아닌 projection과 수동 기대값 불일치를 거부한다', () => {
    const invalidProjection = valueAdapter('invalid-projection-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .strictJson(() => Number.NaN as unknown as JsonValue)
      .build();

    expect(() =>
      testValueAdapter(invalidProjection, [
        { value: new Money(10n), expectedKind: 'money' },
      ]),
    ).toThrow('copy phase returned invalid strict JSON');
    expect(() =>
      testValueAdapter(moneyAdapter, [
        {
          value: new Money(10n),
          expectedKind: 'money',
          expectedStrictJson: { amount: '999', currency: 'KRW' },
        },
      ]),
    ).toThrow('strict JSON projection did not match');
  });

  it('finite negative zero projection을 strict JSON number로 허용한다', () => {
    const negativeZeroProjection = valueAdapter('negative-zero-projection-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .strictJson(() => -0)
      .build();

    expect(() => testValueAdapter(negativeZeroProjection, [scalarFixture])).not.toThrow();
  });

  it('edit codec의 parse 결과와 format 왕복 불일치를 거부한다', () => {
    const wrongCodec = valueAdapter('wrong-codec-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .edit({
        format: (money) => `${money.amount}n`,
        parse: (input) => ({ ok: true, value: new Money(BigInt(input)) }),
      })
      .build();

    expect(() =>
      testValueAdapter(wrongCodec, [
        {
          value: new Money(10n),
          expectedKind: 'money',
          editRoundTrip: ['20', new Money(20n)],
        },
      ]),
    ).toThrow('edit-format phase did not round trip');
  });

  it('예외를 발생시킨 callback의 phase만 보고하고 이후 phase를 실행하지 않는다', () => {
    const projection = vi.fn(() => ({ hidden: true }));
    const throwingPresent = valueAdapter('throwing-present-contract')
      .forClass(Money)
      .scalar(() => {
        throw new Error('secret presentation failure');
      })
      .strictJson(projection)
      .build();

    expect(() => testValueAdapter(throwingPresent, [scalarFixture])).toThrow(
      'present phase threw',
    );
    expect(projection).not.toHaveBeenCalled();

    const throwingChildren = valueAdapter('throwing-children-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () => ({ kind: 'numbers', typeLabel: 'Numbers', summary: '1 item' }),
        () => {
          throw new Error('children failure');
        },
      )
      .build();
    const throwingCopy = valueAdapter('throwing-copy-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .strictJson(() => {
        throw new Error('copy failure');
      })
      .build();
    const throwingFormat = valueAdapter('throwing-format-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .edit({
        format: () => {
          throw new Error('format failure');
        },
        parse: (input) => ({ ok: true, value: new Money(BigInt(input)) }),
      })
      .build();
    const throwingParse = valueAdapter('throwing-parse-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .edit({
        format: (money) => money.amount.toString(),
        parse: () => {
          throw new Error('parse failure');
        },
      })
      .build();
    const throwingRenderer = valueAdapter('throwing-renderer-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .renderer(() => {
        throw new Error('renderer failure');
      })
      .build();

    expect(() =>
      testValueAdapter(throwingChildren, [{ value: [1], expectedKind: 'numbers' }]),
    ).toThrow('children phase threw');
    expect(() => testValueAdapter(throwingCopy, [scalarFixture])).toThrow(
      'copy phase threw',
    );
    expect(() =>
      testValueAdapter(throwingFormat, [
        { ...scalarFixture, editRoundTrip: ['20', new Money(20n)] },
      ]),
    ).toThrow('edit-format phase threw');
    expect(() =>
      testValueAdapter(throwingParse, [
        { ...scalarFixture, editRoundTrip: ['20', new Money(20n)] },
      ]),
    ).toThrow('edit-parse phase threw');
    expect(() => testValueAdapter(throwingRenderer, [scalarFixture])).toThrow(
      'render phase threw',
    );
  });

  it('raw selection redaction 기대와 exposeRaw 계약이 다르면 거부한다', () => {
    const redaction = valueAdapter('redaction-contract')
      .when(
        (value, context): value is string =>
          typeof value === 'string' && context.path.at(-1)?.label === 'token',
      )
      .opaque(() => ({ kind: 'secret', typeLabel: 'Secret', summary: '••••' }))
      .hideRawSelection()
      .build();
    const tokenPath = [{ kind: 'property', key: 'token', label: 'token' }] as const;

    expect(() =>
      testValueAdapter(redaction, [
        {
          value: 'abc',
          path: tokenPath,
          parentKind: 'collection',
          expectedKind: 'secret',
          expectedRawSelection: 'hidden',
        },
      ]),
    ).not.toThrow();
    expect(() =>
      testValueAdapter(redaction, [
        {
          value: 'abc',
          path: tokenPath,
          parentKind: 'collection',
          expectedKind: 'secret',
          expectedRawSelection: 'available',
        },
      ]),
    ).toThrow('raw selection must be available');
  });

  it('sparse fixture array를 거부하고 own forEach override로 검사를 우회하지 못한다', () => {
    const sparseFixtures = new Array<AdapterContractFixture<Money>>(1);
    const overriddenFixtures: AdapterContractFixture<Money>[] = [
      { value: new Money(10n), expectedKind: 'wrong-kind' },
    ];
    Object.defineProperty(overriddenFixtures, 'forEach', {
      value: () => undefined,
    });

    expect(() => testValueAdapter(moneyAdapter, sparseFixtures)).toThrow(
      'fixture array must be dense',
    );
    expect(() => testValueAdapter(moneyAdapter, overriddenFixtures)).toThrow(
      'expected presentation kind "wrong-kind"',
    );
  });

  it('두 번째 children 호출의 중복 segment와 비결정적 contract를 거부한다', () => {
    let duplicateCalls = 0;
    const secondRunDuplicate = valueAdapter('second-run-duplicate-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () => ({ kind: 'numbers', typeLabel: 'Numbers', summary: '1 item' }),
        (value, child) => {
          duplicateCalls += 1;
          return duplicateCalls === 1
            ? [child.property('value', value[0])]
            : [
                child.property('value', value[0]),
                child.property('value', value[0], { label: 'duplicate' }),
              ];
        },
      )
      .build();

    let nondeterministicCalls = 0;
    const nondeterministicChildren = valueAdapter('nondeterministic-children-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () => ({ kind: 'numbers', typeLabel: 'Numbers', summary: '1 item' }),
        (value, child) => {
          nondeterministicCalls += 1;
          const key = nondeterministicCalls === 1 ? 'first' : 'second';
          return [child.property(key, value[0])];
        },
      )
      .build();

    expect(() =>
      testValueAdapter(secondRunDuplicate, [{ value: [1], expectedKind: 'numbers' }]),
    ).toThrow('duplicate child segment');
    expect(() =>
      testValueAdapter(nondeterministicChildren, [
        { value: [1], expectedKind: 'numbers' },
      ]),
    ).toThrow('children must be deterministic');
  });

  it('segment contract가 같으면 매 호출 새로 계산한 heterogeneous child value를 비교하지 않는다', () => {
    let childValueCall = 0;
    const volatileChildValue = valueAdapter('volatile-child-value-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () => ({ kind: 'numbers', typeLabel: 'Numbers', summary: '1 item' }),
        (_value, child) => {
          childValueCall += 1;
          return [
            child.property('value', {
              generatedAtCall: childValueCall,
            }),
          ];
        },
      )
      .build();

    expect(() =>
      testValueAdapter(volatileChildValue, [{ value: [1], expectedKind: 'numbers' }]),
    ).not.toThrow();
  });

  it('fixture equality로 Date internal slot 차이를 검출하고 parsed value를 format한다', () => {
    const wrongDateCodec = valueAdapter('wrong-date-codec-contract')
      .forClass(Date)
      .scalar((date) => ({
        kind: 'date',
        typeLabel: 'Date',
        summary: String(date.getTime()),
      }))
      .edit({
        format: (date) => String(date.getTime()),
        parse: () => ({ ok: true, value: new Date(0) }),
      })
      .build();
    const expectedDate = new Date(1000);
    const detectingFixture: AdapterContractFixture<Date> = {
      value: expectedDate,
      expectedKind: 'date',
      editRoundTrip: ['1000', expectedDate],
      equals: (actual: Date, expected: Date) => actual.getTime() === expected.getTime(),
    };
    const parsedValueFixture = {
      ...detectingFixture,
      equals: () => true,
    };

    expect(() => testValueAdapter(wrongDateCodec, [detectingFixture])).toThrow(
      'edit-parse phase did not match',
    );
    expect(() => testValueAdapter(wrongDateCodec, [parsedValueFixture])).toThrow(
      'edit-format phase did not round trip',
    );
  });

  it('Promise-like callback 결과를 각 adapter phase에서 동기적으로 거부한다', () => {
    const thenable = { then: () => undefined };
    const asyncMatch = valueAdapter('async-match-contract')
      .when((() => thenable) as unknown as (value: unknown) => value is Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .build();
    const asyncPresent = valueAdapter('async-present-contract')
      .forClass(Money)
      .scalar((() => thenable) as unknown as (value: Money) => PresentationInput)
      .build();
    const asyncChildren = valueAdapter('async-children-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () => ({ kind: 'numbers', typeLabel: 'Numbers', summary: '1 item' }),
        () => thenable as unknown as readonly [],
      )
      .build();
    const asyncCopy = valueAdapter('async-copy-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .strictJson(() => thenable as unknown as JsonValue)
      .build();
    const asyncFormat = valueAdapter('async-format-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .edit({
        format: () => thenable as unknown as string,
        parse: (input) => ({ ok: true, value: new Money(BigInt(input)) }),
      })
      .build();
    const asyncParse = valueAdapter('async-parse-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .edit({
        format: (money) => money.amount.toString(),
        parse: () => thenable as unknown as DecodeResult<Money>,
      })
      .build();
    const asyncRenderer = valueAdapter('async-renderer-contract')
      .forClass(Money)
      .scalar(() => ({ kind: 'money', typeLabel: 'Money', summary: '10 KRW' }))
      .renderer(() => thenable as unknown as null)
      .build();

    const asyncEqualityFixture: AdapterContractFixture<Money> = {
      ...scalarFixture,
      editRoundTrip: ['20', new Money(20n)] as const,
      equals: () => thenable as unknown as boolean,
    };
    const throwingEqualityFixture: AdapterContractFixture<Money> = {
      ...scalarFixture,
      editRoundTrip: ['20', new Money(20n)] as const,
      equals: () => {
        throw new Error('equality failure');
      },
    };

    expect(() => testValueAdapter(asyncMatch, [scalarFixture])).toThrow(
      'match phase must be synchronous',
    );
    expect(() => testValueAdapter(asyncPresent, [scalarFixture])).toThrow(
      'present phase must return a synchronous object',
    );
    expect(() =>
      testValueAdapter(asyncChildren, [{ value: [1], expectedKind: 'numbers' }]),
    ).toThrow('children phase must be synchronous');
    expect(() => testValueAdapter(asyncCopy, [scalarFixture])).toThrow(
      'copy phase must be synchronous',
    );
    expect(() =>
      testValueAdapter(asyncFormat, [
        { ...scalarFixture, editRoundTrip: ['20', new Money(20n)] },
      ]),
    ).toThrow('edit-format phase must be synchronous');
    expect(() =>
      testValueAdapter(asyncParse, [
        { ...scalarFixture, editRoundTrip: ['20', new Money(20n)] },
      ]),
    ).toThrow('edit-parse phase must be synchronous');
    expect(() => testValueAdapter(asyncRenderer, [scalarFixture])).toThrow(
      'render phase must be synchronous',
    );
    expect(() => testValueAdapter(moneyAdapter, [asyncEqualityFixture])).toThrow(
      'fixture-equality phase must return a synchronous boolean',
    );
    expect(() => testValueAdapter(moneyAdapter, [throwingEqualityFixture])).toThrow(
      'fixture-equality phase threw',
    );
  });

  it('presentation tone을 허용된 semantic 값으로 검증한다', () => {
    const invalidTone = valueAdapter('invalid-tone-contract')
      .forClass(Money)
      .scalar(
        () =>
          ({
            kind: 'money',
            typeLabel: 'Money',
            summary: '10 KRW',
            tone: 'loud',
          }) as unknown as PresentationInput,
      )
      .build();

    expect(() => testValueAdapter(invalidTone, [scalarFixture])).toThrow(
      'present phase returned invalid tone',
    );
  });

  it.each([
    ['non-array', { 0: '(', 1: ')', length: 2 }],
    ['wrong length', ['(', ')', ']']],
    ['sparse', Object.assign(new Array<string>(2), { 0: '(' })],
    [
      'accessor',
      Object.defineProperty(['(', ')'], '0', {
        configurable: true,
        enumerable: true,
        get() {
          return '(';
        },
      }),
    ],
  ])('collection presentation의 %s delimiters를 거부한다', (_label, delimiters) => {
    const invalidDelimiters = valueAdapter('invalid-delimiters-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () =>
          ({
            kind: 'numbers',
            typeLabel: 'Numbers',
            summary: '1 item',
            delimiters,
          }) as never,
        () => [],
      )
      .build();

    expect(() =>
      testValueAdapter(invalidDelimiters, [{ value: [1], expectedKind: 'numbers' }]),
    ).toThrow('present phase returned invalid delimiters');
  });

  it.each([
    ['unknown kind', { kind: 'unknown', label: 'x' }],
    ['property key', { kind: 'property', key: 1, label: 'x' }],
    ['property label', { kind: 'property', key: 'x', label: 1 }],
    ['symbol id', { kind: 'symbol', id: 1, label: 'x' }],
    ['negative index', { kind: 'index', index: -1, label: '-1' }],
    ['fractional index', { kind: 'index', index: 1.5, label: '1.5' }],
    ['entry adapterId', { kind: 'entry', adapterId: 1, id: 'x', label: 'x' }],
    ['entry id', { kind: 'entry', adapterId: 'bag', id: 1, label: 'x' }],
  ])('children의 malformed %s segment를 거부한다', (_label, segment) => {
    const malformedSegment = valueAdapter('malformed-segment-contract')
      .when((value): value is readonly number[] => Array.isArray(value))
      .collection(
        () => ({ kind: 'numbers', typeLabel: 'Numbers', summary: '1 item' }),
        () => [{ segment, value: 1 }] as never,
      )
      .build();

    expect(() =>
      testValueAdapter(malformedSegment, [{ value: [1], expectedKind: 'numbers' }]),
    ).toThrow('invalid child segment');
  });

  it('fixture DocumentPath의 malformed segment를 adapter 실행 전에 거부한다', () => {
    const malformedPath = [
      { kind: 'index', index: -1, label: '-1' },
    ] as unknown as AdapterContractFixture<Money>['path'];

    expect(() =>
      testValueAdapter(moneyAdapter, [{ ...scalarFixture, path: malformedPath }]),
    ).toThrow('fixture path contains an invalid segment');
  });

  it('presentation determinism 검사에 fixture당 하나의 stable snapshotId를 사용한다', () => {
    const snapshotIds: symbol[] = [];
    const labels = new Map<symbol, string>();
    let nextLabel = 0;
    const snapshotScoped = valueAdapter('snapshot-scoped-contract')
      .forClass(Money)
      .scalar((_value, context) => {
        snapshotIds.push(context.snapshotId);
        let summary = labels.get(context.snapshotId);
        if (summary === undefined) {
          nextLabel += 1;
          summary = String(nextLabel);
          labels.set(context.snapshotId, summary);
        }
        return { kind: 'money', typeLabel: 'Money', summary };
      })
      .build();

    expect(() => testValueAdapter(snapshotScoped, [scalarFixture])).not.toThrow();
    expect(snapshotIds[0]).toBe(snapshotIds[1]);
  });
});
