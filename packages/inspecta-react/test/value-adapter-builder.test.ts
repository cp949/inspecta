import { describe, expect, expectTypeOf, it } from 'vitest';
import { valueAdapter } from '../src/valueAdapters/builder.js';

class Money {
  constructor(readonly amount: bigint) {}
}

class MoneyRecord {
  constructor(
    readonly amount: bigint,
    readonly currency: string,
  ) {}
}

describe('값 adapter builder', () => {
  it('type guard로 좁힌 타입을 presentation과 edit codec까지 유지한다', () => {
    const adapter = valueAdapter('money')
      .when((value): value is Money => value instanceof Money)
      .scalar((money) => {
        expectTypeOf(money).toEqualTypeOf<Money>();
        return {
          kind: 'money',
          typeLabel: 'Money',
          summary: money.amount.toString(),
        };
      })
      .edit({
        format: (money) => money.amount.toString(),
        parse: (input) => ({ ok: true, value: new Money(BigInt(input)) }),
      })
      .build();

    expect(adapter.id).toBe('money');
    expect(Object.isFrozen(adapter)).toBe(true);
  });

  it('빈 ID를 거부한다', () => {
    expect(() => valueAdapter('')).toThrow('adapter ID');
  });

  it('예약된 inspecta. prefix ID를 configure 단계에서 거부한다', () => {
    expect(() => valueAdapter('inspecta.secret')).toThrow('reserved');
  });

  it('scalar shared capability chain 순서마다 Money 타입을 유지한다', () => {
    const editThenStrict = valueAdapter('money-edit-then-strict')
      .when((value): value is Money => value instanceof Money)
      .scalar((money) => {
        expectTypeOf(money).toEqualTypeOf<Money>();
        return {
          kind: 'money',
          typeLabel: 'Money',
          summary: money.amount.toString(),
        };
      })
      .edit({
        format: (money) => {
          expectTypeOf(money).toEqualTypeOf<Money>();
          return money.amount.toString();
        },
        parse: (input) => ({ ok: true, value: new Money(BigInt(input)) }),
      })
      .strictJson((money) => {
        expectTypeOf(money).toEqualTypeOf<Money>();
        return { amount: money.amount.toString() };
      })
      .build();

    const strictThenEdit = valueAdapter('money-strict-then-edit')
      .when((value): value is Money => value instanceof Money)
      .scalar((money) => {
        expectTypeOf(money).toEqualTypeOf<Money>();
        return {
          kind: 'money',
          typeLabel: 'Money',
          summary: money.amount.toString(),
        };
      })
      .strictJson((money) => {
        expectTypeOf(money).toEqualTypeOf<Money>();
        return { amount: money.amount.toString() };
      })
      .edit({
        format: (money) => {
          expectTypeOf(money).toEqualTypeOf<Money>();
          return money.amount.toString();
        },
        parse: (input) => ({ ok: true, value: new Money(BigInt(input)) }),
      })
      .build();

    expect(editThenStrict.id).toBe('money-edit-then-strict');
    expect(strictThenEdit.id).toBe('money-strict-then-edit');
  });

  it('forClass는 생성자 인자가 있는 클래스도 좁힌 타입으로 유지한다', () => {
    const adapter = valueAdapter('money-class')
      .forClass(MoneyRecord)
      .scalar((money) => {
        expectTypeOf(money).toEqualTypeOf<MoneyRecord>();
        return {
          kind: 'money',
          typeLabel: money.currency,
          summary: money.amount.toString(),
        };
      })
      .strictJson((money) => {
        expectTypeOf(money).toEqualTypeOf<MoneyRecord>();
        return {
          amount: money.amount.toString(),
          currency: money.currency,
        };
      })
      .build();

    expect(adapter.id).toBe('money-class');
  });
});
